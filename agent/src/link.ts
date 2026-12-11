// The link to a hub: this agent connects OUT to the hub (wss://hub/link) and keeps one connection open; the server
// needs no open port. Everything goes over it: the readings for the hub to store (outbox.ts), the live state for
// its pages, and the hub's users' requests (each page a channel).
//
//   <data-dir>/hub.json        {url, key, joined}: written by `hostlens hub join`, mode 600 (the key is a secret)
//   <data-dir>/hub-state.json  {url, up, since, error, hub, buffer}: how the link is doing, for `hostlens hub status`
//
// The file is read again every 30 s: join, leave or a new key need no restart.
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';

export interface HubConfig {
  url: string;
  key: string;
  joined: number;
}

export interface LinkTarget {
  up(out: (s: string) => void, hub: string | null, url: string, linked: unknown): void;
  down(url: string, error: string): void;
  off(): void;
  readonly state: { url: string; up: boolean; since: number; error: string | null; hub: string | null } | null;
  request(r: { ch: number; user: string; role: string; m: any }, hub: string | null): void;
  close(ch: number): void;
  ack(id: string): void;
  buffer(): { files: number; bytes: number; oldest: number | null };
}

export const hubFile = (dataDir: string) => path.join(dataDir, 'hub.json');
const stateFile = (dataDir: string) => path.join(dataDir, 'hub-state.json');

export function readHubConfig(dataDir: string): HubConfig | null {
  try {
    const c = JSON.parse(fs.readFileSync(hubFile(dataDir), 'utf8'));
    return typeof c.url === 'string' && typeof c.key === 'string' ? c : null;
  } catch {
    return null;
  }
}

export function writeHubConfig(dataDir: string, c: HubConfig | null) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!c) return fs.rmSync(hubFile(dataDir), { force: true });
  const tmp = `${hubFile(dataDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, hubFile(dataDir));
}

export function readHubState(dataDir: string) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8')) as {
      url: string;
      up: boolean;
      since: number;
      error: string | null;
      hub: string | null;
      pid: number;
      buffer?: { files: number; bytes: number; oldest: number | null };
    };
  } catch {
    return null;
  }
}

/** ws://host:9600, wss://hub.example.com, or host:port (ws:// then). */
export function cleanHubUrl(u: string) {
  const s = u.trim().replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://').replace(/\/+$/, '').replace(/\/link$/, '');
  const full = /^wss?:\/\//i.test(s) ? s : `ws://${s}`;
  const url = new URL(full);
  if (!url.port && url.protocol === 'ws:') url.port = '9600';
  return url.toString().replace(/\/+$/, '');
}

export class HubLink {
  private ws: WebSocket | null = null;
  private cfg: HubConfig | null = null;
  private retry = 0;
  private timer?: NodeJS.Timeout;
  private watch?: NodeJS.Timeout;
  private stopped = false;
  private hub: string | null = null;

  constructor(
    private dataDir: string,
    private target: LinkTarget,
    private version: string,
  ) {}

  start() {
    this.saveState(); // with this agent's pid, so `hostlens hub join` knows one is running
    this.reload();
    this.watch = setInterval(() => {
      this.reload();
      this.saveState(); // the buffer's size, for `hostlens hub status`
    }, 30_000);
    this.watch.unref();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watch);
    clearTimeout(this.timer);
    this.ws?.close(1000, 'agent stopping');
  }

  get config() {
    return this.cfg;
  }

  /** hub.json changed (join, leave, new key): connect to what it says now. */
  private reload() {
    const c = readHubConfig(this.dataDir);
    const same = c && this.cfg && c.url === this.cfg.url && c.key === this.cfg.key;
    if (same || (!c && !this.cfg)) return;
    const oldUrl = this.cfg?.url ?? null;
    this.cfg = c;
    clearTimeout(this.timer);
    this.retry = 0;
    const old = this.ws;
    this.ws = null;
    old?.close(1000, 'hub settings changed');
    // its close handler ignores a replaced socket: take the old link down here (pages, log following, outbox)
    if (old && oldUrl) this.target.down(oldUrl, 'hub settings changed');
    if (!c) {
      this.target.off();
      this.saveState();
      console.log('[hub] left the hub');
      return;
    }
    this.connect();
  }

  private connect() {
    const c = this.cfg;
    if (!c || this.stopped) return;
    const ws = new WebSocket(`${c.url}/link`, { handshakeTimeout: 10_000, maxPayload: 16 << 20 });
    this.ws = ws;
    let linked = false;
    let alive = true;
    const beat = setInterval(() => {
      // the hub pings every 30 s; nothing for 90 s: the link is dead (a NAT or proxy dropped it quietly)
      if (!alive) return ws.terminate();
      alive = false;
    }, 90_000);
    ws.on('ping', () => (alive = true));
    ws.on('open', () => ws.send(JSON.stringify({ t: 'link', key: c.key, version: this.version })));
    ws.on('message', (raw) => {
      alive = true;
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m.t === 'linked') {
        linked = true;
        this.retry = 0;
        this.hub = typeof m.hub === 'string' ? m.hub : null;
        const out = (s: string) => {
          if (ws.readyState !== ws.OPEN) return;
          if (ws.bufferedAmount > 32 << 20) return ws.terminate(); // the hub stopped reading: start again
          ws.send(s);
        };
        this.target.up(out, this.hub, c.url, m);
        this.saveState();
        console.log(`[hub] linked to ${this.hub ?? c.url} as ${m.server}`);
        return;
      }
      if (!linked) return;
      if (m.t === 'ack') return this.target.ack(String(m.id));
      if (m.t === 'req') return this.target.request(m, this.hub);
      if (m.t === 'close') return this.target.close(Number(m.ch));
    });
    ws.on('error', () => {}); // close follows
    ws.on('close', (code, reason) => {
      clearInterval(beat);
      if (this.ws !== ws) return; // replaced (settings changed)
      this.ws = null;
      const why = String(reason || '') || (code === 1006 ? 'cannot reach the hub' : `closed (${code})`);
      this.target.down(c.url, why);
      this.saveState();
      if (linked || this.retry === 0) console.log(`[hub] link down: ${why}`);
      if (this.stopped) return;
      // a refused key will not start working by itself: try again in 10 minutes (or when hub.json changes)
      const wait = code === 4005 ? 600_000 : Math.min(1000 * 2 ** this.retry++, 30_000);
      this.timer = setTimeout(() => this.connect(), wait);
    });
  }

  private saveState() {
    try {
      const s = this.target.state;
      fs.writeFileSync(stateFile(this.dataDir), JSON.stringify({ ...(s ?? { up: false }), pid: process.pid, buffer: this.target.buffer() }) + '\n', { mode: 0o600 });
    } catch {}
  }
}
