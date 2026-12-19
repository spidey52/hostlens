// nginx on this server, read only: nginx.conf and every file it includes, the sites in them (names, ports, where each
// location forwards to), and the log files they write. Nothing is changed and nginx is never reloaded.
// Read fresh each time a browser asks, so an edit on the server shows at once. Log files are followed while a
// browser watches one: polled once a second, and opened again from the start when logrotate replaces the file.
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LogLine } from './collector.js';

export interface Directive {
  name: string;
  args: string[];
  file: string;
  line: number;
  block?: Directive[];
}

export interface Target {
  host: string; // as written, or "unix" for a socket
  port: number; // 0 = not known (a variable, a socket)
  local: boolean; // on this server: then `svc` is the pm2 app or container listening on that port, if any
  svc?: string;
  up?: boolean; // local only, Linux: something listens on that port (false: requests there fail with 502)
}

export interface Location {
  path: string; // "/", "~ \.php$", "@fallback"
  kind: 'proxy' | 'static' | 'return' | 'other';
  to: string; // proxy_pass target, root / alias folder, return code + URL
  targets: Target[];
  line: number;
}

export interface Listen {
  port: number;
  ssl: boolean;
  def: boolean; // default_server
  addr?: string; // listen 10.0.0.5:443 / [::]:443 / localhost:443: only on that address ('::' all IPv6 addresses)
  udp?: boolean; // quic only (HTTP/3): not reachable over TCP
  proxy?: boolean; // proxy_protocol: a connection must start with a PROXY line
}

export interface Site {
  names: string[];
  listen: Listen[];
  file: string;
  line: number;
  locations: Location[];
  accessLog: string[]; // the files this server writes to (inherited from http when it sets none)
  cert: string | null; // ssl_certificate (inherited from http when it sets none)
}

export interface LogFile {
  path: string;
  kind: 'access' | 'error';
  format: string; // access logs: the log_format name ("combined" = nginx's default)
  size: number;
  mtime: number;
  readable: boolean;
}

export interface NginxSummary {
  conf: string;
  version: string | null;
  files: { path: string; size: number }[];
  sites: Site[];
  logs: LogFile[];
  formats: Record<string, string>; // log_format name -> the format
  errors: string[]; // files that could not be read, syntax it did not understand
}

const CANDIDATES = ['/etc/nginx/nginx.conf', '/usr/local/nginx/conf/nginx.conf', '/usr/local/etc/nginx/nginx.conf', '/opt/homebrew/etc/nginx/nginx.conf'];
const MAX_FILES = 500;
const MAX_FILE = 2 << 20; // a config file bigger than this is not read
const TAIL_BYTES = 256 * 1024;
const POLL_MS = 1000;
const MAX_CHUNK = 1 << 20; // a log that grew more than this in a second: only its newest 1 MB is sent
const PROXY = new Set(['proxy_pass', 'grpc_pass', 'fastcgi_pass', 'uwsgi_pass', 'scgi_pass']);

/** nginx.conf: --nginx, or the usual places. */
export function findNginxConf(explicit?: string): string | null {
  for (const p of explicit ? [explicit] : CANDIDATES) {
    try {
      if (fs.statSync(p).isFile()) return path.resolve(p);
    } catch {}
  }
  return null;
}

function nginxVersion(): string | null {
  for (const bin of ['nginx', '/usr/sbin/nginx', '/usr/local/sbin/nginx', '/usr/local/nginx/sbin/nginx']) {
    // `nginx -v` prints to stderr
    const r = spawnSync(bin, ['-v'], { encoding: 'utf8', timeout: 3000 });
    const m = /nginx\/(\S+)/.exec(`${r.stdout ?? ''}${r.stderr ?? ''}`);
    if (m) return m[1];
  }
  return null;
}

// ---- config ---------------------------------------------------------------------------------------------------

interface Tok {
  v: string;
  line: number;
  q: boolean; // quoted: never ; { }
}

function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  const n = text.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    const ch = text[i];
    if (ch === '\n') {
      line++;
      i++;
    } else if (/\s/.test(ch)) i++; // any whitespace (also a form feed or a non-breaking space): a word stops at all of them
    else if (ch === '#') while (i < n && text[i] !== '\n') i++;
    else if (ch === ';' || ch === '{' || ch === '}') {
      out.push({ v: ch, line, q: false });
      i++;
    } else if (ch === '"' || ch === "'") {
      const start = line;
      let s = '';
      i++;
      while (i < n && text[i] !== ch) {
        if (text[i] === '\\' && i + 1 < n) {
          s += text[i + 1];
          i += 2;
          continue;
        }
        if (text[i] === '\n') line++;
        s += text[i++];
      }
      i++;
      out.push({ v: s, line: start, q: true });
    } else {
      let s = '';
      while (i < n && !/[\s;{}]/.test(text[i])) {
        if (text[i] === '$' && text[i + 1] === '{') {
          const j = text.indexOf('}', i);
          if (j > 0) {
            s += text.slice(i, j + 1);
            i = j + 1;
            continue;
          }
        }
        s += text[i++];
      }
      if (!s) {
        i++; // never stay on one character: no word here
        continue;
      }
      out.push({ v: s, line, q: false });
    }
  }
  return out;
}

const globRe = (pattern: string) =>
  new RegExp(
    '^' +
      pattern
        .split('')
        .map((c) => (c === '*' ? '[^/]*' : c === '?' ? '.' : c === '[' || c === ']' ? c : c.replace(/[.+^${}()|\\]/g, '\\$&')))
        .join('') +
      '$',
  );

/** nginx.conf with every include read in place, as nginx does. */
export function loadConfig(conf: string) {
  const prefix = path.dirname(conf);
  const files: { path: string; size: number }[] = [];
  const errors: string[] = [];

  // the files being read now, outermost first: one that includes itself (or a file above it) is not read again
  const chain = new Set<string>();
  const realOf = (f: string) => {
    try {
      return fs.realpathSync(f); // sites-enabled holds links to sites-available
    } catch {
      return f;
    }
  };

  const include = (pattern: string | undefined, from: Directive, depth: number): Directive[] => {
    if (!pattern) return [];
    const abs = path.isAbsolute(pattern) ? pattern : path.join(prefix, pattern);
    let list = [abs];
    if (/[*?[]/.test(abs)) {
      const dir = path.dirname(abs);
      if (/[*?[]/.test(dir)) {
        errors.push(`${from.file}:${from.line}: include ${pattern}: a wildcard in a folder name is not followed`);
        return [];
      }
      const base = path.basename(abs);
      const re = globRe(base);
      try {
        list = fs
          .readdirSync(dir)
          // as nginx (glob): a wildcard does not match a leading dot, so editor files (.site.swp) are not read
          .filter((f) => re.test(f) && (!f.startsWith('.') || base.startsWith('.')))
          .sort()
          .map((f) => path.join(dir, f))
          .filter((f) => {
            try {
              return fs.statSync(f).isFile();
            } catch {
              return false; // a broken link in sites-enabled
            }
          });
      } catch (e) {
        errors.push(`${from.file}:${from.line}: include ${pattern}: ${(e as Error).message}`);
        return [];
      }
    }
    return list.flatMap((f) => {
      if (chain.has(realOf(f))) {
        errors.push(`${from.file}:${from.line}: include ${pattern}: ${f} includes itself, not read again`);
        return [];
      }
      return parseFile(f, depth + 1);
    });
  };

  const parseFile = (file: string, depth: number): Directive[] => {
    if (depth > 20) return [];
    const real = realOf(file);
    chain.add(real);
    try {
      return parseOne(file, depth);
    } finally {
      chain.delete(real);
    }
  };

  const parseOne = (file: string, depth: number): Directive[] => {
    if (files.length >= MAX_FILES) {
      errors.push(`more than ${MAX_FILES} files: the rest is not read`);
      return [];
    }
    let text: string;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE) throw new Error('bigger than 2 MB, not read');
      text = fs.readFileSync(file, 'utf8');
      files.push({ path: file, size: st.size });
    } catch (e) {
      errors.push(`${file}: ${(e as Error).message}`);
      return [];
    }
    const toks = tokens(text);
    let p = 0;
    const isEnd = (t: Tok) => !t.q && (t.v === ';' || t.v === '{' || t.v === '}');
    const block = (): Directive[] => {
      const list: Directive[] = [];
      while (p < toks.length) {
        if (!toks[p].q && toks[p].v === '}') {
          p++;
          return list;
        }
        const line = toks[p].line;
        const words: string[] = [];
        while (p < toks.length && !isEnd(toks[p])) words.push(toks[p++].v);
        const end = toks[p];
        if (!end || end.v === '}') {
          if (words.length) errors.push(`${file}:${line}: "${words[0]}" has no ;`);
          continue;
        }
        p++;
        if (!words.length) continue;
        const d: Directive = { name: words[0], args: words.slice(1), file, line };
        if (end.v === '{') d.block = block();
        if (d.name === 'include' && !d.block) list.push(...include(d.args[0], d, depth));
        else list.push(d);
      }
      return list;
    };
    return block();
  };

  return { tree: parseFile(conf, 0), files, errors, prefix };
}

// ---- sites ----------------------------------------------------------------------------------------------------

function localAddresses() {
  const set = new Set(['localhost', '0.0.0.0', '::', '::1', '*', os.hostname()]);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) set.add(a.address);
  return set;
}

const short = (s: string) => {
  const one = s.replace(/\s+/g, ' ');
  return one.length > 120 ? `${one.slice(0, 120)}…` : one;
};

const isLocal = (host: string, local: Set<string>) => host.startsWith('127.') || local.has(host.replace(/^\[|\]$/g, ''));

/** listen 443 ssl / 10.0.0.5:443 / [::]:443 / [::1] / localhost:8443 / *:80 / unix:/run/x.sock */
export function parseListen(args: string[]): Listen {
  const a = args[0] ?? '80';
  const ssl = args.includes('ssl');
  const quic = args.includes('quic');
  let host = '';
  let port = 80;
  if (a.startsWith('unix:')) port = 0;
  else if (/^\d+$/.test(a)) port = Number(a);
  else {
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(a) ?? /^([^:]+)(?::(\d+))?$/.exec(a);
    if (m) {
      host = m[1];
      if (m[2]) port = Number(m[2]);
    }
  }
  const addr = host && host !== '*' && host !== '0.0.0.0' ? host : '';
  return {
    port,
    ssl: ssl || quic,
    def: args.includes('default_server') || args.includes('default'),
    ...(addr ? { addr } : {}),
    ...(quic && !ssl ? { udp: true } : {}),
    ...(args.includes('proxy_protocol') ? { proxy: true } : {}),
  };
}

interface Ports {
  owners: Map<number, string>;
  listening: Set<number> | null;
}

function targetsOf(to: string, upstreams: Map<string, string[]>, local: Set<string>, ports: Ports): Target[] {
  const scheme = /^([a-z]+):\/\//i.exec(to)?.[1]?.toLowerCase();
  const rest = to.replace(/^[a-z]+:\/\//i, '');
  if (rest.startsWith('unix:')) return [{ host: 'unix', port: 0, local: true }];
  const hostport = rest.split('/')[0];
  if (hostport.includes('$')) return [{ host: hostport, port: 0, local: false }];
  const up = upstreams.get(hostport);
  if (up) return up.flatMap((s) => targetsOf(s, new Map(), local, ports));
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostport);
  if (!m) return [{ host: hostport, port: 0, local: false }];
  const port = m[2] ? Number(m[2]) : scheme === 'https' || scheme === 'grpcs' ? 443 : 80;
  const t: Target = { host: m[1], port, local: isLocal(m[1], local) };
  if (t.local) {
    if (ports.owners.has(port)) t.svc = ports.owners.get(port);
    if (ports.listening) t.up = ports.listening.has(port);
  }
  return [t];
}

function sitesOf(tree: Directive[], ports: Ports): Site[] {
  const local = localAddresses();
  const http = tree.filter((d) => d.name === 'http').flatMap((d) => d.block ?? []);
  const upstreams = new Map<string, string[]>();
  for (const d of http) if (d.name === 'upstream' && d.args[0]) upstreams.set(d.args[0], (d.block ?? []).filter((s) => s.name === 'server' && s.args[0]).map((s) => s.args[0]));
  const logsIn = (list: Directive[]) => list.filter((d) => d.name === 'access_log' && d.args[0] && d.args[0] !== 'off').map((d) => d.args[0]);
  const httpLogs = logsIn(http);
  const httpCert = http.find((x) => x.name === 'ssl_certificate')?.args[0] ?? null;

  const locations = (list: Directive[], out: Location[], serverLevel: boolean) => {
    // what the block itself does (proxy / return / root), then its nested locations
    for (const d of list) {
      if (d.name !== 'location' || !d.block) continue;
      const inner = d.block;
      const proxy = inner.find((x) => PROXY.has(x.name));
      const ret = inner.find((x) => x.name === 'return' || x.name === 'rewrite');
      const dir = inner.find((x) => x.name === 'alias') ?? inner.find((x) => x.name === 'root');
      const loc: Location = { path: d.args.join(' '), kind: 'other', to: '', targets: [], line: d.line };
      if (proxy) {
        loc.kind = 'proxy';
        loc.to = proxy.args[0] ?? '';
        loc.targets = targetsOf(loc.to, upstreams, local, ports);
      } else if (ret) {
        loc.kind = 'return';
        loc.to = short(ret.args.join(' '));
      } else if (dir) {
        loc.kind = 'static';
        loc.to = dir.args[0] ?? '';
      } else {
        const tf = inner.find((x) => x.name === 'try_files');
        if (tf) loc.to = `try_files ${tf.args.join(' ')}`;
      }
      out.push(loc);
      locations(inner, out, false);
    }
    if (serverLevel) {
      // a server that only redirects (http -> https), or serves a folder without any location
      const ret = list.find((x) => x.name === 'return');
      if (ret && !out.length) out.push({ path: '(server)', kind: 'return', to: short(ret.args.join(' ')), targets: [], line: ret.line });
      const root = list.find((x) => x.name === 'root');
      if (root && !out.length) out.push({ path: '(server)', kind: 'static', to: root.args[0] ?? '', targets: [], line: root.line });
    }
    return out;
  };

  return http
    .filter((d) => d.name === 'server' && d.block)
    .map((d) => {
      const b = d.block!;
      const names = b.filter((x) => x.name === 'server_name').flatMap((x) => x.args);
      const listen: Listen[] = [];
      for (const l of b.filter((x) => x.name === 'listen').map((x) => parseListen(x.args))) {
        const same = listen.find((x) => x.port === l.port && x.ssl === l.ssl && !x.udp === !l.udp);
        if (!same) listen.push(l);
        else {
          // listen 443 ssl and listen [::]:443 ssl: one port; probed where it is easiest to reach
          same.def ||= l.def;
          if (!l.addr) delete same.addr;
          if (!l.proxy) delete same.proxy;
        }
      }
      if (!listen.length) listen.push({ port: 80, ssl: false, def: false });
      const own = [...logsIn(b), ...b.filter((x) => x.name === 'location').flatMap((x) => logsIn(x.block ?? []))];
      const cert = b.find((x) => x.name === 'ssl_certificate')?.args[0] ?? httpCert;
      return { names: names.length ? names : ['_'], listen, file: d.file, line: d.line, locations: locations(b, [], true), accessLog: own.length ? [...new Set(own)] : httpLogs, cert };
    });
}

function logsOf(tree: Directive[], prefix: string): { logs: LogFile[]; formats: Record<string, string> } {
  const found = new Map<string, { kind: 'access' | 'error'; format: string }>();
  const formats: Record<string, string> = {};
  const walk = (list: Directive[]) => {
    for (const d of list) {
      if (d.name === 'log_format' && d.args[0]) formats[d.args[0]] = d.args.slice(1).filter((a) => !a.startsWith('escape=')).join('');
      if ((d.name === 'access_log' || d.name === 'error_log') && d.args[0]) {
        const p = d.args[0];
        if (p === 'off' || p === 'stderr' || /^(syslog|memory):/.test(p) || p.startsWith('/dev/')) continue;
        const abs = path.isAbsolute(p) ? p : path.join(prefix, p);
        if (!found.has(abs)) found.set(abs, d.name === 'error_log' ? { kind: 'error', format: '' } : { kind: 'access', format: d.args[1] && !d.args[1].includes('=') ? d.args[1] : 'combined' });
      }
      if (d.block) walk(d.block);
    }
  };
  walk(tree);
  if (!found.size) for (const k of ['access', 'error'] as const) found.set(`/var/log/nginx/${k}.log`, { kind: k, format: k === 'access' ? 'combined' : '' });
  // the other current logs in the same folders (not the rotated .1 / .gz ones)
  for (const dir of new Set([...found.keys()].map((f) => path.dirname(f)))) {
    try {
      for (const f of fs.readdirSync(dir)) {
        const abs = path.join(dir, f);
        if (f.endsWith('.log') && !found.has(abs)) found.set(abs, { kind: /error/.test(f) ? 'error' : 'access', format: /error/.test(f) ? '' : '?' });
      }
    } catch {}
  }
  const logs: LogFile[] = [];
  for (const [p, info] of found) {
    try {
      const st = fs.statSync(p);
      let readable = true;
      try {
        fs.accessSync(p, fs.constants.R_OK);
      } catch {
        readable = false;
      }
      logs.push({ path: p, ...info, size: st.size, mtime: st.mtimeMs, readable });
    } catch {} // configured but not there (yet)
  }
  logs.sort((a, b) => (a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === 'access' ? -1 : 1));
  return { logs, formats };
}

// ---- log lines ------------------------------------------------------------------------------------------------

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** The time written in an nginx log line: access ([10/Dec/2026:00:00:01 +0530]), error (2026/12/10 17:46:01), JSON. */
export function lineTime(line: string): number {
  let m = /\[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\]/.exec(line);
  if (m) {
    const utc = Date.UTC(Number(m[3]), MONTHS[m[2]] ?? 0, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
    const off = (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7] === '+' ? 1 : -1);
    return utc - off;
  }
  m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(line);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime(); // the server's own time zone
  m = /"time[a-z_0-9]*"\s*:\s*"([^"]+)"/i.exec(line);
  if (m) {
    const t = Date.parse(m[1]);
    if (t) return t;
  }
  return 0;
}

const ACCESS = /^\S+ \S+ \S+ \[[^\]]+\] "[^"]*" (\d{3}) /;
const JSON_STATUS = /"status"\s*:\s*"?(\d{3})/;

function isBad(line: string, kind: 'access' | 'error') {
  if (kind === 'error') return /\[(error|crit|alert|emerg)\]/.test(line);
  const s = Number((ACCESS.exec(line) ?? JSON_STATUS.exec(line))?.[1] ?? 0);
  return s >= 500;
}

// ---- the source -----------------------------------------------------------------------------------------------

interface Follow {
  n: number; // browsers watching
  pos: number;
  ino: number;
  rest: string; // a line not finished yet
}

export class Nginx extends EventEmitter {
  readonly version = nginxVersion();
  private allowedLogs = new Map<string, 'access' | 'error'>(); // what a browser may tail: the logs of the last read
  private allowedFiles = new Set<string>();
  private follows = new Map<string, Follow>();
  private timer?: NodeJS.Timeout;

  constructor(
    readonly conf: string,
    private prep: (line: string) => string,
  ) {
    super();
  }

  /** Everything, read now. `owners`: which service listens on each port of this server. */
  read(owners: Map<number, string> = new Map(), listening: Set<number> | null = null): NginxSummary {
    const { tree, files, errors, prefix } = loadConfig(this.conf);
    const { logs, formats } = logsOf(tree, prefix);
    this.allowedFiles = new Set(files.map((f) => f.path));
    this.allowedLogs = new Map(logs.map((l) => [l.path, l.kind]));
    return { conf: this.conf, version: this.version, files, sites: sitesOf(tree, { owners, listening }), logs, formats, errors: [...new Set(errors)] };
  }

  /** One config file, as text (secrets masked): only a file nginx.conf reads. */
  file(p: string): string {
    if (!this.allowedFiles.size) this.read();
    if (!this.allowedFiles.has(p)) throw new Error('not a file of the nginx config');
    return fs
      .readFileSync(p, 'utf8')
      .split('\n')
      .map((l) => this.prep(l))
      .join('\n');
  }

  private kindOf(p: string) {
    if (!this.allowedLogs.size) this.read();
    const k = this.allowedLogs.get(p);
    if (!k) throw new Error('not an nginx log file');
    return k;
  }

  private toLine(raw: string, kind: 'access' | 'error', old: boolean): LogLine {
    const ts = lineTime(raw);
    return { ts: ts || (old ? 0 : Date.now()), err: isBad(raw, kind), line: this.prep(raw), ...(old && !ts ? { old: true } : {}) };
  }

  /** The last `n` lines of a log file. */
  tail(p: string, n = 300): LogLine[] {
    const kind = this.kindOf(p);
    const fd = fs.openSync(p, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      if (len < size) lines.shift(); // cut in the middle
      return lines
        .filter((l) => l.trim())
        .slice(-n)
        .map((l) => this.toLine(l, kind, true));
    } finally {
      fs.closeSync(fd);
    }
  }

  /** A browser starts or stops watching a log file. */
  follow(p: string, on: boolean) {
    let f = this.follows.get(p);
    if (on) {
      this.kindOf(p);
      if (!f) {
        const st = fs.statSync(p);
        f = { n: 0, pos: st.size, ino: st.ino, rest: '' };
        this.follows.set(p, f);
      }
      f.n++;
      if (!this.timer) {
        this.timer = setInterval(() => this.poll(), POLL_MS);
        this.timer.unref();
      }
    } else if (f && --f.n <= 0) {
      this.follows.delete(p);
      if (!this.follows.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    }
  }

  private poll() {
    for (const [p, f] of this.follows) {
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        continue; // between logrotate's move and nginx making the new file
      }
      if (st.ino !== f.ino || st.size < f.pos) {
        f.ino = st.ino; // rotated (or emptied): the new file from its start
        f.pos = 0;
        f.rest = '';
      }
      if (st.size <= f.pos) continue;
      const from = Math.max(f.pos, st.size - MAX_CHUNK);
      if (from > f.pos) f.rest = '';
      const buf = Buffer.alloc(st.size - from);
      try {
        const fd = fs.openSync(p, 'r');
        try {
          fs.readSync(fd, buf, 0, buf.length, from);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        continue;
      }
      f.pos = st.size;
      const parts = (f.rest + buf.toString('utf8')).split('\n');
      f.rest = parts.pop() ?? '';
      if (f.rest.length > 64 * 1024) f.rest = '';
      const kind = this.allowedLogs.get(p) ?? 'access';
      const lines = parts.filter((l) => l.trim()).map((l) => this.toLine(l, kind, false));
      if (lines.length) this.emit('log', `nginx:${p}`, lines);
    }
  }

  stop() {
    clearInterval(this.timer);
    this.follows.clear();
  }
}
