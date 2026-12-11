// The nginx page's shared parts: one row per domain, where it points (DNS), which certificate it gets, its traffic,
// and the small views of a location and a config line (the Sites list and a site's dialog use them).
import { Badge, Group, Text, Tooltip } from '@mantine/core';
import { IconAlertTriangle, IconArrowBackUp, IconExternalLink, IconFolder } from '@tabler/icons-react';
import type { Agent, DnsVerdict, NginxCert, NginxCerts, NginxDns, NginxLocation, NginxSite, NginxTarget, ReqRow } from './agent';
import { go } from './url';

export interface Row {
  key: string;
  names: string[];
  ports: { port: number; ssl: boolean; note?: string }[];
  site: NginxSite; // where to open it in the config
  blocks: NginxSite[]; // every server block of this domain (:443 and the :80 redirect, usually)
  locations: NginxLocation[];
  logs: string[];
  down: number; // targets on this server where nothing listens
  here: boolean;
  away: boolean;
}

/** Where a row's domains point, from the DNS check: here if any does; null when none can be looked up. */
export const dnsOf = (r: Row, dns: NginxDns | null): { verdict: DnsVerdict; ips: string[] } | null => {
  if (!dns) return null;
  const found = r.names.map((n) => dns.names[n.toLowerCase()]).filter(Boolean);
  if (!found.length) return null;
  for (const v of ['here', 'proxy', 'elsewhere', 'error', 'none'] as DnsVerdict[]) {
    const hit = found.filter((f) => f.verdict === v);
    if (hit.length) return { verdict: v, ips: [...new Set(hit.flatMap((f) => f.ips))] };
  }
  return null;
};
export const notHere = (v: DnsVerdict | undefined) => v === 'elsewhere' || v === 'none';

const onlyReturns = (s: NginxSite) => s.locations.length > 0 && s.locations.every((l) => l.path === '(server)' && l.kind === 'return');

/** One row per domain: nginx usually has a server block for :80 (a redirect or 404) and one for :443. */
export function rowsOf(sites: NginxSite[]): Row[] {
  const groups = new Map<string, NginxSite[]>();
  for (const s of sites) {
    const k = s.names.join(' ');
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  return [...groups.entries()]
    .map(([key, list]) => {
      const main = list.find((s) => !onlyReturns(s)) ?? list[0];
      const ports: Row['ports'] = [];
      for (const s of list)
        for (const l of s.listen)
          if (!ports.some((p) => p.port === l.port && p.ssl === l.ssl)) ports.push({ port: l.port, ssl: l.ssl, note: onlyReturns(s) && s !== main ? `returns ${s.locations[0].to}` : undefined });
      ports.sort((a, b) => Number(b.ssl) - Number(a.ssl) || a.port - b.port);
      const locations = list.filter((s) => !onlyReturns(s) || s === main).flatMap((s) => s.locations);
      const targets = locations.flatMap((l) => l.targets);
      return {
        key,
        names: main.names,
        ports,
        site: main,
        blocks: [main, ...list.filter((s) => s !== main)],
        locations,
        logs: [...new Set(list.flatMap((s) => s.accessLog))],
        down: targets.filter((t) => t.local && t.up === false).length,
        here: targets.some((t) => t.local),
        away: targets.some((t) => !t.local && t.port > 0),
      };
    })
    .sort((a, b) => (a.names[0] === '_') !== (b.names[0] === '_') ? (a.names[0] === '_' ? 1 : -1) : a.names[0].localeCompare(b.names[0]));
}

export const base = (p: string) => p.split('/').pop() ?? p;

export function TargetView({ agent, t }: { agent: Agent; t: NginxTarget }) {
  if (t.host === 'unix') return <Text span size="xs" c="dimmed">unix socket</Text>;
  if (t.svc) {
    const s = agent.services[t.svc];
    return (
      <Tooltip label={`Port ${t.port}: open ${s?.name ?? t.svc}`}>
        <Badge
          variant="light"
          color={s?.status === 'online' ? 'green' : 'red'}
          size="sm"
          radius="sm"
          style={{ cursor: 'pointer', textTransform: 'none' }}
          onClick={(e) => {
            e.stopPropagation();
            go({ page: 'services', svc: t.svc });
          }}
        >
          {s?.name ?? t.svc}
        </Badge>
      </Tooltip>
    );
  }
  if (t.local)
    return (
      <Group gap={4} wrap="nowrap" display="inline-flex">
        <Text span size="xs" ff="monospace">
          :{t.port || '?'}
        </Text>
        {t.up === false ? (
          <Tooltip label="Nothing listens on this port: nginx answers 502 here">
            <Badge color="red" variant="light" size="xs" radius="sm" leftSection={<IconAlertTriangle size={10} />}>
              nothing listening
            </Badge>
          </Tooltip>
        ) : (
          <Text span size="xs" c="dimmed">
            {t.up ? 'not a pm2 app or container' : t.port ? '' : 'set at run time'}
          </Text>
        )}
      </Group>
    );
  return (
    <Group gap={3} wrap="nowrap" display="inline-flex">
      <Text span size="xs" ff="monospace" c="dimmed">
        {t.host}
        {t.port ? `:${t.port}` : ''}
      </Text>
      <IconExternalLink size={11} color="var(--mantine-color-dimmed)" />
    </Group>
  );
}

export function LocationView({ agent, l }: { agent: Agent; l: NginxLocation }) {
  return (
    <Group gap={6} wrap="nowrap" className="ng-loc">
      {l.path !== '(server)' && (
        <Text span size="xs" ff="monospace" className="ng-path">
          {l.path}
        </Text>
      )}
      <Text span size="xs" c="dimmed">
        →
      </Text>
      {l.kind === 'proxy' ? (
        <Group gap={4} wrap="nowrap">
          {l.targets.map((t, i) => (
            <TargetView key={i} agent={agent} t={t} />
          ))}
        </Group>
      ) : l.kind === 'static' ? (
        <Group gap={3} wrap="nowrap">
          <IconFolder size={12} color="var(--mantine-color-dimmed)" />
          <Text span size="xs" ff="monospace" c="dimmed" truncate>
            {l.to}
          </Text>
        </Group>
      ) : l.kind === 'return' ? (
        <Group gap={3} wrap="nowrap" style={{ minWidth: 0 }}>
          <IconArrowBackUp size={12} color="var(--mantine-color-dimmed)" />
          <Text span size="xs" c="dimmed" truncate>
            returns {l.to}
          </Text>
        </Group>
      ) : (
        <Text span size="xs" c="dimmed" truncate>
          {l.to || 'files'}
        </Text>
      )}
    </Group>
  );
}

/** One config line in colour: the directive name, $variables, strings and comments. */
export function ConfLine({ text, q }: { text: string; q: string }) {
  const parts: React.ReactNode[] = [];
  let rest = text;
  const hash = (() => {
    let quote = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return i;
    }
    return -1;
  })();
  const comment = hash >= 0 ? text.slice(hash) : '';
  if (hash >= 0) rest = text.slice(0, hash);
  const m = /^(\s*)([A-Za-z_][\w.]*)/.exec(rest);
  if (m) {
    parts.push(m[1], <span key="d" className="c-dir">{m[2]}</span>);
    rest = rest.slice(m[0].length);
  }
  rest.split(/("[^"]*"|'[^']*'|\$\{?\w+\}?|[{};])/).forEach((p, i) => {
    if (!p) return;
    if (p[0] === '"' || p[0] === "'") parts.push(<span key={i} className="c-str">{p}</span>);
    else if (p[0] === '$') parts.push(<span key={i} className="c-var">{p}</span>);
    else if (p === '{' || p === '}' || p === ';') parts.push(<span key={i} className="c-punct">{p}</span>);
    else parts.push(p);
  });
  if (comment) parts.push(<span key="c" className="c-com">{comment}</span>);
  const hit = q && text.toLowerCase().includes(q);
  return <span className={hit ? 'c-hit' : undefined}>{parts.length ? parts : ' '}</span>;
}

export function DnsBadge({ d }: { d: { verdict: DnsVerdict; ips: string[] } | null }) {
  if (!d || d.verdict === 'here') return null;
  const label =
    d.verdict === 'elsewhere'
      ? `points to ${d.ips.slice(0, 2).join(', ')}: another server, so this block gets no traffic`
      : d.verdict === 'none'
        ? 'no DNS record: this block gets no traffic'
        : d.verdict === 'proxy'
          ? 'behind Cloudflare: where it ends up cannot be told from DNS'
          : 'DNS did not answer';
  return (
    <Tooltip label={label} multiline maw={320}>
      <Badge size="xs" variant="light" color={d.verdict === 'proxy' || d.verdict === 'error' ? 'gray' : 'orange'} mt={2}>
        {d.verdict === 'elsewhere' ? 'domain points elsewhere' : d.verdict === 'none' ? 'no DNS record' : d.verdict === 'proxy' ? 'Cloudflare' : 'DNS failed'}
      </Badge>
    </Tooltip>
  );
}

const DAY = 86_400_000;

/** How a domain's HTTPS stands: ok, warn (renewal looks stuck, self-signed), bad (expired, wrong name, no answer). */
export interface CertState {
  level: 'ok' | 'warn' | 'bad' | 'http' | 'unknown';
  label: string;
  detail: string;
  cert?: NginxCert;
  uncovered: string[]; // names of this site the certificate does not cover
  error?: string;
}

const isCert = (c: NginxCerts['names'][string] | undefined): c is NginxCert => !!c && 'validTo' in c;

export function certOf(r: Row, certs: NginxCerts | null): CertState {
  if (!r.ports.some((p) => p.ssl)) return { level: 'http', label: 'HTTP only', detail: 'No HTTPS port for this domain.', uncovered: [] };
  if (!certs) return { level: 'unknown', label: '…', detail: 'Not checked yet.', uncovered: [] };
  const found = r.names.map((n) => [n, certs.names[n.toLowerCase()]] as const).filter(([, c]) => c);
  if (!found.length) return { level: 'unknown', label: '-', detail: 'No name here that can be checked (a wildcard, _ or an address).', uncovered: [] };
  const failed = found.find(([, c]) => !isCert(c));
  const cert = found.map(([, c]) => c).find(isCert);
  const uncovered = found.filter(([, c]) => isCert(c) && !c.covers).map(([n]) => n);
  if (!cert) return { level: 'bad', label: 'no answer', detail: (failed?.[1] as { error: string }).error, uncovered, error: (failed?.[1] as { error: string }).error };
  const days = Math.floor((cert.validTo - Date.now()) / DAY);
  const until = new Date(cert.validTo).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const who = `${cert.issuer || 'unknown issuer'}, valid until ${until}`;
  if (cert.validTo < Date.now()) return { level: 'bad', label: 'expired', detail: `Expired on ${until}: browsers refuse this site.`, cert, uncovered };
  if (uncovered.length) return { level: 'bad', label: 'wrong certificate', detail: `The certificate does not cover ${uncovered.join(', ')}: browsers warn there. It covers ${cert.names.slice(0, 4).join(', ')}${cert.names.length > 4 ? ' …' : ''}.`, cert, uncovered };
  if (days < 7) return { level: 'bad', label: `${days} days left`, detail: `${who}. Renew it now.`, cert, uncovered };
  if (days < 20) return { level: 'warn', label: `${days} days left`, detail: `${who}. Let's Encrypt renews 30 days before: renewal may be failing.`, cert, uncovered };
  if (cert.selfSigned) return { level: 'warn', label: 'self-signed', detail: `${who}. Browsers do not trust a self-signed certificate.`, cert, uncovered };
  return { level: 'ok', label: `${days} days`, detail: who, cert, uncovered };
}

export const certColor = (l: CertState['level']) => (l === 'ok' ? 'green' : l === 'warn' ? 'orange' : l === 'bad' ? 'red' : 'gray');

/** This domain's requests in a period, from the hub's per-domain totals (all its names together). */
export function trafficOf(r: Row, hosts: ReqRow[] | null) {
  if (!hosts) return null;
  const names = new Set(r.names.map((n) => n.toLowerCase()));
  const mine = hosts.filter((h) => names.has(h.host.toLowerCase()));
  if (!mine.length) return { n: 0, s4: 0, s5: 0, avgMs: null as number | null };
  const n = mine.reduce((a, h) => a + h.n, 0);
  const timed = mine.filter((h) => h.avgMs != null);
  const avgMs = timed.length ? Math.round(timed.reduce((a, h) => a + (h.avgMs as number) * h.n, 0) / Math.max(1, timed.reduce((a, h) => a + h.n, 0))) : null;
  return { n, s4: mine.reduce((a, h) => a + h.s4, 0), s5: mine.reduce((a, h) => a + h.s5, 0), avgMs };
}

/** The lines of one block (server { ... }) that starts on line `from` (1-based): up to its closing brace. */
export function blockLines(text: string, from: number): { from: number; lines: string[] } {
  const all = text.split('\n');
  let depth = 0;
  let opened = false;
  for (let i = from - 1; i < all.length; i++) {
    let quote = '';
    for (let j = 0; j < all[i].length; j++) {
      const c = all[i][j];
      if (quote) {
        if (c === quote && all[i][j - 1] !== '\\') quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '#') break;
      else if (c === '{') (depth++, (opened = true));
      else if (c === '}') depth--;
    }
    if (opened && depth <= 0) return { from, lines: all.slice(from - 1, i + 1) };
  }
  return { from, lines: all.slice(from - 1, from + 200) };
}

/** Where a domain's requests go, in short: each service, address, folder or redirect once. */
export function destinations(r: Row) {
  const out = new Map<string, { kind: 'svc' | 'local' | 'remote' | 'static' | 'return' | 'other'; label: string; svc?: string; down?: boolean }>();
  for (const l of r.locations) {
    if (l.kind === 'proxy')
      for (const t of l.targets) {
        if (t.host === 'unix') out.set('unix', { kind: 'other', label: 'unix socket' });
        else if (t.svc) out.set(`s:${t.svc}`, { kind: 'svc', label: t.svc, svc: t.svc });
        else if (t.local) out.set(`l:${t.port}`, { kind: 'local', label: `:${t.port || '?'}`, down: t.up === false });
        else out.set(`r:${t.host}:${t.port}`, { kind: 'remote', label: `${t.host}${t.port ? `:${t.port}` : ''}` });
      }
    else if (l.kind === 'static') out.set(`f:${l.to}`, { kind: 'static', label: l.to });
    else if (l.kind === 'return') out.set(`x:${l.to}`, { kind: 'return', label: l.to });
    else out.set(`o:${l.to}`, { kind: 'other', label: l.to || 'files' });
  }
  return [...out.values()];
}

/** The address to open a domain at in the browser (null for _ or a pattern). */
export function siteUrl(r: Row) {
  const name = r.names.find((n) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n));
  if (!name) return null;
  const ssl = r.ports.find((p) => p.ssl);
  const plain = r.ports.find((p) => !p.ssl);
  if (ssl) return `https://${name}${ssl.port === 443 ? '' : `:${ssl.port}`}`;
  return `http://${name}${!plain || plain.port === 80 ? '' : `:${plain.port}`}`;
}
