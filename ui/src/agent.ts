// One WebSocket to a hub, or to one server through it (<hub>/agent/<id>). Holds the state it sent (snapshot + patches)
// and tells React when it changed.
import { createStore } from '@tanstack/react-store';
export type SourceState = 'up' | 'down' | 'off';
export interface Sources {
  pm2: SourceState;
  docker: SourceState;
  systemd?: SourceState; // missing only for a server that never connected
  proc?: SourceState;
}

export interface Svc {
  key: string;
  source: 'pm2' | 'docker' | 'systemd' | 'proc'; // proc: a process mapped to a name by a rule
  name: string;
  id: number;
  status: string;
  pid: number;
  startedAt: number;
  restarts: number;
  cpu: number;
  ramKb: number;
  pm2RamKb: number;
  procs: number;
  mode: string;
  cwd: string;
  script: string;
  growKbH?: number; // RAM climbing steadily since it started, KB per hour (0: not growing)
  growH?: number; // ... over this many hours
}

export interface Host {
  hostname: string;
  cpus: number;
  memTotalKb: number;
  memUsedKb: number;
  load1: number;
  cpu: number; // whole server, % of all CPUs
  uptime: number;
  diskPct?: number; // the fullest disk, % used (none: no disk read yet)
  diskMount?: string;
}

export type Role = 'admin' | 'operator' | 'viewer';

/** A server as a hub sees it (hostlens hub). */
export interface FleetServer {
  id: string;
  name: string;
  lastSeen?: number | null;
  viewers?: number;
  state: 'connecting' | 'up' | 'down';
  since: number | null;
  error: string | null;
  agent: string | null;
  host: Host | null;
  services: number;
  down: number;
}
export interface HubAlert {
  id: string;
  level: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  go: Record<string, string | null>;
  server?: string;
  since: number;
  closed: number | null;
}
export interface HubInfo {
  hub: string;
  version: string;
  user: string;
  role: Role;
  servers: FleetServer[];
  alerts: HubAlert[]; // worked out by the hub all the time (open ones, and the ones closed in the last day)
  publicUrl: string | null; // the address agents join with
}
export interface JoinToken {
  token: string;
  command: string; // e.g. echo 'hlt_…' | hostlens hub join wss://hostlens.example.com
}
export interface AuditRow {
  ts: number;
  user: string;
  role: Role;
  server: string;
  t: string;
  [k: string]: unknown;
}
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
/** May the signed-in user do this? Before the hub has said who they are: a viewer. */
export const can = (agent: Agent | null | undefined, need: Role) => RANK[agent?.hub?.role ?? agent?.hello?.role ?? 'viewer'] >= RANK[need];
export interface UserRow {
  name: string;
  created: number;
  role: Role;
}

export interface WatchConfig {
  units: string[] | null; // null: automatic (every running unit that is not part of the OS)
  hide: string[];
  rules: { name: string; match: string }[];
}
export interface WatchReply {
  config: WatchConfig;
  systemd: boolean;
  candidates: { unit: string; plumbing: boolean }[];
  watched: string[];
  unmapped: { pid: number; ramKb: number; cpu: number; cmd: string; unit: string | null }[];
  controllable: string[] | null; // units the root helper may restart; null: no helper
}

export interface AppConfig {
  name: string;
  script: string;
  cwd: string;
  args: string;
  interpreter: string;
  instances: number;
  execMode: 'fork' | 'cluster';
  maxMemory: string;
  env: Record<string, string>;
}
export type AppInfo =
  | { kind: 'pm2'; config: AppConfig; inherited: string[]; recorded: boolean }
  | {
      kind: 'docker';
      name: string;
      image: string;
      env: Record<string, string>;
      compose: { project: string; service: string; workingDir: string; files: string[]; override: Record<string, string>; overrideFile: string } | null;
    };

export interface ReqSource {
  file: string;
  kind: 'json' | 'combined';
  host: string;
}
interface ReqInfo {
  since: number | null;
  backfilled: string | null;
  sources: ReqSource[];
  importing: { file: string; lines: number } | null;
  domains?: { names: string[]; file: string }[];
}
export interface ReqRow {
  host: string;
  route?: string;
  n: number;
  s4: number;
  s5: number;
  bytes: number;
  avgMs: number | null;
  maxMs: number | null;
  last?: number | null;
}
export interface RequestsReply extends ReqInfo {
  bucket: number;
  series: [number, number, number, number, number | null][]; // t, requests, 4xx, 5xx, avg ms
  hosts: ReqRow[];
  routes: (ReqRow & { route: string })[];
}
export interface UnusedReply extends ReqInfo {
  days: number;
  hosts: { host: string; last: number; okLast: number | null; n: number }[];
  routes: { host: string; route: string; last: number; okLast: number | null; n: number }[];
}
export interface Archived {
  stamp: string;
  ts: number;
  dir: string;
  name: string;
  size: number;
  link: string | null;
}

export interface Hello {
  agent: string;
  role: Role;
  user?: string | null; // signed in as
  pm2: string | null;
  docker?: string | null;
  intervalMs: number;
  history: { since: number | null; keepRawDays: number; keepDays: number; keepHourlyDays?: number; keepDailyDays?: number } | null;
  nginx?: { conf: string; version: string | null } | null; // when nginx is on the server
  storage?: { scan: string[] | null; keepRawDays: number; keepDays: number } | null; // null: the server never connected
  files?: { roots: string[] } | null; // the file browser, when the agent was started with --files
  actions?: boolean; // restart / stop / start from the page (--actions)
  requests?: boolean; // API request counts from the nginx logs
  root?: { version: number; units: string[] } | null; // the root helper (hostlens root setup)
  via?: 'hub';
  link?: { up: boolean; since: number; error: string | null; stateTs: number }; // through a hub: is the server's agent connected to it
}

export type DnsVerdict = 'here' | 'elsewhere' | 'proxy' | 'none' | 'error';
export interface NginxDns {
  checked: number;
  addresses: string[];
  names: Record<string, { ips: string[]; verdict: DnsVerdict; error?: string }>;
}

export interface Disk {
  mount: string;
  device: string;
  fs: string;
  totalKb: number;
  usedKb: number;
  availKb: number;
  inodes: number;
  inodesUsed: number;
  pct: number;
  forecast: { kbPerDay: number; daysLeft: number | null; days: number } | null;
}

export interface DockerDf {
  imagesKb: number;
  images: number;
  unusedImagesKb: number;
  unusedImages: number;
  containersKb: number;
  containers: number;
  volumesKb: number;
  volumes: number;
  unusedVolumes: number;
  buildCacheKb: number;
  reclaimableCacheKb: number;
}

export interface DisksReply {
  disks: Disk[];
  scan: { roots: string[] | null; running: { since: number; root: string } | null; lastError: string; hour: number };
}

export interface FolderScan {
  scan: { day: string; ts: number; days: number; rows: { path: string; kb: number; kb1: number | null; kb7: number | null }[] } | null;
  running: { since: number; root: string } | null;
  roots: string[] | null;
}

export interface FileEntry {
  name: string;
  type: 'dir' | 'file' | 'link' | 'other';
  size: number;
  mtime: number;
  mode: string;
  owner: string;
  target?: string;
  dir?: boolean;
  secret?: boolean;
  denied?: boolean;
}

export type FileView =
  | { kind: 'text'; path: string; size: number; mtime: number; text: string; cut: 'start' | 'end' | null }
  | { kind: 'image'; path: string; size: number; mtime: number; mime: string; data: string }
  | { kind: 'binary'; path: string; size: number; mtime: number; note?: string };

export interface NginxTarget {
  host: string;
  port: number;
  local: boolean; // on this server
  svc?: string; // the service listening on that port
  up?: boolean; // something listens on that port (Linux agents only)
}
export interface NginxLocation {
  path: string;
  kind: 'proxy' | 'static' | 'return' | 'other';
  to: string;
  targets: NginxTarget[];
  line: number;
}
export interface NginxSite {
  names: string[];
  listen: { port: number; ssl: boolean; def: boolean; addr?: string; udp?: boolean; proxy?: boolean }[];
  file: string;
  line: number;
  locations: NginxLocation[];
  accessLog: string[];
  cert?: string | null; // ssl_certificate (agents from 0.1.1)
}
/** The certificate nginx gives one HTTPS domain, as the agent saw it in a handshake. */
export interface NginxCert {
  port: number;
  subject: string;
  issuer: string;
  validFrom: number;
  validTo: number;
  names: string[];
  covers: boolean;
  selfSigned: boolean;
}
export interface NginxCerts {
  checked: number;
  names: Record<string, NginxCert | { port: number; error: string }>;
}
export interface NginxLog {
  path: string;
  kind: 'access' | 'error';
  format: string;
  size: number;
  mtime: number;
  readable: boolean;
}
export interface NginxSummary {
  conf: string;
  version: string | null;
  files: { path: string; size: number }[];
  sites: NginxSite[];
  logs: NginxLog[];
  formats: Record<string, string>;
  errors: string[];
}

export interface LogLine {
  ts: number;
  err: boolean;
  line: string;
  old?: boolean;
}

export interface AgentEvent {
  ts: number;
  svc: string;
  event: string;
  detail?: { exitCode?: number; lastErr?: string[]; do?: string; by?: string; error?: string };
}

/** One series point from history: [time, avg RAM KB, peak RAM KB, avg CPU %, restarts, peak CPU %] */
export type HistPoint = [number, number, number, number, number, number];

export type ConnState = 'connecting' | 'open' | 'signed-out' | 'closed';

/** What the hub answers itself from what it stored, also while the server is offline (hub/src/server.ts STORED). */
const STORED = new Set(['history', 'events', 'disk-history', 'folders', 'requests', 'requests-unused', 'audit']);

/** How to sign in: a user with the session the hub gave (or, once, the password). */
export interface Cred {
  user?: string;
  session?: string;
  password?: string;
}

const SPARK = 180; // seconds of RAM kept for the table sparklines

export class Agent {
  state: ConnState = 'connecting';
  error = '';
  hello: Hello | null = null;
  hub: HubInfo | null = null; // set instead of hello when this address is a hub
  sources: Sources = { pm2: 'up', docker: 'off' };
  services: Record<string, Svc> = {};
  host: Host | null = null;
  spark: Record<string, number[]> = {};
  changedAt: Record<string, Record<string, number>> = {};
  events: AgentEvent[] = []; // live, newest first
  logSvc: string | null = null;
  logs: LogLine[] = [];
  version = 0;
  /** Bumped (once a frame at most) whenever anything here changes: read it with useSelector (useAgent). */
  readonly changes = createStore(0);

  private ws?: WebSocket;
  private pending = new Map<number, { t: string; resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>();
  private nextId = 1;
  private retry = 0;
  private retryTimer?: number;
  private sparkTimer?: number;
  private closed = false;
  private notifyQueued = false;

  private connectTimer?: number;

  /** `address`: the hub's ws:// / wss:// URL, or <hub>/agent/<id> for one of its servers. */
  constructor(
    readonly address: string,
    private cred: Cred,
    private on: {
      session?: (session: string | undefined, user?: string) => void;
      removed?: () => void; // this server was removed from the hub (or the hub does not know it)
    } = {},
  ) {
    if (!cred.session && !cred.password) this.state = 'signed-out'; // nothing to sign in with: the page asks
    else this.open();
    this.sparkTimer = window.setInterval(() => this.sampleSpark(), 1000);
  }

  subscribe = (fn: () => void) => {
    const sub = this.changes.subscribe(() => fn());
    return () => sub.unsubscribe();
  };

  private notify() {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    requestAnimationFrame(() => {
      this.notifyQueued = false;
      this.version++;
      this.changes.setState(() => this.version);
    });
  }

  get url() {
    return this.address;
  }

  get isClosed() {
    return this.closed;
  }


  get session() {
    return this.cred.session;
  }

  /** End this browser's session on the hub. */
  signOut() {
    this.send({ t: 'logout' });
    this.cred = { user: this.cred.user };
    this.on.session?.(undefined);
  }

  private open(): void {
    const url = this.url;
    this.state = 'connecting';
    this.notify();
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this.error = (e as Error).message;
      return this.failed();
    }
    this.ws = ws;
    // a host that drops packets can hang: give each try 5 s to open
    this.connectTimer = window.setTimeout(() => ws.readyState === WebSocket.CONNECTING && ws.close(), 5000);
    ws.onopen = () => {
      clearTimeout(this.connectTimer);
      const c = this.cred;
      ws.send(JSON.stringify(c.session ? { t: 'auth', session: c.session } : { t: 'login', user: c.user, password: c.password }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'session') {
        this.cred = { user: m.user, session: m.session }; // the password is not needed (or kept) any more
        if (this.hello && m.user) this.hello = { ...this.hello, user: m.user }; // renamed while signed in
        this.on.session?.(m.session, m.user);
      }
      this.onMessage(m);
    };
    ws.onclose = (e) => {
      clearTimeout(this.connectTimer);
      for (const [, p] of this.pending) p.reject(new Error('connection closed'));
      this.pending.clear();
      if (this.closed) return;
      if (e.code === 4010) {
        // the server is gone, not the session: stay signed in to the hub
        this.error = e.reason || 'This server was removed from the hub.';
        this.close();
        return this.on.removed?.();
      }
      if (e.code === 4003 || e.code === 4004 || e.code === 4005 || e.code === 4029) {
        this.state = 'signed-out';
        this.error = e.code === 4005 ? 'Wrong user name or password.' : e.code === 4029 ? 'Too many wrong tries from here: wait 10 minutes.' : 'You were signed out. Sign in again.';
        if (this.cred.session || this.cred.password) {
          this.cred = { user: this.cred.user };
          if (e.code === 4004) this.on.session?.(undefined);
        }
        return this.notify();
      }
      this.error = e.code === 1006 ? 'Cannot reach the hub.' : e.reason || `closed (${e.code})`;
      this.failed();
    };
  }

  /** Not reachable (or a live link dropped): wait, then try again. */
  private failed(): void {
    this.state = 'closed';
    this.notify();
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.closed) return;
    const delay = Math.min(1000 * 2 ** this.retry++, 15000);
    this.retryTimer = window.setTimeout(() => this.open(), delay);
  }

  close() {
    this.closed = true;
    this.state = 'closed';
    clearTimeout(this.retryTimer);
    clearTimeout(this.connectTimer);
    clearInterval(this.sparkTimer);
    this.ws?.close();
    this.notify(); // so what watches it (insights) stops
  }

  private onMessage(m: any) {
    // a reply to a request (any type): it carries the request's id
    if (m.id !== undefined && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      clearTimeout(p.timer);
      this.pending.delete(m.id);
      if (m.t === 'error') p.reject(new Error(m.message));
      else p.resolve(m);
      return;
    }
    switch (m.t) {
      case 'role': // an admin changed this user's role while signed in
        if (this.hello) this.hello = { ...this.hello, role: m.role };
        if (this.hub) this.hub = { ...this.hub, role: m.role };
        break;
      case 'hub-hello':
        this.hub = { hub: m.hub, version: m.version, user: m.user, role: m.role, servers: m.servers, alerts: m.alerts ?? [], publicUrl: m.publicUrl ?? null };
        this.state = 'open';
        this.error = '';
        this.retry = 0;
        break;
      case 'fleet':
        if (this.hub) this.hub = { ...this.hub, servers: m.servers, alerts: m.alerts ?? this.hub.alerts };
        break;
      case 'link': // through a hub: the server's agent went offline or came back
        if (this.hello) this.hello = { ...this.hello, link: { up: m.up, since: m.since, error: m.error ?? null, stateTs: this.hello.link?.stateTs ?? 0 } };
        // what was passed on to the agent gets no answer now; the hub still answers what it stored
        if (!m.up)
          for (const [id, p] of this.pending)
            if (!STORED.has(p.t)) {
              clearTimeout(p.timer);
              this.pending.delete(id);
              p.reject(new Error(`${this.host?.hostname ?? 'the server'} went offline`));
            }
        break;
      case 'hello':
        this.hello = m;
        this.state = 'open';
        this.error = '';
        this.retry = 0;
        break;
      case 'snap':
        this.services = m.s;
        this.host = m.host;
        this.sources = m.sources;
        if (this.logSvc) this.send({ t: 'logs', svc: this.logSvc }); // after a reconnect
        break;
      case 'patch': {
        const now = Date.now();
        for (const [k, d] of Object.entries(m.s as Record<string, Partial<Svc>>)) {
          this.services[k] = { ...this.services[k], ...d } as Svc;
          const c = (this.changedAt[k] ??= {});
          for (const f of Object.keys(d)) c[f] = now;
        }
        for (const k of m.gone ?? []) delete this.services[k];
        if (m.host && this.host) this.host = { ...this.host, ...m.host };
        this.services = { ...this.services };
        break;
      }
      case 'status':
        this.sources = m.sources;
        break;
      case 'event':
        this.events = [m, ...this.events].slice(0, 300);
        break;
      case 'tail':
        if (m.svc === this.logSvc) this.logs = m.lines;
        break;
      case 'log':
        if (m.svc === this.logSvc) this.logs = [...this.logs, ...m.lines].slice(-3000);
        break;
      case 'history':
      case 'events':
      case 'nginx':
      case 'nginx-file':
      case 'nginx-dns':
      case 'nginx-certs':
      case 'disks':
      case 'docker-df':
      case 'disk-history':
      case 'folders':
      case 'ls':
      case 'read':
      case 'download':
      case 'size':
      case 'users':
      case 'ok':
      case 'pong':
      case 'error': {
        const p = this.pending.get(m.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(m.id);
        if (m.t === 'error') p.reject(new Error(m.message));
        else p.resolve(m);
        return;
      }
    }
    this.notify();
  }

  private send(msg: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** The hub's users (its Users tab). */
  users() {
    return this.request<{ users: UserRow[]; me: string | null }>({ t: 'users' });
  }

  userChange(t: 'user-add' | 'user-passwd' | 'user-remove', user: string, password?: string, role?: Role) {
    return this.request({ t, user, password, role });
  }

  requests(from: number, to: number, host: string | null) {
    return this.request<RequestsReply>({ t: 'requests', from, to, host }, 30_000);
  }

  requestsUnused(days: number) {
    return this.request<UnusedReply>({ t: 'requests-unused', days }, 30_000);
  }

  requestsImport() {
    return this.request({ t: 'requests-import' });
  }

  /** nginx changes through the root helper (admins) */
  nginxArchived() {
    return this.request<{ files: Archived[]; available: boolean }>({ t: 'nginx-archived' });
  }
  nginxArchive(file: string) {
    return this.request<{ stamp: string }>({ t: 'nginx-archive', file }, 70_000);
  }
  nginxRestore(a: Archived) {
    return this.request({ t: 'nginx-restore', stamp: a.stamp, dir: a.dir, name: a.name }, 70_000);
  }
  nginxReload() {
    return this.request({ t: 'nginx-reload' }, 70_000);
  }
  nginxLogformat(on: boolean) {
    return this.request({ t: 'nginx-logformat', on }, 70_000);
  }

  watch() {
    return this.request<WatchReply>({ t: 'watch' });
  }

  setWatch(config: WatchConfig) {
    return this.request({ t: 'watch-set', config });
  }

  setRole(user: string, role: Role) {
    return this.request({ t: 'user-role', user, role });
  }

  /** New name, same password; that user's browsers stay signed in (this one gets a `session` message if it is you). */
  renameUser(user: string, to: string) {
    return this.request({ t: 'user-rename', user, to });
  }

  private request<T>(msg: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return reject(new Error('not connected'));
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('the agent did not answer'));
      }, timeoutMs);
      this.pending.set(id, { t: String(msg.t), resolve, reject, timer });
      this.send({ ...msg, id });
    });
  }

  history(from: number, to: number, svc?: string, points = 600) {
    return this.request<{ bucket: number; series: Record<string, HistPoint[]> }>({ t: 'history', from, to, svc, points });
  }

  pastEvents(from: number, to: number, svc?: string, limit = 200) {
    return this.request<{ rows: AgentEvent[] }>({ t: 'events', from, to, svc, limit }).then((r) => r.rows);
  }

  /** nginx: its sites, config files and log files, read now on the server. */
  nginx() {
    return this.request<NginxSummary>({ t: 'nginx' });
  }

  /** Does each nginx domain still point at this server (DNS; the agent keeps the answer 10 minutes). */
  nginxDns() {
    return this.request<NginxDns>({ t: 'nginx-dns' }, 60_000);
  }

  /** The certificate each HTTPS domain gets from nginx (a handshake on the server; the agent keeps it 10 minutes). */
  nginxCerts(fresh = false) {
    return this.request<NginxCerts>({ t: 'nginx-certs', fresh }, 60_000);
  }

  /** One file of the nginx config (only files nginx.conf includes; secrets masked). */
  nginxFile(path: string) {
    return this.request<{ path: string; text: string }>({ t: 'nginx-file', path }).then((r) => r.text);
  }

  /** Every disk now, with its "full in" estimate. */
  disks() {
    return this.request<DisksReply>({ t: 'disks' });
  }

  /** What Docker keeps on disk (slow on big hosts: up to 2 minutes; the agent keeps it 5 minutes). null: no Docker. */
  dockerDf() {
    return this.request<{ df: DockerDf | null }>({ t: 'docker-df' }, 130_000).then((r) => r.df);
  }

  diskHistory(mount: string, from: number, to: number, points = 600) {
    return this.request<{ from: number; to: number; bucket: number; points: [number, number, number][] }>({ t: 'disk-history', mount, from, to, points });
  }

  folders() {
    return this.request<FolderScan>({ t: 'folders' });
  }

  scanFolders() {
    return this.request({ t: 'scan' });
  }

  /** restart / reload / stop / start a service (only when the agent runs with --actions) */
  appGet(svc: string) {
    return this.request<AppInfo>({ t: 'app-get', svc });
  }

  /** a new pm2 app (svc null) or a change to one: pm2 restarts it with the new settings */
  appSave(svc: string | null, config: AppConfig) {
    return this.request<{ changed: string[] }>({ t: 'app-save', svc: svc ?? '', config }, 120_000);
  }

  appDelete(svc: string) {
    return this.request({ t: 'app-delete', svc }, 60_000);
  }

  dockerRename(svc: string, name: string) {
    return this.request({ t: 'docker-rename', svc, name }, 30_000);
  }

  /** docker rm of a stopped container (admins); volumes: its anonymous volumes too */
  dockerRemove(svc: string, volumes: boolean) {
    return this.request({ t: 'docker-remove', svc, volumes }, 70_000);
  }

  dockerEnv(svc: string, env: Record<string, string>) {
    return this.request<{ out: string }>({ t: 'docker-env', svc, env }, 10 * 60_000);
  }

  composeUp(file: string) {
    return this.request<{ out: string }>({ t: 'compose-up', file }, 10 * 60_000);
  }

  act(svc: string, kind: 'restart' | 'reload' | 'stop' | 'start') {
    return this.request({ t: 'action', svc, do: kind }, 70_000);
  }

  ls(path: string) {
    return this.request<{ path: string; parent: string | null; entries: FileEntry[]; total: number }>({ t: 'ls', path });
  }

  readFile(path: string, tail = false) {
    return this.request<FileView>({ t: 'read', path, tail }, 30_000);
  }

  download(path: string) {
    return this.request<{ path: string; name: string; size: number; data: string }>({ t: 'download', path }, 60_000);
  }

  folderSize(path: string) {
    return this.request<{ path: string; kb: number; partial: boolean }>({ t: 'size', path }, 130_000);
  }

  followLogs(svc: string | null) {
    this.logSvc = svc;
    this.logs = [];
    this.send({ t: 'logs', svc });
    this.notify();
  }

  private sampleSpark() {
    if (this.state !== 'open') return;
    for (const [k, s] of Object.entries(this.services)) {
      const a = (this.spark[k] ??= []);
      a.push(s.ramKb);
      if (a.length > SPARK) a.shift();
    }
    for (const k of Object.keys(this.spark)) if (!this.services[k]) delete this.spark[k];
    this.notify();
  }

  /** The hub's audit log, newest first (hub admins). */
  audit(limit = 500): Promise<{ rows: AuditRow[] }> {
    return this.request({ t: 'audit', limit });
  }


  // ---- on a hub (hub admins): the join command for new servers, its servers, its alert webhook
  /** The hub's join token and the full command to run on a new server. */
  joinToken(): Promise<JoinToken> {
    return this.request({ t: 'join-token' });
  }
  /** A new join token: the old one stops working for new servers; servers already joined keep working. */
  joinTokenNew(): Promise<JoinToken> {
    return this.request({ t: 'join-token-new' });
  }
  hubServerRename(name: string, to: string): Promise<unknown> {
    return this.request({ t: 'server-rename', name, to });
  }
  hubServerRemove(name: string): Promise<unknown> {
    return this.request({ t: 'server-remove', name });
  }
  webhook(): Promise<{ url: string | null }> {
    return this.request({ t: 'webhook' });
  }
  webhookSet(url: string | null): Promise<unknown> {
    return this.request({ t: 'webhook-set', url });
  }
  webhookTest(): Promise<unknown> {
    return this.request({ t: 'webhook-test' }, 15_000);
  }
}
