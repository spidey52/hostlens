// What this agent measures, on its way to the hub (outbox.ts); nothing is kept here. The hub stores it and makes the
// 5-minute, hourly and daily tiers itself.
//   samples   every 10 s: average RAM, peak RAM, average CPU, restart count per service and for the host ("@host")
//   disk      every disk's used space, each reading (every minute)
//   events    restarts, exits, stops, actions ... with the last error lines before a crash
//   folders   the nightly folder sizes
//   audit     who changed what on this server
//   req, req_seen, req_imported   API request counts from the nginx logs (requests.ts)
// Only the RAM growth check (growth.ts) keeps something: 10-minute RAM averages of the last hours, in memory.
import type { Outbox } from './outbox.js';
import { GROW_BUCKET_MS, GROW_WINDOW_MS } from './growth.js';

export interface Point {
  key: string;
  ramKb: number;
  cpu: number;
  restarts: number;
}

export interface EventRow {
  ts: number;
  svc: string;
  event: string;
  detail?: Record<string, unknown>;
}

const RAW_MS = 10_000;

/** Averages of the 1-second readings over 10 seconds. */
class Bucket {
  private at = 0;
  private acc = new Map<string, { n: number; ram: number; max: number; cpu: number; restarts: number }>();
  constructor(private flush: (ts: number, rows: [string, number, number, number, number][]) => void) {}

  add(ts: number, points: Point[]) {
    const b = Math.floor(ts / RAW_MS) * RAW_MS;
    if (this.at && b !== this.at) this.close();
    this.at = b;
    for (const p of points) {
      const a = this.acc.get(p.key) ?? { n: 0, ram: 0, max: 0, cpu: 0, restarts: 0 };
      a.n++;
      a.ram += p.ramKb;
      a.max = Math.max(a.max, p.ramKb);
      a.cpu += p.cpu;
      a.restarts = p.restarts;
      this.acc.set(p.key, a);
    }
  }

  close() {
    if (!this.at || !this.acc.size) return;
    const rows = [...this.acc].map(([k, a]) => [k, Math.round(a.ram / a.n), a.max, Math.round((a.cpu / a.n) * 10) / 10, a.restarts] as [string, number, number, number, number]);
    this.acc.clear();
    this.flush(this.at, rows);
  }
}

export class Feed {
  private raw: Bucket;
  // svc -> 10-minute bucket start -> RAM sum and count (the growth check's window only)
  private ram = new Map<string, Map<number, { n: number; sum: number }>>();
  private foldersDay: string | null = null;

  constructor(private outbox: Outbox) {
    this.raw = new Bucket((ts, rows) => this.outbox.push('samples', rows.map(([k, ram, max, cpu, restarts]) => [ts, k, ram, max, cpu, restarts])));
  }

  /** One reading of every service (and "@host"), every tick. */
  add(ts: number, points: Point[]) {
    this.raw.add(ts, points);
    const b = Math.floor(ts / GROW_BUCKET_MS) * GROW_BUCKET_MS;
    const cut = ts - GROW_WINDOW_MS - GROW_BUCKET_MS;
    for (const p of points) {
      if (p.key === '@host') continue;
      let m = this.ram.get(p.key);
      if (!m) this.ram.set(p.key, (m = new Map()));
      const a = m.get(b) ?? { n: 0, sum: 0 };
      a.n++;
      a.sum += p.ramKb;
      m.set(b, a);
      for (const k of m.keys()) if (k < cut) m.delete(k);
    }
  }

  /** 10-minute RAM averages since `from`, per service, oldest first (for growth.ts). */
  ramSeries(from: number): Map<string, [number, number][]> {
    const out = new Map<string, [number, number][]>();
    for (const [svc, m] of this.ram) {
      const pts = [...m]
        .filter(([t]) => t >= from)
        .sort((a, b) => a[0] - b[0])
        .map(([t, a]) => [t, Math.round(a.sum / a.n)] as [number, number]);
      if (pts.length) out.set(svc, pts);
    }
    for (const svc of out.keys()) if (!out.get(svc)!.length) out.delete(svc);
    return out;
  }

  /** A service gone for good: forget its RAM window. */
  forget(svc: string) {
    this.ram.delete(svc);
  }

  addDisks(ts: number, disks: { mount: string; usedKb: number; totalKb: number; inodesUsed: number; inodes: number }[]) {
    this.outbox.push('disk', disks.map((d) => [ts, d.mount, d.usedKb, d.totalKb, d.inodesUsed, d.inodes]));
  }

  event(row: EventRow) {
    this.outbox.push('events', [[row.ts, row.svc, row.event, row.detail ?? null]]);
  }

  addFolders(day: string, ts: number, rows: [string, number][]) {
    this.foldersDay = day;
    this.outbox.push('folders', rows.map(([p, kb]) => [day, ts, p, kb]));
  }

  /** The day of the last folder scan: this agent's own, or the hub's (it says so when the link comes up). */
  folderDay() {
    return this.foldersDay;
  }

  setFolderDay(day: string | null) {
    if (day && (!this.foldersDay || day > this.foldersDay)) this.foldersDay = day;
  }

  audit(row: Record<string, unknown>) {
    this.outbox.push('audit', [{ ts: Date.now(), ...row }]);
  }

  /** Request counts: additions per minute / hour / day, and each route's first / last call. */
  requests(rows: unknown[], seen: unknown[]) {
    this.outbox.push('req', rows);
    this.outbox.push('req_seen', seen);
  }

  requestsImported(at: number) {
    this.outbox.push('req_imported', [[at]]);
  }

  /** At shutdown: the 10 seconds under way. */
  close() {
    this.raw.close();
  }
}
