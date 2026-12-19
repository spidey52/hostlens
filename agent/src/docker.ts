// Docker containers, through the Docker Engine API on its unix socket, with Node's own http (no Docker library).
//   list      GET /containers/json?all=1 every tick, GET /containers/{id}/json when one appears or changes
//   stats     GET /containers/{id}/stats?stream=1 per running container: Docker sends one reading a second
//   events    GET /events (containers only), as they happen: start, die + exit code, oom, restart...
//   logs      read only when asked: the last lines (tail), and followed while a browser watches that container
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export interface Container {
  id: string;
  name: string;
  image: string;
  state: string; // Docker's: running, exited, restarting, paused, created, dead, removing
  exitCode: number;
  startedAt: number;
  restarts: number;
  pid: number;
  tty: boolean;
  project: string; // docker compose project, if any
  workingDir: string; // ... and its folder
  ramKb: number;
  cpu: number; // % of one core
  pids: number;
  ports: number[]; // published on the host
  hostPorts: number[]; // network mode "host": its PORT setting (nothing is published, it listens on the host itself)
  inspected: string; // state the last inspect saw: inspect again when it changes
  stats?: http.ClientRequest;
}

export interface DockerDf {
  imagesKb: number;
  images: number;
  unusedImagesKb: number; // images no container uses (what `docker image prune -a` would free)
  unusedImages: number;
  containersKb: number; // containers' own writable layers
  containers: number;
  volumesKb: number;
  volumes: number;
  unusedVolumes: number;
  buildCacheKb: number;
  reclaimableCacheKb: number;
}

export interface DockerLine {
  ts: number;
  err: boolean;
  line: string;
}

/** The Docker socket: --docker, DOCKER_HOST=unix://..., or the usual places (Linux, Docker Desktop, Colima, OrbStack). */
export function findDockerSocket(explicit?: string): string | null {
  const env = process.env.DOCKER_HOST?.startsWith('unix://') ? process.env.DOCKER_HOST.slice(7) : undefined;
  const home = os.homedir();
  const list = explicit
    ? [explicit]
    : [env, '/var/run/docker.sock', path.join(home, '.docker/run/docker.sock'), path.join(home, '.colima/default/docker.sock'), path.join(home, '.orbstack/run/docker.sock')];
  for (const p of list) {
    if (!p) continue;
    try {
      if (fs.statSync(p).isSocket()) return p;
    } catch {}
  }
  return null;
}

const STATE_TO_STATUS: Record<string, string> = { running: 'online', restarting: 'launching', paused: 'paused', created: 'stopped', removing: 'stopping', dead: 'errored' };
export const containerStatus = (c: Container) => (c.state === 'exited' ? (c.exitCode === 0 ? 'stopped' : 'errored') : (STATE_TO_STATUS[c.state] ?? c.state));

/** Docker's own figure (what `docker stats` shows): memory used minus the file cache it can drop. */
function memKb(s: any): number {
  const usage = Number(s?.memory_stats?.usage) || 0;
  const st = s?.memory_stats?.stats ?? {};
  const cache = Number(st.inactive_file ?? st.total_inactive_file ?? 0);
  return Math.round((cache < usage ? usage - cache : usage) / 1024);
}

function cpuPct(s: any): number {
  const cd = (s?.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s?.precpu_stats?.cpu_usage?.total_usage ?? 0);
  const sd = (s?.cpu_stats?.system_cpu_usage ?? 0) - (s?.precpu_stats?.system_cpu_usage ?? 0);
  const n = s?.cpu_stats?.online_cpus || s?.cpu_stats?.cpu_usage?.percpu_usage?.length || 1;
  return cd > 0 && sd > 0 ? Math.round((cd / sd) * n * 1000) / 10 : 0;
}

/**
 * Splits Docker's log stream into lines. Without a TTY every chunk has an 8-byte header: stream (1 out, 2 err),
 * 3 zero bytes, payload size (big-endian). With a TTY it is plain text. With timestamps each line starts with one.
 */
class LogParser {
  private buf: Buffer = Buffer.alloc(0);
  private partial = ['', ''];
  constructor(private tty: boolean, private onLine: (l: DockerLine) => void) {}

  push(chunk: Buffer) {
    if (this.tty) return this.text(chunk.toString('utf8'), false);
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 8) {
      const size = this.buf.readUInt32BE(4);
      if (this.buf.length < 8 + size) break;
      this.text(this.buf.subarray(8, 8 + size).toString('utf8'), this.buf[0] === 2);
      this.buf = this.buf.subarray(8 + size);
    }
  }

  end() {
    for (const err of [false, true]) if (this.partial[+err]) this.line(this.partial[+err], err);
    this.partial = ['', ''];
  }

  private text(s: string, err: boolean) {
    const parts = (this.partial[+err] + s).split('\n');
    this.partial[+err] = parts.pop() ?? '';
    for (const p of parts) this.line(p, err);
  }

  private line(raw: string, err: boolean) {
    const l = raw.replace(/\r$/, '');
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) (.*)$/s.exec(l);
    const text = m ? m[2] : l;
    if (text.trim()) this.onLine({ ts: m ? Date.parse(m[1]) : Date.now(), err, line: text });
  }
}

export class Docker extends EventEmitter {
  containers = new Map<string, Container>(); // by id
  version = '';
  hostName = ''; // the Docker host's name (the agent may itself run in a container)
  up = false;
  private agent: http.Agent;
  private eventsReq?: http.ClientRequest;
  private following = new Map<string, { req?: http.ClientRequest; n: number }>(); // by id, with how many watch
  private closed = false;

  constructor(readonly socket: string) {
    super();
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  }

  private request(p: string, opts: { stream?: boolean; timeout?: number; method?: string } = {}) {
    return http.request({ socketPath: this.socket, path: p, method: opts.method ?? 'GET', headers: { host: 'docker' }, agent: opts.stream ? false : this.agent, timeout: opts.timeout });
  }

  private json<T = any>(p: string, timeout = 10_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const req = this.request(p, { timeout });
      req.on('timeout', () => req.destroy(new Error(`docker: ${p} timed out`)));
      req.on('error', reject);
      req.on('response', (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => {
          const body = Buffer.concat(parts).toString('utf8');
          if ((res.statusCode ?? 500) >= 400) return reject(new Error(`docker: ${p}: ${res.statusCode} ${body.slice(0, 200)}`));
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      });
      req.end();
    });
  }

  /** First contact: version and host name. Throws a readable error (no socket, no permission). */
  async connect() {
    try {
      const v = await this.json('/version');
      const info = await this.json('/info');
      this.version = v.Version ?? '?';
      this.hostName = info.Name ?? '';
      this.up = true;
      this.watchEvents();
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'EACCES') throw new Error(`no permission on ${this.socket}: run the agent as root or add its user to the "docker" group`);
      throw err;
    }
  }

  /** Called every tick: the container list, inspecting the new and the changed, starting and stopping stats. */
  /** What Docker keeps on disk (`docker system df`): images, containers' own layers, volumes, build cache. Slow on
   *  big hosts, so it is asked for only when the storage page opens, and kept 5 minutes. */
  private dfCache?: { at: number; value: Promise<DockerDf> };
  systemDf(): Promise<DockerDf> {
    if (this.dfCache && Date.now() - this.dfCache.at < 5 * 60_000) return this.dfCache.value;
    const value = this.json('/system/df', 120_000).then((d: any): DockerDf => {
      const images = (d.Images ?? []) as any[];
      const vols = (d.Volumes ?? []) as any[];
      const cache = (d.BuildCache ?? []) as any[];
      const kb = (n: number) => Math.round(Math.max(0, n || 0) / 1024);
      return {
        imagesKb: kb(d.LayersSize ?? images.reduce((s, i) => s + (i.Size ?? 0) - (i.SharedSize > 0 ? i.SharedSize : 0), 0)),
        images: images.length,
        unusedImagesKb: kb(images.filter((i) => !i.Containers).reduce((s, i) => s + (i.Size ?? 0) - (i.SharedSize > 0 ? i.SharedSize : 0), 0)),
        unusedImages: images.filter((i) => !i.Containers).length,
        containersKb: kb(((d.Containers ?? []) as any[]).reduce((s, c) => s + (c.SizeRw ?? 0), 0)),
        containers: (d.Containers ?? []).length,
        volumesKb: kb(vols.reduce((s, v) => s + Math.max(0, v.UsageData?.Size ?? 0), 0)),
        volumes: vols.length,
        unusedVolumes: vols.filter((v) => (v.UsageData?.RefCount ?? 1) === 0).length,
        buildCacheKb: kb(cache.reduce((s, c) => s + (c.Size ?? 0), 0)),
        reclaimableCacheKb: kb(cache.filter((c) => !c.InUse).reduce((s, c) => s + (c.Size ?? 0), 0)),
      };
    });
    this.dfCache = { at: Date.now(), value };
    value.catch(() => (this.dfCache = undefined));
    return value;
  }

  /** POST (or DELETE) that answers 204 (or 304) when done; anything else is an error with Docker's message. */
  private post(p: string, what: string, method = 'POST'): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = this.request(p, { method, timeout: 60_000 });
      req.on('timeout', () => req.destroy(new Error(`docker: ${what} timed out`)));
      req.on('error', reject);
      req.on('response', (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => {
          const code = res.statusCode ?? 500;
          if (code === 204 || code === 304 || code === 200) return resolve();
          let msg = Buffer.concat(parts).toString('utf8');
          try {
            msg = JSON.parse(msg).message ?? msg;
          } catch {}
          reject(new Error(`docker: ${msg || code}`));
        });
      });
      req.end();
    });
  }

  rename(id: string, name: string) {
    return this.post(`/containers/${encodeURIComponent(id)}/rename?name=${encodeURIComponent(name)}`, 'rename');
  }

  /** docker rm (never forced: Docker refuses a running container); volumes: its anonymous volumes too (rm -v),
   *  named volumes always stay. */
  remove(id: string, volumes: boolean) {
    return this.post(`/containers/${encodeURIComponent(id)}?v=${volumes ? 1 : 0}`, 'remove', 'DELETE');
  }

  /** docker inspect, for the settings page */
  inspectRaw(id: string): Promise<any> {
    return this.json(`/containers/${encodeURIComponent(id)}/json`, 10_000);
  }

  imageEnv(image: string): Promise<string[]> {
    return this.json(`/images/${encodeURIComponent(image)}/json`, 10_000).then((r: any) => r?.Config?.Env ?? []).catch(() => []);
  }

  /** restart, stop or start a container (Docker gives it 10 s to stop before it is killed). */
  act(kind: 'restart' | 'stop' | 'start', id: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = this.request(`/containers/${encodeURIComponent(id)}/${kind}?t=10`, { method: 'POST', timeout: 60_000 });
      req.on('timeout', () => req.destroy(new Error(`docker: ${kind} timed out`)));
      req.on('error', reject);
      req.on('response', (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d) => parts.push(d));
        res.on('end', () => {
          const code = res.statusCode ?? 500;
          if (code === 204 || code === 304) return resolve(); // 304: already in that state
          let msg = Buffer.concat(parts).toString('utf8');
          try {
            msg = JSON.parse(msg).message ?? msg;
          } catch {}
          reject(new Error(`docker: ${msg || code}`));
        });
      });
      req.end();
    });
  }

  async refresh(): Promise<boolean> {
    let list: any[];
    try {
      list = await this.json('/containers/json?all=1');
    } catch {
      this.setUp(false);
      return false;
    }
    this.setUp(true);
    const seen = new Set<string>();
    const inspects: Promise<void>[] = [];
    for (const r of list) {
      seen.add(r.Id);
      let c = this.containers.get(r.Id);
      if (!c) {
        c = {
          id: r.Id,
          name: String(r.Names?.[0] ?? r.Id.slice(0, 12)).replace(/^\//, ''),
          image: r.Image ?? '',
          state: r.State ?? '',
          exitCode: 0,
          startedAt: 0,
          restarts: 0,
          pid: 0,
          tty: false,
          project: r.Labels?.['com.docker.compose.project'] ?? '',
          workingDir: r.Labels?.['com.docker.compose.project.working_dir'] ?? '',
          ramKb: 0,
          cpu: 0,
          pids: 0,
          ports: [],
          hostPorts: [],
          inspected: '',
        };
        this.containers.set(r.Id, c);
      }
      c.state = r.State ?? c.state;
      c.ports = [...new Set<number>((r.Ports ?? []).map((p: any) => Number(p.PublicPort)).filter(Boolean))];
      c.name = String(r.Names?.[0] ?? c.name).replace(/^\//, '');
      if (c.inspected !== c.state) inspects.push(this.inspect(c));
      if (c.state === 'running') this.startStats(c);
      else this.stopStats(c);
    }
    for (const [id, c] of this.containers) {
      if (seen.has(id)) continue;
      this.stopStats(c);
      this.unfollowAll(id);
      this.containers.delete(id);
    }
    await Promise.all(inspects);
    // watched containers that started again: follow from their start (inspected just now), so no line is missed
    for (const id of this.following.keys()) this.openFollow(id, true);
    return true;
  }

  private setUp(up: boolean) {
    if (up === this.up) return;
    this.up = up;
    this.emit('status', up);
    if (up) this.watchEvents();
  }

  private async inspect(c: Container) {
    const want = c.state;
    try {
      const j = await this.json(`/containers/${c.id}/json`);
      c.startedAt = Date.parse(j.State?.StartedAt) || 0;
      c.exitCode = Number(j.State?.ExitCode) || 0;
      c.restarts = Number(j.RestartCount) || 0;
      c.pid = Number(j.State?.Pid) || 0;
      c.tty = Boolean(j.Config?.Tty);
      c.hostPorts = [];
      if (j.HostConfig?.NetworkMode === 'host') {
        const env = (j.Config?.Env ?? []) as string[];
        const port = Number(env.find((e) => e.startsWith('PORT='))?.slice(5));
        if (port > 0 && port < 65536) c.hostPorts = [port];
      }
      c.state = j.State?.Status ?? c.state;
      c.inspected = want;
    } catch {}
  }

  private startStats(c: Container) {
    if (c.stats) return;
    const req = this.request(`/containers/${c.id}/stats?stream=1`, { stream: true });
    c.stats = req;
    let partial = '';
    req.on('response', (res) => {
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        const parts = (partial + d).split('\n');
        partial = parts.pop() ?? '';
        const last = parts.filter((p) => p.trim()).pop();
        if (!last) return;
        try {
          const s = JSON.parse(last);
          c.ramKb = memKb(s);
          c.cpu = cpuPct(s);
          c.pids = Number(s?.pids_stats?.current) || 0;
        } catch {}
      });
      res.on('end', () => {
        if (c.stats === req) c.stats = undefined; // the next refresh starts it again if still running
      });
    });
    req.on('error', () => {
      if (c.stats === req) c.stats = undefined;
    });
    req.end();
  }

  private stopStats(c: Container) {
    c.stats?.destroy();
    c.stats = undefined;
    c.ramKb = 0;
    c.cpu = 0;
    c.pids = 0;
  }

  private watchEvents() {
    if (this.eventsReq || this.closed) return;
    const filters = encodeURIComponent(JSON.stringify({ type: ['container'] }));
    const req = this.request(`/events?filters=${filters}`, { stream: true });
    this.eventsReq = req;
    let partial = '';
    const again = () => {
      if (this.eventsReq !== req) return;
      this.eventsReq = undefined;
      if (!this.closed) setTimeout(() => this.up && this.watchEvents(), 2000).unref();
    };
    req.on('response', (res) => {
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        const parts = (partial + d).split('\n');
        partial = parts.pop() ?? '';
        for (const p of parts) {
          if (!p.trim()) continue;
          try {
            void this.onEvent(JSON.parse(p));
          } catch {}
        }
      });
      res.on('end', again);
    });
    req.on('error', again);
    req.end();
  }

  private async onEvent(e: any) {
    const id: string = e?.Actor?.ID ?? e?.id ?? '';
    const action = String(e?.Action ?? e?.status ?? '');
    const ts = e?.timeNano ? Math.round(Number(e.timeNano) / 1e6) : (Number(e?.time) || Date.now() / 1000) * 1000;
    const name = String(e?.Actor?.Attributes?.name ?? this.containers.get(id)?.name ?? id.slice(0, 12));
    const c = this.containers.get(id);
    if (c) c.inspected = ''; // inspect again at the next refresh (restart count, start time, exit code)

    let event: string | null = null;
    const detail: Record<string, unknown> = {};
    if (action === 'start') event = 'online';
    else if (action === 'die') {
      event = 'exit';
      const code = Number(e?.Actor?.Attributes?.exitCode);
      if (Number.isFinite(code)) detail.exitCode = code;
      // the container's last lines before it stopped (Docker keeps them after exit)
      // Docker's "since" is in whole seconds: ask from that second, then keep only this run's lines
      const started = c?.startedAt ?? 0;
      const lines = (await this.tail(id, 60, Math.floor(started / 1000)).catch(() => [] as DockerLine[])).filter((l) => l.ts >= started).slice(-30);
      if (lines.length) detail.lastErr = lines.map((l) => l.line);
    } else if (action === 'oom') event = 'out of memory';
    else if (action === 'restart') event = 'restart';
    else if (action === 'stop') event = 'stop';
    else if (action === 'destroy') event = 'delete';
    else if (action === 'pause' || action === 'unpause') event = action;
    else if (action === 'health_status: unhealthy') event = 'unhealthy';
    else if (action === 'health_status: healthy') event = 'healthy';
    if (event) this.emit('event', { id, name, ts, event, detail });
  }

  /** The last `n` lines of a container (since a time in seconds, if given), oldest first. */
  tail(id: string, n: number, since = 0): Promise<DockerLine[]> {
    const c = this.containers.get(id);
    return new Promise((resolve, reject) => {
      const lines: DockerLine[] = [];
      const parser = new LogParser(Boolean(c?.tty), (l) => lines.push(l));
      const req = this.request(`/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&tail=${n}${since ? `&since=${since}` : ''}`, { timeout: 10_000 });
      req.on('timeout', () => req.destroy(new Error('docker logs timed out')));
      req.on('error', reject);
      req.on('response', (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          res.resume();
          return resolve([]);
        }
        res.on('data', (d: Buffer) => parser.push(d));
        res.on('end', () => {
          parser.end();
          resolve(lines.sort((a, b) => a.ts - b.ts));
        });
      });
      req.end();
    });
  }

  /** Follow a container's new log lines while someone watches it (counted: two browsers, one stream).
   *  fromStart: from the container's start (one just made again), not from now. */
  follow(id: string, on: boolean, fromStart = false) {
    const f = this.following.get(id) ?? { n: 0 };
    f.n += on ? 1 : -1;
    if (f.n <= 0) {
      f.req?.destroy();
      this.following.delete(id);
      return;
    }
    this.following.set(id, f);
    this.openFollow(id, fromStart);
  }

  /** Open the stream for a watched container if it runs and has none (Docker ends it when the container stops). */
  private openFollow(id: string, fromStart = false) {
    const f = this.following.get(id);
    const c = this.containers.get(id);
    if (!f || f.req || this.closed || c?.state !== 'running') return;
    const from = fromStart ? c.startedAt : Date.now(); // "since" is whole seconds: drop the older lines of that second
    const parser = new LogParser(Boolean(c.tty), (l) => l.ts >= from && this.emit('log', id, l));
    const req = this.request(`/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&follow=1&since=${Math.floor(from / 1000)}`, { stream: true });
    f.req = req;
    const ended = () => {
      parser.end();
      if (f.req === req) f.req = undefined; // the next refresh opens it again once the container runs
    };
    req.on('response', (res) => {
      res.on('data', (d: Buffer) => parser.push(d));
      res.on('end', ended);
    });
    req.on('error', ended);
    req.end();
  }

  private unfollowAll(id: string) {
    this.following.get(id)?.req?.destroy();
    this.following.delete(id);
  }

  close() {
    this.closed = true;
    this.eventsReq?.destroy();
    for (const c of this.containers.values()) c.stats?.destroy();
    for (const f of this.following.values()) f.req?.destroy();
    this.agent.destroy();
  }
}
