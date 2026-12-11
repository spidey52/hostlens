// The bell in the app bar (what needs a look, with a count) and the pop-ups when something new comes up. Optionally
// a desktop notification too, when this tab is in the background (asked once, kept in this browser).
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActionIcon, Anchor, Badge, Box, Divider, Group, Indicator, Notification as Toast, Popover, ScrollArea, Stack, Switch, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconBell, IconCircleCheck, IconEye, IconInfoCircle, IconUrgent, IconX } from '@tabler/icons-react';
import type { Agent } from './agent';
import { insightsOf, type Alert, type Level } from './insights';
import { setParams } from './url';

export const LEVEL_COLOR: Record<Level, string> = { critical: 'red', warning: 'orange', info: 'blue' };
export const LevelIcon = ({ level, size = 16 }: { level: Level; size?: number }) =>
  level === 'critical' ? <IconUrgent size={size} /> : level === 'warning' ? <IconAlertTriangle size={size} /> : <IconInfoCircle size={size} />;

const NOTIFY_KEY = 'hostlens.desktopNotify';

export function useAlerts(agent: Agent | null): Alert[] {
  const ins = agent ? insightsOf(agent) : null;
  useSyncExternalStore(ins?.subscribe ?? noop, () => ins?.version ?? 0);
  return ins?.alerts ?? [];
}
export function useDismissed(agent: Agent | null): Alert[] {
  const ins = agent ? insightsOf(agent) : null;
  useSyncExternalStore(ins?.subscribe ?? noop, () => ins?.version ?? 0);
  return ins?.hidden ?? [];
}
const noop = () => () => {};

/** Go to where an alert points (and, on a hub, open that server). */
export function openAlert(a: Alert, onServer?: (id: string) => void) {
  if (a.server && onServer) onServer(a.server);
  setParams({ svc: null, tab: null, ...a.go }, true);
}

export function AlertRow({ a, onClick, compact, onDismiss, dismissed }: { a: Alert; onClick: () => void; compact?: boolean; onDismiss?: () => void; dismissed?: boolean }) {
  return (
    <UnstyledButton onClick={onClick} className="alert-row" w="100%" py={compact ? 4 : undefined} opacity={dismissed ? 0.6 : 1}>
      <Group gap="sm" wrap="nowrap" align="flex-start">
        <Box c={LEVEL_COLOR[a.level]} mt={2}>
          <LevelIcon level={a.level} />
        </Box>
        <div style={{ minWidth: 0 }}>
          <Text size="sm" fw={600} lineClamp={1}>
            {a.title}
          </Text>
          {a.detail && (
            <Text size="xs" c="dimmed" lineClamp={compact ? 1 : 2}>
              {a.detail}
            </Text>
          )}
        </div>
        {onDismiss && (
          <Tooltip label={dismissed ? 'Show it again' : 'Dismiss until this clears'} openDelay={300}>
            <ActionIcon
              component="span"
              variant="subtle"
              color="gray"
              size="sm"
              ml="auto"
              className="alert-x"
              aria-label={dismissed ? 'Show again' : 'Dismiss'}
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                onDismiss();
              }}
            >
              {dismissed ? <IconEye size={14} /> : <IconX size={14} />}
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
    </UnstyledButton>
  );
}

export function AlertBell({ agent, onServer }: { agent: Agent; onServer: (id: string) => void }) {
  const alerts = useAlerts(agent);
  const hidden = useDismissed(agent);
  const [showHidden, setShowHidden] = useState(false);
  const ins = insightsOf(agent);
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState(() => localStorage.getItem(NOTIFY_KEY) === 'on' && typeof Notification !== 'undefined' && Notification.permission === 'granted');
  const loud = alerts.filter((a) => a.level !== 'info');
  const critical = alerts.some((a) => a.level === 'critical');
  const toggleDesktop = async (on: boolean) => {
    if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      if ((await Notification.requestPermission()) !== 'granted') return;
    }
    localStorage.setItem(NOTIFY_KEY, on ? 'on' : 'off');
    setDesktop(on);
  };
  return (
    <Popover opened={open} onChange={setOpen} position="bottom-end" width={380} shadow="md">
      <Popover.Target>
        <Tooltip label={loud.length ? `${loud.length} need${loud.length === 1 ? 's' : ''} a look` : 'Nothing needs a look'} disabled={open}>
          <Indicator label={loud.length} size={16} color={critical ? 'red' : 'orange'} disabled={!loud.length} offset={4}>
            <ActionIcon variant="default" onClick={() => setOpen((o) => !o)} aria-label="Alerts">
              <IconBell size={16} />
            </ActionIcon>
          </Indicator>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <Group justify="space-between" px="sm" py={8}>
          <Text fw={600} size="sm">
            Needs a look
          </Text>
          <Group gap={4}>
            {(['critical', 'warning', 'info'] as Level[]).map((l) => {
              const n = alerts.filter((a) => a.level === l).length;
              return n ? (
                <Badge key={l} size="sm" color={LEVEL_COLOR[l]} variant="light">
                  {n} {l}
                </Badge>
              ) : null;
            })}
          </Group>
        </Group>
        <Divider />
        <ScrollArea.Autosize mah={420} type="auto">
          <Stack gap={0} p={4}>
            {alerts.map((a) => (
              <AlertRow
                key={a.id}
                a={a}
                onDismiss={() => ins.dismiss(a.id)}
                onClick={() => {
                  setOpen(false);
                  openAlert(a, onServer);
                }}
              />
            ))}
            {showHidden &&
              hidden.map((a) => (
                <AlertRow
                  key={a.id}
                  a={a}
                  dismissed
                  onDismiss={() => ins.restore(a.id)}
                  onClick={() => {
                    setOpen(false);
                    openAlert(a, onServer);
                  }}
                />
              ))}
            {!alerts.length && (
              <Group gap="xs" p="md" c="teal">
                <IconCircleCheck size={18} />
                <Text size="sm">All fine here.</Text>
              </Group>
            )}
          </Stack>
        </ScrollArea.Autosize>
        {hidden.length > 0 && (
          <>
            <Divider />
            <Group justify="space-between" px="sm" py={6}>
              <Anchor size="xs" component="button" onClick={() => setShowHidden((v) => !v)}>
                {showHidden ? 'Hide dismissed' : `Show dismissed (${hidden.length})`}
              </Anchor>
              {showHidden && (
                <Anchor size="xs" component="button" onClick={() => ins.restore()}>
                  Show all again
                </Anchor>
              )}
            </Group>
          </>
        )}
        <Divider />
        <Group justify="space-between" px="sm" py={8}>
          <Text size="xs" c="dimmed">
            Desktop notifications (this browser)
          </Text>
          <Switch size="xs" checked={desktop} onChange={(e) => void toggleDesktop(e.currentTarget.checked)} disabled={typeof Notification === 'undefined'} />
        </Group>
      </Popover.Dropdown>
    </Popover>
  );
}

/** Pop-ups for alerts that come up while the page is open (not for the ones already there when it opened). */
export function AlertToasts({ agent, onServer }: { agent: Agent; onServer: (id: string) => void }) {
  const alerts = useAlerts(agent);
  const seen = useRef<Set<string> | null>(null);
  const quietUntil = useRef(0); // the slow data (disks, requests, nginx) arrives over the first minute: no pop-ups for it
  const [toasts, setToasts] = useState<Alert[]>([]);
  useEffect(() => {
    if (agent.state !== 'open') return;
    if (!seen.current) {
      // the first list after connecting: what was already wrong is in the bell, not popped up
      if (!agent.hello && !agent.hub) return;
      seen.current = new Set(alerts.map((a) => a.id));
      quietUntil.current = Date.now() + 60_000;
      return;
    }
    if (Date.now() < quietUntil.current) {
      for (const a of alerts) seen.current.add(a.id);
      return;
    }
    const fresh = alerts.filter((a) => !seen.current!.has(a.id) && a.level !== 'info');
    for (const a of alerts) seen.current.add(a.id);
    if (!fresh.length) return;
    setToasts((t) => [...fresh, ...t].slice(0, 4));
    for (const a of fresh) {
      window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== a.id)), a.level === 'critical' ? 20_000 : 10_000);
      if (document.hidden && localStorage.getItem(NOTIFY_KEY) === 'on' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const n = new Notification(`Hostlens: ${a.title}`, { body: a.detail, tag: a.id });
        n.onclick = () => {
          window.focus();
          openAlert(a, onServer);
        };
      }
    }
  }, [alerts, agent.state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    seen.current = null; // another server: start again
  }, [agent]);
  if (!toasts.length) return null;
  return (
    <Stack gap="xs" className="toasts">
      {toasts.map((a) => (
        <Toast
          key={a.id}
          color={LEVEL_COLOR[a.level]}
          icon={<LevelIcon level={a.level} size={18} />}
          title={a.title}
          onClose={() => setToasts((t) => t.filter((x) => x.id !== a.id))}
          withBorder
          style={{ cursor: 'pointer' }}
          onClick={() => {
            setToasts((t) => t.filter((x) => x.id !== a.id));
            openAlert(a, onServer);
          }}
        >
          {a.detail}
        </Toast>
      ))}
    </Stack>
  );
}
