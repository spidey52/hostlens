// Everything this agent measures goes to its hub; nothing is kept here in a database. While the hub does not take
// it (down, unreachable, not joined yet, or not answering), the batches wait in files:
//   <data-dir>/buffer/<created ms>.jsonl     one batch per line, a new file every hour
// at most `keepDays` days (buffer-days: 1 by default, up to 7) and `maxBytes` in all: past that the oldest file goes first. When the hub is back,
// the files are sent oldest first and each is deleted once the hub has stored every batch in it.
//
//   agent -> hub  {t:"data", id, stream, rows}      hub -> agent  {t:"ack", id}   (once it is in the database)
// A batch keeps its id in the file, and the hub skips an id it stored before: sending one twice is harmless.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Batch {
  id: string;
  stream: string;
  rows: unknown[];
  ts: number;
}

const ACK_WAIT = 30_000; // no ack this long: the hub is not taking it now, into the files with it
const RETRY_AFTER = 60_000; // a send from the files that got no ack: try the files again after this
const WINDOW = 32; // batches from the files in flight at once
const SEGMENT_MS = 3_600_000;
const MAX_ROWS = 2000; // rows per batch
const DAY = 86_400_000;

export class Outbox {
  private out: ((s: string) => void) | null = null;
  private inflight = new Map<string, { b: Batch; sent: number; seg?: string }>();
  private file: string | null = null; // the file being written
  private fileAt = 0;
  private replay: { seg: string; queue: string[]; pending: number; seen: Set<string>; at: number } | null = null;
  private replayAfter = 0;
  private timer: NodeJS.Timeout;
  /** Rows this agent sent since it started, and when the hub last stored something. */
  readonly stats = { sent: 0, acked: 0, lastAck: 0 };
  /** Called when the last file was sent and deleted. */
  onEmpty: (() => void) | null = null;

  constructor(
    readonly dir: string,
    private keepDays: number,
    private maxBytes: number,
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.prune();
    this.timer = setInterval(() => this.tick(), 5_000);
    this.timer.unref();
  }

  /** New rows for the hub: sent now when the link is up, else into the files. */
  push(stream: string, rows: unknown[]) {
    for (let i = 0; i < rows.length; i += MAX_ROWS) {
      const b: Batch = { id: crypto.randomUUID(), stream, rows: rows.slice(i, i + MAX_ROWS), ts: Date.now() };
      if (this.out) this.send(b);
      else this.spool([b]);
    }
  }

  /** The link is up: `out` sends to the hub. The files go first, in the background. */
  up(out: (s: string) => void) {
    this.out = out;
    this.replayAfter = 0;
    this.startReplay();
  }

  /** The link is down: what the hub has not acked goes into the files (what came from the files stays there). */
  down() {
    this.out = null;
    this.replay = null;
    const live = [...this.inflight.values()].filter((e) => !e.seg).map((e) => e.b);
    this.inflight.clear();
    this.spool(live);
  }

  ack(id: string) {
    const e = this.inflight.get(id);
    if (!e) return;
    this.inflight.delete(id);
    this.stats.acked += e.b.rows.length;
    this.stats.lastAck = Date.now();
    const r = this.replay;
    if (e.seg && r && r.seg === e.seg) {
      r.pending--;
      r.at = Date.now();
      this.pump();
    }
  }

  /** At shutdown: what the hub has not acked, into the files, so nothing is lost. */
  flush() {
    clearInterval(this.timer);
    this.down();
  }

  /** What waits in the files. */
  buffered() {
    let bytes = 0;
    const segs = this.segments();
    for (const s of segs) bytes += fs.statSync(path.join(this.dir, s), { throwIfNoEntry: false })?.size ?? 0;
    return { files: segs.length, bytes, oldest: segs.length ? Number(segs[0].split('.')[0]) : null };
  }

  private send(b: Batch, seg?: string) {
    this.inflight.set(b.id, { b, sent: Date.now(), seg });
    this.stats.sent += b.rows.length;
    this.out!(JSON.stringify({ t: 'data', id: b.id, stream: b.stream, rows: b.rows }));
  }

  private tick() {
    const now = Date.now();
    const late: Batch[] = [];
    let replayStuck = false;
    for (const [id, e] of this.inflight) {
      if (now - e.sent < ACK_WAIT) continue;
      this.inflight.delete(id);
      if (e.seg) replayStuck = true; // it is still in its file
      else late.push(e.b);
    }
    if (late.length) this.spool(late);
    // a replay that gets no answers any more (whatever the reason): start that file again later
    if (this.replay && now - this.replay.at > ACK_WAIT) replayStuck = true;
    if (replayStuck) {
      this.replay = null;
      for (const [id, e] of this.inflight) if (e.seg) this.inflight.delete(id);
      this.replayAfter = now + RETRY_AFTER;
    }
    this.prune();
    this.startReplay();
  }

  private segments() {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => /^\d+\.jsonl$/.test(f))
        .sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0]));
    } catch {
      return [];
    }
  }

  private spool(batches: Batch[]) {
    if (!batches.length) return;
    const now = Date.now();
    if (!this.file || now - this.fileAt > SEGMENT_MS) {
      let at = now;
      while (fs.existsSync(path.join(this.dir, `${at}.jsonl`))) at++;
      this.file = `${at}.jsonl`;
      this.fileAt = now;
    }
    try {
      fs.appendFileSync(path.join(this.dir, this.file), batches.map((b) => JSON.stringify(b)).join('\n') + '\n', { mode: 0o600 });
    } catch (e) {
      console.error('[buffer] cannot write:', (e as Error).message);
    }
  }

  /** Older than keepDays, or past maxBytes in all: the oldest files go. */
  private prune() {
    const cut = Date.now() - this.keepDays * DAY;
    const segs = this.segments();
    const sizes = segs.map((s) => fs.statSync(path.join(this.dir, s), { throwIfNoEntry: false })?.size ?? 0);
    let total = sizes.reduce((a, b) => a + b, 0);
    segs.forEach((s, i) => {
      const old = Number(s.split('.')[0]) + SEGMENT_MS < cut;
      if (!old && total <= this.maxBytes) return;
      if (s === this.file || s === this.replay?.seg) return;
      fs.rmSync(path.join(this.dir, s), { force: true });
      total -= sizes[i];
      console.log(`[buffer] dropped ${s}: ${old ? `older than ${this.keepDays} days` : 'over the size limit'} (the hub was not reachable)`);
    });
  }

  /** Send the files, oldest first: the one being written is closed first, later batches start a new one. */
  private startReplay() {
    if (!this.out || this.replay || Date.now() < this.replayAfter) return;
    const segs = this.segments();
    if (!segs.length) return;
    if (this.file && segs.includes(this.file)) this.file = null; // closed: later batches start a new file
    const seg = segs[0];
    let lines: string[];
    try {
      lines = fs.readFileSync(path.join(this.dir, seg), 'utf8').split('\n').filter(Boolean);
    } catch {
      return;
    }
    this.replay = { seg, queue: lines, pending: 0, seen: new Set(), at: Date.now() };
    this.pump();
  }

  private pump() {
    const r = this.replay;
    if (!r || !this.out) return;
    while (r.pending < WINDOW && r.queue.length) {
      const line = r.queue.shift()!;
      let b: Batch;
      try {
        b = JSON.parse(line);
      } catch {
        continue; // a line cut off by a crash
      }
      if (!b?.id || r.seen.has(b.id) || this.inflight.has(b.id)) continue; // the same batch twice in the files: once is enough
      r.seen.add(b.id);
      r.pending++;
      this.send(b, r.seg);
    }
    if (!r.queue.length && r.pending <= 0) {
      fs.rmSync(path.join(this.dir, r.seg), { force: true });
      this.replay = null;
      this.startReplay();
      if (!this.replay && !this.segments().length) this.onEmpty?.();
    }
  }
}
