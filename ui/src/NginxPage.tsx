// nginx on this server, read only: Sites (one row per domain: its certificate, where it forwards, its traffic; a click
// opens the site's dialog, NginxSite.tsx), Logs (followed live, like a service's) and Config (every file nginx.conf
// includes). State in the URL: ntab, nq (search), nshow (filter), site (the open site), file + line (config), log.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Badge, CloseButton, Group, Kbd, Loader, Paper, SegmentedControl, Table, Text, TextInput, Tooltip, UnstyledButton, ActionIcon } from '@mantine/core';
import { IconAlertTriangle, IconArrowBackUp, IconExternalLink, IconFileText, IconFolder, IconLock, IconRefresh, IconSearch } from '@tabler/icons-react';
import type { Agent, NginxCerts, NginxDns, NginxSummary, RequestsReply } from './agent';
import { useAgent } from './ServerView';
import { ArchivedTab, ReloadButton } from './NginxArchive';
import { LogView } from './LogView';
import { setParams, useParam } from './url';
import { TableFooter, Total, usePaged } from './TableFooter';
import { fmtDur, fmtMem } from './format';
import { fmtN, pct } from './RequestsPage';
import { base, certColor, certOf, ConfLine, destinations, DnsBadge, dnsOf, notHere, rowsOf, trafficOf, type Row } from './NginxParts';
import { SiteDialog, openSite } from './NginxSite';

type Tab = 'sites' | 'logs' | 'config' | 'archived';
type Show = 'all' | 'down' | 'here' | 'away' | 'dns' | 'cert';

const MAX_DEST = 3;
const certTrouble = (r: Row, certs: NginxCerts | null) => ['bad', 'warn'].includes(certOf(r, certs).level);

/** Where it goes, in one line: each service, port, address, folder or redirect once. */
function Destinations({ agent, r }: { agent: Agent; r: Row }) {
  const all = destinations(r);
  return (
    <Group gap={4} wrap="wrap">
      {all.slice(0, MAX_DEST).map((d) => {
        if (d.kind === 'svc') {
          const s = agent.services[d.svc!];
          return (
            <Badge key={d.label} variant="light" color={s?.status === 'online' ? 'green' : 'red'} size="sm" radius="sm" style={{ textTransform: 'none' }}>
              {s?.name ?? d.label}
            </Badge>
          );
        }
        if (d.kind === 'local')
          return (
            <Badge key={d.label} variant="light" color={d.down ? 'red' : 'gray'} size="sm" radius="sm" style={{ textTransform: 'none' }} leftSection={d.down ? <IconAlertTriangle size={10} /> : undefined}>
              {d.label}
              {d.down ? ' nothing listening' : ''}
            </Badge>
          );
        const icon = d.kind === 'remote' ? <IconExternalLink size={11} /> : d.kind === 'static' ? <IconFolder size={11} /> : d.kind === 'return' ? <IconArrowBackUp size={11} /> : null;
        return (
          <Group key={d.label} gap={3} wrap="nowrap" style={{ minWidth: 0, maxWidth: 260 }}>
            {icon && <span style={{ color: 'var(--mantine-color-dimmed)', display: 'inline-flex' }}>{icon}</span>}
            <Text size="xs" c="dimmed" ff={d.kind === 'return' ? undefined : 'monospace'} truncate>
              {d.kind === 'return' ? `returns ${d.label}` : d.label}
            </Text>
          </Group>
        );
      })}
      {all.length > MAX_DEST && (
        <Text size="xs" c="dimmed">
          +{all.length - MAX_DEST}
        </Text>
      )}
    </Group>
  );
}

function SitesTab({ agent, data, rows, needle, show, dns, certs, traffic }: { agent: Agent; data: NginxSummary; rows: Row[]; needle: string; show: Show; dns: NginxDns | null; certs: NginxCerts | null; traffic: RequestsReply | null }) {
  const paged = usePaged(rows, `${needle}|${show}`);
  const counting = !!agent.hello?.requests;
  if (!data.sites.length) return <Text c="dimmed">No server blocks in {data.conf}.</Text>;
  return (
    <Paper withBorder className="table-fill">
      <Table highlightOnHover stickyHeader verticalSpacing={7} miw={860}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Site</Table.Th>
            <Table.Th>HTTPS</Table.Th>
            <Table.Th>Goes to</Table.Th>
            {counting && <Table.Th ta="right">Requests, 24 h</Table.Th>}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {paged.rows.map((r) => {
            const c = certOf(r, certs);
            const t = trafficOf(r, traffic?.hosts ?? null);
            const redirect = r.ports.find((p) => p.note);
            return (
              <Table.Tr key={r.key} className="row-click" onClick={() => openSite(r.key)}>
                <Table.Td style={{ verticalAlign: 'top' }}>
                  <Group gap={6} wrap="nowrap">
                    <Text size="sm" fw={500} truncate maw={340}>
                      {r.names[0] === '_' ? 'default (_)' : r.names[0]}
                    </Text>
                    {r.names.length > 1 && (
                      <Tooltip label={r.names.slice(1).join(', ')} multiline maw={360}>
                        <Badge size="xs" variant="default" radius="sm">
                          +{r.names.length - 1}
                        </Badge>
                      </Tooltip>
                    )}
                  </Group>
                  <Group gap={6} wrap="wrap" mt={2}>
                    <Text size="xs" c="dimmed">
                      {r.ports
                        .filter((p) => !p.note)
                        .map((p) => p.port)
                        .join(', ')}
                      {redirect ? ` · ${redirect.port} → ${/https:/.test(redirect.note ?? '') ? 'https' : (redirect.note ?? '').replace(/^returns /, '')}` : ''}
                      {' · '}
                      {base(r.site.file)}
                    </Text>
                    <DnsBadge d={dnsOf(r, dns)} />
                  </Group>
                </Table.Td>
                <Table.Td style={{ verticalAlign: 'top' }} w={150}>
                  {c.level === 'http' ? (
                    <Text size="xs" c="dimmed">
                      HTTP only
                    </Text>
                  ) : c.level === 'unknown' ? (
                    <Text size="xs" c="dimmed">
                      {c.label}
                    </Text>
                  ) : (
                    <Tooltip label={c.detail} multiline maw={360}>
                      <Badge variant="light" size="sm" radius="sm" color={certColor(c.level)} leftSection={<IconLock size={10} />}>
                        {c.label}
                      </Badge>
                    </Tooltip>
                  )}
                </Table.Td>
                <Table.Td style={{ verticalAlign: 'top', maxWidth: 480 }}>
                  <Destinations agent={agent} r={r} />
                  {r.locations.length > 1 && (
                    <Text size="xs" c="dimmed" mt={2}>
                      {r.locations.length} locations
                    </Text>
                  )}
                </Table.Td>
                {counting && (
                  <Table.Td ta="right" style={{ verticalAlign: 'top' }} w={130}>
                    {!t ? (
                      <Text size="xs" c="dimmed">
                        …
                      </Text>
                    ) : t.n ? (
                      <>
                        <Text size="sm">{fmtN(t.n)}</Text>
                        {t.s5 > 0 && (
                          <Text size="xs" c="red">
                            {pct(t.s5, t.n)} 5xx
                          </Text>
                        )}
                      </>
                    ) : (
                      <Text size="xs" c="dimmed">
                        none
                      </Text>
                    )}
                  </Table.Td>
                )}
              </Table.Tr>
            );
          })}
          {!rows.length && (
            <Table.Tr>
              <Table.Td colSpan={4}>
                <Text c="dimmed" size="sm">
                  {needle
                    ? 'No site matches.'
                    : show === 'down'
                      ? 'Every forward on this server reaches something.'
                      : show === 'dns'
                        ? 'Every domain points to this server.'
                        : show === 'cert'
                          ? 'Every certificate is fine.'
                          : 'Nothing here.'}
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <TableFooter paged={paged} noun="sites" of={data.sites.length}>
        <Total label="nothing listening" value={rows.filter((r) => r.down).length} color={rows.some((r) => r.down) ? 'orange' : undefined} />
        {certs && <Total label="certificate problems" value={rows.filter((r) => certTrouble(r, certs)).length} color={rows.some((r) => certTrouble(r, certs)) ? 'orange' : undefined} />}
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
  const show: Show = (['all', 'down', 'here', 'away', 'dns', 'cert'] as const).includes(showParam as Show) ? (showParam as Show) : 'all';
  const [siteKey] = useParam('site');
  const [data, setData] = useState<NginxSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dns, setDns] = useState<NginxDns | null>(null);
  const [certs, setCerts] = useState<NginxCerts | null>(null);
  const [traffic, setTraffic] = useState<RequestsReply | null>(null);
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
  // where each domain points: asked once per visit (the agent keeps the answer 10 minutes)
  useEffect(() => {
    if (!open || !agent.hello?.nginx) return;
    agent
      .nginxDns()
      .then(setDns)
      .catch(() => setDns(null));
    // the certificate of every HTTPS domain (agents before 0.1.1 cannot: the column stays empty)
    agent
      .nginxCerts()
      .then(setCerts)
      .catch(() => setCerts(null));
  }, [agent, open]);
  // each domain's requests in the last 24 h (the hub's counts), every 5 minutes
  useEffect(() => {
    if (!open || !agent.hello?.requests) return;
    const get = () => {
      const to = Date.now();
      agent
        .requests(to - 86_400_000, to, null)
        .then(setTraffic)
        .catch(() => {});
    };
    get();
    const t = window.setInterval(get, 300_000);
    return () => clearInterval(t);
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
    if (show === 'cert' && !certTrouble(r, certs)) return false;
    if (!needle) return true;
    const hay = [...r.names, r.site.file, ...r.locations.flatMap((l) => [l.path, l.to, ...l.targets.map((t) => `${t.host}:${t.port} ${t.svc ?? ''}`)])];
    return hay.some((v) => v.toLowerCase().includes(needle));
  });
  const down = all.filter((r) => r.down).length;
  const dnsAway = all.filter((r) => notHere(dnsOf(r, dns)?.verdict)).length;
  const certBad = all.filter((r) => certTrouble(r, certs)).length;
  const site = siteKey ? all.find((r) => r.key === siteKey) : undefined;

  if (!agent.hello?.nginx && agent.hello) return <Text c="dimmed">No nginx on this server (or its agent was started with --no-nginx).</Text>;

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
                ...(certBad || show === 'cert' ? [{ value: 'cert', label: `Certificate ${certBad}` }] : []),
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
        <SitesTab agent={agent} data={data} rows={rows} needle={needle} show={show} dns={dns} certs={certs} traffic={traffic} />
      ) : tab === 'archived' ? (
        <ArchivedTab agent={agent} onChange={load} />
      ) : tab === 'logs' ? (
        <LogsTab agent={agent} data={data} />
      ) : (
        <ConfigTab agent={agent} data={data} needle={needle} />
      )}
      {data && site && (
        <SiteDialog
          agent={agent}
          row={site}
          rows={all}
          data={data}
          dns={dns}
          certs={certs}
          traffic={traffic}
          reload={load}
          refreshCerts={() =>
            agent
              .nginxCerts(true)
              .then(setCerts)
              .catch(() => {})
          }
        />
      )}
    </div>
  );
}

