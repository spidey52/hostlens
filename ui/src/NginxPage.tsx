// nginx on this server, read only: Sites (each domain, its ports and where every location forwards to, linked to the
// service on that port), Logs (followed live, like a service's) and Config (every file nginx.conf includes).
// State in the URL: ntab, nq (search), nshow (filter), file + line (config), log (log file).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Anchor, Badge, CloseButton, Group, Kbd, Loader, Paper, SegmentedControl, Table, Text, TextInput, Tooltip, UnstyledButton, ActionIcon } from '@mantine/core';
import { IconAlertTriangle, IconArrowBackUp, IconExternalLink, IconFileText, IconFolder, IconLock, IconRefresh, IconSearch } from '@tabler/icons-react';
import type { Agent, DnsVerdict, NginxDns, NginxLocation, NginxSite, NginxSummary, NginxTarget } from './agent';
import { useAgent } from './ServerView';
import { ArchiveButton, ArchivedTab, ReloadButton } from './NginxArchive';
import { LogView } from './LogView';
import { setParams, useParam } from './url';
import { TableFooter, Total, usePaged } from './TableFooter';
import { fmtDur, fmtMem } from './format';

type Tab = 'sites' | 'logs' | 'config' | 'archived';
type Show = 'all' | 'down' | 'here' | 'away' | 'dns';

export interface Row {
  key: string;
  names: string[];
  ports: { port: number; ssl: boolean; note?: string }[];
  site: NginxSite; // where to open it in the config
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
        locations,
        logs: [...new Set(list.flatMap((s) => s.accessLog))],
        down: targets.filter((t) => t.local && t.up === false).length,
        here: targets.some((t) => t.local),
        away: targets.some((t) => !t.local && t.port > 0),
      };
    })
    .sort((a, b) => (a.names[0] === '_') !== (b.names[0] === '_') ? (a.names[0] === '_' ? 1 : -1) : a.names[0].localeCompare(b.names[0]));
}

const base = (p: string) => p.split('/').pop() ?? p;
const openConfig = (file: string, line?: number) => setParams({ ntab: 'config', file, line: line ? String(line) : null, nq: null }, true);
const openLog = (log: string) => setParams({ ntab: 'logs', log }, true);

function TargetView({ agent, t }: { agent: Agent; t: NginxTarget }) {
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
            setParams({ page: 'services', ntab: null, nq: null, nshow: null, svc: t.svc }, true);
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

function LocationView({ agent, l }: { agent: Agent; l: NginxLocation }) {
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

const MAX_LOCS = 4;

function SitesTab({ agent, data, rows, needle, show, dns, reload }: { agent: Agent; data: NginxSummary; rows: Row[]; needle: string; show: Show; dns: NginxDns | null; reload: () => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const paged = usePaged(rows, `${needle}|${show}`);
  if (!data.sites.length) return <Text c="dimmed">No server blocks in {data.conf}.</Text>;
  return (
    <Paper withBorder className="table-fill">
      <Table highlightOnHover stickyHeader verticalSpacing={6} miw={820}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Domain</Table.Th>
            <Table.Th>Ports</Table.Th>
            <Table.Th>Forwards to</Table.Th>
            <Table.Th>Access log</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {paged.rows.map((r) => {
            const all = open.has(r.key);
            const locs = all ? r.locations : r.locations.slice(0, MAX_LOCS);
            return (
              <Table.Tr key={r.key} className="row-click" onClick={() => openConfig(r.site.file, r.site.line)}>
                <Table.Td style={{ verticalAlign: 'top' }}>
                  <Text size="sm" fw={500}>
                    {r.names[0] === '_' ? 'default (_)' : r.names[0]}
                  </Text>
                  {r.names.length > 1 && (
                    <Tooltip label={r.names.slice(1).join(', ')} multiline maw={360}>
                      <Text size="xs" c="dimmed" span>
                        +{r.names.length - 1} more name{r.names.length > 2 ? 's' : ''}
                      </Text>
                    </Tooltip>
                  )}
                  <Text size="xs" c="dimmed" ff="monospace">
                    {base(r.site.file)}:{r.site.line}
                  </Text>
                  <DnsBadge d={dnsOf(r, dns)} />
                  <div>
                    <ArchiveButton agent={agent} file={r.site.file} names={data.sites.filter((x) => x.file === r.site.file).flatMap((x) => x.names)} onDone={reload} />
                  </div>
                </Table.Td>
                <Table.Td style={{ verticalAlign: 'top' }}>
                  <Group gap={4}>
                    {r.ports.map((p) => (
                      <Tooltip key={`${p.port}${p.ssl}`} label={p.note ?? (p.ssl ? 'HTTPS' : 'HTTP')} disabled={!p.note && !p.ssl}>
                        <Badge variant={p.note ? 'outline' : 'light'} color={p.ssl ? 'blue' : 'gray'} size="sm" radius="sm" leftSection={p.ssl ? <IconLock size={10} /> : undefined}>
                          {p.port}
                          {p.note ? ` ${p.note.replace(/^returns /, '→ ').slice(0, 18)}` : ''}
                        </Badge>
                      </Tooltip>
                    ))}
                  </Group>
                </Table.Td>
                <Table.Td style={{ verticalAlign: 'top', maxWidth: 520 }}>
                  {locs.map((l, i) => (
                    <LocationView key={i} agent={agent} l={l} />
                  ))}
                  {r.locations.length > MAX_LOCS && (
                    <Anchor
                      size="xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen((s) => {
                          const n = new Set(s);
                          if (all) n.delete(r.key);
                          else n.add(r.key);
                          return n;
                        });
                      }}
                    >
                      {all ? 'fewer' : `${r.locations.length - MAX_LOCS} more locations`}
                    </Anchor>
                  )}
                </Table.Td>
                <Table.Td style={{ verticalAlign: 'top' }}>
                  {r.logs.map((l) => (
                    <Anchor
                      key={l}
                      size="xs"
                      display="block"
                      ff="monospace"
                      onClick={(e) => {
                        e.stopPropagation();
                        openLog(l);
                      }}
                    >
                      {base(l)}
                    </Anchor>
                  ))}
                </Table.Td>
              </Table.Tr>
            );
          })}
          {!rows.length && (
            <Table.Tr>
              <Table.Td colSpan={4}>
                <Text c="dimmed" size="sm">
                  {needle ? 'No site matches.' : show === 'down' ? 'Every forward on this server reaches something.' : show === 'dns' ? 'Every domain points to this server.' : 'Nothing here.'}
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <TableFooter paged={paged} noun="sites" of={data.sites.length}>
        <Total label="nothing listening" value={rows.filter((r) => r.down).length} color={rows.some((r) => r.down) ? 'orange' : undefined} />
      </TableFooter>
    </Paper>
  );
}

function LogsTab({ agent, data }: { agent: Agent; data: NginxSummary }) {
  const [logParam] = useParam('log');
  const first = data.logs.find((l) => l.readable && l.kind === 'access') ?? data.logs[0];
  const current = data.logs.find((l) => l.path === logParam) ?? first;
  if (!current) return <Text c="dimmed">No log files found for this nginx.</Text>;
  return (
    <div className="ng-split">
      <Paper withBorder className="ng-list">
        {data.logs.map((l) => (
          <UnstyledButton key={l.path} className={`ng-item${l.path === current.path ? ' active' : ''}`} onClick={() => setParams({ log: l.path === first?.path ? null : l.path, stream: null, logq: null })}>
            <Group gap={6} wrap="nowrap" justify="space-between">
              <Text size="sm" truncate ff="monospace">
                {base(l.path)}
              </Text>
              <Badge size="xs" variant="light" color={l.kind === 'error' ? 'red' : 'gray'} radius="sm">
                {l.kind}
              </Badge>
            </Group>
            <Text size="xs" c={l.readable ? 'dimmed' : 'red'}>
              {l.readable ? `${fmtMem(l.size / 1024)} · written ${fmtDur(Math.max(0, Date.now() - l.mtime))} ago` : 'the agent cannot read it'}
            </Text>
          </UnstyledButton>
        ))}
      </Paper>
      <div className="ng-main">
        {current.readable ? (
          <LogView agent={agent} svcKey={`nginx:${current.path}`} height="calc(100dvh - 215px)" nginx={{ kind: current.kind, format: current.format }} />
        ) : (
          <Alert color="red" title="Cannot read this log">
            The agent's user cannot read {current.path}. On Ubuntu, nginx logs belong to the adm group: <Kbd>sudo usermod -aG adm &lt;user&gt;</Kbd>, then
            restart the agent.
          </Alert>
        )}
      </div>
    </div>
  );
}

/** One config line in colour: the directive name, $variables, strings and comments. */
function ConfLine({ text, q }: { text: string; q: string }) {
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

function ConfigTab({ agent, data, needle }: { agent: Agent; data: NginxSummary; needle: string }) {
  const [fileParam] = useParam('file');
  const [lineParam] = useParam('line');
  const file = data.files.some((f) => f.path === fileParam) ? fileParam : data.conf;
  const line = Number(lineParam) || 0;
  const [text, setText] = useState<{ file: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const view = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    setError('');
    agent
      .nginxFile(file)
      .then((t) => live && setText({ file, text: t }))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [agent, file]);

  // the line asked for (a site's server block), near the top
  useEffect(() => {
    if (!text || text.file !== file) return;
    const el = view.current?.querySelector<HTMLElement>(`[data-line="${line || 1}"]`);
    if (el && view.current) view.current.scrollTop = Math.max(0, el.offsetTop - 60);
  }, [text, file, line]);

  const groups = useMemo(() => {
    const g = new Map<string, { path: string; size: number }[]>();
    for (const f of data.files) {
      if (needle && !f.path.toLowerCase().includes(needle)) continue;
      const dir = f.path.slice(0, f.path.lastIndexOf('/')) || '/';
      g.set(dir, [...(g.get(dir) ?? []), f]);
    }
    return [...g.entries()];
  }, [data.files, needle]);

  const lines = text?.file === file ? text.text.split('\n') : [];
  return (
    <div className="ng-split">
      <Paper withBorder className="ng-list">
        {groups.map(([dir, files]) => (
          <div key={dir}>
            <Text size="xs" c="dimmed" fw={600} px="sm" pt="xs" pb={2} ff="monospace">
              {dir}/
            </Text>
            {files.map((f) => (
              <UnstyledButton key={f.path} className={`ng-item${f.path === file ? ' active' : ''}`} onClick={() => setParams({ file: f.path === data.conf ? null : f.path, line: null })}>
                <Group gap={6} wrap="nowrap" justify="space-between">
                  <Text size="sm" truncate ff="monospace">
                    {base(f.path)}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {fmtMem(f.size / 1024)}
                  </Text>
                </Group>
              </UnstyledButton>
            ))}
          </div>
        ))}
        {!groups.length && (
          <Text size="sm" c="dimmed" p="sm">
            No file matches.
          </Text>
        )}
      </Paper>
      <Paper withBorder className="ng-main ng-code-wrap">
        <Group gap="xs" px="sm" py={6} className="ng-code-head" wrap="nowrap">
          <IconFileText size={14} />
          <Text size="sm" ff="monospace" truncate>
            {file}
          </Text>
          <Badge size="xs" variant="light" color="gray" radius="sm">
            read only
          </Badge>
        </Group>
        {error ? (
          <Alert color="red" m="sm">
            {error}
          </Alert>
        ) : !lines.length ? (
          <Loader size="sm" m="md" />
        ) : (
          <div className="ng-code" ref={view}>
            {lines.map((l, i) => (
              <div key={i} data-line={i + 1} className={`ng-cl${i + 1 === line ? ' sel' : ''}`}>
                <span className="ln">{i + 1}</span>
                <ConfLine text={l} q={needle} />
              </div>
            ))}
          </div>
        )}
      </Paper>
    </div>
  );
}

export function NginxPage({ agent }: { agent: Agent }) {
  useAgent(agent);
  const [tabParam, setTab] = useParam('ntab', 'sites');
  const tab: Tab = (['sites', 'logs', 'config', 'archived'] as const).includes(tabParam as Tab) ? (tabParam as Tab) : 'sites';
  const [q, setQParam] = useParam('nq');
  const [showParam, setShow] = useParam('nshow', 'all');
  const show: Show = (['all', 'down', 'here', 'away', 'dns'] as const).includes(showParam as Show) ? (showParam as Show) : 'all';
  const [data, setData] = useState<NginxSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dns, setDns] = useState<NginxDns | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const open = agent.state === 'open';

  const load = () => {
    setLoading(true);
    agent
      .nginx()
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };
  // where each domain points: asked once per visit (the agent keeps the answer 10 minutes); older agents do not know
  useEffect(() => {
    if (!open || !agent.hello?.nginx) return;
    agent
      .nginxDns()
      .then(setDns)
      .catch(() => setDns(null));
  }, [agent, open]);
  // read again when it connects, and every minute (a site added on the server shows up)
  useEffect(() => {
    if (!open) return;
    load();
    const t = window.setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [agent, open]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey) return;
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable], .logs')) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const needle = q.trim().toLowerCase();
  const all = useMemo(() => (data ? rowsOf(data.sites) : []), [data]);
  const rows = all.filter((r) => {
    if (show === 'down' && !r.down) return false;
    if (show === 'here' && !r.here) return false;
    if (show === 'away' && !r.away) return false;
    if (show === 'dns' && !notHere(dnsOf(r, dns)?.verdict)) return false;
    if (!needle) return true;
    const hay = [...r.names, r.site.file, ...r.locations.flatMap((l) => [l.path, l.to, ...l.targets.map((t) => `${t.host}:${t.port} ${t.svc ?? ''}`)])];
    return hay.some((v) => v.toLowerCase().includes(needle));
  });
  const down = all.filter((r) => r.down).length;
  const dnsAway = all.filter((r) => notHere(dnsOf(r, dns)?.verdict)).length;

  if (!agent.hello?.nginx && agent.hello) return <Text c="dimmed">No nginx on this server (or its agent is older than 0.8.0, or was started with --no-nginx).</Text>;

  return (
    <div className="page-fill">
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Group gap="sm" wrap="nowrap">
          <SegmentedControl
            size="xs"
            value={tab}
            onChange={(v) => setTab(v, true)}
            data={[
              { value: 'sites', label: `Sites${data ? ` ${all.length}` : ''}` },
              { value: 'logs', label: `Logs${data ? ` ${data.logs.length}` : ''}` },
              { value: 'config', label: `Config${data ? ` ${data.files.length}` : ''}` },
              ...(agent.hello?.root || tab === 'archived' ? [{ value: 'archived', label: 'Archived' }] : []),
            ]}
          />
          {tab === 'sites' && data && (
            <SegmentedControl
              size="xs"
              value={show}
              onChange={(v) => setShow(v)}
              data={[
                { value: 'all', label: 'All' },
                { value: 'here', label: `To this server ${all.filter((r) => r.here).length}` },
                { value: 'away', label: `Elsewhere ${all.filter((r) => r.away).length}` },
                ...(down || show === 'down' ? [{ value: 'down', label: `Nothing listening ${down}` }] : []),
                ...(dnsAway || show === 'dns' ? [{ value: 'dns', label: `Domain not here ${dnsAway}` }] : []),
              ]}
            />
          )}
        </Group>
        <Group gap="sm" wrap="nowrap">
          <Text size="xs" c="dimmed" visibleFrom="lg">
            {agent.hello?.nginx?.version ? `nginx ${agent.hello.nginx.version}` : 'nginx'} · {agent.hello?.nginx?.conf}
          </Text>
          <ReloadButton agent={agent} />
          <Tooltip label="Read the config again">
            <ActionIcon variant="subtle" color="gray" onClick={load} loading={loading} aria-label="Read again">
              <IconRefresh size={16} />
            </ActionIcon>
          </Tooltip>
          {tab !== 'logs' && (
            <TextInput
              ref={search}
              size="xs"
              w={240}
              placeholder={tab === 'sites' ? 'Search' : 'Search files and lines'}
              leftSection={<IconSearch size={14} />}
              rightSection={q ? <CloseButton size="xs" onClick={() => setQParam('')} aria-label="Clear search" /> : <Kbd size="xs">/</Kbd>}
              value={q}
              onChange={(e) => setQParam(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQParam('');
                  e.currentTarget.blur();
                }
              }}
              title={tab === 'sites' ? 'Domain, port, service, path or file' : 'File names; matching lines are marked'}
            />
          )}
        </Group>
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {data && data.errors.length > 0 && tab !== 'logs' && (
        <Alert color="yellow" icon={<IconAlertTriangle size={16} />} p="xs">
          <Text size="xs">
            {data.errors.length} part{data.errors.length > 1 ? 's' : ''} of the config could not be read: {data.errors.slice(0, 2).join('; ')}
            {data.errors.length > 2 ? ' …' : ''}
          </Text>
        </Alert>
      )}
      {!data ? (
        !error && <Loader size="sm" />
      ) : tab === 'sites' ? (
        <SitesTab agent={agent} data={data} rows={rows} needle={needle} show={show} dns={dns} reload={load} />
      ) : tab === 'archived' ? (
        <ArchivedTab agent={agent} onChange={load} />
      ) : tab === 'logs' ? (
        <LogsTab agent={agent} data={data} />
      ) : (
        <ConfigTab agent={agent} data={data} needle={needle} />
      )}
    </div>
  );
}

function DnsBadge({ d }: { d: { verdict: DnsVerdict; ips: string[] } | null }) {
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
