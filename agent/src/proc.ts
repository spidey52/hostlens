// The machine's process table: pid -> parent, resident memory and CPU %. Linux reads /proc directly
// (cheap enough to do every second); other systems (macOS, for local demos) ask `ps`.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

export interface Proc {
  pid: number;
  ppid: number;
  rssKb: number;
  cpu: number; // % of one core since the previous read
}

export interface ProcReader {
  read(): Promise<Map<number, Proc>>;
}

const getconf = (name: string, fallback: number) => {
  try {
    return Number(execFileSync('getconf', [name], { encoding: 'utf8' }).trim()) || fallback;
  } catch {
    return fallback;
  }
};

class LinuxProc implements ProcReader {
  private pageKb = getconf('PAGESIZE', 4096) / 1024;
  private hz = getconf('CLK_TCK', 100);
  private prev = new Map<number, number>(); // pid -> cpu ticks
  private prevAt = 0;

  async read() {
    const now = Date.now();
    const dt = this.prevAt ? (now - this.prevAt) / 1000 : 0;
    const out = new Map<number, Proc>();
    const ticks = new Map<number, number>();
    for (const e of fs.readdirSync('/proc')) {
      const pid = Number(e);
      if (!pid) continue;
      let stat: string;
      try {
        stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      } catch {
        continue; // exited while we looked
      }
      // fields after "(comm)": index 0 = field 3 (state); ppid = 4, utime = 14, stime = 15, rss = 24
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const t = Number(f[11]) + Number(f[12]);
      ticks.set(pid, t);
      const before = this.prev.get(pid);
      const cpu = dt > 0 && before !== undefined ? ((t - before) / this.hz / dt) * 100 : 0;
      out.set(pid, { pid, ppid: Number(f[1]), rssKb: Number(f[21]) * this.pageKb, cpu });
    }
    this.prev = ticks;
    this.prevAt = now;
    return out;
  }
}

class PsProc implements ProcReader {
  read() {
    return new Promise<Map<number, Proc>>((resolve, reject) =>
      execFile('ps', ['-axo', 'pid=,ppid=,rss=,%cpu='], { maxBuffer: 16 << 20 }, (err, stdout) => {
        if (err) return reject(err);
        const out = new Map<number, Proc>();
        for (const line of stdout.split('\n')) {
          const [pid, ppid, rss, cpu] = line.trim().split(/\s+/).map(Number);
          if (pid) out.set(pid, { pid, ppid, rssKb: rss, cpu: cpu || 0 });
        }
        resolve(out);
      }),
    );
  }
}

export const procReader = (): ProcReader => (fs.existsSync('/proc/self/stat') ? new LinuxProc() : new PsProc());

/** Host memory: Linux uses MemAvailable (what is really free), elsewhere os.freemem(). */
export function hostMemory() {
  const totalKb = Math.round(os.totalmem() / 1024);
  try {
    const m = /MemAvailable:\s+(\d+) kB/.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
    if (m) return { totalKb, usedKb: totalKb - Number(m[1]) };
  } catch {}
  return { totalKb, usedKb: totalKb - Math.round(os.freemem() / 1024) };
}
