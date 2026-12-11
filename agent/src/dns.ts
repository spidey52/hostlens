// Does each nginx domain still point at this server? Its DNS A/AAAA records against this server's own addresses: the
// network interfaces, plus the public address a cloud gives it outside the VM (Google Cloud's metadata server, a local
// address), plus --public-ip. Domains behind Cloudflare's proxy resolve to Cloudflare, so for them it cannot be told.
// Read only; results kept 10 minutes.
import dns from 'node:dns';
import http from 'node:http';
import os from 'node:os';

export type Verdict = 'here' | 'elsewhere' | 'proxy' | 'none' | 'error';
export interface DnsResult {
  checked: number; // ms epoch
  addresses: string[]; // this server's, as compared
  names: Record<string, { ips: string[]; verdict: Verdict; error?: string }>;
}

// Cloudflare's published IPv4 ranges (cloudflare.com/ips-v4)
const CLOUDFLARE = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const toInt = (ip: string) => ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
const inRange = (ip: string, cidr: string) => {
  const [base, bits] = cidr.split('/');
  const mask = Number(bits) ? (~0 << (32 - Number(bits))) >>> 0 : 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
};
const isCloudflare = (ip: string) => ip.includes('.') && CLOUDFLARE.some((c) => inRange(ip, c));

function gcpExternalIps(): Promise<string[]> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '169.254.169.254', path: '/computeMetadata/v1/instance/network-interfaces/?recursive=true', headers: { 'Metadata-Flavor': 'Google' }, timeout: 1500 },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          try {
            const ifs = JSON.parse(body) as any[];
            resolve(ifs.flatMap((i) => (i.accessConfigs ?? []).map((a: any) => a.externalIp).filter(Boolean)));
          } catch {
            resolve([]);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve([]));
  });
}

/** A name nginx serves that DNS can answer for (not _, localhost, an IP, a wildcard or a regex). */
export const checkable = (n: string) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n) && !/^\d+\.\d+\.\d+\.\d+$/.test(n);

export class DnsCheck {
  private cache?: { at: number; value: Promise<DnsResult> };
  constructor(private publicIps: string[]) {}

  run(names: string[]): Promise<DnsResult> {
    if (this.cache && Date.now() - this.cache.at < 10 * 60_000) return this.cache.value;
    const value = this.check([...new Set(names.filter(checkable).map((n) => n.toLowerCase()))]);
    this.cache = { at: Date.now(), value };
    value.catch(() => (this.cache = undefined));
    return value;
  }

  private async check(names: string[]): Promise<DnsResult> {
    const mine = new Set<string>(this.publicIps);
    for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (!a.internal) mine.add(a.address);
    for (const ip of await gcpExternalIps()) mine.add(ip);
    const resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
    const out: DnsResult['names'] = {};
    let next = 0;
    const worker = async () => {
      while (next < names.length) {
        const n = names[next++];
        const ips: string[] = [];
        let error = '';
        for (const fn of [resolver.resolve4.bind(resolver), resolver.resolve6.bind(resolver)]) {
          try {
            ips.push(...(await fn(n)));
          } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code !== 'ENODATA' && code !== 'ENOTFOUND') error = code ?? (e as Error).message;
          }
        }
        const verdict: Verdict = ips.some((ip) => mine.has(ip)) ? 'here' : ips.length && ips.every(isCloudflare) ? 'proxy' : ips.length ? 'elsewhere' : error ? 'error' : 'none';
        out[n] = { ips, verdict, ...(error && !ips.length ? { error } : {}) };
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return { checked: Date.now(), addresses: [...mine], names: out };
  }
}
