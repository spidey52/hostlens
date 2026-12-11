// Needs a Postgres: TEST_DATABASE_URL=postgres://... npm test (skipped without it). Uses its own schema-less
// database as given, so point it at a scratch database, never the real one.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { HubAuth } from './auth.js';
import { migrateDb, openDb } from './db.js';
import { Fleet } from './links.js';
import { DEFAULT_KEEP, Store } from './store.js';

const url = process.env.TEST_DATABASE_URL;

test('hub store: pushed batches stored once, tiers made, answers', { skip: !url && 'TEST_DATABASE_URL not set' }, async () => {
  const db = openDb(url!);
  try {
    await migrateDb(db);
    const store = new Store(db, DEFAULT_KEEP);
    const fleet = new Fleet(db, store, 'test-hub');
    const name = `t${Date.now()}`;
    // joining: the hub's token adds the server; a wrong token is refused
    const tok = await fleet.joinToken();
    assert.match(tok.token, /^hlt_/);
    await assert.rejects(fleet.register('hlt_wrong', name, '127.0.0.1'));
    const { key, server } = await fleet.register(tok.token, name, '127.0.0.1');
    assert.match(key, /^hlj_/);
    const again = await fleet.register(tok.token, name, '127.0.0.1'); // the same name, down: same server, new key
    assert.equal(again.server.id, server.id);
    const id = () => crypto.randomUUID();
    const now = Date.now() - 20 * 60_000;
    const t0 = Math.floor(now / 300_000) * 300_000;
    // a batch sent twice (lost ack) is stored once
    const rows = [0, 1, 2].flatMap((i) => [[t0 + i * 10_000, 'api', 1000 + i * 10, 1100 + i, 5, 0], [t0 + i * 10_000, '@host', 9000, 9100, 20, 0]]);
    const b1 = id();
    assert.equal(await store.ingest(server.id, name, b1, 'samples', rows), true);
    assert.equal(await store.ingest(server.id, name, b1, 'samples', rows), false);
    const h = await store.history(server.id, 0, t0 - 1, t0 + 30_000, undefined, 600);
    assert.equal(h.series.api.length, 3);
    assert.equal(h.series.api[2][1], 1020);
    // the tiers: 5-minute average from the 10-second points, hourly from those (IST: hours start at :30 UTC)
    await store.roll(() => 330 * 60_000);
    const [p5] = (await db.execute(sql`SELECT ram_kb, ram_max_kb FROM samples_5m WHERE server_id = ${server.id} AND svc = 'api' AND ts = ${t0}`)).rows as any[];
    assert.equal(Number(p5.ram_kb), 1010);
    assert.equal(Number(p5.ram_max_kb), 1102);
    const [p1h] = (await db.execute(sql`SELECT ts, ram_kb, cpu_max FROM samples_1h WHERE server_id = ${server.id} AND svc = 'api'`)).rows as any[];
    assert.equal((Number(p1h.ts) + 330 * 60_000) % 3_600_000, 0);
    assert.equal(Number(p1h.ram_kb), 1010);
    // disks: tiers and the fill-up forecast
    const d0 = t0 - 10 * 3_600_000;
    const disk = Array.from({ length: 11 }, (_, i) => [d0 + i * 3_600_000, '/', 1_000_000 + i * 100_000, 10_000_000, 5, 100]);
    await store.ingest(server.id, name, id(), 'disk', disk);
    await store.roll(() => 0);
    const f = (await store.forecasts(server.id, new Map([['/', 4_800_000]]))).get('/');
    assert.ok(f);
    assert.equal(Math.round(f!.kbPerDay / 1000), 2400); // 100 MB an hour
    assert.equal(f!.daysLeft, 2);
    // events: the same one twice is one row
    await store.ingest(server.id, name, id(), 'events', [[t0, 'api', 'restart', { by: 'x' }], [t0, 'api', 'restart', { by: 'x' }]]);
    const ev = await store.events(server.id, 0, Date.now(), 'api', 10);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].detail.by, 'x');
    // audit rows
    await store.ingest(server.id, name, id(), 'audit', [{ ts: t0, user: 'a@hub', role: 'admin', t: 'action', svc: 'api' }]);
    const audit = await store.audit(10, server.id);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].svc, 'api');
    // request counts are additions: two batches for the same minute add up; seen keeps first / last
    const m = Math.floor(now / 60_000) * 60_000;
    await store.ingest(server.id, name, id(), 'req', [['m', m, 'a.example', '/x', 10, 9, 0, 0, 1, 100, 500, 90, 10]]);
    await store.ingest(server.id, name, id(), 'req', [['m', m, 'a.example', '/x', 2, 1, 0, 1, 0, 20, 100, 95, 2], ['h', m, 'a.example', '/x', 12, 10, 0, 1, 1, 120, 600, 95, 12]]);
    await store.ingest(server.id, name, id(), 'req_seen', [['a.example', '/x', m + 5, m + 9, m + 8, 10]]);
    await store.ingest(server.id, name, id(), 'req_seen', [['a.example', '/x', m + 1, m + 7, null, 2]]);
    const r = await store.requests(server.id, 0, m - 1, m + 60_000, null);
    assert.equal(r.hosts[0].n, 12);
    assert.equal(r.routes[0].avgMs, 50);
    assert.equal(r.routes[0].maxMs, 95);
    assert.equal(r.routes[0].last, m + 9);
    await store.ingest(server.id, name, id(), 'req_imported', [[m]]);
    assert.deepEqual(await store.requestsSince(server.id), { first: m + 1, imported: m });
    // a NUL in a path (a scanner's /%00env, decoded) is stored, not refused with the whole batch
    assert.equal(await store.ingest(server.id, name, id(), 'req', [['m', m, 'a.example', '/\u0000env', 1, 0, 0, 1, 0, 0, 0, 0, 0]]), true);
    assert.equal(await store.ingest(server.id, name, id(), 'req_seen', [['a.example', '/\u0000env', m, m, null, 1]]), true);
    assert.equal(await store.ingest(server.id, name, id(), 'events', [[m, 'api', 'restart', { note: 'a\u0000b' }]]), true);
    await store.ingest(server.id, name, id(), 'folders', [['2026-12-10', m, '/var/log', 100]]);
    assert.equal(await store.foldersDay(server.id), '2026-12-10');
    await assert.rejects(store.ingest(server.id, name, id(), 'nope', []));
    // users: first is admin, password check, sessions
    const auth = new HubAuth(db);
    if ((await auth.count()) === 0) {
      await auth.setUser('first-admin', 'long-enough-pw', 'viewer');
      assert.equal((await auth.byName('first-admin'))?.role, 'admin'); // the first user is always an admin
    }
    const u = `u${Date.now()}`;
    await auth.setUser(u, 'long-enough-pw', 'viewer');
    const who = await auth.check(u, 'long-enough-pw');
    assert.ok(who);
    assert.equal(await auth.check(u, 'wrong-password'), null);
    const s = await auth.newSession(who!.userId);
    assert.equal((await auth.session(s))?.user, u);
    await auth.endSession(s);
    assert.equal(await auth.session(s), null);
    await auth.remove(u);
    assert.ok(await fleet.remove(name));
    const [left] = (await db.execute(sql`SELECT COUNT(*)::int AS n FROM samples WHERE server_id = ${server.id}`)).rows as { n: number }[];
    assert.equal(left.n, 0); // its history goes with it
  } finally {
    await db.$client.end();
  }
});
