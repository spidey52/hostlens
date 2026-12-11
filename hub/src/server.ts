// The hub's HTTP + WebSocket server.
//   GET  /hub.json     {name, version, servers}: what this is (also GET / from scripts, when there is no page)
//   GET  /…            the Hostlens page itself (HUB_UI_DIR, the built ui/dist), so one address serves both
//   WS   /link         an agent's link (links.ts); agents send no Origin, browsers cannot use it without the key
//   WS   /             the hub's own page: sign in, fleet, alerts, audit, servers, the hub's users, webhook
//   WS   /agent/<id>   one server (its uuid), the same protocol a browser speaks with an agent: the hub answers from the live
//                      state it keeps, passes requests to the agent with who is asking, and answers the stored ones
//                      (history, events, disks, folders, requests, audit) itself while the server is offline
// Sign-in on both browser paths: {t:"login", user, password} (answered with {t:"session"}) or {t:"auth", session}.
// Close codes to a page: 4001 sign in first, 4004 the session ended (signed out, password changed, user removed),
// 4005 wrong user name or password, 4010 no such server (removed, or an unknown /agent/<id>), 4029 too many tries.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Alerter } from './alerts.js';
import { atLeast, type HubAuth, type Role, type SignedIn } from './auth.js';
import { closeReason, send, type Channel, type Fleet, type Live } from './links.js';
import type { Store } from './store.js';

/** Which peers are proxies whose X-Forwarded-For counts: HUB_TRUST_PROXY, addresses or ranges (a.b.c.d/n). */
export function proxyList(spec: string | undefined) {
  const list = new net.BlockList();
  for (const e of (spec || '127.0.0.0/8,::1').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [addr, bits] = e.split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (!net.isIP(addr)) throw new Error(`HUB_TRUST_PROXY: ${e} is not an address`);
    if (bits) list.addSubnet(addr, Number(bits), type);
    else list.addAddress(addr, type);
  }
  return (peer: string) => {
    const a = peer.replace(/^::ffff:(?=\d+\.)/, ''); // an IPv4 peer on an IPv6 socket
    return !!a && list.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4');
  };
}

export interface HubOptions {
  host: string;
  port: number;
  origins: string[]; // pages allowed besides the hub's own (HUB_ORIGINS; e.g. the page's dev server)
  trustProxy?: string; // HUB_TRUST_PROXY
  uiDir?: string | null; // the built page to serve (ui/dist); none = only /hub.json
  version: string;
  name: string; // how this hub calls itself (shown on the page)
  publicUrl: string | null; // the address agents use, for the join command (else the one the page was opened at)
  auth: HubAuth;
  fleet: Fleet;
  store: Store;
  alerter: Alerter;
}

const TRIES = 5;
const WINDOW = 10 * 60_000;
const SESSION_CHECK = 60_000;

/** Requests the hub answers itself, from what it stored (the agents keep nothing), whether the server is up or not. */
const STORED = new Set(['history', 'events', 'disk-history', 'folders', 'requests', 'requests-unused', 'audit']);

export function startServer(o: HubOptions) {
  const controls = new Set<{ ws: WebSocket; who: SignedIn }>(); // the hub's own pages
  const pages = new Set<{ ws: WebSocket; who: SignedIn }>(); // every signed-in page, the hub's and the servers'
  const failures = new Map<string, { n: number; first: number }>();
  const blocked = (ip: string) => {
    const f = failures.get(ip);
    return !!f && f.n >= TRIES && Date.now() - f.first < WINDOW;
  };
  const failed = (ip: string) => {
    const f = failures.get(ip);
    failures.set(ip, f && Date.now() - f.first < WINDOW ? { n: f.n + 1, first: f.first } : { n: 1, first: Date.now() });
    if (failures.size > 10_000) failures.clear();
  };

  const fleetMsg = async () => ({ t: 'fleet', servers: o.fleet.overview(), alerts: await o.alerter.list() });
  const pushFleet = async () => {
    if (!controls.size) return;
    try {
      const m = JSON.stringify(await fleetMsg());
      for (const c of controls) send(c.ws, m);
    } catch (e) {
      console.error('[fleet]', (e as Error).message);
    }
  };
  o.fleet.onChange = () => void pushFleet();
  o.alerter.onChange = () => void pushFleet();
  setInterval(() => void pushFleet(), 5_000).unref();

  const page = staticPage(o.uiDir);
  const proxies = proxyList(o.trustProxy);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://hub');
    const wantsPage = page && /text\/html/.test(String(req.headers.accept ?? ''));
    if (url.pathname === '/hub.json' || (url.pathname === '/' && !wantsPage) || !page) {
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      return res.end(JSON.stringify({ name: 'hostlens hub', version: o.version, hub: o.name, servers: o.fleet.live.size, websocket: true }));
    }
    page(req, res, url.pathname);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 << 20 });
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://hub').pathname;
    const origin = String(req.headers.origin ?? '');
    // agents send no Origin; a page must come from the hub itself (or HUB_ORIGINS, e.g. the page's dev server)
    if (path !== '/link' && !sameSite(origin, req) && !o.origins.includes(origin)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const peer = req.socket.remoteAddress ?? '';
    // behind a proxy (nginx, tailscale serve; in Docker it shows as the bridge's gateway): the address it adds last
    // (earlier ones the browser side can make up, which would dodge the sign-in limit)
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim();
    const ip = fwd && proxies(peer) ? fwd : peer;
    const path = new URL(req.url ?? '/', 'http://hub').pathname;
    ws.on('error', () => ws.terminate());
    if (path === '/link') return void o.fleet.attach(ws, ip);
    const server = /^\/agent\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.exec(path);
    if (path !== '/' && !server) return ws.close(4010, 'nothing here');
    signIn(ws, ip, (who, first) => {
      if (ws.readyState !== ws.OPEN) return; // it left during the sign-in
      const sess = { id: first }; // a new password gives this page a new session
      const page = { ws, who };
      pages.add(page);
      // who is this page's sign-in: its server channel reads role and name from it (links.ts Channel.who)
      const check = setInterval(async () => {
        const now = await o.auth.session(sess.id).catch(() => who);
        if (!now) return ws.close(4004, 'session ended');
        who.user = now.user; // name and role read fresh
        if (now.role !== who.role) {
          who.role = now.role;
          send(ws, { t: 'role', role: now.role });
        }
      }, SESSION_CHECK);
      ws.on('close', () => {
        clearInterval(check);
        pages.delete(page);
      });
      if (server) return openServer(ws, who, sess.id, server[1]);
      // the address agents join at: HUB_PUBLIC_URL, else the one this page was opened at
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
      const secure = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' || /^https:/.test(String(req.headers.origin ?? ''));
      const joinAt = o.publicUrl || `${secure ? 'wss' : 'ws'}://${host || 'this-hub:9600'}`;
      return openControl(ws, who, sess, joinAt);
    });
  });

  function signIn(ws: WebSocket, ip: string, ok: (who: SignedIn, session: string) => void) {
    const timer = setTimeout(() => ws.close(4001, 'sign in first'), 10_000);
    ws.once('message', async (raw) => {
      clearTimeout(timer);
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return ws.close(4001, 'sign in first');
      }
      const refuse = (code: number, why: string) => setTimeout(() => ws.close(code, why), 1000);
      if (blocked(ip)) return refuse(4029, 'too many tries, wait 10 minutes');
      try {
        if (m?.t === 'login') {
          const who = await o.auth.check(m.user, m.password);
          if (!who) {
            failed(ip);
            return refuse(4005, 'wrong user name or password');
          }
          const session = await o.auth.newSession(who.userId);
          send(ws, { t: 'session', session, user: who.user });
          return ok(who, session);
        }
        if (m?.t === 'auth') {
          const who = await o.auth.session(m.session);
          if (!who) return refuse(4004, 'session ended');
          return ok(who, m.session);
        }
        failed(ip);
        refuse(4005, 'sign in with a user name and password');
      } catch (e) {
        console.error('[sign-in]', (e as Error).message);
        ws.close(1011, 'the hub cannot reach its database');
      }
    });
  }

  // ---- one server
  function openServer(ws: WebSocket, who: SignedIn, session: string, pid: string) {
    const l = o.fleet.byId(pid);
    if (!l) return ws.close(4010, 'server removed');
    const c: Channel = o.fleet.open(l, ws, who);
    ws.on('close', () => o.fleet.close(l, c));
    ws.on('message', (raw) => {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m?.t === 'logout') {
        o.auth.endSession(session).catch((e: Error) => console.error('[sign-out]', e.message));
        return ws.close(4004, 'signed out');
      }
      if (l.up && !STORED.has(m?.t)) {
        o.fleet.forward(l, c, m);
        return;
      }
      void stored(l, c, m).catch((e: Error) => send(ws, { t: 'error', id: m?.id, message: e.message }));
    });
  }

  /** The hub's own answers: what it stored, always; for a server that is offline also its last known disks, nginx ... */
  async function stored(l: Live, c: Channel, m: any) {
    const id = m?.id;
    const off = l.tzOffsetMin * 60_000;
    const now = Date.now();
    if (m?.t === 'logs') {
      c.logs = typeof m.svc === 'string' ? m.svc : null;
      if (c.logs) send(c.ws, { t: 'tail', svc: c.logs, lines: [{ ts: now, err: true, line: `${l.name} is offline: live logs come back when its agent reconnects.` }] });
      return;
    }
    const last = STORED.has(m?.t) ? null : l.last[m?.t];
    if (last) return send(c.ws, { ...last, id, stale: last.ts }); // as the agent last answered it
    if (m?.t === 'ping') return send(c.ws, { t: 'pong', id });
    if (!STORED.has(m?.t)) throw new Error(`${l.name} is offline${l.error ? ` (${l.error})` : ''}: only its stored history can be shown until it reconnects`);
    switch (m.t) {
      case 'history': {
        const to = Number(m.to) || now;
        const from = Number(m.from) || to - 3_600_000;
        return send(c.ws, { t: 'history', id, from, to, ...(await o.store.history(l.id, off, from, to, m.svc || undefined, Math.min(Number(m.points) || 600, 3000))) });
      }
      case 'events': {
        const to = Number(m.to) || now;
        return send(c.ws, { t: 'events', id, rows: await o.store.events(l.id, Number(m.from) || 0, to, m.svc || undefined, Math.min(Number(m.limit) || 200, 1000)) });
      }
      case 'disk-history': {
        const to = Number(m.to) || now;
        const from = Number(m.from) || to - 86_400_000;
        return send(c.ws, { t: 'disk-history', id, from, to, ...(await o.store.diskHistory(l.id, off, String(m.mount ?? '/'), from, to, Math.min(Number(m.points) || 600, 3000))) });
      }
      case 'folders':
        return send(c.ws, { t: 'folders', id, scan: await o.store.folders(l.id), running: l.up ? ((l.info?.storage as any)?.scanning ?? false) : false, roots: (l.info?.storage as any)?.scan ?? null });
      case 'requests': {
        if (!l.info?.requests) throw new Error(`request counts are off on ${l.name} (no nginx, or requests = off)`);
        const to = Number(m.to) || now;
        const from = Number(m.from) || to - 86_400_000;
        return send(c.ws, { t: 'requests', id, ...(await o.store.requests(l.id, off, from, to, typeof m.host === 'string' ? m.host : null)), ...(await requestInfo(l, false)) });
      }
      case 'requests-unused': {
        if (!l.info?.requests) throw new Error(`request counts are off on ${l.name} (no nginx, or requests = off)`);
        const days = Number(m.days) || 30;
        return send(c.ws, { t: 'requests-unused', id, days, ...(await o.store.unused(l.id, days)), ...(await requestInfo(l, true)) });
      }
      case 'audit':
        if (!atLeast(c.who.role, 'admin')) throw new Error('the audit log is for admins');
        return send(c.ws, { t: 'audit', id, rows: await o.store.audit(Math.min(Number(m.limit) || 500, 5000), l.id) });
    }
  }

  /** Since when a server's requests are counted, which logs, an import under way; with domains: every site in its nginx config. */
  async function requestInfo(l: Live, domains: boolean) {
    const s = await o.store.requestsSince(l.id);
    const i = l.info ?? {};
    const since = [Number(i.requestsSince) || null, s.first].filter((x): x is number => !!x);
    let sites: any[] | undefined;
    if (domains) {
      const ng = l.up ? ((await o.fleet.ask(l, { t: 'nginx' })) ?? l.last.nginx) : l.last.nginx;
      sites = (ng?.sites ?? []).map((x: any) => ({ names: x.names, file: x.file }));
    }
    return { since: since.length ? Math.min(...since) : null, backfilled: s.imported ? String(s.imported) : null, sources: i.requestSources ?? [], importing: l.up ? (i.importing ?? null) : null, domains: sites };
  }

  // ---- the hub's own page
  function openControl(ws: WebSocket, who: SignedIn, sess: { id: string }, joinAt: string) {
    const c = { ws, who };
    controls.add(c);
    ws.on('close', () => controls.delete(c));
    fleetMsg()
      .then((f) => send(ws, { ...f, t: 'hub-hello', hub: o.name, version: o.version, user: who.user, role: who.role, publicUrl: o.publicUrl }))
      .catch((e: Error) => ws.close(1011, closeReason(`the hub cannot reach its database (${e.message})`)));
    const audit = (t: string, data: Record<string, unknown>) => o.store.hubAudit(who.user, who.role, t, data);
    ws.on('message', async (raw) => {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      const id = m?.id;
      const need = (r: Role) => {
        if (!atLeast(who.role, r)) throw new Error(`${who.user} is ${who.role === 'viewer' ? 'a viewer' : `an ${who.role}`} on this hub: this needs ${r === 'admin' ? 'an admin' : 'an operator or admin'}`);
      };
      try {
        switch (m?.t) {
          case 'logout':
            await o.auth.endSession(sess.id);
            return ws.close(4004, 'signed out');
          case 'ping':
            return send(ws, { t: 'pong', id });
          case 'fleet':
            return send(ws, { ...(await fleetMsg()), id });
          case 'audit':
            need('admin');
            return send(ws, { t: 'audit', id, rows: await o.store.audit(Math.min(Number(m.limit) || 500, 5000)) });
          // the join command: any server that runs it joins this hub (shows up under its host name)
          case 'join-token':
          case 'join-token-new': {
            need('admin');
            const t = await o.fleet.joinToken(m.t === 'join-token-new');
            if (m.t === 'join-token-new') await audit('join-token-new', {});
            return send(ws, { t: 'join-token', id, token: t.token, created: t.created, url: joinAt, command: `echo '${t.token}' | hostlens hub join ${joinAt}` });
          }
          case 'server-rename':
            need('admin');
            await o.fleet.rename(String(m.name ?? ''), String(m.to ?? '').trim());
            await audit('server-rename', { name: m.name, to: m.to });
            return send(ws, { t: 'ok', id });
          case 'server-remove':
            need('admin');
            if (!(await o.fleet.remove(String(m.name ?? '')))) throw new Error(`no server ${m.name} on this hub`);
            await audit('server-remove', { name: m.name });
            return send(ws, { t: 'ok', id });
          // the hub's users: the same messages a server's Users page sends
          case 'users':
            return send(ws, { t: 'users', id, users: await o.auth.list(), me: who.user });
          case 'user-add':
          case 'user-passwd': {
            const name = String(m.user ?? '');
            if (!(m.t === 'user-passwd' && name === who.user)) need('admin'); // your own password: anyone
            const exists = !!(await o.auth.byName(name));
            if (m.t === 'user-add' && exists) throw new Error(`"${name}" exists already`);
            if (m.t === 'user-passwd' && !exists) throw new Error(`no user "${name}"`);
            await o.auth.setUser(name, String(m.password ?? ''), m.t === 'user-add' ? ((m.role as Role) ?? 'viewer') : undefined);
            await audit(m.t, { user: name, role: m.role });
            if (name === who.user) {
              // a new password signs that user out everywhere: keep this page signed in
              const s = await o.auth.newSession(who.userId);
              sess.id = s;
              send(ws, { t: 'session', session: s, user: who.user });
            }
            return send(ws, { t: 'ok', id });
          }
          case 'user-role':
            need('admin');
            await o.auth.setRole(String(m.user ?? ''), m.role as Role);
            // every open page of that user, its server pages too: the next request already goes with the new role
            for (const x of pages)
              if (x.who.user === m.user && x.who.role !== m.role) {
                x.who.role = m.role;
                send(x.ws, { t: 'role', role: m.role });
              }
            await audit('user-role', { user: m.user, role: m.role });
            return send(ws, { t: 'ok', id });
          case 'user-rename':
            need('admin');
            await o.auth.rename(String(m.user ?? ''), String(m.to ?? ''));
            await audit('user-rename', { user: m.user, to: m.to });
            for (const x of pages) if (x.who.user === m.user) x.who.user = String(m.to);
            return send(ws, { t: 'ok', id });
          case 'user-remove':
            need('admin');
            if (m.user === who.user) throw new Error('you cannot remove yourself');
            if (!(await o.auth.remove(String(m.user ?? '')))) throw new Error(`no user "${m.user}"`);
            await audit('user-remove', { user: m.user });
            for (const x of pages) if (x.who.user === m.user) x.ws.close(4004, 'removed');
            return send(ws, { t: 'ok', id });
          case 'webhook':
            need('admin');
            return send(ws, { t: 'webhook', id, url: await o.alerter.webhook() });
          case 'webhook-set':
            need('admin');
            await o.alerter.setWebhook(m.url ? String(m.url).trim() : null);
            await audit('webhook-set', { url: m.url ? '(set)' : null });
            return send(ws, { t: 'ok', id });
          case 'webhook-test':
            need('admin');
            await o.alerter.test();
            return send(ws, { t: 'ok', id });
        }
      } catch (e) {
        send(ws, { t: 'error', id, message: (e as Error).message });
      }
    });
  }

  return new Promise<http.Server>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`port ${o.port} on ${o.host} is in use`) : e));
    server.listen(o.port, o.host, () => resolve(server));
  });
}

// the page the hub serves itself: the browser's Origin names the host it asked for (directly, or through a proxy
// on this machine that passes the Host on)
function sameSite(origin: string, req: http.IncomingMessage) {
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const asked = [req.headers.host, req.headers['x-forwarded-host']].flatMap((h) => String(h ?? '').split(',')).map((h) => h.trim());
  return !!host && asked.includes(host);
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// the built page, read into memory once (about 2 MB, gzipped copies alongside); any other path gets index.html: the
// page routes itself (/s/<server>/nginx, /guide)
function staticPage(dir: string | null | undefined) {
  if (!dir || !fs.existsSync(path.join(dir, 'index.html'))) return null;
  const files = new Map<string, { body: Buffer; gz: Buffer | null; type: string }>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name !== '_headers') {
        const body = fs.readFileSync(full);
        const type = TYPES[path.extname(e.name)] ?? 'application/octet-stream';
        const gz = /text|json|svg/.test(type) && body.length > 1024 ? zlib.gzipSync(body, { level: 9 }) : null;
        files.set('/' + path.relative(dir, full).split(path.sep).join('/'), { body, gz, type });
      }
    }
  };
  walk(dir);
  return (req: http.IncomingMessage, res: http.ServerResponse, p: string) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      return res.end();
    }
    const asset = p.startsWith('/assets/');
    const f = files.get(p) ?? (asset ? null : files.get('/index.html'));
    if (!f) {
      res.statusCode = 404;
      return res.end('not found');
    }
    res.setHeader('content-type', f.type);
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    // file names under /assets carry their content hash
    res.setHeader('cache-control', asset ? 'public, max-age=31536000, immutable' : 'no-cache');
    const gzip = f.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    if (f.gz) res.setHeader('vary', 'accept-encoding');
    if (gzip) res.setHeader('content-encoding', 'gzip');
    const body = gzip ? f.gz! : f.body;
    res.setHeader('content-length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
