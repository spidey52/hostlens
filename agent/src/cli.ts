#!/usr/bin/env node
// Hostlens agent: run it on a server with pm2 and/or Docker and join it to your Hostlens hub. It opens no port and
// keeps no history: it reads, sends everything to the hub, and does what the hub's users ask (logs, actions, files).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { WebSocket } from 'ws';
import { Root, rootCommand } from './root.js';
import { System } from './system.js';
import { Requests, requestSources } from './requests.js';
import { applySettings, readSettings, settingsTemplate } from './settings.js';
import { HubLink, cleanHubUrl, readHubConfig, readHubState, writeHubConfig } from './link.js';
import { Apps } from './apps.js';
import { Pm2, findPm2, pm2Home } from './pm2.js';
import { Collector } from './collector.js';
import { Docker, findDockerSocket } from './docker.js';
import { startAgent } from './server.js';
import { Nginx, findNginxConf } from './nginx.js';
import { redact, stripControls } from './redact.js';
import { Storage, defaultScanRoots, usePct } from './disk.js';
import { Files } from './files.js';
import { Outbox } from './outbox.js';
import { Feed } from './feed.js';

const HELP = `Hostlens agent: reads pm2 apps, Docker containers, systemd units, nginx and disks and sends it all to
your Hostlens hub. It opens no port and keeps no history: the hub stores everything and serves the page.

Usage
  hostlens [options]                start the agent (keep it running: pm2 start hostlens --name hostlens)
  hostlens hub join <wss://hub>     join a hub with its join token (on stdin, or asked; from the hub's page),
                                    or with a server key (hlj_...); --token <hlt_...> or --key <hlj_...> instead
                                    of stdin; --name <name> (default: this host's name)
  hostlens hub status | leave       how the link and the buffer are doing / stop using the hub
  hostlens config                   show the settings file (~/.hostlens/hostlens.conf: the options below as key = value)
  hostlens config init [options]    write that file, with the options given
  hostlens root setup [--units nginx,redis-server]   Linux: let Hostlens archive nginx sites, reload nginx and
                                    restart / stop / start those systemd units (installs a root-owned helper + sudo rule);
                                    without --units the units allowed before are kept, --units none allows none
  hostlens root status | remove

Options (each can also go in ~/.hostlens/hostlens.conf without the --, e.g. "files = /" or "nginx = off")
  --data-dir <dir>    hub key, log positions and the buffer (default $HOSTLENS_DATA_DIR or ~/.hostlens)
  --interval <ms>     how often to read pm2 and the process table (default 1000)
  --buffer-days <d>   while the hub cannot be reached, keep readings this long in files, oldest dropped
                      first (default 1, at most 7)
  --buffer-mb <n>     and at most this much (default 512)
  --no-redact         send log lines as they are (default: passwords and tokens are masked)
  --pm2 <dir>         the pm2 package folder, when it cannot be found on its own
  --no-pm2            do not watch pm2
  --docker <socket>   the Docker socket, when it is not in a usual place (default: found on its own)
  --no-docker         do not watch Docker
  --nginx <file>      nginx.conf, when it is not in a usual place (default: /etc/nginx/nginx.conf ...)
  --no-nginx          no nginx page (changes to nginx go only through the root helper: hostlens root setup)
  --no-system         do not show systemd units or processes mapped by a rule
  --no-requests       do not count API requests from the nginx access logs
  --public-ip <ip>    this server's public address(es), for "does this domain point here" (found by itself on Google Cloud)
  --files <folders>   turn on the file browser for these folders, comma separated (/ = the whole server).
                      Read only; .env files, keys, ~/.ssh, credentials and shell histories are never shown
  --actions           allow restarting, reloading, stopping and starting pm2 apps and containers from the page
                      (every action is recorded with who did it)
  --disk-every <s>    how often to read each disk's used space (default 60)
  --scan <folders>    folders whose sizes are recorded every night, two levels deep (default on Linux: every disk)
  --no-scan           no nightly folder sizes
  -v, --version       print the version

Environment: HOSTLENS_DATA_DIR (--data-dir), HOSTLENS_FILES (--files), HOSTLENS_ACTIONS=1 (--actions),
HOSTLENS_PUBLIC_IP (--public-ip); a flag or the settings file wins.
`;

function parse(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-v') flags.version = true;
    else if (a === '-h') flags.help = true;
    else if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) flags[k] = v;
      else if (k.startsWith('no-') || ['help', 'version', 'actions', 'force'].includes(k)) flags[k] = true;
      else flags[k] = argv[++i] ?? '';
    } else rest.push(a);
  }
  return { flags, rest };
}

async function main() {
  const version: string = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  const { flags, rest } = parse(process.argv.slice(2));
  const str = (k: string, d: string) => (typeof flags[k] === 'string' && flags[k] !== '' ? (flags[k] as string) : d);
  const num = (k: string, d: number) => {
    const n = Number(str(k, String(d)));
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${k} must be a positive number`);
    return n;
  };

  if (flags.help) return console.log(HELP);
  if (flags.version) return console.log(version);

  const dataDir = path.resolve(str('data-dir', env('DATA_DIR') || path.join(os.homedir(), '.hostlens')));
  if (rest[0] === 'hub') return hubCommand(dataDir, rest.slice(1), flags, version);
  if (rest[0] === 'config') return configCommand(dataDir, rest.slice(1), flags);
  if (rest[0] === 'root') return rootCommand(rest.slice(1), str('units', '') ? str('units', '').split(',').map((u) => u.trim()).filter(Boolean) : null);
  if (rest.length) throw new Error(`unknown command "${rest[0]}"\n\n${HELP}`);
  const settings = readSettings(dataDir);
  applySettings(settings, flags);

  const intervalMs = Math.max(250, num('interval', 1000));
  const bufferDays = Math.min(7, num('buffer-days', 1));
  const outbox = new Outbox(path.join(dataDir, 'buffer'), bufferDays, num('buffer-mb', 512) * 1024 * 1024);
  const feed = new Feed(outbox);

  // Sources: each one that is on this server. Asked for by flag and missing = an error; just absent = skipped.
  let pm2: Pm2 | null = null;
  let pm2Note = 'off (--no-pm2)';
  if (!flags['no-pm2']) {
    try {
      pm2 = new Pm2(findPm2(typeof flags.pm2 === 'string' ? flags.pm2 : undefined));
      pm2Note = `pm2 ${pm2.version} (PM2_HOME ${pm2Home()})`;
    } catch (e) {
      if (typeof flags.pm2 === 'string') throw e;
      pm2Note = 'not found';
    }
  }
  let docker: Docker | null = null;
  let dockerNote = 'off (--no-docker)';
  if (!flags['no-docker']) {
    const explicit = typeof flags.docker === 'string' ? flags.docker : undefined;
    const socket = findDockerSocket(explicit);
    if (!socket) {
      if (explicit) throw new Error(`--docker ${explicit}: no Docker socket there`);
      dockerNote = 'not found';
    } else {
      const d = new Docker(socket);
      try {
        await d.connect();
        docker = d;
        dockerNote = `Docker ${d.version} (${socket})`;
      } catch (e) {
        d.close();
        if (explicit) throw e;
        dockerNote = `not reachable: ${(e as Error).message}`;
      }
    }
  }
  if (!pm2 && !docker) throw new Error(`nothing to watch: pm2 ${pm2Note}, Docker ${dockerNote}.`);

  let nginx: Nginx | null = null;
  let nginxNote = 'off (--no-nginx)';
  if (!flags['no-nginx']) {
    const explicit = typeof flags.nginx === 'string' ? flags.nginx : undefined;
    const conf = findNginxConf(explicit);
    if (!conf) {
      if (explicit) throw new Error(`--nginx ${explicit}: no such file`);
      nginxNote = 'not found';
    } else {
      nginx = new Nginx(conf, (l) => (!flags['no-redact'] ? redact(stripControls(l)) : stripControls(l)));
      const s = nginx.read();
      nginxNote = `${nginx.version ? `nginx ${nginx.version}` : 'nginx'} (${conf}: ${s.files.length} files, ${s.sites.length} sites, ${s.logs.length} logs${s.errors.length ? `, ${s.errors.length} problems` : ''})`;
    }
  }
  // API request counts from the nginx logs (requests.ts): counted here, kept by the hub
  let requests: Requests | null = null;
  let requestsNote = 'off';
  if (nginx && !flags['no-requests']) {
    requests = new Requests(dataDir, (rows, seen) => feed.requests(rows, seen), (at) => feed.requestsImported(at));
    const ng = nginx;
    const look = () => {
      try {
        const s = ng.read();
        requests!.setSources(requestSources(s.sites, s.logs, s.formats));
      } catch (e) {
        console.error('[requests]', (e as Error).message);
      }
    };
    look();
    setInterval(look, 60_000).unref();
    requests.start();
    const src = requests.sourceList;
    requestsNote = src.length
      ? `${src.length} log${src.length > 1 ? 's' : ''}${src.some((x) => x.kind === 'json') ? ' (with domains)' : ' (no domain per request: hostlens-root nginx-logformat on)'}`
      : 'no readable access log';
  }

  const redactOn = !flags['no-redact'];
  const scanRoots = flags['no-scan'] ? null : typeof flags.scan === 'string' ? flags.scan.split(',').map((s) => path.resolve(s.trim())).filter(Boolean) : defaultScanRoots();
  const storage = new Storage(feed, Math.max(10, num('disk-every', 60)) * 1000, scanRoots, docker);
  let files: Files | null = null;
  const filesFlag = typeof flags.files === 'string' ? flags.files : env('FILES');
  if (filesFlag) {
    const roots = filesFlag.split(',').map((s) => s.trim()).filter(Boolean);
    for (const r of roots) if (!path.isAbsolute(r) || !fs.existsSync(r)) throw new Error(`--files ${r}: give folders that exist, as full paths`);
    files = new Files(roots, [dataDir], (l) => (redactOn ? redact(l) : l));
  }

  const actions = (Boolean(flags.actions) || env('ACTIONS') === '1') && !flags['__actions-off'];
  const publicIps = String(typeof flags['public-ip'] === 'string' ? flags['public-ip'] : env('PUBLIC_IP') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const collector = new Collector(pm2, docker, feed, intervalMs, redactOn);
  collector.storage = storage;
  const root = new Root();
  await root.probe(true);
  const rootTimer = setInterval(() => void root.probe(), 60_000);
  rootTimer.unref();
  collector.root = root;
  const agent = startAgent(collector, { feed, outbox, version, pm2Version: pm2?.version ?? null, dockerVersion: docker?.version ?? null, intervalMs, nginx, actions, publicIps, storage, files, root, requests, tzOffsetMin: -new Date().getTimezoneOffset() });
  const hubLink = new HubLink(dataDir, agent, version);
  storage.start();
  if (!flags['no-system']) collector.system = new System(dataDir);
  if (actions) collector.apps = new Apps(dataDir);
  collector.start();

  const hubCfg = readHubConfig(dataDir); // (the link reads it when it starts, after these lines)
  const buf = outbox.buffered();
  console.log(`Hostlens agent ${version}`);
  console.log(`pm2         ${pm2Note}`);
  console.log(`docker      ${dockerNote}`);
  console.log(`nginx       ${nginxNote}`);
  console.log(`requests    ${requestsNote}`);
  console.log(`disks       ${storage.disks.map((d) => `${d.mount} ${Math.round(usePct(d))}%`).join(', ') || 'none found'}; folder sizes ${scanRoots ? `nightly for ${scanRoots.join(', ')}` : 'off'}`);
  console.log(`actions     ${actions ? 'on: restart / reload / stop / start from the page' : 'off (--actions to turn on)'}`);
  console.log(`files       ${files ? `${files.rootList.join(', ')} (read only; secret files never shown)` : 'off (--files <folders> to turn it on)'}`);
  console.log(`hub         ${hubCfg ? `${hubCfg.url} (this agent connects out to it; no port is opened)` : 'none yet: hostlens hub join <wss://hub> (readings wait in the buffer until then)'}`);
  console.log(`buffer      ${outbox.dir}: up to ${bufferDays} day${bufferDays === 1 ? '' : 's'} while the hub cannot be reached${buf.files ? ` (${buf.files} files waiting, ${(buf.bytes / 1048576).toFixed(1)} MB)` : ''}`);
  console.log(`settings    ${settings.exists ? `${settings.file} (${Object.keys(settings.values).length} set; flags win)` : `none (${settings.file}: hostlens config init)`}`);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    collector.stop();
    nginx?.stop();
    storage.stop();
    requests?.stop();
    feed.close();
    outbox.flush(); // what the hub has not stored yet: into the buffer
    hubLink.stop();
    pm2?.disconnect();
    docker?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // link once the services were read (at most 10 s): the hub's first snapshot of this server is then not empty
  await Promise.race([collector.ready, new Promise((r) => setTimeout(r, 10_000).unref())]);
  if (!stopping) hubLink.start();
}

/** Questions on the terminal. Lines typed (or pasted) ahead wait in a queue; hidden answers are not shown. */
class Prompt {
  private rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  private muted = false;
  private queue: string[] = [];
  private waiting: ((line: string) => void) | null = null;
  constructor() {
    (this.rl as any)._writeToOutput = (s: string) => !this.muted && process.stdout.write(s);
    this.rl.on('line', (line) => {
      const w = this.waiting;
      this.waiting = null;
      if (w) w(line);
      else this.queue.push(line);
    });
  }
  ask(question: string, hidden = false): Promise<string> {
    process.stdout.write(question);
    this.muted = hidden;
    return new Promise((resolve) => {
      const done = (a: string) => {
        this.muted = false;
        if (hidden) process.stdout.write('\n');
        resolve(a.trim());
      };
      const ahead = this.queue.shift();
      if (ahead !== undefined) done(ahead);
      else this.waiting = done;
    });
  }
  close() {
    this.rl.close();
  }
}

async function readStdin(): Promise<string> {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s.split('\n')[0].replace(/\r$/, '');
}

/** hostlens hub join / leave / status: this server's link to a hub (the agent connects out to it). */
async function hubCommand(dataDir: string, args: string[], flags: Record<string, string | boolean>, version: string) {
  const [cmd, url] = args;
  if (cmd === 'join') {
    if (!url) throw new Error('usage: echo <join token> | hostlens hub join <wss://hub> [--name <name>]   (the token: Add a server on the hub\'s page)');
    const clean = cleanHubUrl(url);
    let secret = typeof flags.token === 'string' ? flags.token : typeof flags.key === 'string' ? flags.key : '';
    if (!secret) {
      if (!process.stdin.isTTY) secret = await readStdin();
      else {
        const p = new Prompt();
        secret = await p.ask('join token from the hub (Add a server on its page): ', true);
        p.close();
      }
    }
    secret = secret.trim();
    let key: string;
    if (secret.startsWith('hlj_')) key = secret; // a key the hub made for this server already
    else if (secret.startsWith('hlt_')) {
      const name = typeof flags.name === 'string' && flags.name ? flags.name : os.hostname().split('.')[0];
      const r = await registerAt(clean, secret, name, version);
      key = r.key;
      console.log(`registered on the hub ${r.hub ?? clean} as ${r.name}`);
    } else throw new Error('that is not a join token (hlt_...) or a server key (hlj_...): Add a server on the hub\'s page shows the token');
    writeHubConfig(dataDir, { url: clean, key, joined: Date.now() });
    console.log(`joined ${clean}: a running agent connects within 30 seconds (hostlens hub status)`);
    return waitForLink(dataDir, clean);
  }
  if (cmd === 'leave') {
    if (!readHubConfig(dataDir)) return console.log('this server is not on a hub');
    writeHubConfig(dataDir, null);
    return console.log('left the hub: the agent drops the link within 30 seconds; readings wait in the buffer (remove the server on the hub to forget its history there)');
  }
  if (cmd === 'status' || !cmd) {
    const c = readHubConfig(dataDir);
    if (!c) return console.log('not on a hub (hostlens hub join <wss://hub>)');
    const s = readHubState(dataDir);
    if (s && !running(s.pid)) return console.log(`hub      ${c.url}\njoined   ${new Date(c.joined).toLocaleString()}\nagent    not running (pm2 start hostlens): no link${s.buffer?.files ? `; ${s.buffer.files} buffer file${s.buffer.files > 1 ? 's' : ''} waiting` : ''}`);
    const when = (t: number) => new Date(t).toLocaleString();
    const b = s?.buffer;
    console.log(`hub      ${c.url}${s?.hub ? ` (${s.hub})` : ''}\njoined   ${when(c.joined)}\nlink     ${!s || s.url !== c.url ? 'not tried yet (is the agent running?)' : s.up ? `up since ${when(s.since)}` : `down since ${when(s.since)}: ${s.error}`}`);
    console.log(`buffer   ${b && b.files ? `${b.files} file${b.files > 1 ? 's' : ''}, ${(b.bytes / 1048576).toFixed(1)} MB waiting for the hub, oldest from ${when(b.oldest!)}` : 'empty'}`);
    return;
  }
  throw new Error('usage: hostlens hub join <wss://hub> | hostlens hub leave | hostlens hub status');
}

/** Is the agent with this pid running? (signal 0 only checks; EPERM: it runs, as another user) */
function running(pid: number | undefined) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** After a join, wait up to 40 s for the running agent to report the link (only when one is running). */
async function waitForLink(dataDir: string, url: string) {
  const before = readHubState(dataDir);
  if (!before?.pid) return;
  if (!running(before.pid)) return console.log('no agent is running with this data folder: start it (pm2 start hostlens) and it connects');
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = readHubState(dataDir);
    if (s?.url === url && s.up) return console.log(`linked: the hub ${s.hub ?? ''} sees this server now`);
    if (s?.url === url && !s.up && i > 5 && s.error) return console.log(`not linked yet: ${s.error}`);
  }
  console.log('not linked yet: hostlens hub status shows how it goes');
}

/** hostlens config: show the settings file; hostlens config init [--flags]: write one with those flags. */
function configCommand(dataDir: string, args: string[], flags: Record<string, string | boolean>) {
  const s = readSettings(dataDir);
  if (args[0] === 'init') {
    if (s.exists && !flags.force) throw new Error(`${s.file} exists already (--force to write it again)`);
    const given = Object.fromEntries(Object.entries(flags).filter(([k]) => !['data-dir', 'force'].includes(k)));
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(s.file, settingsTemplate(given), { mode: 0o600 });
    return console.log(`wrote ${s.file}; start the agent with just: hostlens  (under pm2: pm2 start hostlens --name hostlens)`);
  }
  if (args.length) throw new Error('usage: hostlens config  (show)  or  hostlens config init [--files ... --actions ...]  (write)');
  if (!s.exists) return console.log(`no settings file: ${s.file}\nwrite one with: hostlens config init [--files / --actions ...]`);
  console.log(`${s.file}:`);
  for (const [k, v] of Object.entries(s.values)) console.log(`  ${k} = ${v}`);
}

/** A join token: ask the hub for this server's own key (it adds the server under `name`). */
function registerAt(url: string, token: string, name: string, version: string): Promise<{ key: string; name: string; hub: string | null }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url}/link`, { handshakeTimeout: 15_000 });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`no answer from ${url}`));
    }, 20_000);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', token, name, version })));
    ws.on('message', (raw) => {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m.t !== 'joined' || typeof m.key !== 'string') return;
      clearTimeout(timer);
      ws.close(1000);
      resolve({ key: m.key, name: String(m.name ?? name), hub: m.hub ?? null });
    });
    ws.on('close', (code, reason) => {
      clearTimeout(timer);
      reject(new Error(String(reason || '') || `the hub closed the connection (${code})`));
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`cannot reach ${url}: ${e.message}`));
    });
  });
}

/** HOSTLENS_x from the environment. */
const env = (k: string) => process.env[`HOSTLENS_${k}`] || '';

main().catch((e) => {
  console.error(`hostlens: ${(e as Error).message}`);
  process.exit(1);
});
