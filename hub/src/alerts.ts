// Alerts the hub works out all the time, whether or not a page is open: every 30 s from each server's live state,
// every 5 minutes from its disks and request counts. An alert is opened once (a row in `alerts`) and closed when its
// cause has been gone for a while; each new one goes to the webhook (HOSTLENS_ALERT_WEBHOOK / the hub's settings).
import { desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from './db.js';
import type { Fleet, Live } from './links.js';
import { alerts, settings } from './schema.js';
import type { Store } from './store.js';

type Level = 'critical' | 'warning' | 'info';
interface Found {
  key: string;
  level: Level;
  title: string;
  detail: string;
  go: Record<string, string | null>;
}

const MIN = 60_000;
const GRACE: Record<string, number> = { offline: 2 * MIN, svc: 2 * MIN }; // a short blip is not an alert
const CLEAR_AFTER = 3 * MIN; // the cause gone this long: the alert closes
const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0);
const mb = (kb: number) => (kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`);

export class Alerter {
  private seen = new Map<string, number>(); // server:key -> first seen (for the grace period)
  private gone = new Map<string, number>(); // open alert id -> cause gone since
  private slow = new Map<string, { disks?: any; req?: any; at: number }>();
  private restarts = new Map<string, number>(); // server:svc -> restart count seen
  private recent: { serverId: string; key: string; until: number; f: Found }[] = []; // short-lived alerts (restarts)
  onChange: (() => void) | null = null;

  constructor(
    private db: Db,
    private fleet: Fleet,
    private store: Store,
    private webhookEnv: string | null,
  ) {}

  start() {
    setInterval(() => void this.run(), 30_000).unref();
    setInterval(() => void this.readSlow(), 5 * MIN).unref();
    setTimeout(() => void this.readSlow().then(() => this.run()), 20_000).unref();
  }

  async webhook(): Promise<string | null> {
    const [r] = await this.db.select().from(settings).where(eq(settings.k, 'webhook'));
    return (typeof r?.v === 'string' && r.v) || this.webhookEnv;
  }

  /** A restart seen live (an event from the agent): an alert for 15 minutes. */
  noteEvent(l: Live, m: any) {
    if (m.event !== 'restart' && m.event !== 'exit' && m.event !== 'crash') return;
    const s = l.services[m.svc];
    if (!s) return;
    const key = `svc:${m.svc}:restart`;
    this.recent = this.recent.filter((r) => !(r.serverId === l.id && r.key === key));
    this.recent.push({ serverId: l.id, key, until: Date.now() + 15 * MIN, f: { key, level: 'warning', title: `${s.name ?? m.svc} restarted`, detail: m.detail?.lastErr?.slice(-1)[0] ?? 'A crash?', go: { page: 'services', svc: m.svc, tab: 'events' } } });
  }

  private async readSlow() {
    for (const l of this.fleet.live.values()) {
      if (!l.up) continue;
      const disks = await this.fleet.ask(l, { t: 'disks' });
      const now = Date.now();
      // request counts are the hub's own (the agent only counts)
      const req = l.info?.requests ? await this.store.requests(l.id, l.tzOffsetMin * 60_000, now - 3_600_000, now, null).catch(() => null) : null;
      this.slow.set(l.id, { disks: disks?.t === 'disks' ? disks : undefined, req: req ?? undefined, at: now });
    }
  }

  private find(l: Live): Found[] {
    const out: Found[] = [];
    if (!l.up) {
      out.push({ key: 'offline', level: 'critical', title: `${l.name} is offline`, detail: l.error ?? 'its agent is not connected', go: { page: null } });
      return out;
    }
    if (l.sources.pm2 === 'down') out.push({ key: 'pm2-down', level: 'critical', title: 'pm2 is not running', detail: 'pm2 apps cannot be seen or restarted.', go: { page: 'services' } });
    if (l.sources.docker === 'down') out.push({ key: 'docker-down', level: 'critical', title: 'Docker is not reachable', detail: 'Containers cannot be seen.', go: { page: 'services' } });
    for (const s of Object.values<any>(l.services)) {
      if (s.status !== 'online') {
        const bad = /errored|failed|restarting|dead|launching/.test(s.status);
        out.push({ key: `svc:${s.key}:${bad ? 'bad' : 'off'}`, level: bad ? 'critical' : 'warning', title: `${s.name} is ${s.status}`, detail: bad ? 'It does not stay up.' : 'Not running. Intended?', go: { page: 'services', svc: s.key } });
      }
      if (s.growKbH) out.push({ key: `svc:${s.key}:grow`, level: 'warning', title: `${s.name}: RAM keeps growing`, detail: `about ${mb(s.growKbH)} an hour for ${s.growH} h (now ${mb(s.ramKb)})`, go: { page: 'services', svc: s.key } });
    }
    const h = l.host;
    if (h) {
      const ram = pct(h.memUsedKb, h.memTotalKb);
      if (ram >= 90) out.push({ key: 'host-ram', level: ram >= 95 ? 'critical' : 'warning', title: `RAM ${Math.round(ram)}% used`, detail: `${mb(h.memUsedKb)} of ${mb(h.memTotalKb)}`, go: { page: 'dashboard' } });
    }
    const slow = this.slow.get(l.id);
    for (const d of slow?.disks?.disks ?? []) {
      if (d.pct >= 85) out.push({ key: `disk:${d.mount}`, level: d.pct >= 95 ? 'critical' : 'warning', title: `Disk ${d.mount} ${Math.round(d.pct)}% full`, detail: `${mb(d.availKb)} left`, go: { page: 'storage', disk: d.mount } });
      else if (d.forecast?.daysLeft != null && d.forecast.daysLeft < 21)
        out.push({ key: `disk:${d.mount}:trend`, level: d.forecast.daysLeft < 7 ? 'critical' : 'warning', title: `Disk ${d.mount} full in about ${Math.max(1, Math.round(d.forecast.daysLeft))} days`, detail: `${mb(d.forecast.kbPerDay)} a day`, go: { page: 'storage', disk: d.mount } });
    }
    for (const x of slow?.req?.hosts ?? []) {
      const p = pct(x.s5, x.n);
      if (x.s5 >= 10 && p >= 5) out.push({ key: `req5xx:${x.host}`, level: p >= 20 ? 'critical' : 'warning', title: `${x.host || 'Requests'}: ${Math.round(p)}% server errors`, detail: `${x.s5} of ${x.n} in the last hour`, go: { page: 'requests', rhost: x.host || '-', rrange: '1h' } });
    }
    const now = Date.now();
    for (const r of this.recent) if (r.serverId === l.id && r.until > now) out.push(r.f);
    return out;
  }

  async run() {
    try {
      const now = Date.now();
      this.recent = this.recent.filter((r) => r.until > now);
      const open = await this.db.select().from(alerts).where(isNull(alerts.closed));
      const openBy = new Map(open.map((a) => [`${a.serverId}:${a.key}`, a]));
      const present = new Set<string>();
      let changed = false;
      const hook = await this.webhook();
      for (const l of this.fleet.live.values()) {
        for (const f of this.find(l)) {
          const id = `${l.id}:${f.key}`;
          present.add(id);
          const first = this.seen.get(id) ?? now;
          this.seen.set(id, first);
          const grace = GRACE[f.key.split(':')[0]] ?? 0;
          const a = openBy.get(id);
          if (a) {
            this.gone.delete(String(a.id));
            if (a.title !== f.title || a.detail !== f.detail || a.level !== f.level) {
              await this.db.update(alerts).set({ title: f.title, detail: f.detail, level: f.level }).where(eq(alerts.id, a.id));
              changed = true;
            }
            continue;
          }
          if (now - first < grace) continue;
          const [row] = await this.db
            .insert(alerts)
            .values({ serverId: l.id, key: f.key, level: f.level, title: f.title, detail: f.detail, go: f.go, opened: now })
            .onConflictDoNothing()
            .returning();
          if (!row) continue;
          changed = true;
          console.log(`[alert] ${l.name}: ${f.title}`);
          if (hook) void this.post(hook, row.id, { server: l.name, state: 'open', level: f.level, title: f.title, detail: f.detail, at: now });
        }
      }
      for (const id of [...this.seen.keys()]) if (!present.has(id)) this.seen.delete(id);
      for (const a of open) {
        const id = `${a.serverId}:${a.key}`;
        if (present.has(id)) continue;
        const since = this.gone.get(String(a.id)) ?? now;
        this.gone.set(String(a.id), since);
        if (now - since < CLEAR_AFTER && this.fleet.live.has(a.serverId ?? '')) continue;
        await this.db.update(alerts).set({ closed: now }).where(eq(alerts.id, a.id));
        this.gone.delete(String(a.id));
        changed = true;
        const l = this.fleet.live.get(a.serverId ?? '');
        if (hook && a.sent) void this.post(hook, null, { server: l?.name ?? '?', state: 'closed', level: a.level, title: a.title, detail: a.detail, at: now });
      }
      if (changed) this.onChange?.();
    } catch (e) {
      console.error('[alerts]', (e as Error).message);
    }
  }

  private async post(url: string, id: string | null, body: Record<string, unknown>) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'hostlens', ...body }), signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (id) await this.db.update(alerts).set({ sent: true }).where(eq(alerts.id, id));
    } catch (e) {
      console.error('[alert webhook]', (e as Error).message);
    }
  }

  /** Open alerts and the ones closed in the last day, for the page. */
  async list() {
    const rows = await this.db
      .select()
      .from(alerts)
      .where(sql`${alerts.closed} IS NULL OR ${alerts.closed} > ${Date.now() - 86_400_000}`)
      .orderBy(desc(alerts.opened))
      .limit(500);
    return rows.map((a) => {
      const l = this.fleet.live.get(a.serverId ?? '');
      return { id: `hub-${a.id}`, level: a.level, title: l && !a.title.startsWith(l.name) ? `${l.name}: ${a.title}` : a.title, detail: a.detail, go: a.go ?? {}, server: l?.id, since: a.opened, closed: a.closed };
    });
  }

  async setWebhook(url: string | null) {
    if (url && !/^https?:\/\//.test(url)) throw new Error('the webhook is an http(s) URL');
    await this.db.insert(settings).values({ k: 'webhook', v: url }).onConflictDoUpdate({ target: settings.k, set: { v: url } });
  }

  async test() {
    const hook = await this.webhook();
    if (!hook) throw new Error('no webhook set');
    const res = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'hostlens', state: 'test', title: 'Hostlens test alert', at: Date.now() }), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`the webhook answered HTTP ${res.status}`);
  }
}

