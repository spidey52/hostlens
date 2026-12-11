// API requests from nginx's access logs: how many each domain and each route got, errors, response times, and the
// domains and routes nobody has called for a while (candidates to remove).
// Layout rules (the user's): one toolbar line, nothing else above; the page never scrolls, only the table (sticky
// header with a totals row); Table is the default view, Chart shows only charts and fills the page.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Button, CloseButton, Group, Paper, Popover, SegmentedControl, Select, Stack, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { IconInfoCircle, IconSearch } from '@tabler/icons-react';
import { can, type Agent, type RequestsReply, type UnusedReply } from './agent';
import { GuideLink } from './GuidePage';
import { useAgent } from './ServerView';
import { TimeChart } from './TimeChart';
import { fmtBytes, fmtTime } from './format';
import { TableFooter, Total, usePaged } from './TableFooter';
import { setParams, useParam } from './url';

const RANGES: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000, '1y': 365 * 86_400_000 };
const RANGE_LABEL: Record<string, string> = { '1h': 'Last hour', '24h': 'Last 24 h', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '1y': 'Last year' };
const DAY = 86_400_000;
export const fmtN = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
export const fmtMs = (v: number | null | undefined) => (v == null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);
export const ago = (ts: number | null | undefined) => {
  if (!ts) return 'never';
  const d = Date.now() - ts;
  if (d < 3_600_000) return `${Math.max(1, Math.round(d / 60_000))} min ago`;
  if (d < DAY) return `${Math.round(d / 3_600_000)} h ago`;
  return `${Math.round(d / DAY)} days ago`;
};
export const hostLabel = (h: string) => h || '(domain not known)';
export const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(a / b < 0.01 ? 2 : 1)}%` : '-');
const Red = ({ v, on }: { v: string; on: boolean }) => (
  <Text size="sm" span c={on ? 'red' : undefined}>
    {v}
  </Text>
);

/** The ⓘ in the toolbar: what is counted and the set-up steps. Orange while something needs setting up. */
function SetupInfo({ agent, info, note, reload }: { agent: Agent; info: RequestsReply | UnusedReply | null; note?: string; reload: () => void }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (!info) return null;
  const withDomains = info.sources.some((s) => s.kind === 'json');
  const admin = can(agent, 'admin');
  const run = (what: string, job: () => Promise<unknown>) => {
    setBusy(what);
    setError('');
    job()
      .then(() => setTimeout(reload, 1500))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(''));
  };
  const attention = !withDomains || !!note;
  return (
    <Popover width={360} position="bottom-end" shadow="md">
      <Popover.Target>
        <Tooltip label={attention ? 'Something to set up' : 'What is counted'}>
          <ActionIcon variant={attention ? 'light' : 'subtle'} color={attention ? 'orange' : 'gray'} aria-label="What is counted">
            <IconInfoCircle size={17} />
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          {error && <Alert color="red">{error}</Alert>}
          {!withDomains && (
            <Alert color="yellow" p="xs">
              <Text size="sm">nginx's access.log does not say which domain a request was for, so most requests count under “domain not known”.</Text>
              {admin && agent.hello?.root ? (
                <Button mt={6} size="compact-sm" loading={busy === 'log'} onClick={() => run('log', () => agent.nginxLogformat(true))}>
                  Add the request log
                </Button>
              ) : (
                <Text size="xs" c="dimmed" mt={4}>
                  {admin ? 'Needs the root helper on the server first.' : 'An admin can add it.'}
                </Text>
              )}
            </Alert>
          )}
          {note && (
            <Alert color="blue" p="xs">
              <Text size="sm">{note}</Text>
            </Alert>
          )}
          <Text size="sm">
            Counting since {info.since ? fmtTime(info.since, true) : 'now'}, from {info.sources.map((s) => s.file.split('/').pop()).join(', ') || 'no log'}.
            Only counts are kept: no addresses, no query strings.
          </Text>
          {info.importing ? (
            <Badge variant="light">
              importing {info.importing.file.split('/').pop()} · {fmtN(info.importing.lines)} lines
            </Badge>
          ) : info.backfilled ? (
            <Text size="xs" c="dimmed">
              The old log files were imported.
            </Text>
          ) : (
            admin && (
              <Group gap="xs">
                <Button size="compact-sm" variant="default" loading={busy === 'import'} onClick={() => run('import', () => agent.requestsImport())}>
                  Import the old log files
                </Button>
                <Text size="xs" c="dimmed">
                  the rotated logs nginx keeps (about 14 days), once
                </Text>
              </Group>
            )
          )}
          <GuideLink sec="requests" label="How requests are counted →" />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function Filter({ q, setQ }: { q: string; setQ: (v: string) => void }) {
  return (
    <TextInput
      size="xs"
      placeholder="Filter"
      style={{ flex: '1 1 120px', minWidth: 100, maxWidth: 220 }}
      leftSection={<IconSearch size={14} />}
      rightSection={q ? <CloseButton size="xs" onClick={() => setQ('')} aria-label="Clear" /> : null}
      value={q}
      onChange={(e) => setQ(e.currentTarget.value)}
    />
  );
}

/** Gives a chart the height its row has (the charts share the page's height, so it never scrolls). */
function ChartBox({ children }: { children: (h: number) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(Math.max(80, Math.floor(el.clientHeight))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ flex: 1, minHeight: 0 }}>
      {h > 0 && children(h)}
    </div>
  );
}

type Point = RequestsReply['series'][number];

function useTraffic(agent: Agent, span: number, host: string) {
  const [data, setData] = useState<RequestsReply | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const open = agent.state === 'open';
  useEffect(() => {
    if (!open) return;
    let live = true;
    const to = Date.now();
    agent
      .requests(to - span, to, host === '' ? null : host === '-' ? '' : host)
      .then((d) => live && (setData(d), setError('')))
      .catch((e: Error) => live && setError(e.message));
    const t = window.setTimeout(() => setTick((x) => x + 1), span <= DAY ? 30_000 : 300_000);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [agent, open, span, host, tick]);
  return { data, error, reload: () => setTick((x) => x + 1) };
}

function useUnused(agent: Agent, days: number, on: boolean) {
  const [data, setData] = useState<UnusedReply | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const open = agent.state === 'open';
  useEffect(() => {
    if (!open || !on) return;
    let live = true;
    agent
      .requestsUnused(days)
      .then((d) => live && (setData(d), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [agent, open, days, tick, on]);
  return { data, error, reload: () => setTick((x) => x + 1) };
}

function TrafficTable({ data, view, host, setHost, needle }: { data: RequestsReply; view: string; host: string; setHost: (v: string | null) => void; needle: string }) {
  const byDomain = view === 'domains' && !host;
  const routes = data.routes.filter((r) => !needle || r.route.toLowerCase().includes(needle) || r.host.includes(needle));
  const hosts = data.hosts.filter((h) => !needle || h.host.includes(needle));
  const rows = byDomain ? hosts : routes;
  const tot = rows.reduce((a, r) => ({ n: a.n + r.n, s4: a.s4 + r.s4, s5: a.s5 + r.s5, bytes: a.bytes + r.bytes }), { n: 0, s4: 0, s5: 0, bytes: 0 });
  const timed = rows.filter((r) => r.avgMs != null);
  const tn = timed.reduce((a, r) => a + r.n, 0);
  const avg = tn ? Math.round(timed.reduce((a, r) => a + (r.avgMs ?? 0) * r.n, 0) / tn) : null;
  const slowest = timed.length ? Math.max(...timed.map((r) => r.maxMs ?? 0)) : null;
  const showDomainCol = !byDomain && !host;
  const paged = usePaged<(typeof rows)[number]>(rows, `${byDomain}|${host}|${needle}`);
  return (
    <Paper withBorder className="table-fill">
      <Table stickyHeader highlightOnHover verticalSpacing={5} fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{byDomain ? `Domain (${hosts.length})` : `Route (${routes.length})`}</Table.Th>
            {showDomainCol && <Table.Th>Domain</Table.Th>}
            <Table.Th className="num">Requests</Table.Th>
            <Table.Th className="num">5xx</Table.Th>
            <Table.Th className="num">4xx</Table.Th>
            <Table.Th className="num">Avg</Table.Th>
            <Table.Th className="num">Slowest</Table.Th>
            <Table.Th className="num">{byDomain ? 'Sent' : 'Last call'}</Table.Th>
          </Table.Tr>
          <Table.Tr className="totals-row">
            <Table.Td fw={700}>{needle ? 'Shown' : 'All'}</Table.Td>
            {showDomainCol && <Table.Td />}
            <Table.Td className="num" fw={700}>
              {fmtN(tot.n)}
            </Table.Td>
            <Table.Td className="num" fw={700}>
              <Red v={tot.s5 ? `${fmtN(tot.s5)} · ${pct(tot.s5, tot.n)}` : '0'} on={tot.s5 > 0} />
            </Table.Td>
            <Table.Td className="num" fw={700}>
              {tot.s4 ? `${fmtN(tot.s4)} · ${pct(tot.s4, tot.n)}` : '0'}
            </Table.Td>
            <Table.Td className="num" fw={700}>
              {fmtMs(avg)}
            </Table.Td>
            <Table.Td className="num" fw={700}>
              {fmtMs(slowest)}
            </Table.Td>
            <Table.Td className="num" fw={700}>
              {byDomain ? fmtBytes(tot.bytes) : ''}
            </Table.Td>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {byDomain
            ? (paged.rows as typeof hosts).map((h) => (
                <Table.Tr key={h.host} className="row-click" onClick={() => setHost(h.host || '-')}>
                  <Table.Td fw={600} c={h.host ? undefined : 'dimmed'}>
                    {hostLabel(h.host)}
                  </Table.Td>
                  <Table.Td className="num">{fmtN(h.n)}</Table.Td>
                  <Table.Td className="num">
                    <Red v={h.s5 ? `${fmtN(h.s5)} · ${pct(h.s5, h.n)}` : '0'} on={h.s5 > 0} />
                  </Table.Td>
                  <Table.Td className="num">{fmtN(h.s4)}</Table.Td>
                  <Table.Td className="num">{fmtMs(h.avgMs)}</Table.Td>
                  <Table.Td className="num">{fmtMs(h.maxMs)}</Table.Td>
                  <Table.Td className="num">{fmtBytes(h.bytes)}</Table.Td>
                </Table.Tr>
              ))
            : (paged.rows as typeof routes).map((r) => (
                <Table.Tr key={`${r.host}|${r.route}`}>
                  <Table.Td>
                    <Text size="sm" ff="monospace" truncate maw={480} title={r.route}>
                      {r.route}
                    </Text>
                  </Table.Td>
                  {showDomainCol && (
                    <Table.Td>
                      <Anchor size="xs" c="dimmed" onClick={() => setHost(r.host || '-')} truncate maw={200} display="block">
                        {hostLabel(r.host)}
                      </Anchor>
                    </Table.Td>
                  )}
                  <Table.Td className="num">{fmtN(r.n)}</Table.Td>
                  <Table.Td className="num">
                    <Red v={fmtN(r.s5)} on={r.s5 > 0} />
                  </Table.Td>
                  <Table.Td className="num">{fmtN(r.s4)}</Table.Td>
                  <Table.Td className="num">{fmtMs(r.avgMs)}</Table.Td>
                  <Table.Td className="num">{fmtMs(r.maxMs)}</Table.Td>
                  <Table.Td className="num">
                    <Text size="xs" c="dimmed" span>
                      {ago(r.last)}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              ))}
          {!rows.length && (
            <Table.Tr>
              <Table.Td colSpan={8}>
                <Text size="sm" c="dimmed" ta="center" py="sm">
                  {needle ? 'Nothing matches.' : 'No requests counted in this time yet.'}
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      {/* the totals are the row under the header, column by column */}
      <TableFooter paged={paged} noun={byDomain ? 'domains' : 'routes'} of={byDomain ? data.hosts.length : data.routes.length} />
    </Paper>
  );
}

function TrafficCharts({ data, span }: { data: RequestsReply; span: number }) {
  const to = Date.now();
  const per = data.bucket >= DAY ? 'day' : data.bucket >= 3_600_000 ? `${data.bucket / 3_600_000} h` : `${data.bucket / 60_000} min`;
  const sum = (i: 1 | 3) => data.series.reduce((a, p) => a + p[i], 0);
  const charts: [string, string, (p: Point) => number | null, (v: number) => string][] = [
    ['Requests', `${fmtN(sum(1))} in all`, (p) => p[1], fmtN],
    ['Server errors (5xx)', `${fmtN(sum(3))} in all · ${pct(sum(3), sum(1))}`, (p) => p[3], fmtN],
    ['Average time', 'where the log has it', (p) => p[4], (v) => fmtMs(Math.round(v))],
  ];
  return (
    <Paper withBorder p="sm" className="chart-fill">
      {charts.map(([label, note, pick, format]) => (
        <div key={label} className="chart-row">
          <Text size="xs" c="dimmed">
            <Text span fw={600} c="var(--mantine-color-text)">
              {label}
            </Text>{' '}
            per {per} · {note}
          </Text>
          <ChartBox>
            {(h) => (
              <TimeChart
                ariaLabel={label}
                points={data.series.filter((p) => pick(p) != null).map((p) => ({ t: p[0], v: pick(p) as number }))}
                from={to - span}
                to={to}
                format={format}
                gapMs={data.bucket * 1.5}
                height={h}
                valueLabel={label.toLowerCase()}
              />
            )}
          </ChartBox>
        </div>
      ))}
    </Paper>
  );
}

function UnusedTable({ data, view, days, needle }: { data: UnusedReply; view: string; days: number; needle: string }) {
  const cutoff = Date.now() - days * DAY;
  const knownDomains = data.sources.some((s) => s.kind === 'json');
  // every domain in the nginx config, with its last call (none: never called since counting began)
  const domains = useMemo(() => {
    const last = new Map(data.hosts.map((h) => [h.host, h]));
    const rows = new Map<string, { host: string; file: string; ok: number | null; n: number }>();
    for (const d of data.domains ?? [])
      for (const name of d.names) {
        if (name === '_' || name.startsWith('~') || name.includes('*') || rows.has(name)) continue;
        const h = last.get(name);
        rows.set(name, { host: name, file: d.file, ok: h?.okLast ?? null, n: h?.n ?? 0 });
      }
    return [...rows.values()].sort((a, b) => (a.ok ?? 0) - (b.ok ?? 0));
  }, [data]);
  const routesView = view === 'routes';
  const domainRows = domains.filter((d) => !needle || d.host.includes(needle) || d.file.toLowerCase().includes(needle));
  const routeRows = data.routes.filter((r) => !needle || r.route.toLowerCase().includes(needle) || r.host.includes(needle));
  const idle = domains.filter((d) => (d.ok ?? 0) < cutoff).length;
  const paged = usePaged<unknown>(routesView ? routeRows : domainRows, `${view}|${needle}|${days}`);
  return (
    <Paper withBorder className="table-fill">
      <Table stickyHeader verticalSpacing={5} fz="sm" highlightOnHover>
        <Table.Thead>
          {routesView ? (
            <Table.Tr>
              <Table.Th>Route not called for {days} days ({routeRows.length})</Table.Th>
              <Table.Th>Domain</Table.Th>
              <Table.Th>Last success</Table.Th>
              <Table.Th>Last call</Table.Th>
              <Table.Th className="num">Calls counted</Table.Th>
            </Table.Tr>
          ) : (
            <Table.Tr>
              <Table.Th>
                Domain ({domains.length}, {knownDomains ? `${idle} unused ${days}+ days` : 'which are unused needs the request log'})
              </Table.Th>
              <Table.Th>Last successful call</Table.Th>
              <Table.Th className="num">Requests counted</Table.Th>
              <Table.Th>Config file</Table.Th>
            </Table.Tr>
          )}
        </Table.Thead>
        <Table.Tbody>
          {routesView
            ? (paged.rows as typeof routeRows).map((r) => (
                <Table.Tr key={`${r.host}|${r.route}`}>
                  <Table.Td>
                    <Text size="sm" ff="monospace" truncate maw={480}>
                      {r.route}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs" c="dimmed">
                      {hostLabel(r.host)}
                    </Text>
                  </Table.Td>
                  <Table.Td>{ago(r.okLast)}</Table.Td>
                  <Table.Td>
                    <Text size="xs" c="dimmed">
                      {ago(r.last)}
                    </Text>
                  </Table.Td>
                  <Table.Td className="num">{fmtN(r.n)}</Table.Td>
                </Table.Tr>
              ))
            : (paged.rows as typeof domainRows).map((d) => {
                const isIdle = (d.ok ?? 0) < cutoff;
                return (
                  <Table.Tr key={d.host}>
                    <Table.Td>
                      <Group gap={6}>
                        <Text size="sm" fw={600}>
                          {d.host}
                        </Text>
                        {isIdle && knownDomains && (
                          <Badge size="xs" color="orange" variant="light">
                            unused {days}+ days
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c={isIdle ? 'orange' : undefined}>
                        {ago(d.ok)}
                      </Text>
                    </Table.Td>
                    <Table.Td className="num">{fmtN(d.n)}</Table.Td>
                    <Table.Td>
                      <Text size="xs" c="dimmed" ff="monospace" truncate maw={300} title={d.file}>
                        {d.file}
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
          {(routesView ? !routeRows.length : !domainRows.length) && (
            <Table.Tr>
              <Table.Td colSpan={5}>
                <Text size="sm" c="dimmed" ta="center" py="sm">
                  {needle ? 'Nothing matches.' : routesView ? `Every route counted was called in the last ${days} days.` : 'No domains in the nginx config.'}
                </Text>
              </Table.Td>
            </Table.Tr>
          )}
        </Table.Tbody>
      </Table>
      <TableFooter paged={paged} noun={routesView ? 'routes' : 'domains'} of={routesView ? data.routes.length : domains.length}>
        {!routesView && knownDomains && <Total label={`unused ${days}+ days`} value={idle} color={idle ? 'orange' : undefined} />}
      </TableFooter>
    </Paper>
  );
}

export function RequestsPage({ agent }: { agent: Agent }) {
  useAgent(agent);
  const [tab] = useParam('rtab', 'traffic');
  const unused = tab === 'unused';
  const [view, setView] = useParam('rview', unused ? 'domains' : 'routes');
  const [range, setRange] = useParam('rrange', '24h');
  const [host, setHost] = useParam('rhost');
  const [daysParam, setDays] = useParam('rdays', '30');
  const [q, setQ] = useState('');
  const days = Number(daysParam) || 30;
  const span = RANGES[range] ?? DAY;
  const traffic = useTraffic(agent, span, unused ? '' : host);
  const idle = useUnused(agent, days, unused);
  const needle = q.trim().toLowerCase();

  if (agent.hello && !agent.hello.requests)
    return (
      <Text c="dimmed" mt="md">
        This agent does not count requests (no nginx found, or requests = off).
      </Text>
    );
  const watchedLong = !!idle.data?.since && idle.data.since <= Date.now() - days * DAY;
  const note =
    unused && idle.data && !watchedLong
      ? `Counting began ${idle.data.since ? ago(idle.data.since) : 'just now'}: “not called for ${days} days” is certain only once Hostlens has counted that long (or after importing the old log files).`
      : undefined;
  const error = unused ? idle.error : traffic.error;

  return (
    <div className="page-fill">
      <Group gap="xs" wrap="nowrap" className="toolbar">
        <SegmentedControl
          size="xs"
          value={tab}
          // each tab starts from its own default view
          onChange={(v) => setParams({ rtab: v === 'traffic' ? null : v, rview: null }, true)}
          data={[
            { value: 'traffic', label: 'Traffic' },
            { value: 'unused', label: 'Unused' },
          ]}
        />
        <SegmentedControl
          size="xs"
          value={view}
          onChange={(v) => setView(v, true)}
          data={
            unused
              ? [
                  { value: 'domains', label: 'Domains' },
                  { value: 'routes', label: 'Routes' },
                ]
              : [
                  { value: 'routes', label: 'Routes' },
                  { value: 'domains', label: 'Domains', disabled: !!host },
                  { value: 'chart', label: 'Chart' },
                ]
          }
        />
        {unused ? (
          <Select
            size="xs"
            w={150}
            value={String(days)}
            onChange={(v) => v && setDays(v)}
            allowDeselect={false}
            data={['7', '30', '60', '90'].map((d) => ({ value: d, label: `Not called ${d} days` }))}
          />
        ) : (
          <Select size="xs" w={130} value={range} onChange={(v) => v && setRange(v)} allowDeselect={false} data={Object.keys(RANGES).map((k) => ({ value: k, label: RANGE_LABEL[k] }))} />
        )}
        {!unused && (
          <Select
            size="xs"
            style={{ flex: '0 1 220px', minWidth: 130 }}
            searchable
            clearable
            placeholder="All domains"
            value={host || null}
            onChange={(v) => setHost(v)}
            data={(traffic.data?.hosts ?? []).map((h) => ({ value: h.host || '-', label: `${hostLabel(h.host)} · ${fmtN(h.n)}` }))}
          />
        )}
        <div style={{ flex: 1 }} />
        {view !== 'chart' && <Filter q={q} setQ={setQ} />}
        <SetupInfo agent={agent} info={unused ? idle.data : traffic.data} note={note} reload={unused ? idle.reload : traffic.reload} />
        <GuideLink sec="requests" />
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {unused
        ? idle.data && <UnusedTable data={idle.data} view={view} days={days} needle={needle} />
        : traffic.data &&
          (view === 'chart' ? <TrafficCharts data={traffic.data} span={span} /> : <TrafficTable data={traffic.data} view={view} host={host} setHost={setHost} needle={needle} />)}
    </div>
  );
}
