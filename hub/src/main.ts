#!/usr/bin/env node
// hostlens-hub: the hub's command line. Settings come from the environment (compose.yaml sets them):
//   DATABASE_URL            postgres://user:password@host:port/hostlens   (required)
//   HUB_HOST / HUB_PORT     where it listens (0.0.0.0 / 9600)
//   HUB_ORIGINS             other pages allowed to connect besides the hub's own, comma separated (e.g. a dev server)
//   HUB_NAME                how the page calls this hub (the machine's name)
//   HUB_PUBLIC_URL          the address agents connect to, shown in the join command (e.g. wss://hostlens.example.com;
//                           default: the address the page was opened at)
//   HUB_TRUST_PROXY         proxies whose X-Forwarded-For is the real address (default 127.0.0.0/8,::1)
//   HUB_UI_DIR              the built page (ui/dist) to serve at /, so the hub's address is also the page's
//   HOSTLENS_ALERT_WEBHOOK  POST each new alert here as JSON (also settable from the page)
//   KEEP_RAW_DAYS KEEP_DAYS KEEP_HOURLY_DAYS KEEP_DAILY_DAYS KEEP_REQ_MINUTE_DAYS KEEP_REQ_HOUR_DAYS KEEP_REQ_DAY_DAYS KEEP_AUDIT_DAYS
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Alerter } from './alerts.js';
import { HubAuth, ROLES, type Role } from './auth.js';
import { migrateDb, openDb } from './db.js';
import { Fleet } from './links.js';
import { startServer } from './server.js';
import { DEFAULT_KEEP, Store, type Keep } from './store.js';

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version as string;

const USAGE = `hostlens-hub ${VERSION}: one sign-in, one store and one alert watcher for every Hostlens agent

  hostlens-hub start                      run it (migrates the database first)
  hostlens-hub migrate                    only bring the database up to date
  hostlens-hub join-token [--new]         the command that joins a server (run it there); --new: a new token
                                          (servers that joined already keep working)
  hostlens-hub server remove <name>       forget a server and its history
  hostlens-hub servers                    list them
  hostlens-hub user add <name> [--role admin|operator|viewer]   asks for the password (or --password-stdin)
  hostlens-hub user passwd|remove <name> | user role <name> <role> | user list

Settings: DATABASE_URL (required), HUB_HOST, HUB_PORT, HUB_ORIGINS, HUB_NAME, HUB_PUBLIC_URL, HUB_TRUST_PROXY, HUB_UI_DIR, HOSTLENS_ALERT_WEBHOOK, KEEP_*`;

function keepFromEnv(): Keep {
  const n = (k: string, d: number) => (process.env[k] ? Math.max(1, Number(process.env[k]) || d) : d);
  const k = DEFAULT_KEEP;
  return {
    rawDays: n('KEEP_RAW_DAYS', k.rawDays),
    days: n('KEEP_DAYS', k.days),
    hourlyDays: n('KEEP_HOURLY_DAYS', k.hourlyDays),
    dailyDays: n('KEEP_DAILY_DAYS', k.dailyDays),
    reqMinuteDays: n('KEEP_REQ_MINUTE_DAYS', k.reqMinuteDays),
    reqHourDays: n('KEEP_REQ_HOUR_DAYS', k.reqHourDays),
    reqDayDays: n('KEEP_REQ_DAY_DAYS', k.reqDayDays),
    auditDays: n('KEEP_AUDIT_DAYS', k.auditDays),
  };
}

async function ask(q: string, hidden: boolean): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) (rl as any)._writeToOutput = (s: string) => (s.includes(q) ? process.stdout.write(s) : undefined);
  return new Promise((resolve) => rl.question(q, (a) => (rl.close(), hidden && process.stdout.write('\n'), resolve(a))));
}

async function readStdin() {
  let s = '';
  for await (const c of process.stdin) s += c;
  return s.trim();
}

async function main() {
  const args = process.argv.slice(2);
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) flags[k] = v;
      else if (args[i + 1] && !args[i + 1].startsWith('--') && ['role'].includes(k)) flags[k] = args[++i];
      else flags[k] = true;
    } else rest.push(a);
  }
  const [cmd, a1, a2, a3] = rest;
  if (!cmd || cmd === 'help' || flags.help) return console.log(USAGE);
  if (cmd === 'version' || flags.version) return console.log(VERSION);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set (postgres://user:password@host:port/hostlens)');
  const db = openDb(url);
  const close = () => db.$client.end();
  const auth = new HubAuth(db);
  const store = new Store(db, keepFromEnv());

  if (cmd === 'migrate') {
    await migrateDb(db);
    console.log('the database is up to date');
    return close();
  }
  await migrateDb(db);
  const fleet = new Fleet(db, store, process.env.HUB_NAME || os.hostname());

  if (cmd === 'join-token') {
    const t = await fleet.joinToken(!!flags.new);
    const hub = process.env.HUB_PUBLIC_URL || `ws://<this hub>:${process.env.HUB_PORT || 9600}`;
    console.log(`On a server with the agent (npm install -g hostlens; it shows up here under its host name, --name for another):\n\n  echo '${t.token}' | hostlens hub join ${hub}\n`);
    return close();
  }

  if (cmd === 'server' || cmd === 'servers') {
    const sub = cmd === 'servers' ? 'list' : a1;
    await fleet.load();
    if (sub === 'list') {
      const list = fleet.overview();
      console.log(list.map((s) => `${s.name.padEnd(24)} ${s.lastSeen ? `last seen ${new Date(s.lastSeen).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never connected'}`).join('\n') || '(no servers: hostlens-hub join-token shows how to join one)');
    } else if (sub === 'remove') {
      if (!a2 || !(await fleet.remove(a2))) throw new Error(`no server ${a2 ?? ''} on this hub`);
      console.log(`removed ${a2} and its history`);
    } else throw new Error(USAGE);
    process.exit(0);
  }

  if (cmd === 'user') {
    const role = typeof flags.role === 'string' ? (flags.role as Role) : undefined;
    if (role && !ROLES.includes(role)) throw new Error(`a role is ${ROLES.join(', ')}`);
    const password = async () => {
      if (flags['password-stdin']) return readStdin();
      const p1 = await ask('password: ', true);
      const p2 = await ask('again: ', true);
      if (p1 !== p2) throw new Error('the two passwords differ');
      return p1;
    };
    if (a1 === 'list') {
      for (const u of await auth.list()) console.log(`${u.name.padEnd(24)} ${u.role.padEnd(9)} since ${new Date(u.created).toISOString().slice(0, 10)}`);
    } else if (a1 === 'add' || a1 === 'passwd') {
      if (!a2) throw new Error(`hostlens-hub user ${a1} <name>`);
      const exists = !!(await auth.byName(a2));
      if (a1 === 'add' && exists) throw new Error(`"${a2}" exists already (hostlens-hub user passwd ${a2})`);
      if (a1 === 'passwd' && !exists) throw new Error(`no user "${a2}"`);
      await auth.setUser(a2, await password(), role);
      await store.hubAudit('cli', 'admin', `user-${a1}`, { user: a2, role });
      console.log(a1 === 'add' ? `added ${a2}${(await auth.byName(a2))?.role === 'admin' ? ' (admin)' : ''}` : `new password for ${a2}; their pages sign in again`);
    } else if (a1 === 'role') {
      if (!a2 || !a3) throw new Error('hostlens-hub user role <name> <admin|operator|viewer>');
      await auth.setRole(a2, a3 as Role);
      console.log(`${a2} is ${a3} now`);
    } else if (a1 === 'remove') {
      if (!a2 || !(await auth.remove(a2))) throw new Error(`no user "${a2 ?? ''}"`);
      console.log(`removed ${a2}`);
    } else throw new Error(USAGE);
    return close();
  }

  if (cmd !== 'start') throw new Error(USAGE);
  await fleet.load();
  const alerter = new Alerter(db, fleet, store, process.env.HOSTLENS_ALERT_WEBHOOK || null);
  fleet.onEvent = (l, m) => alerter.noteEvent(l, m);
  alerter.start();
  const host = process.env.HUB_HOST || '0.0.0.0';
  const port = Number(process.env.HUB_PORT) || 9600;
  const origins = (process.env.HUB_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const uiDir = process.env.HUB_UI_DIR ?? null;
  await startServer({ host, port, origins, uiDir, trustProxy: process.env.HUB_TRUST_PROXY, version: VERSION, name: process.env.HUB_NAME || os.hostname(), publicUrl: process.env.HUB_PUBLIC_URL || null, auth, fleet, store, alerter });
  setInterval(() => void store.sweep().then(() => auth.sweep()).catch((e: Error) => console.error('[sweep]', e.message)), 3_600_000).unref();
  store.sweep().catch((e: Error) => console.error('[sweep]', e.message));
  const users = await auth.count();
  console.log(`hostlens hub ${VERSION} on ${host}:${port}
servers     ${fleet.live.size}
users       ${users}${users ? '' : '  (nobody can sign in yet: hostlens-hub user add <name>)'}
page        ${uiDir ? `served from ${uiDir}` : 'not served (HUB_UI_DIR)'}
pages from  this hub${origins.length ? ` and ${origins.join(', ')}` : ' only'}
servers join    with the join command: Add a server on the page, or hostlens-hub join-token`);
  const stop = () => {
    console.log('stopping');
    void close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

// a promise nobody caught (a database blip, most likely): say so and keep running
process.on('unhandledRejection', (e) => console.error('[unhandled]', e instanceof Error ? e.message : e));

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
