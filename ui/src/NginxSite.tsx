// One nginx site in a dialog: where its requests go, its HTTPS certificate and DNS, its traffic (from the hub's request
// counts), its logs (live, narrowed to the domain when the log is shared) and its own server blocks of the config.
// State in the URL: site (the row key), stab (overview | traffic | logs | config), slog (log file), srange (traffic).
import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Code, Group, Loader, Modal, Paper, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, Title, Tooltip } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconChartLine, IconExternalLink, IconFileText, IconLayoutList, IconLock, IconRefresh, IconSettings, IconX } from '@tabler/icons-react';
import type { Agent, NginxCerts, NginxDns, NginxSummary, RequestsReply } from './agent';
import { useAgent } from './ServerView';
import { ArchiveButton } from './NginxArchive';
import { LogView } from './LogView';
import { TimeChart } from './TimeChart';
import { closeDialog, go, openDialog, setParams, useParam } from './url';
import { fmtDur, fmtMem, fmtTime } from './format';
import { ago, fmtMs, fmtN, pct } from './RequestsPage';
import { base, blockLines, certColor, certOf, ConfLine, DnsBadge, dnsOf, LocationView, siteUrl, trafficOf, type Row } from './NginxParts';

const TABS = ['overview', 'traffic', 'logs', 'config'] as const;
type Tab = (typeof TABS)[number];
const RANGES: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 };

/** Every param the dialog and its log view set: none carried in from the page's own tabs, none left behind. */
const SITE_PARAMS = { site: null, stab: null, slog: null, srange: null, line: null, logq: null, stream: null };
export const openSite = (key: string) => openDialog({ ...SITE_PARAMS, site: key });
export const closeSite = () => closeDialog(SITE_PARAMS);

export function SiteDialog({ agent, row, rows, data, dns, certs, traffic, reload, refreshCerts }: { agent: Agent; row: Row; rows: Row[]; data: NginxSummary; dns: NginxDns | null; certs: NginxCerts | null; traffic: RequestsReply | null; reload: () => void; refreshCerts: () => Promise<void> }) {
  useAgent(agent);
  const small = useMediaQuery('(max-width: 48em)');
  const [tabParam] = useParam('stab', 'overview');
  const tab: Tab = (TABS as readonly string[]).includes(tabParam) ? (tabParam as Tab) : 'overview';
  const cert = certOf(row, certs);
  const d = dnsOf(row, dns);
  const url = siteUrl(row);
  const t24 = trafficOf(row, traffic?.hosts ?? null);
  const name = row.names[0] === '_' ? 'default (_)' : row.names[0];
  const inner = small ? 'calc(100dvh - 150px)' : 'calc(92vh - 160px)';
  const go = (stab: Tab, more: Record<string, string | null> = {}) => setParams({ stab: stab === 'overview' ? null : stab, ...more });

  return (
    <Modal
      opened
      onClose={closeSite}
      withCloseButton={false}
      size="min(1200px, 96vw)"
      fullScreen={small}
      padding="md"
      radius="md"
      yOffset="4vh"
      styles={{ content: { overflow: 'hidden', height: small ? '100vh' : '92vh', maxHeight: small ? '100vh' : '92vh' }, body: { overflow: 'hidden' } }}
    >
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Group gap="sm" wrap="nowrap">
              <Title order={4} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {name}
              </Title>
              {cert.level !== 'unknown' && (
                <Tooltip label={cert.detail} multiline maw={360}>
                  <Badge variant="light" color={certColor(cert.level)} leftSection={cert.level !== 'http' ? <IconLock size={11} /> : undefined}>
                    {cert.level === 'http' ? 'HTTP only' : cert.label}
                  </Badge>
                </Tooltip>
              )}
              <DnsBadge d={d} />
              {row.down > 0 && (
                <Badge variant="light" color="red">
                  nothing listening
                </Badge>
              )}
            </Group>
            <Text size="xs" c="dimmed" truncate="end">
              {row.names.length > 1 && <>also {row.names.slice(1).join(', ')} · </>}
              {row.ports.map((p) => `${p.port}${p.ssl ? ' https' : ''}`).join(', ')} · {base(row.site.file)}:{row.site.line}
              {t24 && t24.n > 0 && <> · {fmtN(t24.n)} requests in 24 h</>}
            </Text>
          </Stack>
          <Group gap="xs" wrap="nowrap">
            {url && (
              <Tooltip label={`Open ${url}`}>
                <ActionIcon component="a" href={url} target="_blank" rel="noreferrer" variant="subtle" color="gray" aria-label="Open the site">
                  <IconExternalLink size={16} />
                </ActionIcon>
              </Tooltip>
            )}
            <ArchiveButton
              agent={agent}
              file={row.site.file}
              names={data.sites.filter((x) => x.file === row.site.file).flatMap((x) => x.names)}
              onDone={() => {
                closeSite();
                reload();
              }}
            />
            <ActionIcon variant="subtle" color="gray" onClick={closeSite} aria-label="Close">
              <IconX size={16} />
            </ActionIcon>
          </Group>
        </Group>

        <Tabs value={tab} onChange={(v) => go((v as Tab) ?? 'overview')} keepMounted={false}>
          <Tabs.List mb="sm">
            <Tabs.Tab value="overview" leftSection={<IconLayoutList size={14} />}>
              Overview
            </Tabs.Tab>
            <Tabs.Tab value="traffic" leftSection={<IconChartLine size={14} />}>
              Traffic
            </Tabs.Tab>
            <Tabs.Tab value="logs" leftSection={<IconFileText size={14} />}>
              Logs
            </Tabs.Tab>
            <Tabs.Tab value="config" leftSection={<IconSettings size={14} />}>
              Config
            </Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="overview">
            <ScrollArea h={inner} offsetScrollbars>
              <Overview agent={agent} row={row} data={data} dns={dns} certs={certs} traffic={traffic} go={go} refreshCerts={refreshCerts} />
            </ScrollArea>
          </Tabs.Panel>
          <Tabs.Panel value="traffic">
            <Traffic agent={agent} row={row} height={inner} />
          </Tabs.Panel>
          <Tabs.Panel value="logs">
            <Logs agent={agent} row={row} rows={rows} data={data} height={inner} />
          </Tabs.Panel>
          <Tabs.Panel value="config">
            <ScrollArea h={inner} offsetScrollbars>
              <Config agent={agent} row={row} />
            </ScrollArea>
          </Tabs.Panel>
        </Tabs>
      </Stack>
    </Modal>
  );
}

function Card({ title, right, children, wide }: { title: string; right?: React.ReactNode; children: React.ReactNode; wide?: boolean }) {
  return (
    <Paper withBorder p="sm" style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <Group justify="space-between" mb={6} wrap="nowrap">
        <Text size="sm" fw={600}>
          {title}
        </Text>
        {right}
      </Group>
      {children}
    </Paper>
  );
}

function KV({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start" py={2}>
      <Text size="xs" c="dimmed" w={96} style={{ flex: 'none' }}>
        {k}
      </Text>
      <div style={{ minWidth: 0, flex: 1, fontSize: 'var(--mantine-font-size-xs)' }}>{children}</div>
    </Group>
  );
}

function Overview({ agent, row, data, dns, certs, traffic, go, refreshCerts }: { agent: Agent; row: Row; data: NginxSummary; dns: NginxDns | null; certs: NginxCerts | null; traffic: RequestsReply | null; go: (t: Tab, more?: Record<string, string | null>) => void; refreshCerts: () => Promise<void> }) {
  const cert = certOf(row, certs);
  const t24 = trafficOf(row, traffic?.hosts ?? null);
  const [checking, setChecking] = useState(false);
  const errorLogs = data.logs.filter((l) => l.kind === 'error');
  const certFiles = [...new Set(row.blocks.map((b) => b.cert).filter(Boolean))] as string[];
  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="sm">
      <Card wide title={`Where requests go · ${row.locations.length} location${row.locations.length === 1 ? '' : 's'}`}>
        <Table verticalSpacing={4} horizontalSpacing="xs">
          <Table.Tbody>
            {row.locations.map((l, i) => (
              <Table.Tr key={i}>
                <Table.Td w="30%">
                  <Text size="xs" ff="monospace">
                    {l.path === '(server)' ? '(whole site)' : l.path}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {/* the arrow and the target, without the path again */}
                  <LocationView agent={agent} l={{ ...l, path: '(server)' }} />
                </Table.Td>
                <Table.Td w={70} ta="right">
                  <Anchor size="xs" c="dimmed" ff="monospace" onClick={() => go('config', { line: String(l.line) })}>
                    :{l.line}
                  </Anchor>
                </Table.Td>
              </Table.Tr>
            ))}
            {!row.locations.length && (
              <Table.Tr>
                <Table.Td>
                  <Text size="xs" c="dimmed">
                    No location, proxy, root or return in this block.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Card>

      <Card
        title="HTTPS certificate"
        right={
          cert.level !== 'http' && (
            <Tooltip label={certs ? `Checked ${fmtDur(Math.max(0, Date.now() - certs.checked))} ago: check again` : 'Check now'}>
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                loading={checking}
                onClick={() => {
                  setChecking(true);
                  void refreshCerts().finally(() => setChecking(false));
                }}
                aria-label="Check the certificate again"
              >
                <IconRefresh size={14} />
              </ActionIcon>
            </Tooltip>
          )
        }
      >
        {cert.level === 'http' ? (
          <Text size="xs" c="dimmed">
            No HTTPS: nginx serves this domain on port {row.ports.map((p) => p.port).join(', ')} only.
          </Text>
        ) : !certs ? (
          <Text size="xs" c="dimmed">
            {agent.state === 'open' ? 'Not known: this agent cannot check certificates yet (update it to 0.1.1 or newer).' : 'Not checked.'}
          </Text>
        ) : (
          <Stack gap={2}>
            <Alert color={certColor(cert.level)} variant="light" p={6} mb={4}>
              <Text size="xs">
                <b>{cert.label}</b> · {cert.detail}
              </Text>
            </Alert>
            {cert.cert && (
              <>
                <KV k="Issuer">{cert.cert.issuer || '-'}</KV>
                <KV k="Valid">
                  {fmtTime(cert.cert.validFrom, true)} → {fmtTime(cert.cert.validTo, true)}
                </KV>
                <KV k="Covers">
                  <Group gap={4}>
                    {cert.cert.names.slice(0, 12).map((n) => (
                      <Badge key={n} size="xs" variant="light" color="gray" radius="sm" style={{ textTransform: 'none' }}>
                        {n}
                      </Badge>
                    ))}
                    {cert.cert.names.length > 12 && (
                      <Text size="xs" c="dimmed">
                        +{cert.cert.names.length - 12}
                      </Text>
                    )}
                  </Group>
                </KV>
                {cert.uncovered.length > 0 && (
                  <KV k="Not covered">
                    <Text size="xs" c="red">
                      {cert.uncovered.join(', ')}
                    </Text>
                  </KV>
                )}
              </>
            )}
            {certFiles.length > 0 && (
              <KV k="File">
                {certFiles.map((f) => (
                  <Code key={f} display="block">
                    {f}
                  </Code>
                ))}
              </KV>
            )}
          </Stack>
        )}
      </Card>

      <Card title="Domain names and DNS">
        <Stack gap={4}>
          {row.names.map((n) => {
            const r = dns?.names[n.toLowerCase()];
            return (
              <Group key={n} gap="xs" wrap="nowrap" justify="space-between">
                <Text size="xs" ff="monospace" truncate>
                  {n}
                </Text>
                {r ? (
                  <Tooltip label={r.ips.join(', ') || r.error || 'no address'}>
                    <Badge size="xs" variant="light" radius="sm" color={r.verdict === 'here' ? 'green' : r.verdict === 'elsewhere' || r.verdict === 'none' ? 'orange' : 'gray'}>
                      {r.verdict === 'here' ? 'points here' : r.verdict === 'elsewhere' ? `points to ${r.ips[0]}` : r.verdict === 'none' ? 'no DNS record' : r.verdict === 'proxy' ? 'Cloudflare' : 'DNS failed'}
                    </Badge>
                  </Tooltip>
                ) : (
                  <Text size="xs" c="dimmed">
                    {dns ? 'not looked up' : '…'}
                  </Text>
                )}
              </Group>
            );
          })}
        </Stack>
      </Card>

      <Card title="Ports">
        <Stack gap={4}>
          {row.blocks.flatMap((b) =>
            b.listen.map((l) => {
              const ret = b.locations.length > 0 && b.locations.every((x) => x.kind === 'return') ? b.locations[0].to : null;
              return (
                <Group key={`${b.line}-${l.port}-${l.ssl}`} gap="xs" wrap="nowrap">
                  <Badge size="sm" radius="sm" variant="light" color={l.ssl ? 'blue' : 'gray'} leftSection={l.ssl ? <IconLock size={10} /> : undefined} w={64}>
                    {l.port}
                  </Badge>
                  <Text size="xs" c="dimmed" truncate>
                    {l.ssl ? 'HTTPS' : 'HTTP'}
                    {l.addr ? ` on ${l.addr.includes(':') ? `[${l.addr}]` : l.addr}` : ''}
                    {l.def ? ' · default server' : ''}
                    {ret ? ` · returns ${ret}` : ''}
                  </Text>
                  <Anchor size="xs" c="dimmed" ff="monospace" ml="auto" onClick={() => go('config', { line: String(b.line) })}>
                    {base(b.file)}:{b.line}
                  </Anchor>
                </Group>
              );
            }),
          )}
        </Stack>
      </Card>

      <Card title="Requests, last 24 h" right={<Anchor size="xs" onClick={() => go('traffic')}>Traffic →</Anchor>}>
        {!agent.hello?.requests ? (
          <Text size="xs" c="dimmed">
            Request counting is off on this server.
          </Text>
        ) : !t24 ? (
          <Loader size="xs" />
        ) : (
          <Group gap="lg">
            <Stat label="requests" value={fmtN(t24.n)} />
            <Stat label="server errors" value={t24.n ? pct(t24.s5, t24.n) : '-'} color={t24.s5 ? 'red' : undefined} />
            <Stat label="client errors" value={t24.n ? pct(t24.s4, t24.n) : '-'} />
            <Stat label="average" value={fmtMs(t24.avgMs)} />
          </Group>
        )}
      </Card>

      <Card title="Files">
        <KV k="Config">
          {row.blocks.map((b) => (
            <Anchor key={`${b.file}:${b.line}`} display="block" size="xs" ff="monospace" onClick={() => go('config', { line: String(b.line) })}>
              {b.file}:{b.line}
            </Anchor>
          ))}
        </KV>
        <KV k="Access log">
          {row.logs.map((l) => (
            <Anchor key={l} display="block" size="xs" ff="monospace" onClick={() => go('logs', { slog: l, logq: null, stream: null })}>
              {l}
            </Anchor>
          ))}
          {!row.logs.length && <Text size="xs" c="dimmed">none</Text>}
        </KV>
        {errorLogs.length > 0 && (
          <KV k="Error log">
            {errorLogs.map((l) => (
              <Anchor key={l.path} display="block" size="xs" ff="monospace" onClick={() => go('logs', { slog: l.path, logq: null, stream: null })}>
                {l.path}
              </Anchor>
            ))}
          </KV>
        )}
      </Card>
    </SimpleGrid>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div>
      <Text size="lg" fw={600} c={color}>
        {value}
      </Text>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
    </div>
  );
}

function Traffic({ agent, row, height }: { agent: Agent; row: Row; height: string }) {
  const [rangeParam, setRange] = useParam('srange', '24h');
  const range = rangeParam in RANGES ? rangeParam : '24h';
  const names = row.names.filter((n) => n !== '_' && !n.includes('*'));
  const [hostParam, setHost] = useState(names[0] ?? '');
  const host = names.includes(hostParam) ? hostParam : (names[0] ?? '');
  const [data, setData] = useState<RequestsReply | null>(null);
  const [error, setError] = useState('');
  const span = RANGES[range];
  useEffect(() => {
    if (!agent.hello?.requests || !host) return;
    let live = true;
    const to = Date.now();
    setData(null);
    agent
      .requests(to - span, to, host)
      .then((d) => live && (setData(d), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [agent, host, span]);

  if (!agent.hello?.requests) return <Text c="dimmed" size="sm">Request counting is off on this server (requests = off, or no nginx log found).</Text>;
  if (!host) return <Text c="dimmed" size="sm">This block has no domain name to count requests by.</Text>;
  const withDomains = data?.sources.some((s) => s.kind === 'json');
  const to = Date.now();
  const sum = (i: 1 | 2 | 3) => (data?.series ?? []).reduce((a, p) => a + p[i], 0);
  const total = sum(1);
  const timed = (data?.series ?? []).filter((p) => p[4] != null);
  const avg = timed.length ? Math.round(timed.reduce((a, p) => a + (p[4] as number) * p[1], 0) / Math.max(1, timed.reduce((a, p) => a + p[1], 0))) : null;
  return (
    <Stack gap="sm" h={height}>
      <Group justify="space-between" wrap="nowrap">
        <Group gap="xs">
          {names.length > 1 && <Select size="xs" w={240} value={host} onChange={(v) => v && setHost(v)} data={names} allowDeselect={false} />}
          <SegmentedControl size="xs" value={range} onChange={setRange} data={Object.keys(RANGES)} />
        </Group>
        <Anchor size="xs" onClick={() => go({ page: 'requests', rhost: host, rrange: range })}>
          Open in Requests →
        </Anchor>
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {data && !withDomains && (
        <Alert color="yellow" p="xs">
          <Text size="xs">
            nginx's log line on this server has no domain, so requests count under “domain not known”, not here. An admin can add the request log: Requests → ⓘ → Add the request log.
          </Text>
        </Alert>
      )}
      {!data ? (
        !error && <Loader size="sm" />
      ) : (
        <>
          <Group gap="xl">
            <Stat label="requests" value={fmtN(total)} />
            <Stat label="server errors (5xx)" value={total ? `${fmtN(sum(3))} · ${pct(sum(3), total)}` : '-'} color={sum(3) ? 'red' : undefined} />
            <Stat label="client errors (4xx)" value={total ? `${fmtN(sum(2))} · ${pct(sum(2), total)}` : '-'} />
            <Stat label="average time" value={fmtMs(avg)} />
          </Group>
          <Paper withBorder p="xs">
            <TimeChart ariaLabel="Requests" points={data.series.map((p) => ({ t: p[0], v: p[1] }))} from={to - span} to={to} format={fmtN} gapMs={data.bucket * 1.5} height={150} valueLabel="requests" />
          </Paper>
          <Paper withBorder style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            <Table stickyHeader verticalSpacing={4} highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Route ({data.routes.length})</Table.Th>
                  <Table.Th ta="right">Requests</Table.Th>
                  <Table.Th ta="right">5xx</Table.Th>
                  <Table.Th ta="right">4xx</Table.Th>
                  <Table.Th ta="right">Avg</Table.Th>
                  <Table.Th ta="right">Slowest</Table.Th>
                  <Table.Th ta="right">Last call</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {[...data.routes]
                  .sort((a, b) => b.n - a.n)
                  .slice(0, 200)
                  .map((r) => (
                    <Table.Tr key={r.route}>
                      <Table.Td>
                        <Text size="xs" ff="monospace" truncate maw={460}>
                          {r.route}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs">{fmtN(r.n)}</Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs" c={r.s5 ? 'red' : 'dimmed'}>
                          {r.s5 || 0}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs" c="dimmed">
                          {r.s4 || 0}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs">{fmtMs(r.avgMs)}</Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs" c="dimmed">
                          {fmtMs(r.maxMs)}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">
                        <Text size="xs" c="dimmed">
                          {ago(r.last)}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                {!data.routes.length && (
                  <Table.Tr>
                    <Table.Td colSpan={7}>
                      <Text size="xs" c="dimmed">
                        No requests counted for {host} in this time.
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </Paper>
        </>
      )}
    </Stack>
  );
}

function Logs({ agent, row, rows, data, height }: { agent: Agent; row: Row; rows: Row[]; data: NginxSummary; height: string }) {
  const [slog] = useParam('slog');
  const [logq] = useParam('logq');
  const choices = useMemo(() => {
    const own = row.logs.map((p) => data.logs.find((l) => l.path === p) ?? { path: p, kind: 'access' as const, format: 'combined', size: 0, mtime: 0, readable: false });
    return [...own, ...data.logs.filter((l) => l.kind === 'error' && !row.logs.includes(l.path))];
  }, [row, data]);
  // a line names its domain in an error log ("server: <domain>") and in an access log whose format has $host
  const named = (l: (typeof choices)[number]) => l.kind === 'error' || (data.formats[l.format] ?? '').includes('$host');
  const sharedLog = (l: (typeof choices)[number]) => l.kind === 'error' || rows.filter((r) => r.logs.includes(l.path)).length > 1;
  // first choice: a log of this site alone, else one whose lines say the domain (the request log), else the first
  const first = choices.find((l) => l.kind === 'access' && l.readable && !sharedLog(l)) ?? choices.find((l) => l.kind === 'access' && l.readable && named(l)) ?? choices[0];
  const current = choices.find((l) => l.path === slog) ?? first;
  const shared = current ? sharedLog(current) : false;
  const domain = row.names.find((n) => n !== '_' && !n.includes('*')) ?? '';
  const filter = shared && named(current ?? choices[0]) && !!domain;
  useEffect(() => {
    if (filter && logq === '') setParams({ logq: domain });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.path]);
  if (!current) return <Text c="dimmed" size="sm">No log file for this site.</Text>;
  return (
    <Stack gap="xs" h={height}>
      <Group gap="xs" wrap="nowrap">
        <Select
          size="xs"
          w={420}
          value={current.path}
          allowDeselect={false}
          onChange={(v) => v && setParams({ slog: v, logq: null, stream: null })}
          data={choices.map((l) => ({ value: l.path, label: `${l.kind === 'error' ? 'error · ' : ''}${l.path}` }))}
        />
        <Text size="xs" c="dimmed" truncate>
          {current.readable ? `${fmtMem(current.size / 1024)} · written ${fmtDur(Math.max(0, Date.now() - current.mtime))} ago` : ''}
          {filter ? ` · shared with other sites: filtered to ${domain}` : shared ? ' · shared with other sites, and its lines do not say the domain: every site shows here' : ''}
        </Text>
      </Group>
      {current.readable ? (
        <LogView agent={agent} svcKey={`nginx:${current.path}`} height={`calc(${height} - 44px)`} nginx={{ kind: current.kind, format: current.format }} />
      ) : (
        <Alert color="red" title="Cannot read this log">
          The agent's user cannot read {current.path}. On Ubuntu, nginx logs belong to the adm group: <Code>sudo usermod -aG adm &lt;user&gt;</Code>, then restart the
          agent.
        </Alert>
      )}
    </Stack>
  );
}

function Config({ agent, row }: { agent: Agent; row: Row }) {
  const [lineParam] = useParam('line');
  const sel = Number(lineParam) || 0;
  // by name: the Nginx page reloads every minute with new rows, the same files
  const fileKey = [...new Set(row.blocks.map((b) => b.file))].join('\n');
  const files = useMemo(() => fileKey.split('\n'), [fileKey]);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    Promise.all(files.map((f) => agent.nginxFile(f).then((t) => [f, t] as const)))
      .then((all) => live && setTexts(Object.fromEntries(all)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [agent, files]);
  // the line asked for (a location's), into view: when it is asked for, and once the files are in (not on each reload)
  const loaded = Object.keys(texts).length > 0;
  useEffect(() => {
    if (!sel || !loaded) return;
    document.querySelector(`.site-conf [data-line="${sel}"]`)?.scrollIntoView({ block: 'center' });
  }, [sel, loaded]);

  if (error) return <Alert color="red">{error}</Alert>;
  if (!Object.keys(texts).length) return <Loader size="sm" />;
  return (
    <Stack gap="sm" className="site-conf">
      {row.blocks.map((b) => {
        const text = texts[b.file];
        if (text === undefined) return null;
        const blk = blockLines(text, b.line);
        return (
          <Paper key={`${b.file}:${b.line}`} withBorder className="ng-code-wrap">
            <Group gap="xs" px="sm" py={6} className="ng-code-head" wrap="nowrap" justify="space-between">
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                <IconFileText size={14} />
                <Text size="sm" ff="monospace" truncate>
                  {b.file}:{blk.from}–{blk.from + blk.lines.length - 1}
                </Text>
                <Badge size="xs" variant="light" color="gray" radius="sm">
                  listen {b.listen.map((l) => `${l.port}${l.ssl ? ' ssl' : ''}`).join(', ')}
                </Badge>
              </Group>
              <Anchor size="xs" onClick={() => setParams({ ...SITE_PARAMS, ntab: 'config', file: b.file, line: String(b.line), nq: null }, true)}>
                Whole file →
              </Anchor>
            </Group>
            <div className="ng-code" style={{ overflow: 'visible' }}>
              {blk.lines.map((l, i) => {
                const n = blk.from + i;
                return (
                  <div key={n} data-line={n} className={`ng-cl${n === sel ? ' sel' : ''}`}>
                    <span className="ln">{n}</span>
                    <ConfLine text={l} q="" />
                  </div>
                );
              })}
            </div>
          </Paper>
        );
      })}
    </Stack>
  );
}
