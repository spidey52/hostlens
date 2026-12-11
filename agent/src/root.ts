// The few things the agent does as root, through /usr/local/sbin/hostlens-root (root/hostlens-root.sh in this
// package): archive or restore an nginx site file, reload nginx, add the request log, and restart / stop / start the
// systemd units listed in /etc/hostlens/units. `hostlens root setup` installs the script root-owned plus a sudoers
// rule for this one file; without it all of this is simply off. The script checks every argument itself.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HELPER = '/usr/local/sbin/hostlens-root';
export const ARCHIVE = '/var/backups/hostlens-nginx';
const SUDOERS = '/etc/sudoers.d/hostlens';
const UNITS = '/etc/hostlens/units';

export interface Archived {
  stamp: string; // 20261210-195511
  ts: number;
  dir: string; // sites-enabled | sites-available | conf.d
  name: string;
  size: number;
  link: string | null; // a symlink: where it pointed
}

export class Root {
  available = false;
  version = 0;
  units: string[] = [];
  private checked = 0;

  /** Is the helper installed, and may this user run it? (sudo -n: never asks for a password) */
  async probe(force = false): Promise<boolean> {
    if (!force && Date.now() - this.checked < 60_000) return this.available;
    this.checked = Date.now();
    if (process.platform !== 'linux' || !fs.existsSync(HELPER)) {
      this.available = false;
      return false;
    }
    try {
      const out = await this.run(['ping'], 10_000);
      const [first, ...rest] = out.trim().split('\n');
      this.version = Number(first.split(' ')[1]) || 0;
      this.units = rest.filter(Boolean);
      this.available = true;
    } catch {
      this.available = false;
    }
    return this.available;
  }

  run(args: string[], timeout = 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('sudo', ['-n', HELPER, ...args], { timeout, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || stdout || err.message).trim().split('\n').slice(-6).join('\n')));
        else resolve(stdout);
      });
    });
  }

  /** Where a file in the nginx config goes: its folder (sites-enabled, ...) and name, or an error for anything else. */
  static siteFile(file: string, conf: string): { dir: string; name: string } {
    const base = path.dirname(conf); // /etc/nginx
    const dir = path.basename(path.dirname(file));
    if (path.dirname(path.dirname(file)) !== base || !['sites-enabled', 'sites-available', 'conf.d'].includes(dir))
      throw new Error(`only files in ${base}/sites-enabled, sites-available or conf.d can be archived`);
    if (base !== '/etc/nginx') throw new Error('archiving works for /etc/nginx only');
    return { dir, name: path.basename(file) };
  }

  async archive(file: string, conf: string): Promise<string> {
    const { dir, name } = Root.siteFile(file, conf);
    return (await this.run(['nginx-archive', dir, name])).trim();
  }

  async restore(stamp: string, dir: string, name: string) {
    await this.run(['nginx-restore', stamp, dir, name]);
  }

  /** What is in the archive (readable by anyone: the folders are 755). */
  archived(): Archived[] {
    const out: Archived[] = [];
    let stamps: string[] = [];
    try {
      stamps = fs.readdirSync(ARCHIVE).filter((s) => /^\d{8}-\d{6}$/.test(s));
    } catch {
      return out;
    }
    for (const stamp of stamps)
      for (const dir of ['sites-enabled', 'sites-available', 'conf.d']) {
        let names: string[] = [];
        try {
          names = fs.readdirSync(path.join(ARCHIVE, stamp, dir));
        } catch {
          continue;
        }
        const [, d, t] = /^(\d{8})-(\d{6})$/.exec(stamp)!;
        const ts = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}`).getTime();
        for (const name of names) {
          const p = path.join(ARCHIVE, stamp, dir, name);
          const st = fs.lstatSync(p);
          out.push({ stamp, ts, dir, name, size: st.size, link: st.isSymbolicLink() ? fs.readlinkSync(p) : null });
        }
      }
    return out.sort((a, b) => b.ts - a.ts);
  }
}

/** The units in /etc/hostlens/units now (readable by anyone: 644). */
function currentUnits(): string[] {
  try {
    return fs.readFileSync(UNITS, 'utf8').split('\n').map((u) => u.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** `hostlens root setup|remove|status`: install the helper root-owned (sudo asks for a password if it needs one).
 *  units: --units a,b (null: not given, keep the ones installed; ["none"]: none). */
export function rootCommand(args: string[], given: string[] | null) {
  const [cmd] = args;
  if (process.platform !== 'linux') throw new Error('the root helper is for Linux servers');
  const user = os.userInfo().username;
  if (user === 'root') throw new Error('run this as the user the agent runs as (it uses sudo itself), not as root');
  const sudo = (a: string[]) => {
    const r = spawnSync('sudo', a, { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`sudo ${a.join(' ')} failed`);
  };
  if (cmd === 'status' || !cmd) {
    const r = spawnSync('sudo', ['-n', HELPER, 'ping'], { encoding: 'utf8' });
    if (r.status !== 0) return console.log(`not set up (${HELPER} ${fs.existsSync(HELPER) ? 'is there, but sudo will not run it for ' + user : 'is missing'}): hostlens root setup`);
    const [v, ...u] = r.stdout.trim().split('\n');
    return console.log(`${v} works for ${user}\nsystemd units it may control: ${u.join(', ') || 'none'} (hostlens root setup --units a,b)\narchive: ${ARCHIVE}`);
  }
  if (cmd === 'remove') {
    sudo(['rm', '-f', SUDOERS, HELPER, UNITS]);
    return console.log(`removed ${HELPER}, ${SUDOERS} and ${UNITS}; the archive in ${ARCHIVE} is kept`);
  }
  if (cmd !== 'setup') throw new Error('usage: hostlens root setup [--units nginx,redis-server | --units none] | status | remove');
  // the helper matches the name as systemd shows it without ".service"
  const kept = given === null ? currentUnits() : [];
  const named = given === null ? kept : given.length === 1 && given[0] === 'none' ? [] : given;
  const units = [...new Set(named.map((u) => u.replace(/\.service$/, '')))];
  if (given === null && kept.length) console.log(`keeping the units already allowed: ${units.join(', ')} (--units a,b to change them, --units none for none)`);
  const bad = units.find((u) => !/^[A-Za-z0-9._@-]+$/.test(u) || u.startsWith('-'));
  if (bad) throw new Error(`not a unit name: ${bad}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hostlens-root-'));
  try {
    const script = path.join(tmp, 'hostlens-root');
    fs.copyFileSync(path.join(__dirname, '..', 'root', 'hostlens-root.sh'), script);
    const rule = path.join(tmp, 'sudoers');
    fs.writeFileSync(rule, `# Hostlens: ${user} may run the Hostlens root helper (and nothing else) without a password\n${user} ALL=(root) NOPASSWD: ${HELPER}\n`);
    const list = path.join(tmp, 'units');
    fs.writeFileSync(list, units.map((u) => `${u}\n`).join(''));
    console.log(`installing ${HELPER} (root-owned) and ${SUDOERS}; sudo may ask for ${user}'s password`);
    sudo(['install', '-o', 'root', '-g', 'root', '-m', '755', script, HELPER]);
    sudo(['visudo', '-cf', rule]);
    sudo(['install', '-o', 'root', '-g', 'root', '-m', '440', rule, SUDOERS]);
    sudo(['install', '-d', '-o', 'root', '-g', 'root', '-m', '755', path.dirname(UNITS)]);
    sudo(['install', '-o', 'root', '-g', 'root', '-m', '644', list, UNITS]);
    console.log(`done. systemd units Hostlens may restart / stop / start: ${units.join(', ') || 'none'}.\nThe agent picks this up within a minute; no restart needed.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
