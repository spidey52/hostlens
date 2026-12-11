// One pg pool for the hub, Drizzle on top, and the migrations from ./drizzle applied at start.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };

export function openDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000, application_name: 'hostlens-hub' });
  pool.on('error', (e) => console.error('[db]', e.message)); // a dropped idle connection: the pool makes a new one
  return drizzle(pool, { schema }) as Db;
}

/** Bring the database up to this hub's schema (drizzle-kit's migrations, shipped next to dist/). */
export async function migrateDb(db: Db) {
  // ids come from Postgres's own uuidv7(), new in Postgres 18
  const { rows } = await db.$client.query<{ v: string }>('SHOW server_version_num');
  if (Number(rows[0]?.v) < 180000) throw new Error(`the hub needs Postgres 18 or newer (uuidv7()); this one is ${rows[0]?.v}`);
  const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');
  await migrate(db, { migrationsFolder: folder });
}
