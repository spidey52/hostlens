// node --test dist/  (npm test)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Outbox } from './outbox.js';
import { cleanHubUrl, readHubConfig, writeHubConfig } from './link.js';
import { CertCheck, covers } from './certs.js';
import { loadConfig, parseListen } from './nginx.js';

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
  o.flush();
  assert.equal(files(dir).length, 0); // the live batch was acked: nothing goes back into the files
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

test('certificate names: wildcards cover one label', () => {
  assert.equal(covers('*.example.com', 'a.example.com'), true);
  assert.equal(covers('*.example.com', 'a.b.example.com'), false);
  assert.equal(covers('*.example.com', 'example.com'), false);
  assert.equal(covers('Example.com', 'example.com'), true);
});

test('nginx listen forms: port, address, IPv6, name, quic, proxy_protocol, unix', () => {
  assert.deepEqual(parseListen(['443', 'ssl', 'http2']), { port: 443, ssl: true, def: false });
  assert.deepEqual(parseListen(['10.0.0.5:443', 'ssl']), { port: 443, ssl: true, def: false, addr: '10.0.0.5' });
  assert.deepEqual(parseListen(['0.0.0.0:80']), { port: 80, ssl: false, def: false });
  assert.deepEqual(parseListen(['*:8080', 'default_server']), { port: 8080, ssl: false, def: true });
  assert.deepEqual(parseListen(['[::]:443', 'ssl']), { port: 443, ssl: true, def: false, addr: '::' });
  assert.deepEqual(parseListen(['[::1]']), { port: 80, ssl: false, def: false, addr: '::1' });
  assert.deepEqual(parseListen(['localhost:8443', 'ssl']), { port: 8443, ssl: true, def: false, addr: 'localhost' });
  assert.deepEqual(parseListen(['443', 'quic', 'reuseport']), { port: 443, ssl: true, def: false, udp: true });
  assert.deepEqual(parseListen(['443', 'ssl', 'proxy_protocol']), { port: 443, ssl: true, def: false, proxy: true });
  assert.equal(parseListen(['unix:/run/a.sock']).port, 0);
});

test('certificate probe: refused port, IPv6 wildcard, a PROXY line first', async () => {
  const net = await import('node:net');
  // a listener that answers only after a PROXY line: it records the line, then closes (no TLS)
  const lines: string[] = [];
  const srv = net.createServer((c) => c.once('data', (d) => (lines.push(String(d).split('\r\n')[0]), c.destroy())));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const r = await new CertCheck().run([
    { name: 'a.example.com', port, proxy: true },
    { name: 'b.example.com', port: 1, addr: '::' },
  ]);
  srv.close();
  assert.match(lines[0] ?? '', new RegExp(`^PROXY TCP4 127\\.0\\.0\\.1 127\\.0\\.0\\.1 1 ${port}$`));
  assert.ok('error' in r.names['a.example.com']);
  const b = r.names['b.example.com'];
  assert.ok('error' in b && /\[::1\]:1|EADDRNOTAVAIL|ENETUNREACH|EAFNOSUPPORT/.test(b.error), JSON.stringify(b));
});

test('nginx config: editor swap files, odd whitespace and an include of itself do not run away', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-ngx-'));
  try {
    const sites = path.join(dir, 'sites-enabled');
    fs.mkdirSync(sites);
    fs.writeFileSync(path.join(dir, 'nginx.conf'), `events {}\nhttp {\n  include ${sites}/*;\n}\n`);
    fs.writeFileSync(path.join(sites, 'api'), 'server {\n  server_name api.example.com;\f\n  listen 80;\n}\n');
    // what vim leaves next to a file it edits: binary, the lines backwards, a form feed and a vertical tab in it
    const swap = Buffer.concat([Buffer.from('b0VIM 9.1\0\0\0\f\v'), Buffer.alloc(64), Buffer.from('}\n  location / { proxy_pass http://127.0.0.1:3000; }\nserver {\n\v\f\0')]);
    fs.writeFileSync(path.join(sites, '.api.swp'), swap);
    fs.writeFileSync(path.join(sites, 'api.bak'), swap); // the same bytes under a name nginx would read
    fs.writeFileSync(path.join(sites, 'loop'), `include ${sites}/loop;\nserver { server_name loop.example.com; listen 81; }\n`);

    const t = Date.now();
    const c = loadConfig(path.join(dir, 'nginx.conf'));
    assert.ok(Date.now() - t < 2000, 'read in well under two seconds');
    const read = c.files.map((f) => path.basename(f.path));
    assert.ok(!read.includes('.api.swp'), 'a dot file is skipped, as nginx does');
    assert.ok(read.includes('api.bak') && read.includes('loop'));
    assert.ok(c.errors.some((e) => e.includes('includes itself')));
    const names = JSON.stringify(c.tree);
    assert.ok(names.includes('api.example.com') && names.includes('loop.example.com'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
