// The agents' links: every agent connects OUT to the hub (wss://hub/link) and keeps that one connection open.
//   joining    {t:"join", token, name, version}   the hub's join token (Add a server on its page): the hub adds the
//              server (or gives a down one of that name a new key) and answers {t:"joined", key, name, hub}
//   linking    {t:"link", key, version}          the key it got; the hub answers {t:"linked", server, hub, requestsImported, foldersDay}
// Then:
//   agent -> hub   {t:"info", ...}                 what the agent is (its hello without user and role)
//                  {t:"snap"|"patch"|"event"|"status", ...}   live data, as the agent sends it to a browser
//                  {t:"res", ch, m}                an answer for one browser (channel), or for the hub itself (ch 0)
//                  {t:"data", id, stream, rows}    readings to store (agent/src/outbox.ts): the hub answers {t:"ack", id}
//                                                  once they are in Postgres; a batch sent again is stored once
//   hub -> agent   {t:"req", ch, user, role, m}    a browser's request, with who it is (the agent checks the role)
//                  {t:"close", ch}                 that browser left (stop its log following)
// The hub keeps each server's live state, so a page opens at once and still shows the last state when the server
// is down; everything stored is the hub's alone (the agents keep nothing).
// Close codes to an agent: 4001 send the key first, 4005 key or join refused (or server removed), 4009 another agent
// took the key. To a server's pages: 4010 that server was removed (server.ts lists the others).
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { WebSocket } from 'ws';
import type { Role } from './auth.js';
import { sha } from './auth.js';
import type { Db } from './db.js';
import { servers, settings } from './schema.js';
import type { Store } from './store.js';

const ROLL_EVERY = 60_000;
const FORECAST_FOR = 10 * 60_000; // a server's disk forecasts are worked out again after this
const NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
const SAVE_STATE_EVERY = 60_000;
const SLOW = 8 << 20; // a browser this far behind gets no more log lines
const DEAD = 32 << 20;

export interface Channel {
  ch: number;
  who: { user: string; role: Role }; // the page's own sign-in (server.ts): a new role or name counts at once
  ws: WebSocket;
  logs: string | null;
}

export interface Live {
  id: string; // the server's uuid, also its address (/agent/<id>)
  name: string;
  tzOffsetMin: number;
  ws: WebSocket | null;
  up: boolean;
  since: number; // when it came up or went down
  error: string | null;
  info: Record<string, any> | null;
  services: Record<string, any>;
  host: Record<string, any> | null;
  sources: Record<string, string>;
  stateTs: number;
  channels: Map<number, Channel>;
  waits: Map<number, (m: any) => void>;
  held: unknown[] | null; // requests for an agent that just connected, sent once it is told it is linked
  nextId: number;
  ingest: Promise<unknown>; // its batches are stored one after the other
  stored: number | null; // the last batch stored
  backlog: { files: number; bytes: number; oldest: number | null } | null; // what waits in the agent's buffer
  forecast: { at: number; map: Map<string, { kbPerDay: number; daysLeft: number | null; days: number }> } | null;
  lastSeen: number | null;
  last: Record<string, any>; // the agent's last answer to slow questions (disks, nginx ...), shown while it is offline
}

/** Answers worth keeping for when the server is offline (they change slowly). */
const KEEP_LAST = new Set(['disks', 'docker-df', 'nginx', 'nginx-dns', 'nginx-certs']);

/** A WebSocket close reason: at most 123 bytes (a longer one makes close() throw), cut on a whole character. */
export function closeReason(text: string) {
  let r = text;
  while (Buffer.byteLength(r) > 120) r = r.slice(0, -1);
  return r;
}

export const send = (ws: WebSocket, msg: unknown) => {
  if (ws.readyState !== ws.OPEN) return;
  if (ws.bufferedAmount > DEAD) return ws.terminate();
  ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
};

export class Fleet {
  readonly live = new Map<string, Live>(); // by server id
  private nextCh = 1;
  onChange: (() => void) | null = null; // a server came up, went down, was added or removed
  onEvent: ((l: Live, m: any) => void) | null = null;

  constructor(
    private db: Db,
    private store: Store,
    private hubName: string,
  ) {}

  async load() {
    for (const r of await this.db.select().from(servers)) this.track(r);
    setInterval(() => void this.saveStates(), SAVE_STATE_EVERY).unref();
    // the 5-minute, hourly and daily tiers, from what came in
    this.store.markRecent([...this.live.keys()]);
    let rolling = false;
    setInterval(async () => {
      if (rolling) return;
      rolling = true;
      await this.store.roll((id) => (this.live.get(id)?.tzOffsetMin ?? 0) * 60_000).finally(() => (rolling = false));
    }, ROLL_EVERY).unref();
  }

  private track(r: typeof servers.$inferSelect) {
    const st = r.state;
    const l: Live = {
      id: r.id,
      name: r.name,
      tzOffsetMin: r.tzOffsetMin,
      ws: null,
      up: false,
      since: r.lastSeen ?? r.created,
      error: r.lastSeen ? null : 'not connected yet: run the join command on that server',
      info: r.info ?? null,
      services: (st?.services as Record<string, any>) ?? {},
      host: (st?.host as Record<string, any>) ?? null,
      sources: (st?.sources as Record<string, string>) ?? {},
      stateTs: st?.ts ?? 0,
      channels: this.live.get(r.id)?.channels ?? new Map(),
      waits: new Map(),
      held: null,
      nextId: 1,
      ingest: Promise.resolve(),
      stored: null,
      backlog: null,
      forecast: null,
      lastSeen: r.lastSeen,
      last: this.live.get(r.id)?.last ?? {},
    };
    this.live.set(r.id, l);
    return l;
  }

  byId(id: string) {
    return this.live.get(id) ?? null;
  }

  // ---- servers

  /** The hub's join token: any server that has it joins (hostlens hub join). Made the first time it is asked for. */
  async joinToken(renew = false) {
    const [row] = await this.db.select().from(settings).where(eq(settings.k, 'join_token'));
    const cur = row?.v as { token: string; created: number } | undefined;
    if (cur?.token && !renew) return cur;
    const v = { token: `hlt_${crypto.randomBytes(24).toString('base64url')}`, created: Date.now() };
    await this.db.insert(settings).values({ k: 'join_token', v }).onConflictDoUpdate({ target: settings.k, set: { v } });
    return v;
  }

  /** A server joining with the join token: added under its name, or, when a server of that name is down, that one
   * gets a new key (a reinstalled server keeps its history). Its key is in this answer only (the hub keeps the hash). */
  async register(token: string, name: string, ip: string) {
    const cur = await this.joinToken();
    const a = Buffer.from(String(token));
    const b = Buffer.from(cur.token);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error('this hub does not know that join token (Add a server on its page shows the current one)');
    if (!NAME_RE.test(name)) throw new Error('a server name is 1-40 letters, digits, dots, dashes or underscores (hostlens hub join ... --name <name>)');
    const key = `hlj_${crypto.randomBytes(32).toString('base64url')}`;
    const [dup] = await this.db.select().from(servers).where(eq(servers.name, name));
    if (dup) {
      if (this.live.get(dup.id)?.up) throw new Error(`a server named ${name} is connected already: join with another name (--name <name>)`);
      await this.db.update(servers).set({ keyHash: sha(key) }).where(eq(servers.id, dup.id));
      console.log(`[link] ${name} joined again (${ip}): same server, new key`);
      return { key, server: dup, again: true };
    }
    const [r] = await this.db.insert(servers).values({ name, keyHash: sha(key), created: Date.now(), createdBy: `join from ${ip}` }).returning();
    this.track(r);
    console.log(`[link] ${name} joined (${ip})`);
    this.onChange?.();
    return { key, server: r, again: false };
  }

  async remove(name: string) {
    const [r] = await this.db.select().from(servers).where(eq(servers.name, name));
    if (!r) return false;
    const l = this.live.get(r.id);
    l?.ws?.close(4005, 'removed from the hub');
    for (const c of l?.channels.values() ?? []) c.ws.close(4010, 'server removed');
    await this.db.delete(servers).where(eq(servers.id, r.id)); // its history goes with it
    this.live.delete(r.id);
    this.onChange?.();
    return true;
  }

  async rename(from: string, to: string) {
    if (!NAME_RE.test(to)) throw new Error('a server name is 1-40 letters, digits, dots, dashes or underscores');
    const [r] = await this.db.select().from(servers).where(eq(servers.name, from));
    if (!r) throw new Error(`no server ${from} on this hub`);
    await this.db.update(servers).set({ name: to }).where(eq(servers.id, r.id));
    const l = this.live.get(r.id);
    if (l) l.name = to;
    this.onChange?.();
  }

  // ---- an agent's link

  async attach(ws: WebSocket, ip: string) {
    const timer = setTimeout(() => ws.close(4001, 'send the key first'), 10_000);
    ws.once('message', async (raw) => {
      clearTimeout(timer);
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return ws.close(4001, 'send the key first');
      }
      if (m?.t === 'join') {
        try {
          const r = await this.register(String(m.token ?? ''), String(m.name ?? '').trim(), ip);
          send(ws, { t: 'joined', key: r.key, name: r.server.name, server: r.server.id, hub: this.hubName });
          return setTimeout(() => ws.close(1000), 1000);
        } catch (e) {
          return setTimeout(() => ws.close(4005, closeReason((e as Error).message)), 1000);
        }
      }
      if (m?.t !== 'link' || typeof m.key !== 'string') return ws.close(4001, 'send the key first');
      let r: typeof servers.$inferSelect | undefined;
      try {
        [r] = await this.db.select().from(servers).where(eq(servers.keyHash, sha(m.key)));
      } catch (e) {
        console.error(`[link] looking up a key: ${(e as Error).message}`);
        return ws.close(1011, 'the hub cannot reach its database');
      }
      if (!r) return setTimeout(() => ws.close(4005, 'this hub does not know that key (hostlens hub join again with a new one)'), 1000);
      if (ws.readyState !== ws.OPEN) return; // it left while the key was looked up
      const l = this.live.get(r.id) ?? this.track(r);
      if (l.ws && l.ws !== ws) l.ws.close(4009, 'another agent connected with the same key');
      l.ws = ws;
      l.held = []; // until 'linked' is sent the agent drops requests: hold them
      l.up = true;
      l.since = Date.now();
      l.error = null;
      l.lastSeen = Date.now();
      console.log(`[link] ${l.name} up (agent ${m.version ?? '?'}, ${ip})`);
      // the handlers first: a link that drops during the awaits below still marks the server down
      ws.on('message', (data) => this.fromAgent(l, data));
      ws.on('close', (code, reason) => {
        if (l.ws !== ws) return;
        l.ws = null;
        l.held = null;
        l.up = false;
        l.since = Date.now();
        l.error = String(reason || '') || (code === 1006 ? 'the link dropped' : `closed (${code})`);
        for (const [, w] of l.waits) w({ t: 'error', message: `${l.name} went offline` });
        l.waits.clear();
        console.log(`[link] ${l.name} down: ${l.error}`);
        void this.saveState(l);
        for (const c of l.channels.values()) send(c.ws, { t: 'link', up: false, since: l.since, error: l.error });
        this.onChange?.();
      });
      ws.on('error', () => ws.terminate());
      // ping both ways: a link through NAT that went quiet is noticed within a minute
      const ping = setInterval(() => (ws.readyState === ws.OPEN ? ws.ping() : clearInterval(ping)), 30_000);
      ws.on('close', () => clearInterval(ping));
      const since = await this.store.requestsSince(l.id).catch(() => null);
      const foldersDay = await this.store.foldersDay(l.id).catch(() => null);
      if (l.ws !== ws) return; // dropped (or replaced) meanwhile: the close handler did the rest
      send(ws, { t: 'linked', server: l.name, hub: this.hubName, requestsImported: since?.imported ?? null, foldersDay });
      for (const h of l.held ?? []) send(ws, h);
      l.held = null;
      // (a Drizzle query runs only when awaited or then'd: never `void` one)
      this.db.update(servers).set({ lastSeen: Date.now(), agentVersion: String(m.version ?? '') }).where(eq(servers.id, l.id)).catch((e: Error) => console.error(`[link] ${l.name}: saving its version: ${e.message}`));
      // browsers already looking at this server: resume them (their log following too)
      for (const c of l.channels.values()) if (c.logs) send(ws, { t: 'req', ch: c.ch, user: c.who.user, role: c.who.role, m: { t: 'logs', svc: c.logs } });
      this.onChange?.();
    });
  }

  private fromAgent(l: Live, data: unknown) {
    let m: any;
    try {
      m = JSON.parse(String(data));
    } catch {
      return;
    }
    switch (m.t) {
      case 'info': {
        const { t: _, ...info } = m;
        l.info = info;
        const tz = Number(info.tzOffsetMin);
        if (Number.isFinite(tz)) l.tzOffsetMin = tz;
        if (info.buffer) l.backlog = info.buffer;
        this.db.update(servers).set({ info, tzOffsetMin: l.tzOffsetMin, agentVersion: String(info.agent ?? '') }).where(eq(servers.id, l.id)).catch((e: Error) => console.error(`[link] ${l.name}: saving its info: ${e.message}`));
        for (const c of l.channels.values()) send(c.ws, this.hello(l, c));
        return;
      }
      case 'snap':
        l.services = m.s ?? {};
        l.host = m.host ?? null;
        l.sources = m.sources ?? {};
        l.stateTs = Date.now();
        return this.toChannels(l, this.snap(l));
      case 'patch':
        for (const [k, d] of Object.entries<any>(m.s ?? {})) l.services[k] = { ...l.services[k], ...d };
        for (const k of m.gone ?? []) delete l.services[k];
        if (m.host) l.host = { ...(l.host ?? {}), ...m.host };
        l.stateTs = Date.now();
        return this.toChannels(l, JSON.stringify(m));
      case 'status':
        if (m.sources) l.sources = m.sources;
        return this.toChannels(l, JSON.stringify(m));
      case 'event':
        this.onEvent?.(l, m);
        return this.toChannels(l, JSON.stringify(m));
      case 'data': {
        const id = String(m.id ?? '');
        const rows = Array.isArray(m.rows) ? m.rows : [];
        l.ingest = l.ingest.then(async () => {
          try {
            await this.store.ingest(l.id, l.name, id, String(m.stream), rows);
            l.stored = Date.now();
            if (l.ws) send(l.ws, { t: 'ack', id });
          } catch (e) {
            console.error(`[data] ${l.name} ${m.stream}:`, (e as Error).message);
            // not acked: the agent keeps it and sends it again later; a batch it can never store would come back
            // forever, so a bad one is acked once it is clear it is the batch, not the database
            if (/unknown stream|a batch id/.test((e as Error).message) && l.ws) send(l.ws, { t: 'ack', id });
          }
        });
        return;
      }
      case 'res': {
        if (m.m?.t === 'disks' && Array.isArray(m.m.disks)) {
          // the forecast is the hub's: it has the history
          void this.withForecast(l, m.m).then((d) => this.fromAgentRes(l, { ...m, m: d }));
          return;
        }
        return this.fromAgentRes(l, m);
      }
    }
  }

  private async withForecast(l: Live, d: any) {
    try {
      if (!l.forecast || Date.now() - l.forecast.at > FORECAST_FOR) {
        const avail = new Map<string, number>(d.disks.map((x: any) => [String(x.mount), Number(x.availKb)]));
        l.forecast = { at: Date.now(), map: await this.store.forecasts(l.id, avail) };
      }
      return { ...d, disks: d.disks.map((x: any) => ({ ...x, forecast: l.forecast!.map.get(x.mount) ?? null })) };
    } catch (e) {
      console.error('[forecast]', (e as Error).message);
      return d;
    }
  }

  private fromAgentRes(l: Live, m: any) {
    switch (m.t) {
      case 'res': {
        if (KEEP_LAST.has(m.m?.t)) l.last[m.m.t] = { ...m.m, id: undefined, ts: Date.now() };
        if (m.ch === 0) {
          const w = l.waits.get(m.m?.id);
          if (w) {
            l.waits.delete(m.m.id);
            w(m.m);
          }
          return;
        }
        const c = l.channels.get(m.ch);
        if (!c) return;
        if (m.m?.t === 'log' && c.ws.bufferedAmount > SLOW) return;
        return send(c.ws, m.m);
      }
    }
  }

  private toChannels(l: Live, msg: string) {
    for (const c of l.channels.values()) send(c.ws, msg);
  }

  /** Ask the agent something for the hub itself (as admin): the answer, or null when it is down or slow. */
  ask(l: Live, m: Record<string, unknown>, ms = 15_000): Promise<any> {
    return new Promise((resolve) => {
      if (!l.ws || !l.up) return resolve(null);
      const id = l.nextId++;
      const t = setTimeout(() => (l.waits.delete(id), resolve(null)), ms);
      l.waits.set(id, (r) => (clearTimeout(t), resolve(r)));
      this.toAgent(l, { t: 'req', ch: 0, user: 'hub', role: 'admin', m: { ...m, id } });
    });
  }

  // ---- browsers looking at one server

  hello(l: Live, c: Channel) {
    const info = l.info ?? { agent: null, pm2: null, docker: null, intervalMs: 2000, history: null, nginx: null, storage: null, files: null, actions: false, requests: false, root: null };
    // history is the hub's (the agent keeps none): say so with the hub's own retention, which the page shows
    const k = this.store.keep;
    const history = { since: null, keepRawDays: k.rawDays, keepDays: k.days, keepHourlyDays: k.hourlyDays, keepDailyDays: k.dailyDays };
    const storage = info.storage ? { ...info.storage, keepRawDays: k.rawDays, keepDays: k.days } : info.storage;
    return { ...info, history, storage, t: 'hello', user: c.who.user, role: c.who.role, via: 'hub', link: { up: l.up, since: l.since, error: l.error, stateTs: l.stateTs } };
  }
  snap(l: Live) {
    return JSON.stringify({ t: 'snap', ts: l.stateTs, s: l.services, host: l.host, pm2: l.sources.pm2 ?? 'off', sources: l.sources });
  }

  open(l: Live, ws: WebSocket, who: Channel['who']): Channel {
    const c: Channel = { ch: this.nextCh++, who, ws, logs: null };
    l.channels.set(c.ch, c);
    send(ws, this.hello(l, c));
    send(ws, this.snap(l));
    return c;
  }

  close(l: Live, c: Channel) {
    l.channels.delete(c.ch);
    if (l.ws) send(l.ws, { t: 'close', ch: c.ch });
  }

  /** A browser's request for the agent. False when the agent is not connected. */
  forward(l: Live, c: Channel, m: any) {
    if (!l.ws || !l.up) return false;
    if (m?.t === 'logs') c.logs = typeof m.svc === 'string' ? m.svc : null;
    this.toAgent(l, { t: 'req', ch: c.ch, user: c.who.user, role: c.who.role, m });
    return true;
  }

  private toAgent(l: Live, m: unknown) {
    if (l.held) l.held.push(m);
    else if (l.ws) send(l.ws, m);
  }

  private async saveState(l: Live) {
    if (!l.stateTs) return;
    await this.db
      .update(servers)
      .set({ state: { services: l.services, host: l.host, sources: l.sources, ts: l.stateTs }, ...(l.up ? { lastSeen: Date.now() } : {}) })
      .where(eq(servers.id, l.id))
      .catch((e: Error) => console.error('[state]', e.message));
  }
  private async saveStates() {
    for (const l of this.live.values()) if (l.up) await this.saveState(l);
    // a server removed with the command line (hostlens-hub server remove) while this hub runs
    const ids = new Set((await this.db.select({ id: servers.id }).from(servers).catch(() => null))?.map((r) => r.id) ?? this.live.keys());
    for (const [id, l] of this.live)
      if (!ids.has(id)) {
        l.ws?.close(4005, 'removed from the hub');
        for (const c of l.channels.values()) c.ws.close(4010, 'server removed');
        this.live.delete(id);
        this.onChange?.();
      }
  }

  /** The fleet overview for the hub's page. */
  overview() {
    return [...this.live.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((l) => {
        const svcs = Object.values(l.services);
        return {
          id: l.id,
          name: l.name,
          state: l.up ? 'up' : 'down',
          since: l.since,
          error: l.error,
          agent: (l.info?.agent as string) ?? null,
          host: l.host,
          services: svcs.length,
          down: svcs.filter((s: any) => s.status !== 'online').length,
          lastSeen: l.lastSeen,
          stored: l.stored,
          backlog: l.backlog,
          viewers: l.channels.size,
        };
      });
  }
}
