// Which HTTPS certificate does nginx give each domain, and until when? Asked of nginx itself on this server (a TLS
// handshake to 127.0.0.1, or the address the site listens on, with the domain as SNI), so no root is needed to read the
// certificate files. Read only; results kept 10 minutes.
import net from 'node:net';
import tls from 'node:tls';
import { checkable } from './dns.js';

export interface CertInfo {
  port: number;
  subject: string; // the certificate's common name
  issuer: string; // e.g. "Let's Encrypt R11"
  validFrom: number; // ms epoch
  validTo: number;
  names: string[]; // the names it covers (subjectAltName)
  covers: boolean; // the domain is one of them (wildcards count)
  selfSigned: boolean;
}
export interface CertResult {
  checked: number;
  names: Record<string, CertInfo | { port: number; error: string }>;
}
export interface CertTarget {
  name: string;
  port: number;
  addr?: string; // the address the site listens on ('::' every IPv6 one); none: every address
  proxy?: boolean; // the port expects a PROXY line first (proxy_protocol)
}

const PROBE_MS = 5000;
const RUN_MS = 45_000; // the page waits 60 s: what is not done by then is reported as not checked
const FRESH_MS = 30_000; // a "check again" sooner than this gets the last result

/** Does a certificate name cover this domain? "*.example.com" covers one label: a.example.com, not a.b.example.com. */
export function covers(pattern: string, name: string) {
  const p = pattern.toLowerCase();
  const n = name.toLowerCase();
  if (p === n) return true;
  if (!p.startsWith('*.')) return false;
  const rest = n.slice(n.indexOf('.') + 1);
  return n.includes('.') && rest === p.slice(2);
}

const field = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

function probe(t: CertTarget): Promise<CertInfo | { port: number; error: string }> {
  return new Promise((resolve) => {
    const host = !t.addr ? '127.0.0.1' : t.addr === '::' ? '::1' : t.addr;
    const where = `${net.isIPv6(host) ? `[${host}]` : host}:${t.port}`;
    let done = false;
    const finish = (r: CertInfo | { port: number; error: string }) => {
      if (done) return;
      done = true;
      sock.destroy();
      raw?.destroy();
      resolve(r);
    };
    // proxy_protocol: nginx wants "PROXY TCP4 <from> <to> <port> <port>" before the TLS handshake
    let raw: net.Socket | undefined;
    if (t.proxy) {
      raw = net.connect({ host, port: t.port });
      const ip = net.isIPv6(host) ? '::1' : '127.0.0.1';
      raw.write(`PROXY ${net.isIPv6(host) ? 'TCP6' : 'TCP4'} ${ip} ${ip} 1 ${t.port}\r\n`);
      raw.on('error', (e: NodeJS.ErrnoException) => finish({ port: t.port, error: e.code === 'ECONNREFUSED' ? `nothing listens on ${where}` : e.message }));
    }
    const sock = tls.connect({ ...(raw ? { socket: raw } : { host, port: t.port }), servername: t.name, rejectUnauthorized: false }, () => {
      const c = sock.getPeerCertificate();
      if (!c || !c.valid_to) return finish({ port: t.port, error: 'nginx sent no certificate' });
      const names = String(c.subjectaltname ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.startsWith('DNS:'))
        .map((s) => s.slice(4));
      const subject = field(c.subject?.CN);
      const all = names.length ? names : subject ? [subject] : [];
      const issuer = [field(c.issuer?.O), field(c.issuer?.CN)].filter(Boolean).join(' ');
      finish({
        port: t.port,
        subject,
        issuer,
        validFrom: Date.parse(c.valid_from),
        validTo: Date.parse(c.valid_to),
        names: all,
        covers: all.some((n) => covers(n, t.name)),
        selfSigned: JSON.stringify(c.subject) === JSON.stringify(c.issuer),
      });
    });
    sock.setTimeout(PROBE_MS, () => finish({ port: t.port, error: `no answer on ${where}` }));
    sock.on('error', (e: NodeJS.ErrnoException) => finish({ port: t.port, error: e.code === 'ECONNREFUSED' ? `nothing listens on ${where}` : e.message }));
  });
}

export class CertCheck {
  private cache?: { at: number; key: string; value: Promise<CertResult> };

  run(targets: CertTarget[], fresh = false): Promise<CertResult> {
    const list = [...new Map(targets.filter((t) => checkable(t.name) && t.port > 0).map((t) => [t.name.toLowerCase(), { ...t, name: t.name.toLowerCase() }])).values()];
    const key = list.map((t) => `${t.name}@${t.addr ?? ''}:${t.port}${t.proxy ? 'p' : ''}`).join(',');
    const age = this.cache && this.cache.key === key ? Date.now() - this.cache.at : Infinity;
    if (age < (fresh ? FRESH_MS : 10 * 60_000)) return this.cache!.value;
    const value = this.check(list);
    this.cache = { at: Date.now(), key, value };
    value.catch(() => (this.cache = undefined));
    return value;
  }

  private async check(list: CertTarget[]): Promise<CertResult> {
    const names: CertResult['names'] = {};
    const until = Date.now() + RUN_MS;
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const t = list[next++];
        names[t.name] = Date.now() < until ? await probe(t) : { port: t.port, error: 'not checked: too many sites answered slowly' };
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return { checked: Date.now(), names };
  }
}
