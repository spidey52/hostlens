// Storage: a tile per disk (used, free, when it fills up at the current rate) and for what Docker keeps on disk; the
// chosen disk's used space over time beside the nightly folder sizes (how much each grew in a day and a week).
// State in the URL: disk (mount), drange (chart range), fsort (folder sort), fq (folder search).
import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Group, Loader, Paper, Progress, SegmentedControl, Select, Table, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconBrandDocker, IconRefresh, IconSearch } from '@tabler/icons-react';
import { can, type Agent, type Disk, type DisksReply, type DockerDf, type FolderScan } from './agent';
import { useAgent } from './ServerView';
import { Fill } from './DashboardPage';
import { TimeChart, type Pt } from './TimeChart';
import { go, useParam } from './url';
import { TableFooter, Total, usePaged } from './TableFooter';
import { fmtDur, fmtKb } from './format';

const RANGES: Record<string, number> = { '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, '90d': 90 * 86400e3, '1y': 365 * 86400e3 };
const WARN = 85;
const FULL = 95;

export const diskColor = (pct: number) => (pct >= FULL ? 'red' : pct >= WARN ? 'orange' : 'blue');

const fmtDays = (d: number) => (d < 1 ? `${Math.max(1, Math.round(d * 24))} h` : d < 60 ? `${Math.round(d)} days` : d < 730 ? `${Math.round(d / 30)} months` : `${Math.round(d / 365)} years`);
const fmtChange = (kb: number | null) => (kb == null ? '' : `${kb >= 0 ? '+' : '−'}${fmtKb(Math.abs(kb))}`);

export function StoragePage({ agent }: { agent: Agent }) {
  useAgent(agent);
  const open = agent.state === 'open';
  const [data, setData] = useState<DisksReply | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [diskParam, setDisk] = useParam('disk');

  const load = () => {
    setLoading(true);
    agent
      .disks()
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    if (!open) return;
    load();
    const t = window.setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [agent, open]);

  if (agent.hello && !agent.hello.storage) return <Text c="dimmed">This server has not sent its disks yet: its agent has not connected to the hub.</Text>;

  const disks = data?.disks ?? [];
  const biggest = [...disks].sort((a, b) => b.totalKb - a.totalKb)[0];
  const disk = disks.find((d) => d.mount === diskParam) ?? biggest;

  // One row of tiles (the disks, then what Docker keeps), then the chosen disk's chart beside the folder sizes.
  // The page never scrolls: the chart takes the height it gets and the folder table scrolls inside its box.
  return (
    <div className="storage">
      {error && (
        <Alert color="red" py={6} icon={<IconAlertTriangle size={16} />}>
          {error}
        </Alert>
      )}
      <div className="storage-tiles">
        {disks.map((d) => (
          <DiskTile key={d.mount} d={d} active={d.mount === disk?.mount} onClick={() => setDisk(d.mount === biggest?.mount ? null : d.mount)} />
        ))}
        {!data && !error && (
          <Group gap="xs" p="xs">
            <Loader size="xs" />
            <Text size="sm" c="dimmed">
              Reading the disks…
            </Text>
          </Group>
        )}
        {agent.hello?.docker && <DockerTiles agent={agent} />}
        <Tooltip label="Read the disks again">
          <ActionIcon variant="subtle" color="gray" size="sm" onClick={load} aria-label="Read the disks again" className="storage-refresh">
            {loading ? <Loader size={12} /> : <IconRefresh size={14} />}
          </ActionIcon>
        </Tooltip>
      </div>
      <div className="storage-grid">
        {disk ? (
          <DiskChart agent={agent} disk={disk} />
        ) : (
          <Paper withBorder p="sm" className="storage-card">
            <Text size="sm" c="dimmed">
              {error ? 'No disks read.' : 'Reading the disks…'}
            </Text>
          </Paper>
        )}
        <Folders agent={agent} />
      </div>
    </div>
  );
}

function DiskTile({ d, active, onClick }: { d: Disk; active: boolean; onClick: () => void }) {
  const f = d.forecast;
  const inodePct = d.inodes ? (d.inodesUsed / d.inodes) * 100 : 0;
  const note =
    f?.daysLeft != null ? `full in about ${fmtDays(f.daysLeft)}` : f ? (f.kbPerDay < -1024 ? `${fmtChange(f.kbPerDay)} a day` : 'not growing') : 'trend after 6 hours';
  return (
    <Tooltip
      label={`${d.device} · ${d.fs} · ${fmtKb(d.usedKb)} of ${fmtKb(d.totalKb)}${f ? ` · ${fmtChange(f.kbPerDay)} a day over the last ${f.days} days` : ''}${d.inodes ? ` · inodes ${Math.round(inodePct)}%` : ''}`}
      multiline
      w={280}
      openDelay={400}
    >
      <UnstyledButton onClick={onClick} className={`dash-tile storage-tile${active ? ' active' : ''}`}>
        <Group justify="space-between" wrap="nowrap" gap={6}>
          <Text size="xs" c="dimmed" truncate>
            {d.mount}
          </Text>
          <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
            {fmtKb(d.availKb)} free
          </Text>
        </Group>
        <Group gap={6} align="baseline" wrap="nowrap">
          <Text fw={700} size="xl" lh={1.15} c={d.pct >= WARN ? diskColor(d.pct) : undefined}>
            {d.pct}%
          </Text>
          {inodePct >= WARN && (
            <Badge size="xs" variant="light" color={inodePct >= FULL ? 'red' : 'orange'}>
              inodes {Math.round(inodePct)}%
            </Badge>
          )}
        </Group>
        <Progress value={d.pct} color={diskColor(d.pct)} size={4} mt={4} aria-label={`${d.mount} ${d.pct}% used`} />
        <Text size="xs" c={f?.daysLeft != null && f.daysLeft < 60 ? (f.daysLeft < 14 ? 'red' : 'orange') : 'dimmed'} mt={4} truncate>
          {note}
        </Text>
      </UnstyledButton>
    </Tooltip>
  );
}

function DiskChart({ agent, disk }: { agent: Agent; disk: Disk }) {
  const [rangeParam, setRange] = useParam('drange', '7d');
  const range = rangeParam in RANGES ? rangeParam : '7d';
  const [hist, setHist] = useState<{ from: number; to: number; bucket: number; points: Pt[] } | null>(null);
  const [error, setError] = useState('');
  const open = agent.state === 'open';

  useEffect(() => {
    if (!open || !agent.hello?.history) return;
    const run = () => {
      const to = Date.now();
      agent
        .diskHistory(disk.mount, to - RANGES[range], to)
        .then((h) => {
          setHist({ from: h.from, to: h.to, bucket: h.bucket, points: h.points.map(([t, used]) => ({ t, v: used })) });
          setError('');
        })
        .catch((e: Error) => setError(e.message));
    };
    run();
    const t = window.setInterval(run, 60_000);
    return () => clearInterval(t);
  }, [agent, open, disk.mount, range]);

  const change = hist && hist.points.length > 1 ? hist.points[hist.points.length - 1].v - hist.points[0].v : null;
  const keep = `One reading a minute, kept ${agent.hello?.storage?.keepRawDays ?? 7} days; 5-minute averages ${agent.hello?.storage?.keepDays ?? 90} days; hourly ${agent.hello?.history?.keepHourlyDays ?? 365} days; daily ${Math.round((agent.hello?.history?.keepDailyDays ?? 1825) / 365)} years.`;

  return (
    <Paper withBorder p="sm" className="storage-card">
      <Group justify="space-between" mb={4} wrap="nowrap" gap="xs">
        <Tooltip label={keep} multiline w={300} openDelay={300}>
          <Text size="sm" fw={600} truncate>
            Used space on {disk.mount}
            {change != null && (
              <Text span size="xs" c="dimmed" fw={400}>
                {' '}
                · {fmtChange(change)} over {range}
              </Text>
            )}
          </Text>
        </Tooltip>
        <Select size="xs" w={78} value={range} onChange={(v) => v && setRange(v)} allowDeselect={false} data={Object.keys(RANGES)} aria-label="Time range" />
      </Group>
      {!agent.hello?.history ? (
        <Text size="sm" c="dimmed">
          History is off on this agent (--no-history).
        </Text>
      ) : error ? (
        <Text size="sm" c="red">
          {error}
        </Text>
      ) : hist && hist.points.length ? (
        <Fill>{(h) => <TimeChart ariaLabel={`${disk.mount} used space over time`} points={hist.points} from={hist.from} to={hist.to} format={fmtKb} gapMs={hist.bucket * 3} valueLabel="used" height={h} />}</Fill>
      ) : (
        <Text size="sm" c="dimmed">
          {hist ? 'No readings in this range yet: one is kept every minute.' : 'Loading…'}
        </Text>
      )}
    </Paper>
  );
}

/** What Docker keeps on disk, as tiles in the top row. */
function DockerTiles({ agent }: { agent: Agent }) {
  const [d, setD] = useState<DockerDf | null>(null);
  const [error, setError] = useState('');
  const open = agent.state === 'open';
  useEffect(() => {
    if (!open) return;
    const run = () =>
      agent
        .dockerDf()
        .then((df) => {
          setD(df);
          setError('');
        })
        .catch((e: Error) => setError(e.message));
    void run();
    const t = window.setInterval(run, 5 * 60_000);
    return () => clearInterval(t);
  }, [agent, open]);
  const tile = (label: string, kb: number | null, note: string, warn = false) => (
    <div className="dash-tile storage-tile" key={label}>
      <Group gap={4} wrap="nowrap">
        <IconBrandDocker size={13} color="var(--mantine-color-dimmed)" />
        <Text size="xs" c="dimmed" truncate>
          {label}
        </Text>
      </Group>
      <Text fw={700} size="xl" lh={1.15}>
        {kb == null ? '…' : fmtKb(kb)}
      </Text>
      <Text size="xs" c={warn ? 'orange' : 'dimmed'} mt={4} truncate title={note}>
        {note}
      </Text>
    </div>
  );
  if (error)
    return (
      <div className="dash-tile storage-tile">
        <Text size="xs" c="dimmed">
          Docker on disk
        </Text>
        <Text size="xs" c="red" lineClamp={2}>
          {error}
        </Text>
      </div>
    );
  if (!d) return tile('Docker on disk', null, 'asking Docker (can take a minute)');
  return (
    <>
      {tile('Images', d.imagesKb, `${d.images} images${d.unusedImages ? ` · ${d.unusedImages} unused, ${fmtKb(d.unusedImagesKb)}` : ''}`, d.unusedImagesKb > 1024 * 1024)}
      {tile('Containers', d.containersKb, `${d.containers} containers' own files`)}
      {tile('Volumes', d.volumesKb, `${d.volumes} volumes${d.unusedVolumes ? ` · ${d.unusedVolumes} unused` : ''}`, d.unusedVolumes > 0)}
      {tile('Build cache', d.buildCacheKb, d.reclaimableCacheKb ? `${fmtKb(d.reclaimableCacheKb)} not in use` : 'all in use', d.reclaimableCacheKb > 1024 * 1024)}
    </>
  );
}

type FolderSort = 'size' | 'day' | 'week';

function Folders({ agent }: { agent: Agent }) {
  const [data, setData] = useState<FolderScan | null>(null);
  const [error, setError] = useState('');
  const [sortParam, setSort] = useParam('fsort', 'size');
  const sort: FolderSort = (['size', 'day', 'week'] as const).includes(sortParam as FolderSort) ? (sortParam as FolderSort) : 'size';
  const [q, setQ] = useParam('fq');
  const open = agent.state === 'open';
  const files = !!agent.hello?.files && can(agent, 'operator'); // the file browser is for operators and admins

  const load = () =>
    agent
      .folders()
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    if (!open) return;
    void load();
    const t = window.setInterval(load, data?.running ? 5_000 : 60_000);
    return () => clearInterval(t);
  }, [agent, open, !!data?.running]);

  const scanNow = () => {
    agent
      .scanFolders()
      .then(() => setTimeout(load, 500))
      .catch((e: Error) => setError(e.message));
  };

  const rows = useMemo(() => {
    const all = data?.scan?.rows ?? [];
    const needle = q.trim().toLowerCase();
    const list = all.filter((r) => !needle || r.path.toLowerCase().includes(needle));
    const grew = (r: (typeof all)[number], k: 'kb1' | 'kb7') => (r[k] == null ? -Infinity : r.kb - (r[k] as number));
    if (sort === 'day') list.sort((a, b) => grew(b, 'kb1') - grew(a, 'kb1'));
    else if (sort === 'week') list.sort((a, b) => grew(b, 'kb7') - grew(a, 'kb7'));
    return list;
  }, [data, q, sort]);
  const total = data?.scan?.rows.length ?? 0;
  const paged = usePaged(rows, `${q}|${sort}`);
  const grows = rows.filter((r) => r.kb1 != null && r.kb - r.kb1 >= 100 * 1024).length;

  const roots = data?.roots ?? agent.hello?.storage?.scan ?? null;
  // a folder under a scan root other than "/" is shown from that root on ("…/nvr/web")
  const short = (p: string) => {
    const root = (roots ?? []).filter((r) => r !== '/' && p.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    return root ? `…/${root.split('/').pop()}${p.slice(root.length)}` : p;
  };
  const scan = data?.scan;

  const scanned = !roots
    ? 'Off on this agent (--no-scan; on macOS give --scan <folders>).'
    : scan
      ? `Scanned ${new Date(scan.ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}, two levels deep under ${roots.join(', ')}; every night after 03:00 server time; ${scan.days} day${scan.days === 1 ? '' : 's'} kept.`
      : 'Not scanned yet: the first scan runs 5 minutes after the agent starts, then every night after 03:00.';

  return (
    <Paper withBorder className="storage-card storage-folders">
      <Group justify="space-between" wrap="nowrap" gap="xs" p="sm" pb="xs">
        <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
          <Tooltip label={scanned} multiline w={300} openDelay={300}>
            <Text size="sm" fw={600} style={{ whiteSpace: 'nowrap' }}>
              Folder sizes
            </Text>
          </Tooltip>
          {data?.running ? (
            <Badge variant="light" leftSection={<Loader size={10} />} style={{ flexShrink: 0 }}>
              scanning · {fmtDur(Date.now() - data.running.since)}
            </Badge>
          ) : (
            roots &&
            can(agent, 'operator') && (
              <Tooltip label="du over every folder, at the lowest priority; a few minutes on a big disk">
                <Anchor component="button" size="xs" onClick={scanNow} style={{ whiteSpace: 'nowrap' }}>
                  Scan now
                </Anchor>
              </Tooltip>
            )
          )}
        </Group>
        {scan && (
          <Group gap="xs" wrap="nowrap">
            <SegmentedControl
              size="xs"
              value={sort}
              onChange={setSort}
              data={[
                { value: 'size', label: 'Largest' },
                { value: 'day', label: '+1 day' },
                { value: 'week', label: '+7 days' },
              ]}
            />
            <TextInput size="xs" placeholder="Filter" leftSection={<IconSearch size={14} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} w={130} />
          </Group>
        )}
      </Group>
      {error && (
        <Text size="sm" c="red" px="sm" pb="xs">
          {error}
        </Text>
      )}
      {!scan ? (
        <Text size="sm" c="dimmed" px="sm" pb="sm">
          {data ? scanned : 'Loading…'}
        </Text>
      ) : (
        <div className="table-fill storage-table">
          <Table stickyHeader highlightOnHover verticalSpacing={4} fz="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Folder</Table.Th>
                <Table.Th className="num">Size</Table.Th>
                <Table.Th className="num">1 day</Table.Th>
                <Table.Th className="num">7 days</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {paged.rows.map((r) => {
                const d1 = r.kb1 == null ? null : r.kb - r.kb1;
                const d7 = r.kb7 == null ? null : r.kb - r.kb7;
                const tone = (d: number | null) => (d == null || Math.abs(d) < 100 * 1024 ? 'dimmed' : d > 0 ? 'orange' : 'teal');
                return (
                  <Table.Tr key={r.path}>
                    <Table.Td className="mono fold-path" title={r.path}>
                      {files ? (
                        <Anchor component="button" size="sm" className="mono" ta="left" maw="100%" truncate="end" onClick={() => go({ page: 'files', fpath: r.path })}>
                          {short(r.path)}
                        </Anchor>
                      ) : (
                        short(r.path)
                      )}
                    </Table.Td>
                    <Table.Td className="num">{fmtKb(r.kb)}</Table.Td>
                    <Table.Td className="num">
                      <Text span size="sm" c={tone(d1)}>
                        {d1 == null ? '–' : fmtChange(d1)}
                      </Text>
                    </Table.Td>
                    <Table.Td className="num">
                      <Text span size="sm" c={tone(d7)}>
                        {d7 == null ? '–' : fmtChange(d7)}
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
              {!rows.length && (
                <Table.Tr>
                  <Table.Td colSpan={4}>
                    <Text size="sm" c="dimmed" ta="center" py="sm">
                      No folder matches.
                    </Text>
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
          {/* no size total: the folders are nested (a folder and its subfolders), a sum would count twice */}
          <TableFooter paged={paged} noun="folders" of={total}>
            <Total label="grew 100 MB+ in a day" value={grows} color={grows ? 'orange' : undefined} />
          </TableFooter>
        </div>
      )}
    </Paper>
  );
}
