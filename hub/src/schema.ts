// The hub's Postgres database (one database, e.g. `hostlens`). Changes here go through drizzle-kit:
//   npm run db:generate   writes the next migration into ./drizzle (commit it); the hub applies it when it starts.
//
// Ids: UUID v7 from Postgres (uuidv7(), Postgres 18+); a server's id is also its address, /agent/<id>.
// Times are milliseconds since 1970 in bigint columns (what the agents and the page use), not timestamptz.
// The agents keep nothing: they push their readings (src/links.ts), the hub stores them here and makes the 5-minute,
// hourly and daily tiers itself (src/store.ts), so a server's past stays readable when it is down or gone.
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, real, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const ms = (name: string) => bigint(name, { mode: 'number' });
// ids are UUID v7 (time-ordered), made by Postgres 18's own uuidv7(): the hub needs Postgres 18 or newer
const id = () => uuid('id').primaryKey().default(sql`uuidv7()`);

// ---- people

export const users = pgTable('users', {
  id: id(),
  name: text('name').notNull().unique(),
  role: text('role').$type<'admin' | 'operator' | 'viewer'>().notNull().default('viewer'),
  salt: text('salt').notNull(), // scrypt
  hash: text('hash').notNull(),
  created: ms('created').notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256 of the session the browser keeps
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    created: ms('created').notNull(),
    used: ms('used').notNull(),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

// ---- servers: each one's agent connects out to the hub with its key (only the hash is here)

export const servers = pgTable('servers', {
  id: id(),
  name: text('name').notNull().unique(),
  keyHash: text('key_hash').notNull(),
  created: ms('created').notNull(),
  createdBy: text('created_by'),
  lastSeen: ms('last_seen'), // the agent's link was last up
  agentVersion: text('agent_version'),
  info: jsonb('info').$type<Record<string, unknown>>(), // the agent's hello without user and role, as last sent
  state: jsonb('state').$type<{ services: Record<string, unknown>; host: unknown; sources: unknown; ts: number }>(), // last live state, for a down server
  tzOffsetMin: integer('tz_offset_min').notNull().default(0), // the server's clock: hours and days start at its midnight
  requestsImported: ms('requests_imported'), // when its old nginx log files were counted (once per server)
});

/** The batches the agents pushed that are stored: one sent again (its ack was lost) is skipped. Kept 8 days (an agent buffers 7 at most). */
export const batches = pgTable(
  'batches',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    id: uuid('id').notNull(), // the agent's
    ts: ms('ts').notNull(), // when the hub stored it
  },
  (t) => [primaryKey({ columns: [t.serverId, t.id] }), index('batches_ts').on(t.ts)],
);

// ---- history: RAM / CPU / restarts per service ("@host" = the server), four tiers

const sampleCols = () => ({
  serverId: uuid('server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  svc: text('svc').notNull(),
  ts: ms('ts').notNull(),
  ramKb: bigint('ram_kb', { mode: 'number' }),
  ramMaxKb: bigint('ram_max_kb', { mode: 'number' }),
  cpu: real('cpu'),
  restarts: integer('restarts'),
});
const sampleTable = <N extends string>(name: N) =>
  pgTable(name, sampleCols(), (t) => [primaryKey({ columns: [t.serverId, t.svc, t.ts] }), index(`${name}_ts`).on(t.serverId, t.ts)]);
// the hourly and daily tiers also keep the peak CPU (highest 5-minute average)
const peakTable = <N extends string>(name: N) =>
  pgTable(name, { ...sampleCols(), cpuMax: real('cpu_max') }, (t) => [primaryKey({ columns: [t.serverId, t.svc, t.ts] }), index(`${name}_ts`).on(t.serverId, t.ts)]);

export const samples = sampleTable('samples'); // 10 s
export const samples5m = sampleTable('samples_5m');
export const samples1h = peakTable('samples_1h');
export const samples1d = peakTable('samples_1d');

// ---- disks: used space per mount, four tiers

const diskTable = <N extends string>(name: N) =>
  pgTable(
    name,
    {
      serverId: uuid('server_id')
        .notNull()
        .references(() => servers.id, { onDelete: 'cascade' }),
      mount: text('mount').notNull(),
      ts: ms('ts').notNull(),
      usedKb: bigint('used_kb', { mode: 'number' }),
      totalKb: bigint('total_kb', { mode: 'number' }),
      inodesUsed: bigint('inodes_used', { mode: 'number' }),
      inodes: bigint('inodes', { mode: 'number' }),
    },
    (t) => [primaryKey({ columns: [t.serverId, t.mount, t.ts] }), index(`${name}_ts`).on(t.serverId, t.ts)],
  );
export const disk = diskTable('disk'); // 1 min
export const disk5m = diskTable('disk_5m');
export const disk1h = diskTable('disk_1h');
export const disk1d = diskTable('disk_1d');

/** The nightly folder sizes, one row per folder a day. */
export const folders = pgTable(
  'folders',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    ts: ms('ts').notNull(),
    path: text('path').notNull(),
    kb: bigint('kb', { mode: 'number' }),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.path, t.day] }), index('folders_day').on(t.serverId, t.day)],
);

/** Restarts, exits, stops, actions ... */
export const events = pgTable(
  'events',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    ts: ms('ts').notNull(),
    svc: text('svc').notNull(),
    event: text('event').notNull(),
    detail: jsonb('detail'),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.ts, t.svc, t.event] }), index('events_ts').on(t.serverId, t.ts)],
);

// ---- API request counts from nginx logs: per domain + route, per minute / hour / day

const reqTable = <N extends string>(name: N) =>
  pgTable(
    name,
    {
      serverId: uuid('server_id')
        .notNull()
        .references(() => servers.id, { onDelete: 'cascade' }),
      host: text('host').notNull(),
      route: text('route').notNull(),
      ts: ms('ts').notNull(),
      n: integer('n'),
      s2: integer('s2'),
      s3: integer('s3'),
      s4: integer('s4'),
      s5: integer('s5'),
      bytes: bigint('bytes', { mode: 'number' }),
      rtMs: bigint('rt_ms', { mode: 'number' }),
      rtMax: integer('rt_max'),
      rtN: integer('rt_n'),
    },
    (t) => [primaryKey({ columns: [t.serverId, t.host, t.route, t.ts] }), index(`${name}_ts`).on(t.serverId, t.ts)],
  );
export const req1m = reqTable('req_1m');
export const req1h = reqTable('req_1h');
export const req1d = reqTable('req_1d');

/** Each route's first and last call (last successful one too), for "unused". */
export const reqSeen = pgTable(
  'req_seen',
  {
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    host: text('host').notNull(),
    route: text('route').notNull(),
    first: ms('first'),
    last: ms('last'),
    okLast: ms('ok_last'),
    n: bigint('n', { mode: 'number' }),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.host, t.route] })],
);

// ---- who changed what: the hub's own changes (server null) and every agent's audit log

export const audit = pgTable(
  'audit',
  {
    id: id(),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    server: text('server'), // its name then (kept when the server is removed)
    ts: ms('ts').notNull(),
    user: text('user'),
    role: text('role'),
    t: text('t').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>(),
    hash: text('hash').notNull(), // a server's row: its batch id and place in it (a batch is stored once); the hub's own: random
  },
  (t) => [uniqueIndex('audit_line').on(t.serverId, t.hash), index('audit_ts').on(t.ts)],
);

// ---- alerts the hub keeps working out, open while their cause lasts

export const alerts = pgTable(
  'alerts',
  {
    id: id(),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
    key: text('key').notNull(), // what it is about, e.g. svc:orders:down
    level: text('level').$type<'critical' | 'warning' | 'info'>().notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull().default(''),
    go: jsonb('go').$type<Record<string, string | null>>(),
    opened: ms('opened').notNull(),
    closed: ms('closed'),
    sent: boolean('sent').notNull().default(false), // passed to the webhook
  },
  (t) => [uniqueIndex('alerts_open').on(t.serverId, t.key).where(sql`${t.closed} IS NULL`), index('alerts_opened').on(t.opened)],
);

/** Hub settings changed from the page (alert webhook ...). */
export const settings = pgTable('settings', {
  k: text('k').primaryKey(),
  v: jsonb('v'),
});
