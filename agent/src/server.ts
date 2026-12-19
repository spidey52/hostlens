// What this agent does for its hub's users. The agent opens no port: it connects OUT to its hub (link.ts) and the
// hub passes on each user's request over that one link, with who they are and their role on the hub (each page a
// channel). The agent checks the role (NEED below) and its own limits (actions, files, root helper) for everyone.
// History, events, request counts, folder sizes and the audit log are the hub's: it answers those itself.
//
//   hub -> agent   {t:"req", ch, user, role, m}   {t:"close", ch}   {t:"ack", id}
//   agent -> hub   {t:"info", ...} {t:"snap", ...} {t:"patch", ...} {t:"event", ...} {t:"status", ...}   (to every page)
//                  {t:"res", ch, m}   the answer for one page (ch 0: the hub's own questions)
//                  {t:"data", id, stream, rows}   readings for the hub to store (outbox.ts)
// Requests (m), all JSON with an id:
//   logs {svc} (follow one service's logs, null = none; answers with a tail), nginx, nginx-file {path}, nginx-dns,
//   nginx-certs {fresh} (the certificate nginx gives each HTTPS domain),
//   action {svc, do}, app-get|app-save|app-delete, docker-rename, docker-remove {svc, volumes}, docker-env, compose-up, watch, watch-set,
//   nginx-archived|nginx-archive|nginx-restore|nginx-reload|nginx-logformat, requests-import, disks, docker-df, scan,
//   ls|read|download|size {path}, ping
import { listeningPorts, type Collector, type LogLine } from './collector.js';
import type { Nginx } from './nginx.js';
import { DnsCheck } from './dns.js';
import { CertCheck } from './certs.js';
import type { Root } from './root.js';
import type { Requests } from './requests.js';
import { CHANGES, cleanRequest } from './audit.js';
import type { Storage } from './disk.js';
import type { Files } from './files.js';
import type { Feed } from './feed.js';
import type { Outbox } from './outbox.js';

export type Role = 'admin' | 'operator' | 'viewer';
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const atLeast = (role: Role, need: Role) => RANK[role] >= RANK[need];

// what each request needs; anything not listed: any signed-in user (viewer)
const NEED: Record<string, Role> = {
  watch: 'operator', 'watch-set': 'admin', 'requests-import': 'admin',
  'app-get': 'admin', 'app-save': 'admin', 'app-delete': 'admin', 'docker-rename': 'admin', 'docker-remove': 'admin', 'docker-env': 'admin', 'compose-up': 'admin',
  'nginx-archive': 'admin', 'nginx-restore': 'admin', 'nginx-reload': 'admin', 'nginx-logformat': 'admin',
  action: 'operator', scan: 'operator', ls: 'operator', read: 'operator', download: 'operator', size: 'operator',
};

/** One hub user's page (a channel on the link), or the hub itself (ch 0). */
export interface Client {
  out: (s: string) => void;
  logs: string | null;
  user: string; // name@hub
  role: Role;
  ch: number;
}

export interface AgentOptions {
  feed: Feed;
  outbox: Outbox;
  version: string;
  pm2Version: string | null;
  dockerVersion: string | null;
  intervalMs: number;
  nginx: Nginx | null;
  publicIps: string[]; // --public-ip, for the nginx DNS check
  actions: boolean; // restart / stop / start services from the page (--actions)
  storage: Storage;
  files: Files | null;
  requests: Requests | null; // API request counts from the nginx logs
  root: Root; // the root helper (hostlens root setup), Linux only; off when it is not installed
  tzOffsetMin: number;
}

export function startAgent(c: Collector, o: AgentOptions) {
  const dnsCheck = new DnsCheck(o.publicIps);
  const certCheck = new CertCheck();
  const channels = new Map<number, Client>(); // the hub's users' pages
  let toHub: ((s: string) => void) | null = null; // the hub link, while it is up
  let hubState: { url: string; up: boolean; since: number; error: string | null; hub: string | null } | null = null;

  const send = (cl: Client, msg: unknown) => cl.out(typeof msg === 'string' ? msg : JSON.stringify(msg));
  const toPages = (msg: unknown) => toHub?.(JSON.stringify(msg)); // once: the hub passes it on to every page of this server

  c.on('patch', toPages);
  c.on('event', toPages);
  c.on('status', (s) => toPages({ t: 'status', ...s }));
  const onLog = (svc: string, lines: LogLine[]) => {
    const s = JSON.stringify({ t: 'log', svc, lines });
    for (const cl of channels.values()) if (cl.logs === svc) send(cl, s);
  };
  c.on('log', onLog);
  o.nginx?.on('log', onLog);
  // "nginx:<file>" is an nginx log file; anything else a service
  const nginxLog = (svc: string) => (svc.startsWith('nginx:') ? svc.slice(6) : null);
  const follow = (svc: string, on: boolean) => {
    const f = nginxLog(svc);
    if (f === null) return c.follow(svc, on);
    if (!o.nginx) throw new Error('nginx is off on this agent');
    o.nginx.follow(f, on);
  };
  const tail = async (svc: string, n: number) => {
    const f = nginxLog(svc);
    return f === null ? c.tail(svc, n) : o.nginx ? o.nginx.tail(f, n) : [];
  };
  const unfollow = (cl: Client) => {
    if (!cl.logs) return;
    try {
      follow(cl.logs, false);
    } catch {}
    cl.logs = null;
  };

  /** What this agent is (the hub keeps it and builds its pages' hello from it). */
  const info = () => ({
    agent: o.version,
    pm2: o.pm2Version,
    docker: o.dockerVersion,
    intervalMs: o.intervalMs,
    nginx: o.nginx ? { conf: o.nginx.conf, version: o.nginx.version } : null,
    storage: { scan: o.storage.scanRoots, scanning: o.storage.scanning },
    files: o.files ? { roots: o.files.rootList } : null,
    actions: o.actions,
    requests: !!o.requests,
    requestSources: o.requests?.sourceList ?? [],
    requestsSince: o.requests?.since() ?? null,
    importing: o.requests?.backfilling ?? null,
    root: o.root.available ? { version: o.root.version, units: o.root.units } : null,
    tzOffsetMin: o.tzOffsetMin,
    buffer: o.outbox.buffered(),
  });
  const sendInfo = () => toHub?.(JSON.stringify({ t: 'info', ...info() }));
  const snap = () => ({ t: 'snap', ts: Date.now(), s: Object.fromEntries(c.services), host: c.host, pm2: c.sources.pm2, sources: c.sources });

  /** One request from a hub user's page. */
  function handle(cl: Client, m: any) {
    try {
      const need: Role | undefined = NEED[m?.t as string];
      if (need && !atLeast(cl.role, need)) throw new Error(`${cl.user} is ${cl.role === 'viewer' ? 'a viewer' : `an ${cl.role}`}: this needs ${need === 'admin' ? 'an admin' : 'an operator or admin'}`);
      if (CHANGES.has(m?.t)) o.feed.audit({ user: cl.user, role: cl.role, ip: 'hub', t: m.t, ...cleanRequest(m) });
      switch (m?.t) {
        case 'logs': {
          const svc = typeof m.svc === 'string' ? m.svc : null;
          if (svc !== cl.logs) {
            if (cl.logs) follow(cl.logs, false);
            cl.logs = null;
            if (svc) follow(svc, true); // throws for a file that is not an nginx log
            cl.logs = svc;
          }
          if (svc)
            void tail(svc, Math.min(Number(m.lines) || 300, 1000))
              .then((lines) => {
                if (cl.logs === svc) send(cl, { t: 'tail', svc, lines });
              })
              .catch((e: Error) => send(cl, { t: 'tail', svc, lines: [{ ts: Date.now(), err: true, line: `cannot read it: ${e.message}` }] }));
          break;
        }
        case 'nginx': {
          if (!o.nginx) return send(cl, { t: 'error', id: m.id, message: 'no nginx on this server (or the agent was started with --no-nginx)' });
          const nginx = o.nginx;
          void c
            .portOwners()
            .catch(() => new Map<number, string>())
            .then((owners) => send(cl, { t: 'nginx', id: m.id, ...nginx.read(owners, listeningPorts()) }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        }
        case 'nginx-file':
          if (!o.nginx) throw new Error('nginx is off on this agent');
          send(cl, { t: 'nginx-file', id: m.id, path: m.path, text: o.nginx.file(String(m.path ?? '')) });
          break;
        case 'nginx-dns': {
          const nginx = o.nginx;
          if (!nginx) throw new Error('no nginx on this server');
          const names = nginx.read().sites.flatMap((s) => s.names);
          void dnsCheck
            .run(names)
            .then((r) => send(cl, { t: 'nginx-dns', id: m.id, ...r }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        }
        case 'nginx-certs': {
          const nginx = o.nginx;
          if (!nginx) throw new Error('no nginx on this server');
          // every name of a block that listens with ssl over TCP, on its ssl port (one on every address first)
          const targets = nginx.read().sites.flatMap((s) => {
            const ls = s.listen.filter((x) => x.ssl && x.port > 0 && !x.udp);
            const l = ls.find((x) => !x.addr) ?? ls[0];
            return l ? s.names.map((name) => ({ name, port: l.port, addr: l.addr, proxy: l.proxy })) : [];
          });
          void certCheck
            .run(targets, !!m.fresh)
            .then((r) => send(cl, { t: 'nginx-certs', id: m.id, ...r }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        }
        case 'app-get':
        case 'app-save':
        case 'app-delete':
        case 'docker-rename':
        case 'docker-remove':
        case 'docker-env':
        case 'compose-up': {
          if (!o.actions) throw new Error('changing services is off on this agent: start it with --actions');
          const by = cl.user ?? '?';
          const svc = typeof m.svc === 'string' ? m.svc : '';
          const job: Promise<unknown> =
            m.t === 'app-get'
              ? c.appGet(svc)
              : m.t === 'app-save'
                ? c.appSave(svc || null, m.config, by)
                : m.t === 'app-delete'
                  ? c.appDelete(svc, by)
                  : m.t === 'docker-rename'
                    ? c.dockerRename(svc, String(m.name ?? ''), by)
                    : m.t === 'docker-remove'
                      ? c.dockerRemove(svc, m.volumes === true, by)
                      : m.t === 'docker-env'
                        ? c.dockerEnv(svc, m.env ?? {}, by).then((out) => ({ out }))
                        : c.composeUp(String(m.file ?? ''), by).then((out) => ({ out }));
          void job
            .then((r) => send(cl, { t: 'app', id: m.id, ...(r && typeof r === 'object' ? r : {}) }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        }
        case 'requests-import': {
          const rq = o.requests;
          if (!rq) throw new Error('request counts are off on this agent (no nginx, or requests = off)');
          if (rq.backfilling) throw new Error('already importing');
          if (rq.imported) throw new Error('the old log files were imported already');
          void rq
            .backfill()
            .then((r) => c.note('nginx', 'action', { do: 'import old logs', by: cl.user, ...r }))
            .catch((e: Error) => console.error('[requests] import:', e.message))
            .finally(sendInfo);
          setTimeout(sendInfo, 100);
          send(cl, { t: 'ok', id: m.id });
          break;
        }
        case 'watch': {
          const sys = c.system;
          if (!sys) throw new Error('systemd and process rules are off on this agent (--no-system)');
          void c
            .unmapped()
            .then((unmapped) =>
              send(cl, { t: 'watch', id: m.id, config: sys.config, systemd: sys.systemd, candidates: sys.candidates(), watched: sys.watched(), unmapped, controllable: o.root.available ? o.root.units : null }),
            )
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        }
        case 'watch-set': {
          const sys = c.system;
          if (!sys) throw new Error('systemd and process rules are off on this agent (--no-system)');
          sys.setConfig(m.config ?? {});
          c.note('@host', 'action', { do: 'watch', by: cl.user, units: sys.config.units, rules: sys.config.rules.map((r) => r.name) });
          send(cl, { t: 'ok', id: m.id });
          break;
        }
        case 'nginx-archived':
          send(cl, { t: 'nginx-archived', id: m.id, files: o.root.archived(), available: o.root.available });
          break;
        case 'nginx-archive':
        case 'nginx-restore':
        case 'nginx-reload':
        case 'nginx-logformat': {
          const nginx = o.nginx;
          if (!nginx) throw new Error('no nginx on this server');
          if (!o.root.available) throw new Error('the root helper is not set up on this server: run `hostlens root setup` there');
          const t = m.t as string;
          const what = t === 'nginx-archive' ? { file: String(m.file ?? '') } : t === 'nginx-restore' ? { file: `${m.dir}/${m.name}`, stamp: String(m.stamp ?? '') } : t === 'nginx-logformat' ? { on: !!m.on } : {};
          const job =
            t === 'nginx-archive'
              ? o.root.archive(String(m.file ?? ''), nginx.conf).then((stamp) => ({ stamp }))
              : t === 'nginx-restore'
                ? o.root.restore(String(m.stamp ?? ''), String(m.dir ?? ''), String(m.name ?? '')).then(() => ({}))
                : t === 'nginx-logformat'
                  ? o.root.run(['nginx-logformat', m.on ? 'on' : 'off']).then(() => ({}))
                  : o.root.run(['nginx-reload']).then(() => ({}));
          void job
            .then((r) => {
              c.note('nginx', 'action', { do: t.replace('nginx-', ''), by: cl.user, ...what, ...r });
              send(cl, { t: 'ok', id: m.id, ...r });
            })
            .catch((e: Error) => {
              c.note('nginx', 'action', { do: t.replace('nginx-', ''), by: cl.user, ...what, error: e.message });
              send(cl, { t: 'error', id: m.id, message: e.message });
            });
          break;
        }
        case 'action':
          if (!o.actions) throw new Error('actions are off on this agent: start it with --actions to restart or stop services from the page');
          void c
            .act(String(m.svc), String(m.do), cl.user)
            .then(() => send(cl, { t: 'ok', id: m.id }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        case 'disks':
          send(cl, { t: 'disks', id: m.id, ...o.storage.summary() });
          break;
        case 'docker-df':
          void o.storage
            .dockerDf()
            .then((df) => send(cl, { t: 'docker-df', id: m.id, df }))
            .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
          break;
        case 'scan':
          if (!o.storage.scanRoots) throw new Error('the folder scan is off on this agent (--no-scan, or not Linux: --scan <folders>)');
          void o.storage.scan();
          send(cl, { t: 'ok', id: m.id });
          break;
        case 'ls':
        case 'read':
        case 'download':
        case 'size': {
          const files = o.files;
          if (!files) throw new Error('the file browser is off on this agent: start it with --files <folders>, e.g. --files /');
          if (m.t === 'size') {
            void files
              .size(m.path)
              .then((r) => send(cl, { t: 'size', id: m.id, ...r }))
              .catch((e: Error) => send(cl, { t: 'error', id: m.id, message: e.message }));
            break;
          }
          const r = m.t === 'ls' ? files.ls(m.path) : m.t === 'read' ? files.read(m.path, Boolean(m.tail)) : files.download(m.path);
          send(cl, { t: m.t, id: m.id, ...r });
          break;
        }
        case 'ping':
          send(cl, { t: 'pong', id: m.id });
          break;
        default:
          throw new Error(`this agent (${o.version}) does not do "${String(m?.t).slice(0, 40)}"`);
      }
    } catch (e) {
      send(cl, { t: 'error', id: m?.id, message: (e as Error).message });
    }
  }

  // ---- the hub link (link.ts)
  const link = {
    /** Up: messages for the hub go through `out`; linked: what the hub said when it took the link. */
    up(out: (s: string) => void, hub: string | null, url: string, linked: any) {
      toHub = out;
      hubState = { url, up: true, since: Date.now(), error: null, hub };
      if (o.requests) o.requests.imported = Number(linked?.requestsImported) || null;
      o.feed.setFolderDay(typeof linked?.foldersDay === 'string' ? linked.foldersDay : null);
      sendInfo();
      out(JSON.stringify(snap()));
      o.outbox.up(out);
    },
    down(url: string, error: string) {
      toHub = null;
      o.outbox.down();
      for (const cl of channels.values()) unfollow(cl);
      channels.clear();
      hubState = { url, up: false, since: hubState?.up === false ? hubState.since : Date.now(), error, hub: hubState?.hub ?? null };
    },
    off() {
      hubState = null;
    },
    get state() {
      return hubState;
    },
    buffer: () => o.outbox.buffered(),
    ack: (id: string) => o.outbox.ack(id),
    /** A hub user's request: {ch, user, role, m}. Their role is the hub's; this agent's own limits still hold. */
    request(r: { ch: number; user: string; role: string; m: any }, hub: string | null) {
      let cl = channels.get(r.ch);
      const role = (['admin', 'operator', 'viewer'] as Role[]).includes(r.role as Role) ? (r.role as Role) : 'viewer';
      const user = `${String(r.user ?? '?').slice(0, 64)}@${hub ?? 'hub'}`;
      if (!cl) {
        const ch = r.ch;
        cl = { out: (s) => toHub?.(`{"t":"res","ch":${ch},"m":${s}}`), logs: null, user, role, ch };
        if (ch !== 0) channels.set(ch, cl);
      }
      cl.user = user;
      cl.role = role;
      handle(cl, r.m);
    },
    close(ch: number) {
      const cl = channels.get(ch);
      if (!cl) return;
      unfollow(cl);
      channels.delete(ch);
    },
  };
  // the buffer's size changes slowly: tell the hub now and then; a folder scan starting or ending at once
  setInterval(sendInfo, 60_000).unref();
  o.storage.on('scan', sendInfo);
  o.outbox.onEmpty = sendInfo; // the buffer was sent: say so now, not a minute later
  return link;
}
