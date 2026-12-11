// What needs a look on a server (or on a hub, across its servers): the alerts behind the bell and the Dashboard.
// Live data (services, the server's RAM/CPU) comes with every update; the slower things (disks, nginx, DNS, request
// errors, unused domains) are asked for every few minutes while the page is open. Nothing here changes anything.
import { createStore, useSelector } from '@tanstack/react-store';
import { useEffect } from 'react';
import type { Agent, DisksReply, NginxCerts, NginxDns, NginxSummary, RequestsReply, UnusedReply } from './agent';
import { certOf, notHere, dnsOf, rowsOf } from './NginxParts';

export type Level = 'critical' | 'warning' | 'info';
export interface Alert {
  id: string; // stable while the cause lasts: a new id is a new alert
  level: Level;
  title: string;
  detail: string;
  go: Record<string, string | null>; // where to look (URL params)
  server?: string; // on a hub: the server it is about (its id on the hub)
  since?: number;
}

const MIN = 60_000;
const DAY = 86_400_000;
const pctOf = (a: number, b: number) => (b ? (a / b) * 100 : 0);
const mb = (kb: number) => (kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`);
const SVC_GO = (key: string) => ({ page: 'services', svc: key });

/** Slow data, refreshed on its own clock while someone looks. */
export interface Slow {
  disks?: DisksReply;
  nginx?: NginxSummary;
  dns?: NginxDns;
  certs?: NginxCerts;
  req1h?: RequestsReply;
  req24h?: RequestsReply;
  unused?: UnusedReply;
}

export class Insights {
  slow: Slow = {};
  alerts: Alert[] = []; // what is not dismissed
  hidden: Alert[] = []; // dismissed, while their cause lasts
  private dismissed: Set<string>;
  private seenAt = new Map<string, number>(); // a dismissed alert, last time its cause was there
  private all: Alert[] = [];
  version = 0;
  /** Bumped when the alerts or the slow data change: read it with useInsights. */
  readonly changes = createStore(0);
  private timers: number[] = [];
  private unsub?: () => void;
  private last = '';
  private started = false;

  constructor(readonly agent: Agent) {
    try {
      this.dismissed = new Set(JSON.parse(localStorage.getItem(this.storeKey) || '[]'));
    } catch {
      this.dismissed = new Set();
    }
  }

  private get storeKey() {
    return `hostlens.dismissed.${this.agent.address}`;
  }

  /** Hide an alert until its cause clears (if it comes back later, it shows again). */
  dismiss(id: string) {
    this.dismissed.add(id);
    this.apply(true);
  }
  restore(id?: string) {
    if (id) this.dismissed.delete(id);
    else this.dismissed.clear();
    this.apply(true);
  }

  private apply(force: boolean) {
    // a dismissed alert whose cause has been gone 10 minutes is forgotten, so it shows again if it returns (not at
    // once: right after the page opens the disks, requests and nginx have not been read yet)
    const ids = new Set(this.all.map((a) => a.id));
    const now = Date.now();
    for (const id of this.dismissed) {
      if (ids.has(id) || !this.seenAt.has(id)) this.seenAt.set(id, now);
      else if (now - this.seenAt.get(id)! > 10 * MIN) {
        this.dismissed.delete(id);
        this.seenAt.delete(id);
      }
    }
    localStorage.setItem(this.storeKey, JSON.stringify([...this.dismissed]));
    this.alerts = this.all.filter((a) => !this.dismissed.has(a.id));
    this.hidden = this.all.filter((a) => this.dismissed.has(a.id));
    if (force) {
      this.version++;
      this.changes.setState(() => this.version);
    }
  }

  /** Someone looks (the bell, the Dashboard): the slow data starts being fetched, once. */
  use() {
    if (!this.started && !this.agent.isClosed) this.start();
  }

  private start() {
    this.started = true;
    const runs: (() => void)[] = [];
    let wasOpen = false;
    this.unsub = this.agent.subscribe(() => {
      // a connection that was closed (another server picked): stop asking
      if (this.agent.isClosed) return this.stop();
      // a connection that opens (or opens again) fetches the slow data at once
      const open = this.agent.state === 'open' && !!this.agent.hello;
      if (open && !wasOpen) runs.forEach((run) => run());
      wasOpen = open;
      this.compute();
    });
    const every = (ms: number, job: () => Promise<unknown>) => {
      const run = () => {
        if (this.agent.state === 'open' && this.agent.hello) void job().catch(() => {}).then(() => this.compute());
      };
      runs.push(run);
      this.timers.push(window.setInterval(run, ms));
    };
    const a = this.agent;
    every(5 * MIN, async () => (this.slow.disks = await a.disks()));
    every(2 * MIN, async () => {
      if (!a.hello?.requests) return;
      const now = Date.now();
      this.slow.req1h = await a.requests(now - 3_600_000, now, null);
    });
    every(5 * MIN, async () => {
      if (!a.hello?.requests) return;
      const now = Date.now();
      this.slow.req24h = await a.requests(now - DAY, now, null);
    });
    every(15 * MIN, async () => {
      if (!a.hello?.nginx) return;
      this.slow.nginx = await a.nginx();
      this.slow.dns = await a.nginxDns();
      this.slow.certs = await a.nginxCerts().catch(() => undefined); // agents before 0.1.1 cannot
    });
    every(30 * MIN, async () => {
      if (a.hello?.requests) this.slow.unused = await a.requestsUnused(30);
    });
    if (a.state === 'open' && a.hello) {
      wasOpen = true;
      runs.forEach((run) => run());
    }
    this.compute();
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.unsub?.();
    this.started = false;
  }

  private compute() {
    const list = this.agent.hub ? hubAlerts(this.agent) : serverAlerts(this.agent, this.slow);
    const order: Record<Level, number> = { critical: 0, warning: 1, info: 2 };
    list.sort((x, y) => order[x.level] - order[y.level] || x.title.localeCompare(y.title));
    const key = JSON.stringify(list.map((x) => [x.id, x.level, x.detail]));
    const changed = key !== this.last;
    this.last = key;
    if (!changed && this.version) return;
    this.all = list;
    // the slow data needs a few minutes on a fresh page: forget dismissals only once it has all come in once
    this.apply(false);
    this.version++;
    this.changes.setState(() => this.version);
  }
}

const cache = new WeakMap<Agent, Insights>();
export const insightsOf = (agent: Agent) => {
  let i = cache.get(agent);
  if (!i) cache.set(agent, (i = new Insights(agent)));
  return i;
};

const NONE = createStore(0);
/** The alerts and slow data of a connection, redrawn when they change (and fetched from the first use on). */
export function useInsights(agent: Agent | null) {
  const ins = agent ? insightsOf(agent) : null;
  useEffect(() => ins?.use(), [ins]);
  useSelector(ins?.changes ?? NONE);
  return ins;
}

function serverAlerts(a: Agent, slow: Slow): Alert[] {
  const out: Alert[] = [];
  if (a.state !== 'open' || !a.hello) return out;
  const now = Date.now();

  // sources
  if (a.sources.pm2 === 'down') out.push({ id: 'pm2-down', level: 'critical', title: 'pm2 is not running', detail: 'pm2 apps cannot be seen or restarted.', go: { page: 'services' } });
  if (a.sources.docker === 'down') out.push({ id: 'docker-down', level: 'critical', title: 'Docker is not reachable', detail: 'Containers cannot be seen.', go: { page: 'services' } });

  // services
  for (const s of Object.values(a.services)) {
    const st = s.status;
    if (st !== 'online') {
      const bad = /errored|failed|restarting|dead|launching/.test(st);
      out.push({ id: `svc-${s.key}-${bad ? 'bad' : 'off'}`, level: bad ? 'critical' : 'warning', title: `${s.name} is ${st}`, detail: bad ? 'It does not stay up.' : 'Not running. Intended?', go: SVC_GO(s.key) });
    }
    const restartedAt = a.changedAt[s.key]?.restarts;
    if (restartedAt && now - restartedAt < 15 * MIN && st === 'online')
      out.push({ id: `svc-${s.key}-restart-${s.restarts}`, level: 'warning', title: `${s.name} restarted`, detail: `${Math.max(1, Math.round((now - restartedAt) / MIN))} min ago (restart ${s.restarts}). A crash?`, go: { ...SVC_GO(s.key), tab: 'events' }, since: restartedAt });
    if (s.growKbH)
      out.push({ id: `svc-${s.key}-grow`, level: 'warning', title: `${s.name}: RAM keeps growing`, detail: `about ${mb(s.growKbH)} an hour for ${s.growH} h (now ${mb(s.ramKb)}). A memory leak?`, go: SVC_GO(s.key) });
  }

  // the server
  const h = a.host;
  if (h) {
    const ram = pctOf(h.memUsedKb, h.memTotalKb);
    if (ram >= 90) out.push({ id: 'host-ram', level: ram >= 95 ? 'critical' : 'warning', title: `RAM ${Math.round(ram)}% used`, detail: `${mb(h.memUsedKb)} of ${mb(h.memTotalKb)}. Largest services on the Dashboard.`, go: { page: 'dashboard' } });
    if ((h.cpu ?? 0) >= 90) out.push({ id: 'host-cpu', level: 'warning', title: `CPU ${Math.round(h.cpu ?? 0)}%`, detail: `of ${h.cpus} CPUs, right now`, go: { page: 'services', sort: '-cpu' } });
  }
  for (const d of slow.disks?.disks ?? []) {
    if (d.pct >= 85) out.push({ id: `disk-${d.mount}`, level: d.pct >= 95 ? 'critical' : 'warning', title: `Disk ${d.mount} ${Math.round(d.pct)}% full`, detail: `${mb(d.availKb)} left`, go: { page: 'storage', disk: d.mount } });
    else if (d.forecast?.daysLeft != null && d.forecast.daysLeft < 21)
      out.push({ id: `disk-${d.mount}-trend`, level: d.forecast.daysLeft < 7 ? 'critical' : 'warning', title: `Disk ${d.mount} full in about ${Math.max(1, Math.round(d.forecast.daysLeft))} days`, detail: `at the rate of the last ${d.forecast.days} days (${mb(d.forecast.kbPerDay)} a day)`, go: { page: 'storage', disk: d.mount } });
  }

  // requests: domains failing in the last hour
  for (const x of slow.req1h?.hosts ?? []) {
    const p = pctOf(x.s5, x.n);
    if (x.s5 >= 10 && p >= 5)
      out.push({ id: `req-5xx-${x.host}`, level: p >= 20 ? 'critical' : 'warning', title: `${x.host || 'Requests'}: ${Math.round(p)}% server errors`, detail: `${x.s5} of ${x.n} requests in the last hour answered 5xx`, go: { page: 'requests', rhost: x.host || '-', rrange: '1h' } });
  }

  // nginx: forwards to nothing, domains pointing elsewhere
  if (slow.nginx) {
    const rows = rowsOf(slow.nginx.sites);
    for (const r of rows.filter((r) => r.down))
      out.push({ id: `ngx-down-${r.key}`, level: 'warning', title: `${r.names[0]}: nothing listening`, detail: `nginx forwards it to a port where nothing runs on this server`, go: { page: 'nginx', site: r.key } });
    // HTTPS certificates: expired, about to, or not for this name (only domains that point here: others get no visitors)
    if (slow.certs)
      for (const r of rows) {
        if (notHere(dnsOf(r, slow.dns ?? null)?.verdict)) continue;
        const c = certOf(r, slow.certs);
        if (c.level !== 'bad' && c.level !== 'warn') continue;
        const urgent = c.label === 'expired' || c.label === 'wrong certificate' || (c.cert && c.cert.validTo - now < 7 * DAY);
        const kind = c.label.endsWith('days left') ? `expiring-${c.level}` : c.label.replace(/\W+/g, '-');
        out.push({ id: `ngx-cert-${r.key}-${kind}`, level: urgent ? 'critical' : 'warning', title: `${r.names[0]}: ${c.label === 'wrong certificate' ? c.label : `certificate ${c.label}`}`, detail: c.detail, go: { page: 'nginx', site: r.key } });
      }
    const away = rows.filter((r) => notHere(dnsOf(r, slow.dns ?? null)?.verdict));
    if (away.length)
      out.push({ id: `ngx-dns-${away.length}`, level: 'info', title: `${away.length} domain${away.length > 1 ? 's' : ''} point elsewhere`, detail: `${away.slice(0, 3).map((r) => r.names[0]).join(', ')}${away.length > 3 ? ' …' : ''}: these sites get no traffic here`, go: { page: 'nginx', nshow: 'dns' } });
  }

  // unused domains (only once counting has run 30 days, or old logs were imported)
  const u = slow.unused;
  if (u && u.sources.some((s) => s.kind === 'json') && u.since && u.since <= now - 30 * DAY) {
    const seen = new Map(u.hosts.map((x) => [x.host, x.okLast]));
    const idle = (u.domains ?? []).flatMap((d) => d.names).filter((n) => n !== '_' && !n.includes('*') && (seen.get(n) ?? 0) < now - 30 * DAY);
    if (idle.length) out.push({ id: `unused-${idle.length}`, level: 'info', title: `${idle.length} domains unused for 30 days`, detail: `${idle.slice(0, 3).join(', ')}${idle.length > 3 ? ' …' : ''}`, go: { page: 'requests', rtab: 'unused', rdays: '30' } });
  }
  return out;
}

/** On a hub: the alerts the hub works out itself, all the time (open ones). */
function hubAlerts(a: Agent): Alert[] {
  return (a.hub?.alerts ?? [])
    .filter((x) => !x.closed)
    .map((x) => ({ id: x.id, level: x.level, title: x.title, detail: x.detail, go: x.go ?? {}, server: x.server, since: x.since }));
}
