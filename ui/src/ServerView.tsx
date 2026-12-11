import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Badge, Box, Button, CloseButton, Group, Kbd, Paper, Progress, SegmentedControl, Table, Text, TextInput, Tooltip, UnstyledButton, ActionIcon } from '@mantine/core';
import { IconAlertTriangle, IconArrowDown, IconArrowUp, IconSearch, IconTrendingUp, IconBrandDocker, IconCircleCheck, IconCircleX, IconPlayerPause, IconTerminal2, IconServerCog, IconCpu, IconAdjustments } from '@tabler/icons-react';
import { Agent, can, type Svc } from './agent';
import { WatchDialog } from './WatchDialog';
import { NewServiceButton } from './AppSettings';
import { fmtCpu, fmtDur, fmtMem, fmtRate, fmtTime } from './format';
import { Sparkline } from './TimeChart';
import { ServiceDetail } from './ServiceDetail';
import { setParams, useParam } from './url';
import { TableFooter, Total, usePaged } from './TableFooter';

export const useAgent = (agent: Agent) => {
  useSyncExternalStore(agent.subscribe, () => agent.version);
  return agent;
};

const useNow = (ms = 1000) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
};

/** A container's name without the "docker/" its key carries; a pm2 app's key (with [id] when names repeat). */
export const svcName = (s: Svc) => (s.source === 'docker' || s.source === 'systemd' || s.source === 'proc' ? s.name : s.key);
export const isPm2 = (s: Svc) => !s.source || s.source === 'pm2';

export function SourceIcon({ source }: { source?: string }) {
  return (
    <Tooltip label={source === 'docker' ? 'Docker container' : source === 'systemd' ? 'systemd service' : source === 'proc' ? 'process, found by a rule' : 'pm2 app'}>
      {source === 'docker' ? (
        <IconBrandDocker size={15} color="var(--mantine-color-blue-5)" />
      ) : source === 'systemd' ? (
        <IconServerCog size={15} color="var(--mantine-color-grape-5)" />
      ) : source === 'proc' ? (
        <IconCpu size={15} color="var(--mantine-color-orange-5)" />
      ) : (
        <IconTerminal2 size={15} color="var(--mantine-color-dimmed)" />
      )}
    </Tooltip>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { color: string; icon: React.ReactNode }> = {
    online: { color: 'green', icon: <IconCircleCheck size={12} /> },
    stopped: { color: 'gray', icon: <IconPlayerPause size={12} /> },
    paused: { color: 'gray', icon: <IconPlayerPause size={12} /> },
    errored: { color: 'red', icon: <IconCircleX size={12} /> },
  };
  const s = map[status] ?? { color: 'yellow', icon: <IconAlertTriangle size={12} /> };
  return (
    <Badge color={s.color} variant="light" leftSection={s.icon} miw="max-content">
      {status}
    </Badge>
  );
}

type SortKey = 'name' | 'ramKb' | 'cpu' | 'restarts' | 'startedAt';
const SORT_KEYS: SortKey[] = ['name', 'ramKb', 'cpu', 'restarts', 'startedAt'];

/** A password typed on the sign-in screen: `n` changes with each try. In memory only, never saved. */
export interface Login {
  user: string;
  password: string;
  n: number;
}

/**
 * The connection to the hub, or to one of its servers through it (null: none). Opened in an effect (React dev mode
 * mounts twice: never reuse a closed one). With a session it signs in with it; without, with the typed password.
 */
export function useConnection(url: string | null, session: string | null, login: Login | null, onSession: (session: string | undefined, user?: string) => void) {
  const [agent, setAgent] = useState<Agent | null>(null);
  const live = useRef<Agent | null>(null);
  const sessionRef = useRef(onSession);
  sessionRef.current = onSession;
  useEffect(() => () => live.current?.close(), []);
  useEffect(() => {
    const cur = live.current;
    if (!url) {
      cur?.close();
      live.current = null;
      setAgent(null);
      return;
    }
    // the session this connection just got (after a password): keep the connection
    if (cur && !cur.isClosed && cur.url === url && session && cur.session === session) return;
    cur?.close();
    const a = new Agent(url, session ? { session } : login ? { user: login.user, password: login.password } : {}, {
      session: (s: string | undefined, user?: string) => sessionRef.current(s, user),
    });
    live.current = a;
    setAgent(a);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, session, login?.n]);
  return agent && agent.url === url ? agent : null;
}

const offline = (agent: Agent) => agent.state === 'open' && agent.hello?.link?.up === false;
export const stateLabel = (agent: Agent) =>
  offline(agent) ? 'offline' : agent.state === 'open' ? 'live' : agent.state === 'signed-out' ? 'signed out' : agent.state;
export const stateColor = (agent: Agent) => (offline(agent) ? 'orange' : agent.state === 'open' ? 'green' : agent.state === 'connecting' ? 'yellow' : 'red');

/** Every page of a server: its title, the connection state, and what to do when it is not connected. */
export function ServerFrame({ agent, name, onSignIn, children }: { agent: Agent; name: string; onSignIn: () => void; children: React.ReactNode }) {
  useAgent(agent);
  return (
    <div className="page-fill">
      {agent.state === 'open' && agent.hello?.link?.up === false && (
        <Alert color="orange" py={6} icon={<IconAlertTriangle size={16} />}>
          <b>{name} is offline</b> since {fmtTime(agent.hello.link.since, true)}
          {agent.hello.link.error ? ` (${agent.hello.link.error})` : ''}. Showing its last known state
          {agent.hello.link.stateTs ? ` from ${fmtTime(agent.hello.link.stateTs, true)}` : ''} and the history the hub kept; live data and changes come back when its agent reconnects.
        </Alert>
      )}
      {agent.state === 'open' && agent.hello?.link?.up !== false && agent.sources.pm2 === 'down' && (
        <Alert color="red" py={6} icon={<IconAlertTriangle size={16} />}>
          pm2 is not running on this server.
        </Alert>
      )}
      {agent.state === 'open' && agent.hello?.link?.up !== false && agent.sources.docker === 'down' && (
        <Alert color="red" py={6} icon={<IconAlertTriangle size={16} />}>
          Docker is not reachable on this server.
        </Alert>
      )}
      {agent.state === 'signed-out' && (
        <Alert color="orange" title="Not signed in">
          <Group justify="space-between">
            <span>{agent.error}</span>
            <Button size="xs" onClick={onSignIn}>
              Sign in
            </Button>
          </Group>
        </Alert>
      )}
      {agent.state === 'closed' && (
        <Alert color="orange" title="Not connected" icon={<IconAlertTriangle />}>
          {agent.error} Retrying…
        </Alert>
      )}
      {agent.state !== 'signed-out' && children}
    </div>
  );
}

/** A service whose RAM keeps climbing since it started (the agent decides; see agent/src/growth.ts). */
export function GrowthTag({ s, size = 'xs' }: { s: Svc; size?: 'xs' | 'sm' }) {
  if (!s.growKbH) return null;
  return (
    <Tooltip
      multiline
      w={260}
      label={`RAM has climbed steadily for the last ${s.growH} h of this run, about ${fmtRate(s.growKbH)}. If it keeps going, it may be a memory leak.`}
    >
      <Text span size={size} c="orange" fw={600} className="grow-tag">
        <IconTrendingUp size={size === 'xs' ? 12 : 14} /> {fmtRate(s.growKbH)}
      </Text>
    </Tooltip>
  );
}

/** Overall use with the services' share inside it: blue = our services, grey = everything else on the server. */
function ShareBar({ part, whole, max, warn }: { part: number; whole: number; max: number; warn: boolean }) {
  const p = max > 0 ? Math.min(100, (part / max) * 100) : 0;
  const w = max > 0 ? Math.min(100, (whole / max) * 100) : 0;
  return (
    <Progress.Root size={4} mt={3} w={120} className="share-bar">
      <Progress.Section value={p} color="blue" />
      <Progress.Section value={Math.max(0, w - p)} color={warn ? 'orange' : 'gray.6'} />
    </Progress.Root>
  );
}

/** The server's own numbers, small enough for the app bar: RAM and CPU overall and for our services. */
export function HostSummary({ agent, onHost }: { agent: Agent; onHost: () => void }) {
  useAgent(agent);
  const host = agent.host;
  if (!host || agent.state !== 'open') return null;
  const svcs = Object.values(agent.services);
  const svcRam = svcs.reduce((n, r) => n + r.ramKb, 0);
  const svcCpu = svcs.reduce((n, r) => n + r.cpu, 0) / Math.max(1, host.cpus); // per-core % summed -> % of the whole server
  const online = svcs.filter((r) => r.status === 'online').length;
  const used = host.memUsedKb / host.memTotalKb;
  const pct = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}%`;

  const item = (label: React.ReactNode, value: React.ReactNode, extra?: React.ReactNode, title?: string) => (
    <div className="sum-item" title={title}>
      <Text component="div" size="10px" c="dimmed" tt="uppercase" fw={600} lh={1.2}>
        {label}
      </Text>
      <Text component="div" size="sm" fw={600} lh={1.3} className="num" ta="left">
        {value}
      </Text>
      {extra}
    </div>
  );
  const ours = (label: string) => (
    <>
      <span className="key-dot" /> {label}
    </>
  );
  const dim = (t: React.ReactNode) => (
    <Text span size="xs" c="dimmed" fw={500}>
      {t}
    </Text>
  );

  return (
    <Group gap="lg" wrap="nowrap" className="summary">
      <UnstyledButton onClick={onHost} title="Server RAM and CPU over time">
        {item('RAM', <>{fmtMem(host.memUsedKb)} {dim(`/ ${fmtMem(host.memTotalKb)}`)}</>, <ShareBar part={svcRam} whole={host.memUsedKb} max={host.memTotalKb} warn={used > 0.9} />)}
      </UnstyledButton>
      {item(ours('Services RAM'), <>{fmtMem(svcRam)} {dim(pct((svcRam / host.memTotalKb) * 100))}</>, undefined, 'All pm2 apps and containers together (whole process trees), and their share of the server\'s RAM')}
      <div className="sum-sep" />
      {host.cpu !== undefined && (
        <UnstyledButton onClick={onHost} title="Server RAM and CPU over time">
          {item('CPU', <>{pct(host.cpu)} {dim(`of ${host.cpus} CPUs`)}</>, <ShareBar part={svcCpu} whole={host.cpu} max={100} warn={host.cpu > 90} />)}
        </UnstyledButton>
      )}
      {item(ours('Services CPU'), pct(svcCpu), undefined, 'All pm2 apps and containers together, as a share of all the server\'s CPUs')}
      {host.diskPct !== undefined && (
        <>
          <div className="sum-sep" />
          <UnstyledButton onClick={() => setParams({ page: 'storage', svc: null, tab: null, range: null, logq: null, stream: null }, true)} title={`The fullest disk, ${host.diskMount}: open Storage`}>
            {item('Disk', <Text span inherit c={host.diskPct >= 95 ? 'red' : host.diskPct >= 85 ? 'orange' : undefined}>{pct(host.diskPct)} {dim(host.diskMount)}</Text>, <ShareBar part={0} whole={host.diskPct} max={100} warn={host.diskPct >= 90} />)}
          </UnstyledButton>
        </>
      )}
      <Box visibleFrom="lg" className="sum-sep" />
      <Box visibleFrom="lg">{item('Online', <Text span inherit c={online < svcs.length ? 'orange' : undefined}>{online}/{svcs.length}</Text>)}</Box>
      <Box visibleFrom="xl">{item('Load', host.load1.toFixed(2))}</Box>
      <Box visibleFrom="xl">{item('Up', fmtDur(host.uptime * 1000))}</Box>
    </Group>
  );
}

type Show = 'all' | 'pm2' | 'docker' | 'systemd' | 'proc' | 'down' | 'growing';

export function ServicesPage({ agent, detail, setDetail }: { agent: Agent; detail: string | null; setDetail: (k: string | null) => void }) {
  useAgent(agent);
  const now = useNow();
  // ?q= search, ?show= filter, ?sort= column (a leading - means largest first)
  const [q, setQParam] = useParam('q');
  const setQ = (v: string) => setQParam(v);
  const [showParam, setShowParam] = useParam('show', 'all');
  const show = (['all', 'pm2', 'docker', 'systemd', 'proc', 'down', 'growing'].includes(showParam) ? showParam : 'all') as Show;
  const setShow = (v: Show) => setShowParam(v);
  const [sortParam, setSortParam] = useParam('sort', '-ramKb');
  const sortKey = sortParam.replace(/^-/, '') as SortKey;
  const sort = { key: SORT_KEYS.includes(sortKey) ? sortKey : ('ramKb' as SortKey), desc: SORT_KEYS.includes(sortKey) ? sortParam.startsWith('-') : true };
  const setSort = (v: { key: SortKey; desc: boolean }) => setSortParam(`${v.desc ? '-' : ''}${v.key}`);
  const search = useRef<HTMLInputElement>(null);

  // "/" jumps to the search box, like most dashboards
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, [contenteditable], .logs')) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const [watchOpen, setWatchOpen] = useState(false);
  const all = Object.values(agent.services);
  const hasPm2 = all.some(isPm2) || agent.sources.pm2 !== 'off';
  const hasDocker = all.some((r) => r.source === 'docker');
  const count = { pm2: all.filter(isPm2).length, docker: all.filter((s) => s.source === 'docker').length, systemd: all.filter((s) => s.source === 'systemd').length, proc: all.filter((s) => s.source === 'proc').length };
  const kinds = Object.values(count).filter(Boolean).length;
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((s) => {
      if (show === 'pm2' && !isPm2(s)) return false;
      if ((show === 'docker' || show === 'systemd' || show === 'proc') && s.source !== show) return false;
      if (show === 'down' && s.status === 'online') return false;
      if (show === 'growing' && !s.growKbH) return false;
      return !needle || [s.name, s.script, s.cwd, s.mode, s.status].some((v) => v?.toLowerCase().includes(needle));
    })
    .sort((a, b) => {
      const d = sort.key === 'name' ? a.name.localeCompare(b.name) : (a[sort.key] as number) - (b[sort.key] as number);
      return sort.desc ? -d : d;
    });
  const down = all.filter((s) => s.status !== 'online').length;
  const growing = all.filter((s) => s.growKbH).length;
  const paged = usePaged(rows, `${show}|${needle}`);
  const shownRam = rows.reduce((a, s) => a + s.ramKb, 0);
  const shownCpu = rows.reduce((a, s) => a + s.cpu, 0);
  const shownDown = rows.filter((s) => s.status !== 'online').length;

  const head = (key: SortKey, label: string, num = true) => (
    <Table.Th className={num ? 'num' : undefined}>
      <UnstyledButton onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== 'name' })} fw={700} fz="inherit" tt="inherit" c="inherit">
        <Group gap={2} wrap="nowrap" justify={num ? 'flex-end' : 'flex-start'}>
          {label}
          {sort.key === key && (sort.desc ? <IconArrowDown size={12} /> : <IconArrowUp size={12} />)}
        </Group>
      </UnstyledButton>
    </Table.Th>
  );

  const flash = (s: Svc, f: string) => ((agent.changedAt[s.key]?.[f] ?? 0) > now - 1200 ? 'num flash' : 'num');

  const filters = [
    { value: 'all', label: `All ${all.length}` },
    // one per kind, once there is more than one kind
    ...(kinds > 1
      ? [
          ...(count.pm2 ? [{ value: 'pm2', label: `pm2 ${count.pm2}` }] : []),
          ...(count.docker ? [{ value: 'docker', label: `Docker ${count.docker}` }] : []),
          ...(count.systemd ? [{ value: 'systemd', label: `systemd ${count.systemd}` }] : []),
          ...(count.proc ? [{ value: 'proc', label: `Processes ${count.proc}` }] : []),
        ]
      : []),
    { value: 'down', label: `Not online ${down}` },
    // only while something grows (or the link asks for it), so the bar stays short
    ...(growing || show === 'growing' ? [{ value: 'growing', label: `RAM growing ${growing}` }] : []),
  ];

  return (
    <div className="page-fill">
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <SegmentedControl size="xs" value={show} onChange={(v) => setShow(v as Show)} data={filters} />
        <Group gap="sm" wrap="nowrap">
          {needle && (
            <Text size="xs" c="dimmed">
              {rows.length} found
            </Text>
          )}
          <TextInput
            ref={search}
            size="xs"
            w={240}
            placeholder="Search"
            leftSection={<IconSearch size={14} />}
            rightSection={q ? <CloseButton size="xs" onClick={() => setQ('')} aria-label="Clear search" /> : <Kbd size="xs">/</Kbd>}
            value={q}
            onChange={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQ('');
                e.currentTarget.blur();
              }
            }}
            title="Name, image, folder or status"
          />
          <NewServiceButton agent={agent} />
          {agent.sources.systemd !== undefined && can(agent, 'operator') && (
            <Tooltip label="systemd services and processes this server shows">
              <ActionIcon variant="default" size={30} onClick={() => setWatchOpen(true)} aria-label="What this server shows">
                <IconAdjustments size={16} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Group>
      <WatchDialog agent={agent} opened={watchOpen} onClose={() => setWatchOpen(false)} />

      <Paper withBorder className="table-fill">
        <Table highlightOnHover stickyHeader verticalSpacing={6} miw={820}>
          <Table.Thead>
            <Table.Tr>
              {head('name', 'Service', false)}
              <Table.Th>Status</Table.Th>
              {head('startedAt', 'Uptime')}
              {head('restarts', 'Restarts')}
              {head('cpu', 'CPU')}
              {head('ramKb', 'Real RAM')}
              {hasPm2 && (
                <Table.Th className="num">
                  <Tooltip label="What pm2 itself shows: only the first process, not its children" multiline w={240}>
                    <Text span fz="inherit" fw="inherit">
                      pm2 shows
                    </Text>
                  </Tooltip>
                </Table.Th>
              )}
              <Table.Th>RAM, last 3 min</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {paged.rows.map((s) => (
              <Table.Tr key={s.key} onClick={() => setDetail(s.key)} className="row-click" bg={detail === s.key ? 'var(--mantine-color-default-hover)' : undefined}>
                <Table.Td>
                  <Group gap={6} wrap="nowrap">
                    {kinds > 1 && <SourceIcon source={s.source} />}
                    <Text fw={600} size="sm">
                      {svcName(s)}
                    </Text>
                  </Group>
                  <Text size="xs" c="dimmed" truncate="end" maw={340} title={s.source === 'docker' ? s.script : s.cwd}>
                    {s.source === 'docker' ? `${s.mode} · ${s.script}` : `${s.mode} · pid ${s.pid || '-'}`} · {s.procs} {s.procs === 1 ? 'process' : 'processes'}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={s.status} />
                </Table.Td>
                <Table.Td className="num">{s.status === 'online' ? fmtDur(now - s.startedAt) : '-'}</Table.Td>
                <Table.Td className={flash(s, 'restarts')}>{s.restarts}</Table.Td>
                <Table.Td className={flash(s, 'cpu')}>{fmtCpu(s.cpu)}</Table.Td>
                <Table.Td className={flash(s, 'ramKb')}>
                  <Text fw={700} size="sm" span>
                    {fmtMem(s.ramKb)}
                  </Text>
                  {!!s.growKbH && (
                    <div>
                      <GrowthTag s={s} />
                    </div>
                  )}
                </Table.Td>
                {hasPm2 && (
                  <Table.Td className="num">
                    {isPm2(s) && (
                      <Text size="sm" c={s.ramKb > s.pm2RamKb * 1.2 + 10240 ? 'orange' : 'dimmed'} span>
                        {fmtMem(s.pm2RamKb)}
                      </Text>
                    )}
                  </Table.Td>
                )}
                <Table.Td>
                  <Sparkline values={agent.spark[s.key] ?? []} />
                </Table.Td>
              </Table.Tr>
            ))}
            {!rows.length && agent.state === 'open' && (
              <Table.Tr>
                <Table.Td colSpan={8}>
                  <Text c="dimmed" ta="center" py="md">
                    {all.length ? 'Nothing matches.' : 'No pm2 apps, containers or services on this server.'}
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
        <TableFooter paged={paged} noun="services" of={all.length}>
          <Total label="RAM" value={fmtMem(shownRam)} />
          <Total label="CPU of all cores" value={fmtCpu(shownCpu / Math.max(1, agent.host?.cpus ?? 1))} />
          {shownDown > 0 && <Total label="not running" value={shownDown} color="red" />}
        </TableFooter>
      </Paper>

      {detail && (agent.services[detail] || detail === '@host') && <ServiceDetail key={detail} agent={agent} svcKey={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
