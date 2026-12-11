// Restart / reload / stop / start a service, when its agent was started with --actions. Every choice is confirmed
// first; the agent records who did it in the service's events.
import { GuideLink } from './GuidePage';
import { useState } from 'react';
import { Button, Group, Menu, Modal, Text, Tooltip } from '@mantine/core';
import { IconChevronDown, IconPlayerPlay, IconPlayerStop, IconRefresh, IconRotateClockwise } from '@tabler/icons-react';
import { can, type Agent, type Svc } from './agent';

type Kind = 'restart' | 'reload' | 'stop' | 'start';
const STOPPED = new Set(['stopped', 'errored', 'exited', 'created', 'dead', 'stopping']);
const VERB: Record<Kind, string> = { restart: 'Restart', reload: 'Reload', stop: 'Stop', start: 'Start' };

export function ServiceActions({ agent, svc, label }: { agent: Agent; svc: Svc; label: string }) {
  const [ask, setAsk] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!agent.hello?.actions || !can(agent, 'operator')) return null;
  const stopped = STOPPED.has(svc.status);
  if (svc.source === 'proc') return null; // found by a rule: Hostlens cannot start those
  const docker = svc.source === 'docker';
  const unit = svc.source === 'systemd';
  const cluster = (!docker && svc.mode === 'cluster') || unit;
  const self = !docker && !unit && svc.name === 'hostlens';
  const allowed = agent.hello?.root?.units ?? [];
  const unitOff = unit && !allowed.includes(svc.name) && !allowed.includes(`${svc.name}.service`);

  const run = (kind: Kind) => {
    setBusy(true);
    setError('');
    agent
      .act(svc.key, kind)
      .then(() => setAsk(null)) // done: it shows in the events (and the status) by itself
      .catch((e: Error) => setError(e.message)) // stays in the dialog
      .finally(() => setBusy(false));
  };

  const what: Record<Kind, string> = unit
    ? {
        restart: `systemctl restart ${svc.name}: stopped and started again.`,
        reload: `systemctl reload ${svc.name}: reads its settings again without stopping (if the service supports it).`,
        stop: `systemctl stop ${svc.name}: it stays stopped until someone starts it (it still starts at boot if enabled).`,
        start: `systemctl start ${svc.name}.`,
      }
    : {
    restart: docker ? 'Docker stops the container (10 s to finish) and starts it again.' : 'pm2 stops the app and starts it again; requests in flight may fail.',
    reload: 'pm2 starts new processes before stopping the old ones, so the app stays up.',
    stop: docker ? 'The container stays stopped until someone starts it.' : 'The app stays stopped until someone starts it. pm2 keeps it in its list.',
    start: docker ? 'Docker starts the container again.' : 'pm2 starts the app again.',
  };
  if (unitOff)
    return (
      <Group gap={2} wrap="nowrap">
        <Tooltip label={`Not on this server's units list. To restart it from here, on the server: hostlens root setup --units ${[...allowed, svc.name].join(',')}`} multiline w={300}>
          <Button size="compact-sm" variant="default" disabled>
            Actions
          </Button>
        </Tooltip>
        <GuideLink sec="root" />
      </Group>
    );

  return (
    <>
      <Group gap={6} wrap="nowrap">
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <Button size="compact-sm" variant="default" loading={busy} rightSection={<IconChevronDown size={14} />}>
              Actions
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            {!stopped && (
              <Menu.Item leftSection={<IconRotateClockwise size={14} />} onClick={() => (setError(''), setAsk('restart'))}>
                Restart
              </Menu.Item>
            )}
            {!stopped && cluster && (
              <Menu.Item leftSection={<IconRefresh size={14} />} onClick={() => (setError(''), setAsk('reload'))}>
                {unit ? 'Reload settings' : 'Reload (no downtime)'}
              </Menu.Item>
            )}
            {stopped ? (
              <Menu.Item leftSection={<IconPlayerPlay size={14} />} onClick={() => (setError(''), setAsk('start'))}>
                Start
              </Menu.Item>
            ) : (
              <Menu.Item leftSection={<IconPlayerStop size={14} />} color="red" disabled={self} onClick={() => (setError(''), setAsk('stop'))}>
                Stop{self ? ' (not the agent itself)' : ''}
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      </Group>
      <Modal opened={!!ask} onClose={() => !busy && setAsk(null)} title={ask ? `${VERB[ask]} ${label}?` : ''} size="sm" centered>
        {ask && (
          <>
            <Text size="sm">{what[ask]}</Text>
            {self && ask === 'restart' && (
              <Text size="sm" mt="xs" c="dimmed">
                This is the Hostlens agent: the page reconnects by itself in a few seconds.
              </Text>
            )}
            <Text size="xs" c="dimmed" mt="xs">
              Recorded in its events with your name.
            </Text>
            {error && (
              <Text size="sm" c="red" mt="xs">
                {error}
              </Text>
            )}
            <Group justify="flex-end" mt="md">
              <Button variant="default" onClick={() => setAsk(null)} disabled={busy}>
                Cancel
              </Button>
              <Button color={ask === 'stop' ? 'red' : 'blue'} loading={busy} onClick={() => run(ask)} data-autofocus>
                {VERB[ask]}
              </Button>
            </Group>
          </>
        )}
      </Modal>
    </>
  );
}
