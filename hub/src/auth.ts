// The hub's users and sessions, in Postgres. The same scrypt hashes as the agents, so a user can be carried over.
// A browser keeps the session; the hub keeps only its sha256.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from './db.js';
import { sessions, users } from './schema.js';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };
const SESSION_IDLE_MS = 30 * 86_400_000;

export type Role = 'admin' | 'operator' | 'viewer';
export const ROLES: Role[] = ['admin', 'operator', 'viewer'];
const RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };
export const atLeast = (have: Role, need: Role) => RANK[have] >= RANK[need];
export const NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;
export const MIN_PASSWORD = 8;
export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');

export interface SignedIn {
  userId: string;
  user: string;
  role: Role;
}

export class HubAuth {
  constructor(private db: Db) {}

  async count() {
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(users);
    return r.n;
  }

  async list() {
    return this.db.select({ name: users.name, role: users.role, created: users.created }).from(users).orderBy(users.name);
  }

  async byName(name: string) {
    const [u] = await this.db.select().from(users).where(eq(users.name, name));
    return u ?? null;
  }

  /** The password check takes the same time whether or not the user exists. */
  async check(name: unknown, password: unknown): Promise<SignedIn | null> {
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 1024) return null;
    const u = NAME_RE.test(name) ? await this.byName(name) : null;
    const salt = u ? Buffer.from(u.salt, 'base64url') : crypto.randomBytes(16);
    const got = await scrypt(password, salt, 32, SCRYPT);
    const want = u ? Buffer.from(u.hash, 'base64url') : crypto.randomBytes(32);
    return crypto.timingSafeEqual(got, want) && u ? { userId: u.id, user: u.name, role: u.role } : null;
  }

  async newSession(userId: string) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    await this.db.insert(sessions).values({ id: sha(token), userId, created: now, used: now });
    return token;
  }

  /** Who a session belongs to now (name and role read fresh), or null. */
  async session(token: unknown): Promise<SignedIn | null> {
    if (typeof token !== 'string' || token.length > 200) return null;
    const id = sha(token);
    const [r] = await this.db
      .select({ userId: users.id, user: users.name, role: users.role, used: sessions.used })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id));
    if (!r || Date.now() - r.used > SESSION_IDLE_MS) return null;
    if (Date.now() - r.used > 3_600_000) await this.db.update(sessions).set({ used: Date.now() }).where(eq(sessions.id, id));
    return { userId: r.userId, user: r.user, role: r.role };
  }

  async endSession(token: unknown) {
    if (typeof token === 'string') await this.db.delete(sessions).where(eq(sessions.id, sha(token)));
  }

  async sweep() {
    await this.db.delete(sessions).where(lt(sessions.used, Date.now() - SESSION_IDLE_MS));
  }

  /** Add a user or give one a new password (which signs that user out everywhere). */
  async setUser(name: string, password: string, role?: Role) {
    if (role && !ROLES.includes(role)) throw new Error(`a role is ${ROLES.join(', ')}`);
    if (!NAME_RE.test(name)) throw new Error('a user name is 1-32 letters, digits, dots, dashes or underscores');
    if (password.length < MIN_PASSWORD) throw new Error(`a password has at least ${MIN_PASSWORD} characters`);
    const salt = crypto.randomBytes(16);
    const hash = (await scrypt(password, salt, 32, SCRYPT)).toString('base64url');
    const old = await this.byName(name);
    if (old) {
      await this.db.update(users).set({ salt: salt.toString('base64url'), hash, ...(role ? { role } : {}) }).where(eq(users.id, old.id));
      await this.db.delete(sessions).where(eq(sessions.userId, old.id));
    } else {
      // the first user is an admin: somebody must be able to manage the rest
      const first = (await this.count()) === 0;
      await this.db.insert(users).values({ name, role: first ? 'admin' : (role ?? 'viewer'), salt: salt.toString('base64url'), hash, created: Date.now() });
    }
  }

  private async admins() {
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.role, 'admin'));
    return r.n;
  }

  async setRole(name: string, role: Role) {
    if (!ROLES.includes(role)) throw new Error(`a role is ${ROLES.join(', ')}`);
    const u = await this.byName(name);
    if (!u) throw new Error(`no user "${name}"`);
    if (u.role === 'admin' && role !== 'admin' && (await this.admins()) === 1) throw new Error(`${name} is the only admin: make someone else admin first`);
    await this.db.update(users).set({ role }).where(eq(users.id, u.id));
  }

  async rename(from: string, to: string) {
    if (!NAME_RE.test(to)) throw new Error('a user name is 1-32 letters, digits, dots, dashes or underscores');
    const u = await this.byName(from);
    if (!u) throw new Error(`no user "${from}"`);
    if (from === to) return;
    if (await this.byName(to)) throw new Error(`"${to}" exists already`);
    await this.db.update(users).set({ name: to }).where(eq(users.id, u.id)); // sessions follow the id: browsers stay signed in
  }

  async remove(name: string) {
    const u = await this.byName(name);
    if (!u) return false;
    if (u.role === 'admin' && (await this.admins()) === 1) throw new Error(`${name} is the only admin: make someone else admin first`);
    await this.db.delete(users).where(and(eq(users.id, u.id)));
    return true;
  }
}
