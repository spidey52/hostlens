// Services that are not pm2 apps or containers: systemd units (mysql, mongod, redis, nginx, ...) and plain processes
// mapped to a name by a rule on their command line. Both show and are kept in the history like the others.
//
//   systemd: by default every running unit that is not part of the OS itself (the list below); an admin can name
//            the units instead. Memory and CPU are the sums over the unit's own processes (its cgroup), from the same
//            process table pm2 apps are measured with. Asked for every 5 seconds; read without root.
//   rules:   { name, match }: processes whose command line matches the regular expression, with their children.
//
// The choices live in <data-dir>/watch.json, changed from the page by an admin.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Proc } from './proc.js';

export interface WatchRule {
  name: string;
  match: string; // a regular expression on the command line
}
export interface WatchConfig {
  units: string[] | null; // null: the automatic list
  hide: string[]; // units left out of the automatic list
  rules: WatchRule[];
}

export interface SysSvc {
  key: string; // systemd/<unit> or proc/<rule name>
  source: 'systemd' | 'proc';
  name: string;
  status: string; // online | stopped | errored | launching
  pid: number;
  startedAt: number;
  restarts: number;
  cpu: number;
  ramKb: number;
  procs: number;
  mode: string; // systemd | process
  cwd: string;
  script: string;
}

// OS plumbing: never shown automatically (they can still be named)
const PLUMBING = [
  /^systemd-/, /^dbus/, /^getty@/, /^serial-getty@/, /^user@/, /^polkit/, /^ModemManager/, /^NetworkManager/, /^networkd-dispatcher/,
  /^wpa_supplicant/, /^udisks2/, /^packagekit/, /^snapd/, /^snap\./, /^multipathd/, /^unattended-upgrades/, /^google-/, /^chrony/,
  /^cron/, /^rsyslog/, /^pmcd/, /^pmie/, /^pmlogger/, /^ssh/, /^irqbalance/, /^accounts-daemon/, /^cups/, /^avahi/, /^atd/, /^lvm2/,
  /^rtkit/, /^upower/, /^thermald/, /^fwupd/, /^iscsid/, /^open-vm-tools/, /^vmtoolsd/, /^qemu-guest-agent/, /^walinuxagent/,
  /^cloud-/, /^amazon-ssm/, /^acpid/, /^smartd/, /^lxd/, /^apport/, /^blk-availability/, /^setvtrgb/, /^kerneloops/, /^whoopsie/,
  /^pm2-/, // pm2's own unit: its apps show as pm2 apps already
  /^gdm/, /^colord/, /^switcheroo/, /^power-profiles/, /^bluetooth/, /^containerd/, /^auditd/, /^firewalld/, /^tuned/, /^crond/,
];
export const isPlumbing = (unit: string) => PLUMBING.some((r) => r.test(unit.replace(/\.service$/, '')));

const UNIT_RE = /^[A-Za-z0-9._@-]+$/;
const PROPS = ['Id', 'MainPID', 'ActiveState', 'SubState', 'NRestarts', 'ActiveEnterTimestampMonotonic', 'ControlGroup', 'WorkingDirectory', 'ExecStart', 'Result'];

interface UnitInfo {
  id: string;
  mainPid: number;
  active: string;
  sub: string;
  nRestarts: number;
  enteredMono: number; // µs since boot
  cgroup: string;
  cwd: string;
  exec: string;
  result: string;
}

const run = (cmd: string, args: string[], timeout = 10_000) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (err, out) => (err ? reject(err) : resolve(out))),
  );

export class System {
  readonly systemd: boolean;
  config: WatchConfig;
  private file: string;
  private units = new Map<string, UnitInfo>();
  private running: string[] = []; // every running service unit, from the last look
  private lastLook = 0;
  private looking = false;
  private seenStart = new Map<string, number>(); // key -> start time: a change while watched is a restart
  private extra = new Map<string, number>(); // restarts seen here that systemd does not count (manual restarts)
  private cmdlines = new Map<number, string>();
  private inContainer = new Set<number>(); // processes in a container (Docker shows those)
  private psStart = new Map<number, number>(); // not Linux: start times from ps
  private cmdAt = 0;
  private bootMs = Date.now() - os.uptime() * 1000;
  onRestart?: (key: string, ts: number) => void;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'watch.json');
    this.systemd = process.platform === 'linux' && fs.existsSync('/run/systemd/system');
    this.config = this.load();
  }

  private load(): WatchConfig {
    try {
      const c = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return { units: Array.isArray(c.units) ? c.units.filter((u: unknown) => typeof u === 'string' && UNIT_RE.test(u)) : null, hide: Array.isArray(c.hide) ? c.hide : [], rules: Array.isArray(c.rules) ? c.rules : [] };
    } catch {
      return { units: null, hide: [], rules: [] };
    }
  }

  setConfig(c: WatchConfig) {
    const units = c.units === null ? null : [...new Set(c.units.map((u) => String(u).trim()).filter(Boolean))];
    for (const u of units ?? []) if (!UNIT_RE.test(u)) throw new Error(`not a unit name: ${u}`);
    const rules: WatchRule[] = [];
    for (const r of c.rules ?? []) {
      const name = String(r.name ?? '').trim();
      const match = String(r.match ?? '').trim();
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw new Error(`a rule name is 1-40 letters, digits, dots, dashes or underscores: "${name}"`);
      if (!match) throw new Error(`rule ${name}: what to match is empty`);
      try {
        new RegExp(match);
      } catch {
        throw new Error(`rule ${name}: "${match}" is not a regular expression`);
      }
      if (rules.some((x) => x.name === name)) throw new Error(`two rules are named ${name}`);
      rules.push({ name, match });
    }
    this.config = { units, hide: [...new Set((c.hide ?? []).map(String))], rules };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.config, null, 2) + '\n', { mode: 0o600 });
    this.lastLook = 0; // look again now
  }

  /** The units shown: named ones, or every running one that is not OS plumbing. */
  watched(): string[] {
    const named = this.config.units;
    if (named) return named.map((u) => (u.includes('.') ? u : `${u}.service`));
    return this.running.filter((u) => !isPlumbing(u) && !this.config.hide.includes(u) && !this.config.hide.includes(u.replace(/\.service$/, '')));
  }

  /** Every running unit, for the page that picks them. */
  candidates() {
    return this.running.map((u) => ({ unit: u, plumbing: isPlumbing(u) }));
  }

  private async look() {
    if (this.looking) return;
    this.looking = true;
    try {
      const list = await run('systemctl', ['list-units', '--type=service', '--state=running', '--no-legend', '--plain', '--no-pager']);
      this.running = list.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((u) => u && u.endsWith('.service'));
      const want = this.watched();
      const next = new Map<string, UnitInfo>();
      if (want.length) {
        const out = await run('systemctl', ['show', '--no-pager', ...PROPS.map((p) => `-p${p}`), '--', ...want]);
        for (const block of out.split(/\n\s*\n/)) {
          const kv: Record<string, string> = {};
          for (const line of block.split('\n')) {
            const i = line.indexOf('=');
            if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1);
          }
          if (!kv.Id) continue;
          const exec = /argv\[\]=([^;]*)/.exec(kv.ExecStart ?? '')?.[1]?.trim() ?? '';
          next.set(kv.Id, {
            id: kv.Id,
            mainPid: Number(kv.MainPID) || 0,
            active: kv.ActiveState ?? '',
            sub: kv.SubState ?? '',
            nRestarts: Number(kv.NRestarts) || 0,
            enteredMono: Number(kv.ActiveEnterTimestampMonotonic) || 0,
            cgroup: kv.ControlGroup ?? '',
            cwd: kv.WorkingDirectory ?? '',
            exec,
            result: kv.Result ?? '',
          });
        }
      }
      this.units = next;
      this.lastLook = Date.now();
    } catch (e) {
      console.error('[systemd]', (e as Error).message);
      this.lastLook = Date.now();
    } finally {
      this.looking = false;
    }
  }

  private cgroupPids(cg: string): number[] {
    if (!cg) return [];
    try {
      return fs.readFileSync(path.join('/sys/fs/cgroup', cg, 'cgroup.procs'), 'utf8').split('\n').map(Number).filter(Boolean);
    } catch {
      return [];
    }
  }

  private async cmdlinesOf(procs: Map<number, Proc>) {
    if (Date.now() - this.cmdAt < 5_000) return this.cmdlines;
    this.cmdAt = Date.now();
    const out = new Map<number, string>();
    if (fs.existsSync('/proc/self/cmdline')) {
      const boxed = new Set<number>();
      for (const pid of procs.keys()) {
        try {
          out.set(pid, fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0+$/, '').replace(/\0/g, ' '));
          if (/docker[-/]|containerd|libpod|kubepods/.test(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'))) boxed.add(pid);
        } catch {}
      }
      this.inContainer = boxed;
    } else {
      try {
        const ps = await run('ps', ['-axo', 'pid=,etime=,command=']);
        const now = Date.now();
        for (const line of ps.split('\n')) {
          const m = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
          if (!m) continue;
          const [, pid, d, h, mi, se, cmd] = m;
          out.set(Number(pid), cmd);
          this.psStart.set(Number(pid), now - ((Number(d ?? 0) * 24 + Number(h ?? 0)) * 3600 + Number(mi) * 60 + Number(se)) * 1000);
        }
      } catch {}
    }
    this.cmdlines = out;
    return out;
  }

  /** When a process started (ms epoch), from /proc; 0 when not known. */
  private startOf(pid: number): number {
    const ps = this.psStart.get(pid);
    if (ps) return Math.round(ps / 1000) * 1000; // ps counts whole seconds
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      return Math.round(this.bootMs + (ticks / 100) * 1000);
    } catch {
      return 0;
    }
  }

  private expected = new Set<string>();
  /** A restart from the page is recorded as an action already: not again as one from outside. */
  expect(key: string) {
    this.expected.add(key);
  }

  private restarted(key: string, start: number) {
    const before = this.seenStart.get(key);
    this.seenStart.set(key, start);
    if (before && start && Math.abs(start - before) > 2000) {
      if (this.expected.delete(key)) return;
      this.extra.set(key, (this.extra.get(key) ?? 0) + 1);
      this.onRestart?.(key, start);
    }
  }

  /** The services now, measured from the process table the collector just read. */
  async read(procs: Map<number, Proc>, taken: Set<number>): Promise<Map<string, SysSvc>> {
    const out = new Map<string, SysSvc>();
    if (this.systemd && Date.now() - this.lastLook > 5_000) void this.look();
    const children = new Map<number, number[]>();
    for (const p of procs.values()) {
      const list = children.get(p.ppid);
      if (list) list.push(p.pid);
      else children.set(p.ppid, [p.pid]);
    }
    const tree = (roots: number[]) => {
      const seen = new Set<number>();
      const stack = [...roots];
      while (stack.length) {
        const pid = stack.pop()!;
        if (seen.has(pid) || !procs.has(pid)) continue;
        seen.add(pid);
        stack.push(...(children.get(pid) ?? []));
      }
      return [...seen];
    };
    const sum = (pids: number[]) => {
      let ram = 0;
      let cpu = 0;
      for (const pid of pids) {
        const p = procs.get(pid);
        if (p) {
          ram += p.rssKb;
          cpu += p.cpu;
        }
      }
      return { ram: Math.round(ram), cpu: Math.round(cpu * 10) / 10 };
    };

    if (this.systemd)
      for (const u of this.units.values()) {
        const key = `systemd/${u.id.replace(/\.service$/, '')}`;
        const pids = this.cgroupPids(u.cgroup);
        const { ram, cpu } = sum(pids);
        const online = u.active === 'active';
        const startedAt = online && u.enteredMono ? Math.round(this.bootMs + u.enteredMono / 1000) : 0;
        if (online) this.restarted(key, startedAt);
        out.set(key, {
          key,
          source: 'systemd',
          name: u.id.replace(/\.service$/, ''),
          status: online ? 'online' : u.active === 'activating' || u.active === 'reloading' ? 'launching' : u.active === 'failed' || u.result !== 'success' ? 'errored' : 'stopped',
          pid: u.mainPid,
          startedAt,
          restarts: u.nRestarts + (this.extra.get(key) ?? 0),
          cpu,
          ramKb: ram,
          procs: pids.length,
          mode: 'systemd',
          cwd: u.cwd,
          script: u.exec,
        });
      }

    if (this.config.rules.length) {
      const lines = await this.cmdlinesOf(procs);
      for (const rule of this.config.rules) {
        let re: RegExp;
        try {
          re = new RegExp(rule.match);
        } catch {
          continue;
        }
        // the top processes that match (their parent does not), not ones pm2 or Docker already count
        const hits = [...lines].filter(([pid, cmd]) => procs.has(pid) && !taken.has(pid) && !this.inContainer.has(pid) && pid !== process.pid && re.test(cmd)).map(([pid]) => pid);
        const hitSet = new Set(hits);
        const tops = hits.filter((pid) => !hitSet.has(procs.get(pid)?.ppid ?? -1));
        const pids = tree(tops);
        const { ram, cpu } = sum(pids);
        const key = `proc/${rule.name}`;
        const main = tops.sort((a, b) => a - b)[0] ?? 0;
        const startedAt = main ? this.startOf(main) : 0;
        if (main) this.restarted(key, startedAt);
        out.set(key, {
          key,
          source: 'proc',
          name: rule.name,
          status: main ? 'online' : 'stopped',
          pid: main,
          startedAt,
          restarts: this.extra.get(key) ?? 0,
          cpu,
          ramKb: ram,
          procs: pids.length,
          mode: 'process',
          cwd: '',
          script: main ? (lines.get(main) ?? '').slice(0, 300) : `matches /${rule.match}/`,
        });
      }
    }
    return out;
  }

  /** The biggest processes no service counts yet, to pick a rule from. */
  async unmapped(procs: Map<number, Proc>, taken: Set<number>) {
    this.cmdAt = 0;
    const lines = await this.cmdlinesOf(procs);
    const counted = new Set(taken);
    for (const u of this.units.values()) for (const pid of this.cgroupPids(u.cgroup)) counted.add(pid);
    const rows: { pid: number; ramKb: number; cpu: number; cmd: string; unit: string | null }[] = [];
    for (const p of procs.values()) {
      if (counted.has(p.pid) || this.inContainer.has(p.pid) || p.pid === process.pid || p.rssKb < 5 * 1024) continue;
      const cmd = lines.get(p.pid);
      if (!cmd) continue; // kernel threads
      let unit: string | null = null;
      try {
        const cg = fs.readFileSync(`/proc/${p.pid}/cgroup`, 'utf8');
        unit = /\/([^/]+\.service)\s*$/m.exec(cg)?.[1] ?? null;
      } catch {}
      rows.push({ pid: p.pid, ramKb: Math.round(p.rssKb), cpu: Math.round(p.cpu * 10) / 10, cmd: cmd.slice(0, 300), unit });
    }
    return rows.sort((a, b) => b.ramKb - a.ramKb).slice(0, 40);
  }

  /** systemd unit name for a key, if it is one this agent shows. */
  unitOf(key: string): string | null {
    if (!key.startsWith('systemd/')) return null;
    const name = key.slice('systemd/'.length);
    return this.units.has(`${name}.service`) ? name : null;
  }
}
