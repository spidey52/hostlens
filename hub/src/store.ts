// What the hub keeps of every server: the readings its agent pushes (ingest: each batch once, in one transaction),
// the 5-minute, hourly and daily tiers made from them (roll), and the answers the page asks for (history, disk
// history, events, folders, request counts, audit), all from Postgres. The agents keep nothing.
import crypto from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { Db } from './db.js';
import * as s from './schema.js';
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const RAW_MS = 10_000;
const ROLL_MS = 300_000;

export interface Keep {
  rawDays: number; // 10 s points and 1-minute disk readings
  days: number; // 5-minute points, events, folders
  hourlyDays: number;
  dailyDays: number;
  reqMinuteDays: number;
  reqHourDays: number;
  reqDayDays: number;
  auditDays: number;
}

export const DEFAULT_KEEP: Keep = { rawDays: 7, days: 90, hourlyDays: 365, dailyDays: 1825, reqMinuteDays: 7, reqHourDays: 90, reqDayDays: 1825, auditDays: 1825 };

// ---- what the agents push: {t:"data", id, stream, rows} (agent/src/feed.ts makes the rows in these shapes)

type Row = unknown[];
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v: unknown, max = 500) => String(v ?? '').slice(0, max);
/** Postgres takes no NUL character in text or jsonb ("GET /%00env" from a scanner, decoded): one would make it refuse
 *  the whole batch, which the agent then sends again forever. Every string in a batch gets U+FFFD in its place. */
const noNul = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.includes('\u0000') ? v.replace(/\u0000/g, '\ufffd') : v
    : Array.isArray(v)
      ? v.map(noNul)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [noNul(k), noNul(x)]))
        : v;

/** Rows as VALUES (...), (...): each row's values already as SQL. */
const values = (rows: SQL[][]) => sql.join(rows.map((r) => sql`(${sql.join(r, sql`, `)})`), sql`, `);
const json = (v: unknown) => (v == null ? sql`NULL` : sql`${JSON.stringify(v)}::jsonb`);

export const STREAMS = new Set(['samples', 'disk', 'events', 'folders', 'req', 'req_seen', 'req_imported', 'audit']);
const TIER: Record<string, string> = { m: 'req_1m', h: 'req_1h', d: 'req_1d' };

/** The time ranges with new readings since the tiers were last made, per server. */
type Dirty = { samples?: [number, number]; disk?: [number, number] };

export class Store {
  private dirty = new Map<string, Dirty>();

  constructor(
    readonly db: Db,
    readonly keep: Keep,
  ) {}

  private exec<T = Record<string, any>>(q: SQL) {
    return this.db.execute(q).then((r) => r.rows as T[]);
  }

  private mark(serverId: string, kind: keyof Dirty, ts: number[]) {
    if (!ts.length) return;
    const d = this.dirty.get(serverId) ?? {};
    const lo = Math.min(...ts);
    const hi = Math.max(...ts);
    const r = d[kind];
    d[kind] = r ? [Math.min(r[0], lo), Math.max(r[1], hi)] : [lo, hi];
    this.dirty.set(serverId, d);
  }

  /** One batch from an agent: stored once (false: it was stored before, only the ack was lost). */
  async ingest(serverId: string, server: string, id: string, stream: string, rows: unknown[]): Promise<boolean> {
    if (!STREAMS.has(stream)) throw new Error(`unknown stream ${stream}`);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('a batch id is a uuid');
    const marks: [keyof Dirty, number[]][] = [];
    const fresh = await this.db.transaction(async (tx) => {
      const r = await tx.execute(sql`INSERT INTO batches (server_id, id, ts) VALUES (${serverId}, ${id}, ${Date.now()}) ON CONFLICT DO NOTHING RETURNING id`);
      if (!r.rows.length) return false;
      for (let i = 0; i < rows.length; i += 1000) await this.put(tx, serverId, server, id, stream, rows.slice(i, i + 1000).map(noNul) as Row[], i, marks);
      return true;
    });
    if (fresh) for (const [k, ts] of marks) this.mark(serverId, k, ts);
    return fresh;
  }

  private async put(tx: Tx, serverId: string, server: string, batch: string, stream: string, rows: Row[], at: number, marks: [keyof Dirty, number[]][]) {
    if (!rows.length) return;
    const sid = sql`${serverId}::uuid`;
    switch (stream) {
      case 'samples': {
        // [ts, svc, ram_kb, ram_max_kb, cpu, restarts]
        const ok = rows.filter((r) => num(r[0]) && r[1]);
        if (!ok.length) return;
        await tx.execute(sql`INSERT INTO samples (server_id, ts, svc, ram_kb, ram_max_kb, cpu, restarts) VALUES ${values(ok.map((r) => [sid, sql`${num(r[0])}`, sql`${str(r[1])}`, sql`${num(r[2])}`, sql`${num(r[3])}`, sql`${num(r[4])}`, sql`${num(r[5])}`]))} ON CONFLICT DO NOTHING`);
        marks.push(['samples', ok.map((r) => num(r[0])!)]);
        return;
      }
      case 'disk': {
        // [ts, mount, used_kb, total_kb, inodes_used, inodes]
        const ok = rows.filter((r) => num(r[0]) && r[1]);
        if (!ok.length) return;
        await tx.execute(sql`INSERT INTO disk (server_id, ts, mount, used_kb, total_kb, inodes_used, inodes) VALUES ${values(ok.map((r) => [sid, sql`${num(r[0])}`, sql`${str(r[1])}`, sql`${num(r[2])}`, sql`${num(r[3])}`, sql`${num(r[4])}`, sql`${num(r[5])}`]))} ON CONFLICT DO NOTHING`);
        marks.push(['disk', ok.map((r) => num(r[0])!)]);
        return;
      }
      case 'events': {
        // [ts, svc, event, detail]
        const ok = rows.filter((r) => num(r[0]) && r[1] && r[2]);
        if (!ok.length) return;
        await tx.execute(sql`INSERT INTO events (server_id, ts, svc, event, detail) VALUES ${values(ok.map((r) => [sid, sql`${num(r[0])}`, sql`${str(r[1])}`, sql`${str(r[2], 60)}`, json(r[3])]))} ON CONFLICT DO NOTHING`);
        return;
      }
      case 'folders': {
        // [day, ts, path, kb]; the same folder and day once per statement (ON CONFLICT cannot touch a row twice), the last wins
        const one = new Map<string, Row>();
        for (const r of rows) if (/^\d{4}-\d\d-\d\d$/.test(String(r[0])) && r[2]) one.set(`${str(r[2], 4000)}|${r[0]}`, r);
        const ok = [...one.values()];
        if (!ok.length) return;
        await tx.execute(sql`INSERT INTO folders (server_id, day, ts, path, kb) VALUES ${values(ok.map((r) => [sid, sql`${String(r[0])}`, sql`${num(r[1])}`, sql`${str(r[2], 4000)}`, sql`${num(r[3])}`]))}
          ON CONFLICT (server_id, path, day) DO UPDATE SET ts = excluded.ts, kb = excluded.kb`);
        return;
      }
      case 'req': {
        // [tier m|h|d, ts, host, route, n, s2, s3, s4, s5, bytes, rt_ms, rt_max, rt_n]: additions to the counts
        for (const [tier, table] of Object.entries(TIER)) {
          // the same period, domain and route once per statement (ON CONFLICT cannot touch a row twice)
          const sum = new Map<string, Row>();
          for (const r of rows) {
            if (r[0] !== tier || !num(r[1])) continue;
            const k = `${r[1]}|${r[2]}|${r[3]}`;
            const p = sum.get(k);
            if (!p) sum.set(k, [...r]);
            else for (let i = 4; i <= 12; i++) p[i] = i === 11 ? Math.max(num(p[i]) ?? 0, num(r[i]) ?? 0) : (num(p[i]) ?? 0) + (num(r[i]) ?? 0);
          }
          if (!sum.size) continue;
          const T = sql.identifier(table);
          await tx.execute(sql`INSERT INTO ${T} AS t (server_id, ts, host, route, n, s2, s3, s4, s5, bytes, rt_ms, rt_max, rt_n)
            VALUES ${values([...sum.values()].map((r) => [sid, sql`${num(r[1])}`, sql`${str(r[2], 300)}`, sql`${str(r[3])}`, ...[4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => sql`${num(r[i]) ?? 0}`)]))}
            ON CONFLICT (server_id, host, route, ts) DO UPDATE SET n = COALESCE(t.n, 0) + excluded.n, s2 = COALESCE(t.s2, 0) + excluded.s2, s3 = COALESCE(t.s3, 0) + excluded.s3,
              s4 = COALESCE(t.s4, 0) + excluded.s4, s5 = COALESCE(t.s5, 0) + excluded.s5, bytes = COALESCE(t.bytes, 0) + excluded.bytes, rt_ms = COALESCE(t.rt_ms, 0) + excluded.rt_ms,
              rt_max = GREATEST(t.rt_max, excluded.rt_max), rt_n = COALESCE(t.rt_n, 0) + excluded.rt_n`);
        }
        return;
      }
      case 'req_seen': {
        // [host, route, first, last, ok_last, n]
        const sum = new Map<string, Row>();
        for (const r of rows) {
          const k = `${r[0]}|${r[1]}`;
          const p = sum.get(k);
          if (!p) sum.set(k, [...r]);
          else {
            p[2] = Math.min(num(p[2]) ?? Infinity, num(r[2]) ?? Infinity);
            p[3] = Math.max(num(p[3]) ?? 0, num(r[3]) ?? 0);
            p[4] = Math.max(num(p[4]) ?? 0, num(r[4]) ?? 0) || null;
            p[5] = (num(p[5]) ?? 0) + (num(r[5]) ?? 0);
          }
        }
        await tx.execute(sql`INSERT INTO req_seen AS t (server_id, host, route, first, last, ok_last, n)
          VALUES ${values([...sum.values()].map((r) => [sid, sql`${str(r[0], 300)}`, sql`${str(r[1])}`, sql`${num(r[2])}`, sql`${num(r[3])}`, sql`${num(r[4])}`, sql`${num(r[5]) ?? 0}`]))}
          ON CONFLICT (server_id, host, route) DO UPDATE SET first = LEAST(t.first, excluded.first), last = GREATEST(t.last, excluded.last),
            ok_last = GREATEST(t.ok_last, excluded.ok_last), n = COALESCE(t.n, 0) + excluded.n`);
        return;
      }
      case 'req_imported': {
        const at = num(rows[0]?.[0]);
        if (at) await tx.execute(sql`UPDATE servers SET requests_imported = ${at} WHERE id = ${serverId}`);
        return;
      }
      case 'audit': {
        // {ts, user, role, ip, t, ...}: one row each
        const ok = rows.filter((r): r is any => !!r && typeof r === 'object' && !Array.isArray(r));
        if (!ok.length) return;
        await tx.execute(sql`INSERT INTO audit (server_id, server, ts, "user", role, t, data, hash) VALUES ${values(
          ok.map((o, i) => {
            const { ts, user, role, t, ...data } = o;
            return [sid, sql`${server}`, sql`${num(ts) ?? Date.now()}`, sql`${user == null ? null : str(user, 100)}`, sql`${role == null ? null : str(role, 20)}`, sql`${str(t ?? '?', 60)}`, json(data), sql`${`${batch}:${at + i}`}`];
          }),
        )} ON CONFLICT DO NOTHING`);
        return;
      }
    }
  }

  // ---- the tiers: 5-minute from the 10-second points (1-minute disk readings), hourly and daily from the 5-minute
  // ones; hours and days start at the server's own midnight. Made again for every period that got new readings.

  /** Make the tiers for what came in since last time (every minute). offOf: the server's time zone offset in ms. */
  async roll(offOf: (serverId: string) => number) {
    const work = [...this.dirty];
    this.dirty.clear();
    for (const [serverId, d] of work) {
      const off = offOf(serverId);
      try {
        if (d.samples) await this.rollSamples(serverId, off, d.samples[0], d.samples[1]);
        if (d.disk) await this.rollDisk(serverId, off, d.disk[0], d.disk[1]);
      } catch (e) {
        console.error('[roll]', (e as Error).message);
        const back = this.dirty.get(serverId) ?? {};
        for (const k of ['samples', 'disk'] as const) if (d[k]) back[k] = back[k] ? [Math.min(back[k]![0], d[k]![0]), Math.max(back[k]![1], d[k]![1])] : d[k];
        this.dirty.set(serverId, back);
      }
    }
  }

  /** After a start: the last two hours again (what came in just before a restart). */
  markRecent(serverIds: string[]) {
    const now = Date.now();
    for (const id of serverIds) {
      this.mark(id, 'samples', [now - 2 * HOUR, now]);
      this.mark(id, 'disk', [now - 2 * HOUR, now]);
    }
  }

  private range(lo: number, hi: number, size: number, off: number) {
    const from = Math.floor((lo + off) / size) * size - off;
    const to = Math.floor((hi + off) / size) * size - off + size;
    // not before the first whole period still in the raw readings: a period made again from part of them would
    // overwrite its full figures
    const first = Math.ceil((Date.now() - this.keep.rawDays * DAY + off) / size) * size - off;
    return [Math.max(from, first), to] as const;
  }

  private async rollSamples(serverId: string, off: number, lo: number, hi: number) {
    const [f5, t5] = this.range(lo, hi, ROLL_MS, 0);
    if (f5 >= t5) return;
    await this.db.execute(sql`INSERT INTO samples_5m (server_id, svc, ts, ram_kb, ram_max_kb, cpu, restarts)
      SELECT server_id, svc, (ts / ${ROLL_MS}) * ${ROLL_MS}, AVG(ram_kb)::bigint, MAX(ram_max_kb), AVG(cpu), MAX(restarts)
      FROM samples WHERE server_id = ${serverId} AND ts >= ${f5} AND ts < ${t5} GROUP BY server_id, svc, 3
      ON CONFLICT (server_id, svc, ts) DO UPDATE SET ram_kb = excluded.ram_kb, ram_max_kb = excluded.ram_max_kb, cpu = excluded.cpu, restarts = excluded.restarts`);
    for (const [table, size] of [['samples_1h', HOUR], ['samples_1d', DAY]] as const) {
      const from = Math.floor((f5 + off) / size) * size - off;
      const to = Math.floor((t5 - 1 + off) / size) * size - off + size;
      await this.db.execute(sql`INSERT INTO ${sql.identifier(table)} (server_id, svc, ts, ram_kb, ram_max_kb, cpu, cpu_max, restarts)
        SELECT server_id, svc, ${period(size, off)}, AVG(ram_kb)::bigint, MAX(ram_max_kb), AVG(cpu), MAX(cpu), MAX(restarts)
        FROM samples_5m WHERE server_id = ${serverId} AND ts >= ${from} AND ts < ${to} GROUP BY server_id, svc, 3
        ON CONFLICT (server_id, svc, ts) DO UPDATE SET ram_kb = excluded.ram_kb, ram_max_kb = excluded.ram_max_kb, cpu = excluded.cpu, cpu_max = excluded.cpu_max, restarts = excluded.restarts`);
    }
  }

  private async rollDisk(serverId: string, off: number, lo: number, hi: number) {
    const [f5, t5] = this.range(lo, hi, ROLL_MS, 0);
    if (f5 >= t5) return;
    await this.db.execute(sql`INSERT INTO disk_5m (server_id, mount, ts, used_kb, total_kb, inodes_used, inodes)
      SELECT server_id, mount, (ts / ${ROLL_MS}) * ${ROLL_MS}, AVG(used_kb)::bigint, MAX(total_kb), AVG(inodes_used)::bigint, MAX(inodes)
      FROM disk WHERE server_id = ${serverId} AND ts >= ${f5} AND ts < ${t5} GROUP BY server_id, mount, 3
      ON CONFLICT (server_id, mount, ts) DO UPDATE SET used_kb = excluded.used_kb, total_kb = excluded.total_kb, inodes_used = excluded.inodes_used, inodes = excluded.inodes`);
    for (const [table, size] of [['disk_1h', HOUR], ['disk_1d', DAY]] as const) {
      const from = Math.floor((f5 + off) / size) * size - off;
      const to = Math.floor((t5 - 1 + off) / size) * size - off + size;
      await this.db.execute(sql`INSERT INTO ${sql.identifier(table)} (server_id, mount, ts, used_kb, total_kb, inodes_used, inodes)
        SELECT server_id, mount, ${period(size, off)}, AVG(used_kb)::bigint, MAX(total_kb), AVG(inodes_used)::bigint, MAX(inodes)
        FROM disk_5m WHERE server_id = ${serverId} AND ts >= ${from} AND ts < ${to} GROUP BY server_id, mount, 3
        ON CONFLICT (server_id, mount, ts) DO UPDATE SET used_kb = excluded.used_kb, total_kb = excluded.total_kb, inodes_used = excluded.inodes_used, inodes = excluded.inodes`);
    }
  }

  /** When each disk fills up at the rate of the last 7 days (hourly averages; at least 6 hours of them). */
  async forecasts(serverId: string, avail: Map<string, number>) {
    const rows = await this.exec(sql`SELECT mount, ts, used_kb FROM disk_1h WHERE server_id = ${serverId} AND ts >= ${Date.now() - 7 * DAY} ORDER BY mount, ts`);
    const by = new Map<string, [number, number][]>();
    for (const r of rows) (by.get(r.mount) ?? by.set(r.mount, []).get(r.mount)!).push([Number(r.ts), Number(r.used_kb)]);
    const out = new Map<string, { kbPerDay: number; daysLeft: number | null; days: number }>();
    for (const [mount, pts] of by) {
      if (pts.length < 6) continue;
      const kbPerDay = Math.round(slope(pts) * DAY);
      const left = avail.get(mount);
      const days = Math.round(((pts[pts.length - 1][0] - pts[0][0]) / DAY) * 10) / 10;
      out.set(mount, { kbPerDay, daysLeft: kbPerDay > 1024 && left != null ? Math.round((left / kbPerDay) * 10) / 10 : null, days });
    }
    return out;
  }

  /** The day of a server's last folder scan (the agent scans once a day). */
  async foldersDay(serverId: string) {
    const [r] = await this.exec<{ day: string | null }>(sql`SELECT MAX(day) AS day FROM folders WHERE server_id = ${serverId}`);
    return r?.day ?? null;
  }

  /** When counting began on a server (its first request seen), and when its old logs were imported. */
  async requestsSince(serverId: string) {
    const [r] = await this.exec(sql`SELECT (SELECT MIN(first) FROM req_seen WHERE server_id = ${serverId}) AS first, requests_imported FROM servers WHERE id = ${serverId}`);
    return { first: r?.first == null ? null : Number(r.first), imported: r?.requests_imported == null ? null : Number(r.requests_imported) };
  }

/** A change made on the hub itself (users, servers). */
  async hubAudit(user: string | null, role: string | null, t: string, data: Record<string, unknown>) {
    await this.db
      .insert(s.audit)
      .values({ serverId: null, server: null, ts: Date.now(), user, role, t, data, hash: crypto.randomBytes(12).toString('base64url') })
      .catch((e: Error) => console.error('[audit]', e.message));
  }

  // ---- answering the page, from what is stored

  private tier(tiers: { table: string; unit: number; keep: number }[], from: number, want: number) {
    const now = Date.now();
    for (let i = 0; i < tiers.length - 1; i++) {
      const t = tiers[i];
      if (from >= now - t.keep * DAY - t.unit && want < tiers[i + 1].unit) return t;
    }
    return tiers[tiers.length - 1];
  }

  async history(serverId: string, off: number, from: number, to: number, svc: string | undefined, points: number) {
    const want = Math.max(to - from, 1) / Math.max(points, 1);
    const k = this.keep;
    const t = this.tier(
      [
        { table: 'samples', unit: RAW_MS, keep: k.rawDays },
        { table: 'samples_5m', unit: ROLL_MS, keep: k.days },
        { table: 'samples_1h', unit: HOUR, keep: k.hourlyDays },
        { table: 'samples_1d', unit: DAY, keep: k.dailyDays },
      ],
      from,
      want,
    );
    const bucket = niceBucket(want, t.unit);
    const f = svc ? sql`AND svc = ${svc}` : sql``;
    const rolledUp = t.table === 'samples_1h' || t.table === 'samples_1d';
    const src = rolledUp
      ? sql`SELECT ts, svc, ram_kb, ram_max_kb, cpu, cpu_max, restarts FROM ${sql.identifier(t.table)} WHERE server_id = ${serverId} AND ts BETWEEN ${from} AND ${to} ${f}`
      : sql`SELECT ts, svc, ram_kb, ram_max_kb, cpu, cpu AS cpu_max, restarts FROM ${sql.identifier(t.table)} WHERE server_id = ${serverId} AND ts BETWEEN ${from} AND ${to} ${f}`;
    const rows = await this.exec(
      sql`SELECT ${period(bucket, off)} AS t, svc, AVG(ram_kb)::bigint AS ram, MAX(ram_max_kb) AS max, ROUND(AVG(cpu)::numeric, 1) AS cpu, MAX(restarts) AS r, ROUND(MAX(cpu_max)::numeric, 1) AS cpumax
          FROM (${src}) x GROUP BY svc, 1 ORDER BY svc, 1`,
    );
    const series: Record<string, [number, number, number, number, number, number][]> = {};
    for (const r of rows) (series[r.svc] ??= []).push([Number(r.t), Number(r.ram), Number(r.max), Number(r.cpu), Number(r.r), Number(r.cpumax)]);
    return { bucket, series };
  }

  async diskHistory(serverId: string, off: number, mount: string, from: number, to: number, points: number) {
    const want = Math.max(to - from, 1) / Math.max(points, 1);
    const k = this.keep;
    const t = this.tier(
      [
        { table: 'disk', unit: MIN, keep: k.rawDays },
        { table: 'disk_5m', unit: ROLL_MS, keep: k.days },
        { table: 'disk_1h', unit: HOUR, keep: k.hourlyDays },
        { table: 'disk_1d', unit: DAY, keep: k.dailyDays },
      ],
      from,
      want,
    );
    const bucket = niceBucket(want, t.unit);
    const src = sql`SELECT ts, used_kb, total_kb FROM ${sql.identifier(t.table)} WHERE server_id = ${serverId} AND mount = ${mount} AND ts BETWEEN ${from} AND ${to}`;
    const rows = await this.exec(sql`SELECT ${period(bucket, off)} AS t, AVG(used_kb)::bigint AS used, MAX(total_kb) AS total FROM (${src}) x GROUP BY 1 ORDER BY 1`);
    return { bucket, points: rows.map((r) => [Number(r.t), Number(r.used), Number(r.total)] as [number, number, number]) };
  }

  async events(serverId: string, from: number, to: number, svc: string | undefined, limit: number) {
    const rows = await this.exec(
      sql`SELECT ts, svc, event, detail FROM events WHERE server_id = ${serverId} AND ts BETWEEN ${from} AND ${to} ${svc ? sql`AND svc = ${svc}` : sql``} ORDER BY ts DESC LIMIT ${limit}`,
    );
    return rows.map((r) => ({ ts: Number(r.ts), svc: r.svc, event: r.event, detail: r.detail ?? undefined }));
  }

  async folders(serverId: string) {
    const [last] = await this.exec(sql`SELECT day, MAX(ts) AS ts FROM folders WHERE server_id = ${serverId} AND day = (SELECT MAX(day) FROM folders WHERE server_id = ${serverId}) GROUP BY day`);
    if (!last?.day) return null;
    const before = async (days: number) => {
      const d = new Date(`${last.day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - days);
      const [r] = await this.exec(sql`SELECT MAX(day) AS day FROM folders WHERE server_id = ${serverId} AND day <= ${d.toISOString().slice(0, 10)}`);
      if (!r?.day) return null;
      return new Map((await this.exec(sql`SELECT path, kb FROM folders WHERE server_id = ${serverId} AND day = ${r.day}`)).map((x) => [x.path as string, Number(x.kb)]));
    };
    const d1 = await before(1);
    const d7 = await before(7);
    const rows = (await this.exec(sql`SELECT path, kb FROM folders WHERE server_id = ${serverId} AND day = ${last.day} ORDER BY kb DESC`)).map((r) => ({
      path: r.path as string,
      kb: Number(r.kb),
      kb1: d1?.get(r.path) ?? null,
      kb7: d7?.get(r.path) ?? null,
    }));
    const [n] = await this.exec(sql`SELECT COUNT(DISTINCT day)::int AS n FROM folders WHERE server_id = ${serverId}`);
    return { day: last.day as string, ts: Number(last.ts), rows, days: n.n as number };
  }

  async requests(serverId: string, off: number, from: number, to: number, host: string | null, points = 120) {
    const k = this.keep;
    const span = Math.max(MIN, to - from);
    const t = span <= 2 * DAY && from >= Date.now() - k.reqMinuteDays * DAY ? 'req_1m' : span <= 120 * DAY && from >= Date.now() - k.reqHourDays * DAY ? 'req_1h' : 'req_1d';
    const unit = t === 'req_1m' ? MIN : t === 'req_1h' ? HOUR : DAY;
    const nice = [MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY];
    const bucket = nice.find((b) => b >= unit && b >= span / points) ?? 30 * DAY;
    const T = sql.identifier(t);
    const hf = host !== null ? sql`AND host = ${host}` : sql``;
    const series = await this.exec(
      sql`SELECT ${period(bucket, off)} AS t, SUM(n) AS n, SUM(s4) AS s4, SUM(s5) AS s5, SUM(rt_ms) AS rt, SUM(rt_n) AS rtn FROM ${T} WHERE server_id = ${serverId} AND ts >= ${from} AND ts <= ${to} ${hf} GROUP BY 1 ORDER BY 1`,
    );
    const hosts = await this.exec(
      sql`SELECT host, SUM(n) AS n, SUM(s4) AS s4, SUM(s5) AS s5, SUM(bytes) AS bytes, SUM(rt_ms) AS rt, SUM(rt_n) AS rtn, MAX(rt_max) AS rtmax FROM ${T} WHERE server_id = ${serverId} AND ts >= ${from} AND ts <= ${to} GROUP BY host ORDER BY 2 DESC`,
    );
    const routes = await this.exec(
      sql`SELECT r.host, r.route, SUM(r.n) AS n, SUM(r.s4) AS s4, SUM(r.s5) AS s5, SUM(r.bytes) AS bytes, SUM(r.rt_ms) AS rt, SUM(r.rt_n) AS rtn, MAX(r.rt_max) AS rtmax, MAX(sn.last) AS last
          FROM ${T} r LEFT JOIN req_seen sn ON sn.server_id = r.server_id AND sn.host = r.host AND sn.route = r.route
          WHERE r.server_id = ${serverId} AND r.ts >= ${from} AND r.ts <= ${to} ${host !== null ? sql`AND r.host = ${host}` : sql``}
          GROUP BY r.host, r.route ORDER BY 3 DESC LIMIT 300`,
    );
    const n = (v: unknown) => (v == null ? 0 : Number(v));
    const avg = (rt: unknown, c: unknown) => (n(c) ? Math.round(n(rt) / n(c)) : null);
    return {
      bucket,
      series: series.map((r) => [Number(r.t), n(r.n), n(r.s4), n(r.s5), avg(r.rt, r.rtn)]),
      hosts: hosts.map((r) => ({ host: r.host, n: n(r.n), s4: n(r.s4), s5: n(r.s5), bytes: n(r.bytes), avgMs: avg(r.rt, r.rtn), maxMs: n(r.rtn) ? n(r.rtmax) : null })),
      routes: routes.map((r) => ({ host: r.host, route: r.route, n: n(r.n), s4: n(r.s4), s5: n(r.s5), bytes: n(r.bytes), avgMs: avg(r.rt, r.rtn), maxMs: n(r.rtn) ? n(r.rtmax) : null, last: r.last == null ? null : Number(r.last) })),
    };
  }

  async unused(serverId: string, days: number) {
    const cutoff = Date.now() - days * DAY;
    const hosts = await this.exec(sql`SELECT host, MAX(last) AS last, MAX(ok_last) AS ok_last, SUM(n) AS n FROM req_seen WHERE server_id = ${serverId} GROUP BY host`);
    const routes = await this.exec(
      sql`SELECT host, route, last, ok_last, n FROM req_seen WHERE server_id = ${serverId} AND route NOT IN ('(not found)', '(other)') AND COALESCE(ok_last, 0) < ${cutoff} ORDER BY host, COALESCE(ok_last, 0) LIMIT 2000`,
    );
    const v = (x: unknown) => (x == null ? null : Number(x));
    return {
      hosts: hosts.map((h) => ({ host: h.host, last: v(h.last), okLast: v(h.ok_last), n: Number(h.n ?? 0) })),
      routes: routes.map((r) => ({ host: r.host, route: r.route, last: v(r.last), okLast: v(r.ok_last), n: Number(r.n ?? 0) })),
    };
  }

  /** Who changed what, newest first: on every server (or one) and on the hub itself. */
  async audit(limit: number, serverId?: string) {
    const rows = await this.exec(
      sql`SELECT ts, "user", role, t, data, COALESCE(server, 'hub') AS server FROM audit ${serverId ? sql`WHERE server_id = ${serverId}` : sql``} ORDER BY ts DESC, id DESC LIMIT ${limit}`,
    );
    return rows.map((r) => ({ ...(r.data ?? {}), ts: Number(r.ts), user: r.user, role: r.role, t: r.t, server: r.server }));
  }

  /** Drop what is older than kept (every hour). */
  async sweep() {
    const now = Date.now();
    const k = this.keep;
    const jobs: [string, number][] = [
      ['samples', k.rawDays],
      ['disk', k.rawDays],
      ['samples_5m', k.days],
      ['disk_5m', k.days],
      ['events', k.days],
      ['folders', k.days],
      ['samples_1h', k.hourlyDays],
      ['disk_1h', k.hourlyDays],
      ['samples_1d', k.dailyDays],
      ['disk_1d', k.dailyDays],
      ['req_1m', k.reqMinuteDays],
      ['req_1h', k.reqHourDays],
      ['req_1d', k.reqDayDays],
      ['audit', k.auditDays],
    ];
    for (const [t, days] of jobs) {
      try {
        await this.db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ts < ${now - days * DAY}`);
      } catch (e) {
        console.error(`[sweep] ${t}:`, (e as Error).message);
      }
    }
    await this.db.execute(sql`DELETE FROM alerts WHERE closed IS NOT NULL AND closed < ${now - k.days * DAY}`).catch(() => {});
    await this.db.execute(sql`DELETE FROM batches WHERE ts < ${now - 8 * DAY}`).catch((e: Error) => console.error('[sweep] batches:', e.message));
  }
}

// hours and days start at the server's own midnight: `off` is its time zone offset in ms
const period = (size: number, off: number) => sql.raw(`(((ts + ${Math.trunc(off)}) / ${size}) * ${size} - ${Math.trunc(off)})`);
const NICE = [10e3, 20e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1200e3, 1800e3, 3600e3, 7200e3, 3 * 3600e3, 4 * 3600e3, 6 * 3600e3, 12 * 3600e3, 86400e3, 2 * 86400e3, 7 * 86400e3, 14 * 86400e3, 30 * 86400e3];
const niceBucket = (want: number, unit: number) => NICE.find((n) => n >= want && n >= unit && n % unit === 0) ?? Math.ceil(want / unit) * unit;

/** Least-squares slope of [x, y] points (per x unit). */
function slope(pts: [number, number][]) {
  const n = pts.length;
  const x0 = pts[0][0];
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pts) {
    const dx = x - x0;
    sx += dx;
    sy += y;
    sxx += dx * dx;
    sxy += dx * y;
  }
  const d = n * sxx - sx * sx;
  return d ? (n * sxy - sx * sy) / d : 0;
}
