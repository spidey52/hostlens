// Disks: every real file system's size, used and free space and inodes, read every minute (--disk-every) and sent
// to the hub (which keeps the history and works out when each fills up); what Docker keeps on disk; and once a
// night the size of the folders two levels deep on each disk (`du`), to see which one grew. Only reads.
import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { Feed } from './feed.js';
import type { Docker, DockerDf } from './docker.js';

export interface Disk {
  mount: string;
  device: string;
  fs: string;
  totalKb: number;
  usedKb: number;
  availKb: number; // what a normal user can still write (the reserved blocks are not counted)
  inodes: number;
  inodesUsed: number;
}

export interface Forecast {
  kbPerDay: number; // the trend over the last days (negative: it shrinks)
  daysLeft: number | null; // at that rate, until it is full; null when it does not grow
  days: number; // how many days of history the trend is from
}

// file systems that hold data; tmpfs, overlay (Docker), squashfs (snaps), proc... are left out
const REAL = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs', 'jfs', 'reiserfs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'nfs', 'nfs4', 'cifs', 'smb3', 'apfs', 'hfs']);
const SCAN_HOUR = 3; // the nightly folder scan starts after 03:00, server time
const SCAN_DEPTH = 2;
const SCAN_TIMEOUT = 30 * 60_000;

const unescape = (s: string) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

function mounts(): { mount: string; device: string; fs: string }[] {
  if (fs.existsSync('/proc/self/mounts')) {
    const seen = new Set<string>();
    const out: { mount: string; device: string; fs: string }[] = [];
    for (const l of fs.readFileSync('/proc/self/mounts', 'utf8').split('\n')) {
      const [device, mp, type] = l.split(' ');
      if (!mp || !REAL.has(type)) continue;
      const mount = unescape(mp);
      if (/^\/(snap|var\/lib\/docker|run\/docker)\//.test(mount)) continue;
      if (seen.has(device)) continue; // the same device mounted twice (bind mounts): once
      seen.add(device);
      out.push({ mount, device, fs: type });
    }
    return out;
  }
  // macOS (local demos): the data volume and external disks
  try {
    const out: { mount: string; device: string; fs: string }[] = [];
    const text = require('node:child_process').execFileSync('mount', [], { encoding: 'utf8' }) as string;
    for (const l of text.split('\n')) {
      const m = /^(\/dev\/\S+) on (.+) \((\w+)/.exec(l);
      if (m && (m[2] === '/System/Volumes/Data' || (m[2].startsWith('/Volumes/') && !/^\/Volumes\/(Recovery|Preboot|Update|VM)$/.test(m[2])))) out.push({ device: m[1], mount: m[2], fs: m[3] });
    }
    return out;
  } catch {
    return [{ mount: '/', device: '', fs: '' }];
  }
}

export function readDisks(): Disk[] {
  const out: Disk[] = [];
  for (const m of mounts()) {
    try {
      const s = fs.statfsSync(m.mount);
      const kb = (blocks: number) => Math.round((blocks * s.bsize) / 1024);
      const totalKb = kb(s.blocks);
      if (!totalKb) continue;
      out.push({ ...m, totalKb, usedKb: kb(s.blocks - s.bfree), availKb: kb(s.bavail), inodes: s.files, inodesUsed: s.files - s.ffree });
    } catch {} // gone, or not ours to read
  }
  return out;
}

/** "Use%" as df counts it: used / (used + what users may still write). */
export const usePct = (d: Disk) => (d.usedKb + d.availKb ? Math.round((d.usedKb / (d.usedKb + d.availKb)) * 1000) / 10 : 0);

const today = () => {
  const d = new Date(); // the server's own day
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export class Storage extends EventEmitter {
  disks: Disk[] = [];
  scanning: { since: number; root: string } | null = null;
  lastScanError = '';
  private timer?: NodeJS.Timeout;
  private scanTimer?: NodeJS.Timeout;
  private child?: ReturnType<typeof spawn>;

  constructor(
    private feed: Feed,
    private everyMs: number,
    readonly scanRoots: string[] | null, // folders scanned at night; null = no scan
    private docker: Docker | null,
  ) {
    super();
    this.disks = readDisks();
  }

  start() {
    const sample = () => {
      try {
        this.disks = readDisks();
        this.feed.addDisks(Date.now(), this.disks);
      } catch (e) {
        console.error('[disk]', (e as Error).message);
      }
    };
    sample();
    this.timer = setInterval(sample, this.everyMs);
    this.timer.unref();
    if (this.scanRoots) {
      // look every 10 minutes whether tonight's scan is due; the first one 5 minutes after start when there is none yet
      const due = () => {
        const day = this.feed.folderDay();
        if (!day) return true;
        return day !== today() && new Date().getHours() >= SCAN_HOUR;
      };
      const check = () => {
        if (!this.scanning && due()) void this.scan();
      };
      setTimeout(check, 5 * 60_000).unref();
      this.scanTimer = setInterval(check, 10 * 60_000);
      this.scanTimer.unref();
    }
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.scanTimer);
    this.child?.kill();
  }

  /** The fullest disk, for the app bar. */
  fullest(): { mount: string; pct: number } | null {
    let best: { mount: string; pct: number } | null = null;
    for (const d of this.disks) {
      const pct = usePct(d);
      if (!best || pct > best.pct) best = { mount: d.mount, pct };
    }
    return best;
  }

  /** What Docker keeps on disk; asked apart from the disks, as it can take a minute. null: no Docker here. */
  async dockerDf(): Promise<DockerDf | null> {
    return this.docker?.up ? this.docker.systemDf() : null;
  }

  summary() {
    return {
      // forecast: filled in by the hub from its history
      disks: this.disks.map((d) => ({ ...d, pct: usePct(d), forecast: null as Forecast | null })),
      scan: { roots: this.scanRoots, running: this.scanning, lastError: this.lastScanError, hour: SCAN_HOUR },
    };
  }

  /** Folder sizes two levels deep under each scan root, with du, at the lowest priority. One scan at a time. */
  async scan(): Promise<void> {
    if (this.scanning || !this.scanRoots) return;
    const ts = Date.now();
    const day = today();
    const rows: [string, number][] = [];
    const errors: string[] = [];
    try {
      for (const root of this.scanRoots) {
        this.scanning = { since: ts, root };
        this.emit('scan', this.scanning);
        const found = await this.du(root, errors);
        rows.push(...found);
      }
      if (rows.length) this.feed.addFolders(day, ts, rows);
      this.lastScanError = errors.length ? errors.join('; ') : '';
    } catch (e) {
      this.lastScanError = (e as Error).message;
    } finally {
      this.feed.setFolderDay(day); // done for today, rows or not: no new try every 10 minutes
      this.scanning = null;
      this.emit('scan', null);
    }
  }

  private du(root: string, errors: string[]): Promise<[string, number][]> {
    return new Promise((resolve) => {
      const args = ['-n', '19', 'du', '-x', '-k', '-d', String(SCAN_DEPTH), root];
      const child = spawn('nice', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.child = child;
      const out: [string, number][] = [];
      let rest = '';
      let denied = 0;
      child.stdout.on('data', (d: Buffer) => {
        const parts = (rest + d.toString('utf8')).split('\n');
        rest = parts.pop() ?? '';
        for (const l of parts) {
          const i = l.indexOf('\t');
          if (i > 0) out.push([l.slice(i + 1), Number(l.slice(0, i))]);
        }
      });
      child.stderr.on('data', (d: Buffer) => (denied += (d.toString('utf8').match(/Permission denied|Operation not permitted/g) ?? []).length));
      const timer = setTimeout(() => {
        errors.push(`${root}: stopped after ${SCAN_TIMEOUT / 60_000} minutes`);
        child.kill();
      }, SCAN_TIMEOUT);
      child.on('error', (e) => errors.push(`${root}: ${e.message}`));
      child.on('close', () => {
        clearTimeout(timer);
        if (denied) errors.push(`${root}: ${denied} folder${denied > 1 ? 's' : ''} the agent's user may not read (not counted)`);
        resolve(out);
      });
    });
  }
}

/** One folder's whole size now (du -s), for the file browser. Folders the agent may not read are not counted. */
export function folderSize(p: string): Promise<{ kb: number; partial: boolean }> {
  return new Promise((resolve, reject) =>
    execFile('nice', ['-n', '19', 'du', '-s', '-x', '-k', p], { timeout: 120_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const kb = Number(String(stdout).split('\t')[0]);
      if (!Number.isFinite(kb) || !String(stdout).trim()) return reject(err ?? new Error('du gave no size'));
      resolve({ kb, partial: Boolean(String(stderr).trim()) });
    }),
  );
}

export const defaultScanRoots = () => (os.platform() === 'linux' ? readDisks().map((d) => d.mount) : null);
