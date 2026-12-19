import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParam } from './url';
import { ActionIcon, Alert, Anchor, Badge, Code, Group, Modal, Paper, ScrollArea, SegmentedControl, Stack, Tabs, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconChartLine, IconFileText, IconX, IconTrendingUp } from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import type { Agent, AgentEvent, HistPoint } from './agent';
import { fmtCpu, fmtMem, fmtTime, fmtRate } from './format';
import { TimeChart, type Pt } from './TimeChart';
import { ServiceActions } from './Actions';
import { AppSettingsButton } from './AppSettings';
import { LogView } from './LogView';
import { useAgent, StatusBadge, SourceIcon, svcName } from './ServerView';

const fmtBucket = (ms: number) => (ms >= 86400e3 ? `${ms / 86400e3} d` : ms >= 3600e3 ? `${ms / 3600e3} h` : ms >= 60e3 ? `${ms / 60e3} min` : `${Math.round(ms / 1000)} s`);
const RANGES: Record<string, number> = { '15m': 15 * 60e3, '1h': 3600e3, '6h': 6 * 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3, '90d': 90 * 86400e3, '1y': 365 * 86400e3 };
const CRASHY = new Set(['exit', 'restart', 'restart overlimit', 'error', 'out of memory', 'unhealthy']);

export function ServiceDetail({ agent, svcKey, onClose }: { agent: Agent; svcKey: string; onClose: () => void }) {
  useAgent(agent);
  const small = useMediaQuery('(max-width: 48em)');
  const isHost = svcKey === '@host';
  const svc = agent.services[svcKey];
  const [rangeParam, setRangeParam] = useParam('range', '15m');
  const range = rangeParam in RANGES ? rangeParam : '15m';
  const setRange = (v: string) => setRangeParam(v);
  const [tabParam, setTabParam] = useParam('tab', 'metrics');
  const tab = ['metrics', 'events', 'logs'].includes(tabParam) ? tabParam : 'metrics';
  const setTab = (v: string | null) => setTabParam(v);
  const [hist, setHist] = useState<{ from: number; to: number; bucket: number; points: HistPoint[] } | null>(null);
  const [past, setPast] = useState<AgentEvent[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (agent.state !== 'open') return;
    const to = Date.now();
    const from = to - RANGES[range];
    try {
      const [h, ev] = await Promise.all([agent.history(from, to, svcKey, 600), isHost ? Promise.resolve([]) : agent.pastEvents(from, to, svcKey, 200)]);
      setHist({ from, to, bucket: h.bucket, points: h.series[svcKey] ?? [] });
      setPast(ev);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [agent, svcKey, range, isHost, agent.state]);

  useEffect(() => {
    void load();
    const every = RANGES[range] <= 6 * 3600e3 ? 10_000 : 60_000;
    const t = setInterval(load, every);
    return () => clearInterval(t);
  }, [load, range]);

  const events = useMemo(() => {
    const seen = new Set<string>();
    return [...agent.events.filter((e) => e.svc === svcKey), ...past]
      .filter((e) => {
        const k = `${e.ts}|${e.event}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => b.ts - a.ts);
  }, [agent.events, past, svcKey]);

  const ram: Pt[] = (hist?.points ?? []).map(([t, v, peak]) => ({ t, v, peak }));
  const cpu: Pt[] = (hist?.points ?? []).map(([t, , , c, , peak]) => ({ t, v: c, peak: peak ?? undefined }));
  const per = fmtBucket(hist?.bucket ?? 0);
  const markers = events.filter((e) => CRASHY.has(e.event)).map((e) => ({ t: e.ts, label: e.event }));
  const gap = (hist?.bucket ?? 10_000) * 3;
  const growth = ram.length > 1 ? ram[ram.length - 1].v - ram[0].v : 0;

  const inner = small ? 'calc(100vh - 250px)' : 'calc(92vh - 250px)'; // height left for a tab's scrolling box

  const charts = (
    <Stack gap="xs">
      {!isHost && svc?.growKbH ? (
        <Alert color="orange" py={6} icon={<IconTrendingUp size={16} />}>
          RAM has climbed steadily for the last {svc.growH} h of this run, about {fmtRate(svc.growKbH)}. If it keeps going, it may be a memory leak.
          Pick 6h or 24h to see the whole climb.
        </Alert>
      ) : null}
      <Group justify="space-between" wrap="nowrap">
        <Text fw={600} size="sm">
          {isHost ? 'Memory used' : 'Real RAM (whole process tree)'}
        </Text>
        {ram.length > 1 && (
          <Text size="xs" c="dimmed" truncate="end">
            {growth >= 0 ? '+' : '-'}
            {fmtMem(Math.abs(growth))} over this range · line = average per {per}, band = peak
            {markers.length ? ' · dashed = restart/crash' : ''}
          </Text>
        )}
      </Group>
      {hist && <TimeChart ariaLabel={`${svcKey} memory over time`} points={ram} from={hist.from} to={hist.to} format={fmtMem} gapMs={gap} markers={markers} height={isHost ? 240 : 220} />}
      <Text fw={600} size="sm" mt="xs">
        {isHost ? 'CPU (% of all CPUs; recorded from agent 0.5.2)' : 'CPU (% of one core)'}
        {cpu.some((p) => p.peak !== undefined) && (
          <Text span size="xs" c="dimmed" fw={400}>
            {' '}
            · line = average per {per}, band = peak
          </Text>
        )}
      </Text>
      {hist && <TimeChart ariaLabel={`${svcKey} CPU over time`} points={cpu} from={hist.from} to={hist.to} format={fmtCpu} gapMs={gap} markers={markers} height={150} minMax={5} />}
    </Stack>
  );

  const eventList = (
    <ScrollArea h={inner} type="auto">
      <Stack gap={6} pr="sm">
        {!events.length && (
          <Text size="sm" c="dimmed">
            No restarts, exits or actions in the last {range}.{' '}
            {['24h', '7d', '30d'].filter((r) => r in RANGES && RANGES[r] > RANGES[range]).map((r, i) => (
              <span key={r}>
                {i > 0 && ' · '}
                <Anchor component="button" size="sm" onClick={() => setRange(r)}>
                  last {r}
                </Anchor>
              </span>
            ))}
          </Text>
        )}
        {events.map((e, i) => (
          <Paper key={`${e.ts}-${e.event}-${i}`} p={8} withBorder>
            <Group justify="space-between" gap="xs">
              <Group gap={6} wrap="nowrap">
                <Badge size="sm" variant="light" color={e.event === 'action' ? (e.detail?.error ? 'red' : 'blue') : CRASHY.has(e.event) ? 'red' : e.event === 'online' || e.event === 'healthy' ? 'green' : 'gray'}>
                  {e.event === 'action' ? e.detail?.do ?? 'action' : e.event}
                </Badge>
                {e.event === 'action' && (
                  <Text size="xs" c={e.detail?.error ? 'red' : 'dimmed'}>
                    by {e.detail?.by}
                    {e.detail?.error ? `: failed, ${e.detail.error}` : ' from Hostlens'}
                  </Text>
                )}
              </Group>
              <Text size="xs" c="dimmed">
                {fmtTime(e.ts, true)}
                {e.detail?.exitCode !== undefined && ` · exit code ${e.detail.exitCode}`}
              </Text>
            </Group>
            {e.detail?.lastErr && (
              <Text component="pre" size="xs" c="red" mt={6} style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                {e.detail.lastErr.join('\n')}
              </Text>
            )}
          </Paper>
        ))}
      </Stack>
    </ScrollArea>
  );

  return (
    <Modal
      opened
      onClose={onClose}
      withCloseButton={false}
      size="min(1200px, 96vw)"
      fullScreen={small}
      padding="md"
      radius="md"
      yOffset="4vh"
      // the dialog never scrolls: everything is sized to the window, only the event list and the logs scroll inside
      styles={{ content: { overflow: 'hidden', height: small ? '100vh' : '92vh', maxHeight: small ? '100vh' : '92vh' }, body: { overflow: 'hidden' } }} // same height on every tab: no jumping
    >
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
            {svc && <SourceIcon source={svc.source} />}
            <Title order={4}>{isHost ? 'Server RAM and CPU' : svc ? svcName(svc) : svcKey}</Title>
            {svc && <StatusBadge status={svc.status} />}
            {svc && (
              <Text size="sm" c="dimmed" truncate="end">
                {fmtMem(svc.ramKb)} · {fmtCpu(svc.cpu)} CPU · {svc.restarts} restarts
              </Text>
            )}
          </Group>
          <Group gap="sm" wrap="nowrap">
            {svc && <ServiceActions agent={agent} svc={svc} label={svcName(svc)} onRemoved={onClose} />}
            {svc && <AppSettingsButton agent={agent} svc={svc} />}
            {(isHost || tab !== 'logs') && <SegmentedControl size="xs" value={range} onChange={setRange} data={Object.keys(RANGES)} />}
            <ActionIcon variant="subtle" color="gray" onClick={onClose} aria-label="Close">
              <IconX size={16} />
            </ActionIcon>
          </Group>
        </Group>
        {svc && (
          <Text size="xs" c="dimmed" truncate="end" title={svc.cwd ? `${svc.script} in ${svc.cwd}` : svc.script}>
            {svc.source === 'docker' && 'image '}
            <Code>{svc.script}</Code>
            {svc.cwd && (
              <>
                {' '}
                in <Code>{svc.cwd}</Code>
              </>
            )}
          </Text>
        )}
        {error && (
          <Alert color="orange" py={6}>
            {error}
          </Alert>
        )}

        {isHost ? (
          charts
        ) : (
          <Tabs value={tab} onChange={setTab} keepMounted={false}>
            <Tabs.List mb="sm">
              <Tabs.Tab value="metrics" leftSection={<IconChartLine size={14} />}>
                CPU &amp; RAM
              </Tabs.Tab>
              <Tabs.Tab
                value="events"
                leftSection={<IconAlertTriangle size={14} />}
                rightSection={markers.length ? <Badge size="xs" color="red" variant="light">{markers.length}</Badge> : undefined}
              >
                Events
              </Tabs.Tab>
              <Tabs.Tab value="logs" leftSection={<IconFileText size={14} />}>
                Logs
              </Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="metrics">{charts}</Tabs.Panel>
            <Tabs.Panel value="events">{eventList}</Tabs.Panel>
            <Tabs.Panel value="logs">
              <LogView agent={agent} svcKey={svcKey} height={inner} />
            </Tabs.Panel>
          </Tabs>
        )}
      </Stack>
    </Modal>
  );
}
