// Every tick: read the sources (pm2: its list + the process table, each app's whole process tree; Docker: its
// containers), and work out what changed since the last values sent. pm2's bus and Docker's event stream bring
// restarts, exits and log lines as they happen.
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { Feed } from './feed.js';
import { growth, GROW_BUCKET_MS, GROW_WARMUP_MS, GROW_WINDOW_MS, type Growth } from './growth.js';
import { hostMemory, procReader, type Proc } from './proc.js';
import type { Root } from './root.js';
import type { System } from './system.js';
import { Apps, type AppConfig } from './apps.js';

import type { Pm2, Pm2App } from './pm2.js';
import { containerStatus, type Docker, type DockerLine } from './docker.js';
import { redact, stripControls } from './redact.js';

export type Source = 'pm2' | 'docker' | 'systemd' | 'proc';
export type SourceState = 'up' | 'down' | 'off';

export interface Svc {
  key: string; // pm2: name, or "name [id]" when pm2 has several processes with one name; Docker: "docker/<name>"
  source: Source;
  name: string;
  id: number;
  status: string;
  pid: number;
  startedAt: number; // ms epoch; the UI works out the uptime itself
  restarts: number;
  cpu: number; // % of one core, whole process tree
  ramKb: number; // whole process tree
  pm2RamKb: number; // what pm2 itself reports (the root process only)
  procs: number;
  mode: string; // pm2: fork | cluster; Docker: container | compose <project>
  cwd: string;
  script: string; // pm2: script + args; Docker: image
  growKbH: number; // RAM climbing steadily since it started: KB per hour (0 = not growing, or not known yet)
  growH: number; // ... looked at over this many hours
}

export interface Host {
  hostname: string;
  cpus: number;
  memTotalKb: number;
  memUsedKb: number;
  load1: number;
  cpu: number; // the whole server busy, 0-100 % of all its CPUs
  uptime: number;
  diskPct?: number; // the fullest disk, % used as df counts it
  diskMount?: string;
}

/** CPU time of every core so far: busy = everything but idle (and iowait, which is idle too). */
function cpuTimes() {
  let busy = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    const all = t.user + t.nice + t.sys + t.idle + t.irq;
    total += all;
    busy += all - t.idle;
  }
  return { busy, total };
}

export interface LogLine {
  ts: number;
  err: boolean;
  line: string;
  old?: boolean; // read from pm2's log file at subscribe time (no timestamp)
}

const RING = 1000; // log lines kept per service for the tail
const CRASH_LINES = 30; // stderr lines saved with an exit event
const RAM_STEP_KB = 1024; // send RAM only when it moved at least 1 MB since last sent
const CPU_STEP = 1; // ... and CPU at least 1 point

type Patch = Record<string, Partial<Svc>>;

export class Collector extends EventEmitter {
  services = new Map<string, Svc>(); // last values SENT (what every client has)
  host: Host = { hostname: os.hostname(), cpus: os.cpus().length, memTotalKb: 0, memUsedKb: 0, load1: 0, cpu: 0, uptime: 0 };
  private lastCpu = cpuTimes();
  sources: Record<Source, SourceState>;
  private sentHost = { ...this.host };
  private reader = procReader();
  private logs = new Map<string, LogLine[]>();
  private logPaths = new Map<string, { out?: string; err?: string }>();
  private keyById = new Map<number, string>();
  private pidsByKey = new Map<string, number[]>(); // each pm2 app's process tree, from the last tick
  private envPorts = new Map<string, number>(); // pm2 apps with a PORT setting (cluster mode: pm2's daemon holds the socket)
  private dockerKeyById = new Map<string, string>();
  private dockerIdByKey = new Map<string, string>();
  private dockerFollows = new Map<string, { id: string | null; n: number }>(); // containers pages follow, by key: the id followed
  private timer?: NodeJS.Timeout;
  private growTimer?: NodeJS.Timeout;
  private growth = new Map<string, Growth>();
  private stopped = false;
  storage: { fullest(): { mount: string; pct: number } | null } | null = null; // disks, for the app bar
  root: Root | null = null; // the root helper: systemd restart / stop / start
  private sys: System | null = null;
  get system() {
    return this.sys;
  }
  /** systemd units and process rules (system.ts); set once, before start() */
  set system(s: System | null) {
    this.sys = s;
    if (s) s.onRestart = (key, ts) => this.record(key, 'restart', ts, { by: 'outside Hostlens' });
  }


  constructor(private pm2: Pm2 | null, private docker: Docker | null, private feed: Feed, private intervalMs: number, private redactLogs: boolean) {
    super();
    this.sources = { pm2: pm2 ? 'down' : 'off', docker: docker ? (docker.up ? 'up' : 'down') : 'off', systemd: 'off', proc: 'off' };
    if (docker) {
      if (fs.existsSync('/.dockerenv') && docker.hostName) this.host.hostname = docker.hostName; // the agent runs in a container
      docker.on('status', (up: boolean) => this.setSource('docker', up ? 'up' : 'down'));
      docker.on('event', (e: { id: string; name: string; ts: number; event: string; detail: Record<string, unknown> }) =>
        this.record(this.dockerKeyById.get(e.id) ?? `docker/${e.name}`, e.event, e.ts, {
          ...e.detail,
          ...(Array.isArray(e.detail.lastErr) ? { lastErr: (e.detail.lastErr as string[]).map((l) => this.prep(l)) } : {}),
        }),
      );
      docker.on('log', (id: string, l: DockerLine) => {
        const key = this.dockerKeyById.get(id);
        if (key) this.addLines(key, l.ts, l.err, l.line);
      });
    }
  }

  private firstRead!: () => void;
  /** The first look at pm2, Docker and the system is done (or failed): a snapshot before it would be empty. */
  readonly ready = new Promise<void>((r) => (this.firstRead = r));

  start() {
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (e) {
        console.error('[collector]', (e as Error).message);
      }
      this.firstRead();
      this.timer = setTimeout(loop, this.intervalMs);
    };
    void loop();
    // RAM growth: every 5 minutes, from the 10-minute averages kept since this agent started
    const grow = () => {
      try {
        this.checkGrowth();
      } catch (e) {
        console.error('[growth]', (e as Error).message);
      }
    };
    this.growTimer = setTimeout(() => {
      grow();
      this.growTimer = setInterval(grow, 5 * 60_000);
      this.growTimer.unref?.();
    }, 60_000);
    this.growTimer.unref?.();
  }

  /** Which services' RAM keeps climbing since they started (see growth.ts), from the feed's 10-minute averages. */
  private checkGrowth() {
    const now = Date.now();
    const series = this.feed.ramSeries(now - GROW_WINDOW_MS);
    const next = new Map<string, Growth>();
    for (const s of this.services.values()) {
      if (s.status !== 'online' || !s.startedAt) continue;
      const from = Math.max(now - GROW_WINDOW_MS, s.startedAt + GROW_WARMUP_MS);
      // whole buckets of this run only; the bucket still filling is left out
      const pts = (series.get(s.key) ?? []).filter(([t]) => t >= from && t + GROW_BUCKET_MS <= now);
      const g = growth(pts);
      if (g) next.set(s.key, g);
    }
    this.growth = next;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.growTimer);
    clearInterval(this.growTimer);
  }

  private async ensurePm2(pm2: Pm2): Promise<boolean> {
    if (pm2.connected) return true;
    if (!pm2.daemonAlive()) return false;
    await pm2.connect();
    const bus = await pm2.launchBus();
    bus.on('process:event', (p: any) => this.onEvent(p));
    bus.on('log:out', (p: any) => this.onLog(p, false));
    bus.on('log:err', (p: any) => this.onLog(p, true));
    return true;
  }

  private setSource(src: Source, state: SourceState) {
    if (this.sources[src] === state) return;
    this.sources[src] = state;
    this.emit('status', { pm2: this.sources.pm2, sources: this.sources });
  }

  private async readPm2(pm2: Pm2, procs: Map<number, Proc>): Promise<Map<string, Svc>> {
    let apps: Pm2App[];
    try {
      if (!(await this.ensurePm2(pm2))) {
        this.setSource('pm2', 'down');
        return new Map();
      }
      apps = await pm2.list();
    } catch (e) {
      pm2.disconnect();
      this.setSource('pm2', 'down');
      console.error('[pm2]', (e as Error).message);
      return new Map();
    }
    this.setSource('pm2', 'up');
    return this.measure(apps, procs);
  }

  /** pids pm2 already counts (rules never count them twice) */
  private taken() {
    return new Set([...this.pidsByKey.values()].flat());
  }

  private async readSystem(sys: System, procs: Map<number, Proc>): Promise<Map<string, Svc>> {
    this.setSource('systemd', sys.systemd ? 'up' : 'off');
    this.setSource('proc', sys.config.rules.length ? 'up' : 'off');
    const out = new Map<string, Svc>();
    for (const [key, x] of await sys.read(procs, this.taken())) out.set(key, { ...x, id: 0, pm2RamKb: 0, growKbH: 0, growH: 0, script: this.prep(x.script) });
    return out;
  }

  /** The biggest processes no service counts, for the page that maps them. */
  async unmapped() {
    if (!this.sys) return [];
    const rows = await this.sys.unmapped(await this.reader.read(), this.taken());
    return rows.map((r) => ({ ...r, cmd: this.prep(r.cmd) }));
  }

  private async readDocker(docker: Docker): Promise<Map<string, Svc>> {
    const out = new Map<string, Svc>();
    if (!(await docker.refresh())) return out;
    this.dockerKeyById.clear();
    this.dockerIdByKey.clear();
    for (const c of docker.containers.values()) {
      const key = `docker/${c.name}`;
      this.dockerKeyById.set(c.id, key);
      this.dockerIdByKey.set(key, c.id);
      out.set(key, {
        key,
        growKbH: 0,
        growH: 0,
        source: 'docker',
        name: c.name,
        id: 0,
        status: containerStatus(c),
        pid: c.pid,
        startedAt: c.startedAt,
        restarts: c.restarts,
        cpu: c.cpu,
        ramKb: c.ramKb,
        pm2RamKb: 0,
        procs: c.pids,
        mode: c.project ? `compose ${c.project}` : 'container',
        cwd: c.workingDir,
        script: c.image,
      });
    }
    // a followed container made again (same name, new id): follow the new one from its start
    for (const [key, f] of this.dockerFollows) {
      const id = this.dockerIdByKey.get(key);
      if (!id || id === f.id) continue;
      for (let i = 0; i < f.n; i++) {
        if (f.id) docker.follow(f.id, false);
        docker.follow(id, true, true);
      }
      f.id = id;
    }
    return out;
  }

  private async tick() {
    // one look at the process table per tick, shared (CPU % is the change since the previous look)
    const procs = this.pm2 || this.sys ? await this.reader.read() : new Map<number, Proc>();
    const [fromPm2, fromDocker] = await Promise.all([this.pm2 ? this.readPm2(this.pm2, procs) : new Map<string, Svc>(), this.docker ? this.readDocker(this.docker) : new Map<string, Svc>()]);
    const fromSystem = this.sys ? await this.readSystem(this.sys, procs) : new Map<string, Svc>();
    const current = new Map([...fromPm2, ...fromDocker, ...fromSystem]);
    for (const s of current.values()) {
      const g = this.growth.get(s.key);
      s.growKbH = g?.kbPerH ?? 0;
      s.growH = g?.hours ?? 0;
    }
    const now = Date.now();

    // host
    const mem = hostMemory();
    const times = cpuTimes();
    const dt = times.total - this.lastCpu.total;
    const cpu = dt > 0 ? Math.round(((times.busy - this.lastCpu.busy) / dt) * 1000) / 10 : this.host.cpu;
    this.lastCpu = times;
    const full = this.storage?.fullest();
    const host: Host = { ...this.host, memTotalKb: mem.totalKb, memUsedKb: mem.usedKb, load1: Math.round(os.loadavg()[0] * 100) / 100, cpu, uptime: Math.round(os.uptime()), ...(full ? { diskPct: full.pct, diskMount: full.mount } : {}) };
    this.host = host;

    // history: every tick, the buckets average it
    this.feed.add(now, [
      ...[...current.values()].map((s) => ({ key: s.key, ramKb: s.ramKb, cpu: s.cpu, restarts: s.restarts })),
      { key: '@host', ramKb: host.memUsedKb, cpu: host.cpu, restarts: 0 },
    ]);

    // what changed since last sent
    const patch: Patch = {};
    for (const [key, s] of current) {
      const before = this.services.get(key);
      if (!before) {
        patch[key] = s;
        this.services.set(key, { ...s });
        continue;
      }
      const d: Partial<Svc> = {};
      for (const f of Object.keys(s) as (keyof Svc)[]) {
        const a = before[f];
        const b = s[f];
        if (a === b) continue;
        if (f === 'ramKb' || f === 'pm2RamKb') {
          if (Math.abs((b as number) - (a as number)) < RAM_STEP_KB && b !== 0) continue;
        } else if (f === 'cpu') {
          if (Math.abs((b as number) - (a as number)) < CPU_STEP && !(b === 0 && a !== 0)) continue;
        }
        (d as any)[f] = b;
        (before as any)[f] = b;
      }
      if (Object.keys(d).length) patch[key] = d;
    }
    const gone = [...this.services.keys()].filter((k) => !current.has(k));
    for (const k of gone) {
      // gone for good (its source answered without it): forget its RAM window and log lines too
      if (this.sources[this.services.get(k)!.source] === 'up') {
        this.feed.forget(k);
        this.logs.delete(k);
        this.logPaths.delete(k);
      }
      this.services.delete(k);
    }

    const h: Partial<Host> = {};
    if (Math.abs(host.memUsedKb - this.sentHost.memUsedKb) >= RAM_STEP_KB * 4) h.memUsedKb = host.memUsedKb;
    if (Math.abs(host.load1 - this.sentHost.load1) >= 0.05) h.load1 = host.load1;
    if (Math.abs(host.cpu - this.sentHost.cpu) >= CPU_STEP || (host.cpu === 0 && this.sentHost.cpu !== 0)) h.cpu = host.cpu;
    if (host.memTotalKb !== this.sentHost.memTotalKb) h.memTotalKb = host.memTotalKb;
    if (host.diskPct !== this.sentHost.diskPct) h.diskPct = host.diskPct;
    if (host.diskMount !== this.sentHost.diskMount) h.diskMount = host.diskMount;
    if (Math.abs(host.uptime - this.sentHost.uptime) >= 60) h.uptime = host.uptime;
    Object.assign(this.sentHost, h);

    if (Object.keys(patch).length || gone.length || Object.keys(h).length) {
      this.emit('patch', { t: 'patch', ts: now, s: patch, ...(gone.length ? { gone } : {}), ...(Object.keys(h).length ? { host: h } : {}) });
    }
  }

  private measure(apps: Pm2App[], procs: Map<number, Proc>) {
    const children = new Map<number, number[]>();
    for (const p of procs.values()) {
      const list = children.get(p.ppid);
      if (list) list.push(p.pid);
      else children.set(p.ppid, [p.pid]);
    }
    const count = new Map<string, number>();
    for (const a of apps) count.set(a.name, (count.get(a.name) ?? 0) + 1);

    const out = new Map<string, Svc>();
    this.keyById.clear();
    this.pidsByKey.clear();
    this.envPorts.clear();
    for (const a of apps) {
      const env = a.pm2_env ?? {};
      const key = (count.get(a.name) ?? 0) > 1 ? `${a.name} [${a.pm_id}]` : a.name;
      this.keyById.set(a.pm_id, key);
      this.logPaths.set(key, { out: env.pm_out_log_path, err: env.pm_err_log_path });
      const envPort = Number(env.PORT ?? env.env?.PORT);
      if (envPort > 0 && envPort < 65536) this.envPorts.set(key, envPort);
      let ramKb = 0;
      let cpu = 0;
      let n = 0;
      if (a.pid && env.status === 'online') {
        const stack = [a.pid];
        const seen = new Set<number>();
        while (stack.length) {
          const pid = stack.pop()!;
          if (seen.has(pid)) continue;
          seen.add(pid);
          const p = procs.get(pid);
          if (!p) continue;
          ramKb += p.rssKb;
          cpu += p.cpu;
          n++;
          for (const c of children.get(pid) ?? []) stack.push(c);
        }
        this.pidsByKey.set(key, [...seen].filter((p) => procs.has(p)));
      }
      out.set(key, {
        key,
        growKbH: 0,
        growH: 0,
        source: 'pm2',
        name: a.name,
        id: a.pm_id,
        status: env.status ?? 'unknown',
        pid: a.pid || 0,
        startedAt: env.pm_uptime ?? 0,
        restarts: env.restart_time ?? 0,
        cpu: Math.round(cpu * 10) / 10,
        ramKb: Math.round(ramKb),
        pm2RamKb: Math.round((a.monit?.memory ?? 0) / 1024),
        procs: n,
        mode: env.exec_mode === 'cluster_mode' ? 'cluster' : 'fork',
        cwd: env.pm_cwd ?? '',
        script: [env.pm_exec_path, ...(Array.isArray(env.args) ? env.args : [])].filter(Boolean).join(' '),
      });
    }
    return out;
  }

  private keyOf(p: any): string {
    return this.keyById.get(p?.process?.pm_id) ?? p?.process?.name ?? '?';
  }

  private onEvent(p: any) {
    const svc = this.keyOf(p);
    const event = String(p?.event ?? 'unknown');
    const ts = Number(p?.at) || Date.now();
    const detail: Record<string, unknown> = {};
    if (event === 'exit' || event === 'restart overlimit' || event === 'error') {
      if (p?.process?.exit_code !== undefined) detail.exitCode = p.process.exit_code;
      // only what this run wrote (since it last started), not the lines of earlier crashes
      const since = this.services.get(svc)?.startedAt ?? 0;
      const lines = (this.logs.get(svc) ?? []).filter((l) => l.err && l.ts >= since).slice(-CRASH_LINES).map((l) => l.line);
      if (lines.length) detail.lastErr = lines;
    }
    this.record(svc, event, ts, detail);
  }

  /** restart / reload / stop / start one service, for a hub user (only with --actions). Written to the events,
   *  with who asked and whether it worked. The agent's own process may be restarted, not stopped. */
  async act(key: string, kind: string, by: string | null) {
    if (!['restart', 'reload', 'stop', 'start'].includes(kind)) throw new Error(`unknown action ${kind}`);
    const svc = this.services.get(key);
    if (!svc) throw new Error(`no service ${key} on this server`);
    if (svc.source === 'proc') throw new Error('processes found by a rule cannot be restarted from here: Hostlens does not know how to start them');
    if (svc.source === 'systemd') {
      const unit = this.sys?.unitOf(key);
      if (!unit) throw new Error(`no unit ${key}`);
      if (!this.root?.available) throw new Error('systemd needs the root helper: run `hostlens root setup --units ' + unit + '` on the server');
      if (!this.root.units.includes(unit) && !this.root.units.includes(`${unit}.service`))
        throw new Error(`${unit} is not in the units Hostlens may control: on the server run hostlens root setup --units ${[...this.root.units, unit].join(',')}`);
      const detail: Record<string, unknown> = { do: kind, by: by ?? '?' };
      try {
        await this.root.run(['systemd', kind, unit]);
      } catch (e) {
        detail.error = (e as Error).message;
        this.record(key, 'action', Date.now(), detail);
        throw e;
      }
      this.sys?.expect(key);
      this.record(key, 'action', Date.now(), detail);
      return;
    }
    const self = svc.source === 'docker' ? false : process.env.pm_id !== undefined && Number(process.env.pm_id) === svc.id;
    if (self && kind === 'stop') throw new Error('this is the Hostlens agent itself: stopping it would cut this server off from the hub. Stop it on the server.');
    const detail: Record<string, unknown> = { do: kind, by: by ?? '?' };
    try {
      if (svc.source === 'docker') {
        if (kind === 'reload') throw new Error('containers cannot be reloaded: restart it');
        const id = this.dockerIdByKey.get(key);
        if (!id || !this.docker) throw new Error('container not found');
        await this.docker.act(kind as 'restart' | 'stop' | 'start', id);
      } else {
        if (!this.pm2?.connected) throw new Error('pm2 is not connected');
        // a stopped app is started with restart (pm2's start wants the script, not the id)
        const pm2Kind = kind === 'start' ? 'restart' : (kind as 'restart' | 'reload' | 'stop');
        if (self) {
          // pm2 kills this process: record first, then let the answer go out before it happens
          this.record(key, 'action', Date.now(), detail);
          setTimeout(() => void this.pm2!.act(pm2Kind, svc.id).catch(() => {}), 300);
          return;
        }
        await this.pm2.act(pm2Kind, svc.id);
      }
    } catch (e) {
      detail.error = (e as Error).message;
      this.record(key, 'action', Date.now(), detail);
      throw e;
    }
    this.record(key, 'action', Date.now(), detail);
  }

  apps: Apps | null = null; // create / change services (admins), set by the CLI

  private async pm2Ready() {
    if (!this.pm2 || !(await this.ensurePm2(this.pm2))) throw new Error('pm2 is not running on this server');
    return this.pm2;
  }

  private pm2AppOf(key: string, list: Pm2App[]) {
    const svc = this.services.get(key);
    if (!svc || (svc.source && svc.source !== 'pm2')) throw new Error(`no pm2 app ${key}`);
    const app = list.find((a) => a.pm_id === svc.id);
    if (!app) throw new Error(`no pm2 app ${key}`);
    return app;
  }

  private dockerIdOf(key: string) {
    const id = this.dockerIdByKey.get(key);
    if (!id || !this.docker) throw new Error(`no container ${key}`);
    return id;
  }

  /** Settings of a service, for the page that changes them. */
  async appGet(key: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    const svc = this.services.get(key);
    if (svc?.source === 'docker') return { kind: 'docker' as const, ...(await this.apps.describeDocker(this.docker!, this.dockerIdOf(key))) };
    const pm2 = await this.pm2Ready();
    const list = await pm2.list();
    return { kind: 'pm2' as const, ...this.apps.describe(this.pm2AppOf(key, list), list) };
  }

  async appSave(key: string | null, cfg: AppConfig, by: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    const pm2 = await this.pm2Ready();
    const list = await pm2.list();
    const from = key ? this.pm2AppOf(key, list) : null;
    const detail: Record<string, unknown> = { do: key ? 'change' : 'create', by };
    try {
      const r = await this.apps.savePm2(pm2, list, from, cfg);
      detail.changed = r.changed;
      if (from && from.name !== cfg.name) detail.renamed = { from: from.name, to: cfg.name };
      this.record(cfg.name, 'action', Date.now(), detail);
      return r;
    } catch (e) {
      detail.error = (e as Error).message;
      this.record(key ?? cfg.name, 'action', Date.now(), detail);
      throw e;
    }
  }

  async appDelete(key: string, by: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    const pm2 = await this.pm2Ready();
    const list = await pm2.list();
    const app = this.pm2AppOf(key, list);
    await this.apps.deletePm2(pm2, list, app.name);
    this.record(key, 'action', Date.now(), { do: 'delete', by });
  }

  async dockerRename(key: string, name: string, by: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    await this.apps.rename(this.docker!, this.dockerIdOf(key), name);
    this.record(`docker/${name}`, 'action', Date.now(), { do: 'rename', by, renamed: { from: key.replace(/^docker\//, ''), to: name } });
  }

  /** docker rm of a stopped container, for good (its anonymous volumes too if asked; named volumes stay). */
  async dockerRemove(key: string, volumes: boolean, by: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    const id = this.dockerIdOf(key);
    const state = this.docker!.containers.get(id)?.state ?? '';
    if (state === 'running' || state === 'restarting' || state === 'paused') throw new Error(`the container is ${state}: stop it first`);
    const detail: Record<string, unknown> = { do: 'remove', by, volumes };
    try {
      await this.docker!.remove(id, volumes);
    } catch (e) {
      detail.error = (e as Error).message;
      this.record(key, 'action', Date.now(), detail);
      throw e;
    }
    this.record(key, 'action', Date.now(), detail);
  }

  async dockerEnv(key: string, env: Record<string, string>, by: string) {
    if (!this.apps) throw new Error('changing services is off on this agent');
    const before = (await this.apps.describeDocker(this.docker!, this.dockerIdOf(key))).compose?.override ?? {};
    const keys = [...new Set([...Object.keys(env), ...Object.keys(before)])].filter((k) => env[k] !== before[k]);
    const detail: Record<string, unknown> = { do: 'change', by, changed: keys.map((k) => `env ${k}`) };
    try {
      const out = await this.apps.dockerEnv(this.docker!, this.dockerIdOf(key), env);
      this.record(key, 'action', Date.now(), detail);
      return out;
    } catch (e) {
      detail.error = (e as Error).message;
      this.record(key, 'action', Date.now(), detail);
      throw e;
    }
  }

  async composeUp(file: string, by: string) {
    if (!this.apps || !this.docker) throw new Error('Docker is not on this agent');
    const out = await this.apps.composeUp(file);
    this.record('@host', 'action', Date.now(), { do: 'compose up', by, file });
    return out;
  }

  /** Something done from the page that is not a service's own action (nginx archive, reload, ...): an event. */
  note(svc: string, event: string, detail: Record<string, unknown>) {
    this.record(svc, event, Date.now(), detail);
  }

  private record(svc: string, event: string, ts: number, detail: Record<string, unknown>) {
    const row = { ts, svc, event, ...(Object.keys(detail).length ? { detail } : {}) };
    try {
      this.feed.event(row);
    } catch (e) {
      console.error('[feed] event:', (e as Error).message);
    }
    this.emit('event', { t: 'event', ...row });
  }

  private onLog(p: any, err: boolean) {
    this.addLines(this.keyOf(p), Number(p?.at) || Date.now(), err, String(p?.data ?? ''));
  }

  private addLines(svc: string, ts: number, err: boolean, text: string) {
    const ring = this.logs.get(svc) ?? [];
    const lines: LogLine[] = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      const line = { ts, err, line: this.prep(raw) };
      ring.push(line);
      lines.push(line);
    }
    if (ring.length > RING) ring.splice(0, ring.length - RING);
    this.logs.set(svc, ring);
    if (lines.length) this.emit('log', svc, lines);
  }

  /** A log line as it leaves the server: colours kept, other terminal codes off, secrets masked (unless --no-redact). */
  private prep(line: string) {
    const l = stripControls(line);
    return this.redactLogs ? redact(l) : l;
  }

  /** Which service listens on each TCP port of this server: pm2 apps by their processes' sockets, containers by
   *  the ports Docker publishes. Read when asked (the nginx page), not every tick. */
  async portOwners(): Promise<Map<number, string>> {
    const owners = new Map<number, string>();
    const keyByPid = new Map<number, string>();
    for (const [key, pids] of this.pidsByKey) for (const p of pids) keyByPid.set(p, key);
    for (const [port, pid] of await listeningPids(keyByPid)) {
      const key = keyByPid.get(pid);
      if (key && !owners.has(port)) owners.set(port, key);
    }
    for (const [key, p] of this.envPorts) if (!owners.has(p)) owners.set(p, key);
    for (const c of this.docker?.containers.values() ?? []) {
      const key = this.dockerKeyById.get(c.id);
      if (key) for (const p of [...c.ports, ...c.hostPorts]) if (!owners.has(p)) owners.set(p, key);
    }
    // last, only a hint: a pm2 app named like "chat:6002" (cluster mode, where pm2's daemon holds the socket)
    for (const key of this.pidsByKey.keys()) {
      const p = Number(/:(\d{2,5})$/.exec(this.services.get(key)?.name ?? key)?.[1]);
      if (p && !owners.has(p)) owners.set(p, key);
    }
    return owners;
  }

  /** A browser starts (on) or stops following a service's logs. pm2 sends every app's lines anyway; Docker is asked
   *  (by key: a container made again under the same name is followed too, see readDocker). */
  follow(svc: string, on: boolean) {
    if (!this.docker || !svc.startsWith('docker/')) return;
    const f = this.dockerFollows.get(svc) ?? { id: this.dockerIdByKey.get(svc) ?? null, n: 0 };
    if (on) {
      f.n++;
      this.dockerFollows.set(svc, f);
      if (f.id) this.docker.follow(f.id, true);
      return;
    }
    if (!this.dockerFollows.has(svc)) return;
    f.n--;
    if (f.id) this.docker.follow(f.id, false); // the id it was followed with, even if the name has a new one now
    if (f.n <= 0) this.dockerFollows.delete(svc);
  }

  /** The last `n` lines for a service. Docker: from Docker. pm2: what the agent saw live, topped up from its log files. */
  async tail(svc: string, n = 300): Promise<LogLine[]> {
    const id = this.dockerIdByKey.get(svc);
    if (id && this.docker) {
      const lines = await this.docker.tail(id, n).catch(() => []);
      return lines.map((l) => ({ ts: l.ts, err: l.err, line: this.prep(l.line) }));
    }
    return this.tailPm2(svc, n);
  }

  private tailPm2(svc: string, n: number): LogLine[] {
    const ring = (this.logs.get(svc) ?? []).slice(-n);
    if (ring.length >= n) return ring;
    const paths = this.logPaths.get(svc) ?? {};
    const fromFile = (file: string | undefined, err: boolean, want: number): LogLine[] => {
      if (!file || want <= 0) return [];
      try {
        const fd = fs.openSync(file, 'r');
        try {
          const size = fs.fstatSync(fd).size;
          const len = Math.min(size, 128 * 1024);
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, size - len);
          const lines = buf.toString('utf8').split('\n').filter((l) => l.trim());
          if (len < size) lines.shift(); // first line is probably cut
          return lines.slice(-want).map((l) => ({ ts: 0, err, line: this.prep(l), old: true }));
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return [];
      }
    };
    const want = n - ring.length;
    // The live lines are also the newest lines of the files: read past them, then drop them from the file part.
    const outLive = ring.filter((l) => !l.err).length;
    const errLive = ring.length - outLive;
    const outOld = fromFile(paths.out, false, Math.ceil(want / 2) + outLive).slice(0, outLive ? -outLive : undefined);
    const errOld = fromFile(paths.err, true, Math.floor(want / 2) + errLive).slice(0, errLive ? -errLive : undefined);
    // Lines from before the agent saw them have no shared clock across out/err, so: out, then err, then live.
    return [...outOld, ...errOld, ...ring];
  }
}

/** port -> pid for TCP sockets listening, among `pids`. Linux: /proc/net/tcp(6) + each process's fds; elsewhere lsof. */
export function listeningPids(pids: Map<number, unknown>): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!fs.existsSync('/proc/net/tcp')) {
    return new Promise((resolve) =>
      execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { maxBuffer: 8 << 20, timeout: 5000 }, (_err, stdout) => {
        let pid = 0;
        for (const l of String(stdout ?? '').split('\n')) {
          if (l[0] === 'p') pid = Number(l.slice(1));
          else if (l[0] === 'n' && pids.has(pid)) {
            const port = Number(/:(\d+)$/.exec(l)?.[1]);
            if (port && !out.has(port)) out.set(port, pid);
          }
        }
        resolve(out);
      }),
    );
  }
  const portByInode = new Map<string, number>();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try {
      for (const l of fs.readFileSync(f, 'utf8').split('\n').slice(1)) {
        const c = l.trim().split(/\s+/);
        if (c[3] === '0A') portByInode.set(c[9], parseInt(c[1].split(':').pop()!, 16)); // 0A = LISTEN
      }
    } catch {}
  }
  for (const pid of pids.keys()) {
    let fds: string[];
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        const port = m && portByInode.get(m[1]);
        if (port && !out.has(port)) out.set(port, pid);
      } catch {}
    }
  }
  return Promise.resolve(out);
}

/** Every TCP port something listens on (any user): Linux only, null elsewhere. */
export function listeningPorts(): Set<number> | null {
  if (!fs.existsSync('/proc/net/tcp')) return null;
  const set = new Set<number>();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try {
      for (const l of fs.readFileSync(f, 'utf8').split('\n').slice(1)) {
        const c = l.trim().split(/\s+/);
        if (c[3] === '0A') set.add(parseInt(c[1].split(':').pop()!, 16));
      }
    } catch {}
  }
  return set;
}
