// API request counts from nginx's access logs: how many requests each domain and each route gets, errors and
// response times, and when each was last called. The agent only counts and sends the counts to the hub (feed.ts),
// which keeps the totals per minute / hour / day; nothing is kept here but where each log was read up to
// (<data-dir>/logpos.json), so a restart neither skips nor counts lines twice.
//
// Only counts leave the server, never lines: no query strings (they can hold tokens), no addresses, no user agents.
// A route is the method and the path with ids folded: GET /api/v1/orders/:id. 404s count as "(not found)" so
// scanners do not fill the list.
//
// The domain comes from the "hostlens" log format (hostlens-root nginx-logformat on: a JSON line with $host per
// request). Without it, a log file written by one site counts for that site; the shared access.log counts under
// "" (not known). Old rotated files can be imported once (the hub remembers that it was done).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { lineTime } from './nginx.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const OFF = -new Date().getTimezoneOffset() * MIN; // hours and days start on the server's clock
const start = (ts: number, size: number) => Math.floor((ts + OFF) / size) * size - OFF;
const MAX_ROUTES = 3000; // per domain; more go into "(other)"
const POLL_MS = 5_000;
const CHUNK = 8 << 20;

export interface Source {
  file: string;
  kind: 'json' | 'combined';
  host: string; // the domain for every line of a combined file ('' = not known); json lines carry their own
}

interface Hit {
  ts: number;
  host: string;
  route: string;
  status: number;
  bytes: number;
  rtMs: number; // -1 = not in the line
}

const STATIC = /\.(js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|otf|txt|xml|pdf|mp4|webm|mp3|wasm|zip|apk)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/v1/orders/01a18d05-... -> GET /api/v1/orders/:id */
export function routeOf(method: string, uri: string, status: number): string {
  if (status === 404) return '(not found)';
  let p = (uri || '/').split('?')[0].split('#')[0];
  try {
    p = decodeURI(p);
  } catch {}
  if (!p.startsWith('/')) return `${method} (other)`; // CONNECT host:443, absolute URLs from proxies
  if (p.length > 200) p = p.slice(0, 200);
  const segs = p.split('/').map((s) => {
    if (!s) return s;
    if (/^\d+$/.test(s)) return ':n';
    if (UUID.test(s) || /^[0-9a-f]{16,}$/i.test(s)) return ':id';
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return ':date';
    if (/^[^@/]+@[^@/]+\.[a-z]+$/i.test(s)) return ':email';
    if (s.length >= 10 && /\d/.test(s) && /[A-Za-z]/.test(s) && /^[A-Za-z0-9_=+-]+$/.test(s)) return ':id'; // tokens, ULIDs, GSTINs
    if (/^\d[\d.,:-]*$/.test(s)) return ':n';
    return s;
  });
  let r = segs.join('/');
  const ext = STATIC.exec(r);
  if (ext) r = `${r.slice(0, r.lastIndexOf('/'))}/*${ext[0].toLowerCase()}`;
  return `${method.toUpperCase().slice(0, 10)} ${r}`;
}

const COMBINED = /^\S+ \S+ \S+ \[[^\]]+\] "(\S+)(?: ([^"]*?))?(?: HTTP\/[\d.]+)?" (\d{3}) (\d+|-)/;

export function parseLine(line: string, src: Source): Hit | null {
  if (src.kind === 'json' || line.startsWith('{')) {
    try {
      const j = JSON.parse(line);
      const status = Number(j.s ?? j.status);
      const ts = Date.parse(j.t ?? j.time ?? j.time_iso8601 ?? '');
      if (!status || !ts) return null;
      const method = String(j.m ?? j.method ?? j.request_method ?? 'GET');
      const uri = String(j.uri ?? j.request_uri ?? (typeof j.request === 'string' ? j.request.split(' ')[1] : '/') ?? '/');
      const rt = Number(j.rt ?? j.request_time);
      return { ts, host: String(j.host ?? src.host ?? '').toLowerCase().replace(/:\d+$/, ''), route: routeOf(method, uri, status), status, bytes: Number(j.b ?? j.body_bytes_sent) || 0, rtMs: Number.isFinite(rt) ? Math.round(rt * 1000) : -1 };
    } catch {
      return null;
    }
  }
  const m = COMBINED.exec(line);
  if (!m) return null;
  const ts = lineTime(line);
  if (!ts) return null;
  const status = Number(m[3]);
  return { ts, host: src.host, route: routeOf(m[1], m[2] ?? '/', status), status, bytes: m[4] === '-' ? 0 : Number(m[4]), rtMs: -1 };
}

type Agg = { n: number; s2: number; s3: number; s4: number; s5: number; bytes: number; rt: number; rtMax: number; rtN: number };
type Pos = { ino: number; pos: number; since: number };

export class Requests {
  private sources: Source[] = [];
  private timer?: NodeJS.Timeout;
  private known = new Map<string, Set<string>>(); // host -> routes seen since start (for the per-domain cap)
  private busy = false;
  private pos: Record<string, Pos> = {};
  private posFile: string;
  backfilling: { file: string; lines: number } | null = null;
  /** When the old rotated files were imported: the hub keeps it and says so when the link comes up. */
  imported: number | null = null;

  constructor(
    dataDir: string,
    private emit: (rows: unknown[], seen: unknown[]) => void,
    private onImported: (at: number) => void,
  ) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.posFile = path.join(dataDir, 'logpos.json');
    try {
      this.pos = JSON.parse(fs.readFileSync(this.posFile, 'utf8'));
    } catch {}
  }

  private routes(host: string) {
    let s = this.known.get(host);
    if (!s) this.known.set(host, (s = new Set()));
    return s;
  }

  setSources(list: Source[]) {
    this.sources = list;
  }

  get sourceList() {
    return this.sources;
  }

  start() {
    const tick = () => {
      if (this.busy) return;
      this.busy = true;
      try {
        let moved = false;
        for (const s of this.sources) moved = this.follow(s) || moved;
        if (moved) this.savePos();
      } catch (e) {
        console.error('[requests]', (e as Error).message);
      } finally {
        this.busy = false;
      }
    };
    tick();
    this.timer = setInterval(tick, POLL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  private savePos() {
    try {
      const tmp = `${this.posFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.pos), { mode: 0o600 });
      fs.renameSync(tmp, this.posFile);
    } catch (e) {
      console.error('[requests] cannot save log positions:', (e as Error).message);
    }
  }

  /** Read what a log got since last time; a rotated file is finished in its .1 first. True when it moved. */
  private follow(src: Source): boolean {
    let st: fs.Stats;
    try {
      st = fs.statSync(src.file);
    } catch {
      return false;
    }
    const row = this.pos[src.file];
    if (!row) {
      // first time: from the end (older lines: import them once)
      this.pos[src.file] = { ino: st.ino, pos: st.size, since: Date.now() };
      return true;
    }
    let pos = row.pos;
    if (row.ino !== st.ino || st.size < pos) {
      try {
        const old = fs.statSync(`${src.file}.1`);
        if (old.ino === row.ino && old.size > pos) this.readRange(`${src.file}.1`, pos, old.size, src);
      } catch {}
      pos = 0;
    }
    const end = Math.min(st.size, pos + CHUNK);
    if (end > pos) pos = this.readRange(src.file, pos, end, src);
    if (pos === row.pos && st.ino === row.ino) return false;
    this.pos[src.file] = { ino: st.ino, pos, since: row.since };
    return true;
  }

  /** Count the whole lines in [from, to); returns where the last whole line ended. */
  private readRange(file: string, from: number, to: number, src: Source): number {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(to - from);
      const n = fs.readSync(fd, buf, 0, buf.length, from);
      const text = buf.subarray(0, n).toString('utf8');
      const cut = text.lastIndexOf('\n');
      if (cut < 0) return from;
      this.count(text.slice(0, cut).split('\n'), src);
      return from + Buffer.byteLength(text.slice(0, cut + 1));
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Count lines and send the additions. before: only lines older than this (an import never counts what following counted). */
  private count(lines: string[], src: Source, before = Infinity) {
    const aggs = new Map<string, Agg & { ts: number; host: string; route: string; tier: 'm' | 'h' | 'd' }>();
    const seen = new Map<string, { host: string; route: string; first: number; last: number; ok: number; n: number }>();
    for (const line of lines) {
      const h = parseLine(line, src);
      if (!h || h.ts >= before) continue;
      const routes = this.routes(h.host);
      if (!routes.has(h.route)) {
        if (routes.size >= MAX_ROUTES) h.route = '(other)';
        routes.add(h.route);
      }
      for (const tier of ['m', 'h', 'd'] as const) {
        const ts = start(h.ts, tier === 'm' ? MIN : tier === 'h' ? HOUR : DAY);
        const k = `${tier}|${ts}|${h.host}|${h.route}`;
        let a = aggs.get(k);
        if (!a) aggs.set(k, (a = { tier, ts, host: h.host, route: h.route, n: 0, s2: 0, s3: 0, s4: 0, s5: 0, bytes: 0, rt: 0, rtMax: 0, rtN: 0 }));
        a.n++;
        const c = Math.floor(h.status / 100);
        if (c === 2) a.s2++;
        else if (c === 3) a.s3++;
        else if (c === 4) a.s4++;
        else if (c === 5) a.s5++;
        a.bytes += h.bytes;
        if (h.rtMs >= 0) {
          a.rt += h.rtMs;
          a.rtN++;
          a.rtMax = Math.max(a.rtMax, h.rtMs);
        }
      }
      const sk = `${h.host}|${h.route}`;
      let s = seen.get(sk);
      if (!s) seen.set(sk, (s = { host: h.host, route: h.route, first: h.ts, last: h.ts, ok: 0, n: 0 }));
      s.first = Math.min(s.first, h.ts);
      s.last = Math.max(s.last, h.ts);
      if (h.status < 400) s.ok = Math.max(s.ok, h.ts);
      s.n++;
    }
    if (!aggs.size) return;
    // [tier, ts, host, route, n, s2, s3, s4, s5, bytes, rt_ms, rt_max, rt_n]  /  [host, route, first, last, ok_last, n]
    this.emit(
      [...aggs.values()].map((a) => [a.tier, a.ts, a.host, a.route, a.n, a.s2, a.s3, a.s4, a.s5, a.bytes, a.rt, a.rtMax, a.rtN]),
      [...seen.values()].map((x) => [x.host, x.route, x.first, x.last, x.ok || null, x.n]),
    );
  }

  /** When counting began (the first log followed). */
  since(): number | null {
    const s = Object.values(this.pos).map((p) => p.since);
    return s.length ? Math.min(...s) : null;
  }

  /** Count the rotated files once (.1, .2.gz ...) and the current ones up to where following began. */
  async backfill(): Promise<{ files: number; lines: number }> {
    if (this.backfilling) throw new Error('already importing');
    if (this.imported) throw new Error(`already imported on ${new Date(this.imported).toISOString().slice(0, 10)}`);
    let files = 0;
    let lines = 0;
    try {
      for (const src of this.sources) {
        const dir = path.dirname(src.file);
        const base = path.basename(src.file);
        const rotated = fs
          .readdirSync(dir)
          .filter((f) => f.startsWith(`${base}.`) && /^\.\d+(\.gz)?$/.test(f.slice(base.length)))
          .sort((a, b) => Number(b.slice(base.length + 1).split('.')[0]) - Number(a.slice(base.length + 1).split('.')[0]));
        const before = Math.floor((this.pos[src.file]?.since ?? Date.now()) / 1000) * 1000; // following counts everything from here on (nginx times are whole seconds)
        for (const f of [...rotated.map((x) => path.join(dir, x)), src.file]) {
          this.backfilling = { file: f, lines: 0 };
          lines += await this.importFile(f, src, before);
          files++;
        }
      }
      this.imported = Date.now();
      this.onImported(this.imported);
      return { files, lines };
    } finally {
      this.backfilling = null;
    }
  }

  private async importFile(file: string, src: Source, before: number): Promise<number> {
    let stream: NodeJS.ReadableStream = fs.createReadStream(file);
    if (file.endsWith('.gz')) stream = stream.pipe(zlib.createGunzip());
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let batch: string[] = [];
    let n = 0;
    for await (const line of rl) {
      batch.push(line);
      if (batch.length >= 20000) {
        this.count(batch, src, before);
        n += batch.length;
        if (this.backfilling) this.backfilling.lines = n;
        batch = [];
        await new Promise((r) => setImmediate(r)); // let the agent answer in between
      }
    }
    this.count(batch, src, before);
    return n + batch.length;
  }
}

/** Which logs to follow, from the nginx config: the hostlens JSON log when there is one (it has the domain), plus
 *  the logs of sites that write their own; without it every access log. */
export function requestSources(sites: { names: string[]; accessLog: string[] }[], logs: { path: string; kind: string; format: string; readable: boolean }[], formats: Record<string, string> = {}): Source[] {
  const access = logs.filter((l) => l.kind === 'access' && l.readable);
  const json = access.find((l) => l.format === 'hostlens');
  const writers = (file: string) => sites.filter((s) => s.accessLog.includes(file));
  const hostOf = (file: string) => {
    const w = writers(file);
    const names = [...new Set(w.flatMap((s) => s.names.filter((n) => n !== '_' && !n.startsWith('~') && !n.includes('*'))))];
    return w.length === 1 && names.length ? names[0] : '';
  };
  const out: Source[] = [];
  if (json) out.push({ file: json.path, kind: 'json', host: '' });
  for (const l of access) {
    if (l === json) continue;
    if (json && writers(l.path).some((s) => s.accessLog.includes(json.path))) continue; // its lines are in the JSON log too
    if (l.format !== 'combined' && l.format !== 'main') {
      // another format: only when its lines are JSON (escape=json), else they cannot be read
      if (!/json/i.test(l.format) && !/^\s*'?\{/.test(formats[l.format] ?? '')) continue;
    }
    out.push({ file: l.path, kind: 'combined', host: hostOf(l.path) });
  }
  return out;
}
