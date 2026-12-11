// Talks to the pm2 daemon already running on this server, through the server's own pm2 package
// (so the agent always matches the pm2 version that runs the services). Never starts a daemon itself.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Pm2App {
  name: string;
  pm_id: number;
  pid: number;
  monit?: { memory: number; cpu: number };
  pm2_env: Record<string, any>;
}

export const pm2Home = () => process.env.PM2_HOME || path.join(os.homedir(), '.pm2');

const isPm2Dir = (d: string) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).name === 'pm2';
  } catch {
    return false;
  }
};

/** The folder of the pm2 package: --pm2, a local install, the `pm2` on PATH, or the global npm root. */
export function findPm2(explicit?: string): string {
  const tried: string[] = [];
  const check = (d: string | undefined) => {
    if (!d) return undefined;
    tried.push(d);
    return isPm2Dir(d) ? d : undefined;
  };
  if (explicit) {
    const found = check(path.resolve(explicit));
    if (found) return found;
    throw new Error(`--pm2 ${explicit} is not the pm2 package folder (no package.json named "pm2")`);
  }
  for (const from of [process.cwd(), undefined]) {
    try {
      const found = check(path.dirname(require.resolve('pm2/package.json', from ? { paths: [from] } : undefined)));
      if (found) return found;
    } catch {}
  }
  try {
    const bin = execFileSync('sh', ['-c', 'command -v pm2'], { encoding: 'utf8' }).trim();
    let d = path.dirname(fs.realpathSync(bin));
    for (let i = 0; i < 4; i++, d = path.dirname(d)) {
      const found = check(d);
      if (found) return found;
    }
  } catch {}
  try {
    const found = check(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'pm2'));
    if (found) return found;
  } catch {}
  throw new Error('pm2 not found on this server. Install pm2, or pass --pm2 <folder of the pm2 package>.');
}

export class Pm2 {
  readonly version: string;
  private api: any;
  connected = false;

  constructor(readonly dir: string) {
    this.api = require(dir);
    this.version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  }

  /** True when a pm2 daemon runs for this PM2_HOME. Checked before connecting, because connecting would start one. */
  daemonAlive(): boolean {
    try {
      const pid = Number(fs.readFileSync(path.join(pm2Home(), 'pm2.pid'), 'utf8').trim());
      if (!pid) return false;
      process.kill(pid, 0);
      return true;
    } catch (e: any) {
      return e?.code === 'EPERM'; // runs as another user: alive, but we will not be able to talk to it
    }
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) =>
      this.api.connect((err: Error | null) => {
        if (err) return reject(err);
        this.connected = true;
        resolve();
      }),
    );
  }

  list(): Promise<Pm2App[]> {
    return new Promise((resolve, reject) => this.api.list((err: Error | null, list: Pm2App[]) => (err ? reject(err) : resolve(list))));
  }

  /** restart, reload (cluster apps without downtime) or stop one app by its pm2 id. */
  act(kind: 'restart' | 'reload' | 'stop', id: number): Promise<void> {
    return new Promise((resolve, reject) => this.api[kind](id, (err: Error | null) => (err ? reject(err) : resolve())));
  }

  private call(fn: string, ...args: unknown[]): Promise<any> {
    return new Promise((resolve, reject) => this.api[fn](...args, (err: Error | null, out: unknown) => (err ? reject(err) : resolve(out))));
  }

  /** Start a new app from a config object (as an ecosystem file has them). */
  start(cfg: Record<string, unknown>): Promise<void> {
    return this.call('start', cfg);
  }

  delete(id: number): Promise<void> {
    return this.call('delete', id);
  }

  /** pm2 save: what pm2 resurrects after a reboot */
  dump(): Promise<void> {
    return this.call('dump');
  }

  launchBus(): Promise<any> {
    return new Promise((resolve, reject) => this.api.launchBus((err: Error | null, bus: any) => (err ? reject(err) : resolve(bus))));
  }

  disconnect() {
    try {
      this.api.disconnect();
    } catch {}
    this.connected = false;
  }
}
