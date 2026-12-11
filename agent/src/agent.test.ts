// node --test dist/  (npm test)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Outbox } from './outbox.js';
import { cleanHubUrl, readHubConfig, writeHubConfig } from './link.js';

test('hub addresses are tidied', () => {
  assert.equal(cleanHubUrl('100.64.0.10'), 'ws://100.64.0.10:9600');
  assert.equal(cleanHubUrl('ws://100.64.0.10:9600/'), 'ws://100.64.0.10:9600');
  assert.equal(cleanHubUrl('https://hub.example.com'), 'wss://hub.example.com');
  assert.equal(cleanHubUrl('ws://h:9600/link'), 'ws://h:9600');
});

test('hub.json is written private and read back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-'));
  writeHubConfig(dir, { url: 'ws://h:9600', key: 'hlj_x', joined: 1 });
  assert.equal(fs.statSync(path.join(dir, 'hub.json')).mode & 0o777, 0o600);
  assert.equal(readHubConfig(dir)?.key, 'hlj_x');
  writeHubConfig(dir, null);
  assert.equal(readHubConfig(dir), null);
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hl-'));
const files = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));

test('readings wait in files while the hub is away, and go when it is back', () => {
  const dir = tmp();
  const o = new Outbox(dir, 1, 1 << 30);
  o.push('samples', [[1, 'a', 1, 1, 0, 0]]);
  o.push('disk', [[1, '/', 1, 2, 0, 0]]);
  assert.equal(files(dir).length, 1);
  assert.equal(o.buffered().files, 1);
  const sent: any[] = [];
  o.up((s) => sent.push(JSON.parse(s)));
  assert.deepEqual(sent.map((m) => m.stream), ['samples', 'disk']); // oldest first
  o.push('events', [[2, 'a', 'restart', null]]); // live, while the file is still going
  assert.equal(sent.length, 3);
  o.ack(sent[0].id);
  assert.equal(files(dir).length, 1); // not all of it stored yet
  o.ack(sent[1].id);
  assert.equal(files(dir).length, 0); // the file is gone once the hub has all of it
  o.ack(sent[2].id);
  assert.equal(o.stats.acked, 3);
  o.flush();
  assert.equal(files(dir).length, 0);
});

test('what the hub did not ack is kept when the link drops or the agent stops', () => {
  const dir = tmp();
  const o = new Outbox(dir, 1, 1 << 30);
  const sent: any[] = [];
  o.up((s) => sent.push(JSON.parse(s)));
  o.push('samples', [[1, 'a', 1, 1, 0, 0]]);
  o.push('samples', [[2, 'a', 1, 1, 0, 0]]);
  o.ack(sent[0].id);
  o.down();
  const lines = fs.readFileSync(path.join(dir, files(dir)[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].id, sent[1].id); // same id: the hub skips it if it had stored it after all
  o.flush();
});

test('big pushes are split into batches', () => {
  const o = new Outbox(tmp(), 1, 1 << 30);
  const sent: any[] = [];
  o.up((s) => sent.push(JSON.parse(s)));
  o.push('samples', Array.from({ length: 4500 }, (_, i) => [i]));
  assert.deepEqual(sent.map((m) => m.rows.length), [2000, 2000, 500]);
  o.flush();
});

test('files older than the buffer days, or past the size limit, are dropped oldest first', () => {
  const dir = tmp();
  const day = 86_400_000;
  const old = Date.now() - 3 * day;
  fs.writeFileSync(path.join(dir, `${old}.jsonl`), '{"id":"x","stream":"s","rows":[]}\n');
  fs.writeFileSync(path.join(dir, `${Date.now() - 1000}.jsonl`), '{"id":"y","stream":"s","rows":[]}\n');
  const o = new Outbox(dir, 1, 1 << 30); // prunes at start
  assert.deepEqual(files(dir).length, 1);
  o.flush();
  const dir2 = tmp();
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(dir2, `${Date.now() - (3 - i) * 1000}.jsonl`), 'x'.repeat(100) + '\n');
  const o2 = new Outbox(dir2, 1, 150);
  assert.equal(files(dir2).length, 1); // the newest stays
  o2.flush();
});

test('the same batch twice in the files is sent once, and the file still goes', () => {
  const dir = tmp();
  const line = JSON.stringify({ id: 'a', stream: 's', rows: [1], ts: 1 });
  fs.writeFileSync(path.join(dir, `${Date.now() - 5000}.jsonl`), `${line}\n${line}\n`);
  const o = new Outbox(dir, 1, 1 << 30);
  const sent: any[] = [];
  o.up((s) => sent.push(JSON.parse(s)));
  assert.equal(sent.length, 1);
  o.ack('a');
  assert.equal(files(dir).length, 0);
  o.flush();
});
