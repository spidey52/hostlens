// What this server shows besides pm2 apps and containers: systemd units (automatic, or chosen) and processes mapped
// to a name by a rule on their command line. Operators see it; admins change it.
import { GuideLink } from './GuidePage';
import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Modal, ScrollArea, SegmentedControl, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { can, type Agent, type WatchConfig, type WatchReply } from './agent';
import { fmtKb } from './format';

const strip = (u: string) => u.replace(/\.service$/, '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A rule from a command line: its program and first argument, e.g. "^bun run src/api\.ts". */
function ruleFrom(cmd: string) {
  const parts = cmd.split(/\s+/).filter(Boolean);
  const prog = (parts[0] ?? '').split('/').pop() ?? '';
  const arg = parts.slice(1).find((p) => !p.startsWith('-')) ?? '';
  const name = (arg ? `${prog}-${arg.split('/').pop()}` : prog).replace(/\.[a-z]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40);
  const match = parts.slice(0, Math.min(parts.length, 3)).map(esc).join('\\s+');
  return { name, match };
}

export function WatchDialog({ agent, opened, onClose }: { agent: Agent; opened: boolean; onClose: () => void }) {
  const [data, setData] = useState<WatchReply | null>(null);
  const [cfg, setCfg] = useState<WatchConfig | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ name: '', match: '' });
  const admin = can(agent, 'admin');

  useEffect(() => {
    if (!opened) return;
    setError('');
    agent
      .watch()
      .then((d) => {
        setData(d);
        setCfg(d.config);
      })
      .catch((e: Error) => setError(e.message));
  }, [agent, opened]);

  // the units shown with this (unsaved) choice
  const shown = useMemo(() => {
    if (!data || !cfg) return new Set<string>();
    if (cfg.units) return new Set(cfg.units.map((u) => (u.includes('.') ? u : `${u}.service`)));
    return new Set(data.candidates.filter((c) => !c.plumbing && !cfg.hide.includes(c.unit) && !cfg.hide.includes(strip(c.unit))).map((c) => c.unit));
  }, [data, cfg]);

  const toggle = (unit: string, on: boolean) => {
    if (!cfg || !data) return;
    const plumbing = data.candidates.find((c) => c.unit === unit)?.plumbing;
    if (!cfg.units && !plumbing) {
      const hide = on ? cfg.hide.filter((h) => h !== unit && h !== strip(unit)) : [...cfg.hide, strip(unit)];
      return setCfg({ ...cfg, hide });
    }
    // OS units, or a chosen list: name them
    const now = new Set([...shown].map(strip));
    if (on) now.add(strip(unit));
    else now.delete(strip(unit));
    setCfg({ ...cfg, units: [...now].sort() });
  };

  const addRule = (r = draft) => {
    if (!cfg) return;
    setCfg({ ...cfg, rules: [...cfg.rules.filter((x) => x.name !== r.name.trim()), { name: r.name.trim(), match: r.match.trim() }] });
    setDraft({ name: '', match: '' });
  };

  const save = () => {
    if (!cfg) return;
    setBusy(true);
    agent
      .setWatch(cfg)
      .then(onClose)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const dirty = !!data && JSON.stringify(cfg) !== JSON.stringify(data.config);
  const ruleErr = draft.match && (() => {
    try {
      new RegExp(draft.match);
      return '';
    } catch {
      return 'Not a regular expression';
    }
  })();

  return (
    <Modal opened={opened} onClose={onClose} title={<Group gap={4}>What this server shows<GuideLink sec="services" /></Group>} size="xl">
      {error && (
        <Alert color="red" mb="sm" withCloseButton onClose={() => setError('')}>
          {error}
        </Alert>
      )}
      {!data || !cfg ? (
        !error && <Text c="dimmed">Loading…</Text>
      ) : (
        <Stack gap="lg">
          {data.systemd && (
            <div>
              <Group justify="space-between" mb={4}>
                <Title order={6}>systemd services</Title>
                <SegmentedControl
                  size="xs"
                  disabled={!admin}
                  value={cfg.units ? 'chosen' : 'auto'}
                  onChange={(v) => setCfg({ ...cfg, units: v === 'auto' ? null : [...shown].map(strip).sort() })}
                  data={[
                    { value: 'auto', label: 'Automatic' },
                    { value: 'chosen', label: 'Only these' },
                  ]}
                />
              </Group>
              <Text size="xs" c="dimmed" mb="xs">
                {cfg.units
                  ? 'Only the ticked units show, also when new ones start later.'
                  : 'Every running service that is not part of the OS shows, also new ones; untick to hide one.'}{' '}
                Restarting them from here needs the root helper{data.controllable ? `: allowed for ${data.controllable.join(', ') || 'none yet'}` : ' (hostlens root setup --units …)'}.
              </Text>
              <Group gap={6}>
                {data.candidates
                  .slice()
                  .sort((a, b) => Number(a.plumbing) - Number(b.plumbing) || a.unit.localeCompare(b.unit))
                  .map((c) => (
                    <Checkbox
                      key={c.unit}
                      size="xs"
                      w={190}
                      disabled={!admin}
                      label={
                        <Text size="xs" c={c.plumbing ? 'dimmed' : undefined} truncate>
                          {strip(c.unit)}
                        </Text>
                      }
                      checked={shown.has(c.unit)}
                      onChange={(e) => toggle(c.unit, e.currentTarget.checked)}
                    />
                  ))}
              </Group>
            </div>
          )}

          <div>
            <Title order={6} mb={4}>
              Processes by rule
            </Title>
            <Text size="xs" c="dimmed" mb="xs">
              A name for the processes whose command line matches a regular expression (with their children). They show and are kept in the history; Hostlens does not restart them.
            </Text>
            {cfg.rules.map((r) => (
              <Group key={r.name} gap="xs" mb={4} wrap="nowrap">
                <Badge variant="light" color="orange" w={160}>
                  {r.name}
                </Badge>
                <Text size="xs" ff="monospace" style={{ flex: 1 }} truncate>
                  /{r.match}/
                </Text>
                {admin && (
                  <ActionIcon size="sm" variant="subtle" color="red" onClick={() => setCfg({ ...cfg, rules: cfg.rules.filter((x) => x.name !== r.name) })} aria-label={`Remove rule ${r.name}`}>
                    <IconTrash size={14} />
                  </ActionIcon>
                )}
              </Group>
            ))}
            {admin && (
              <Group gap="xs" align="flex-start" wrap="nowrap">
                <TextInput size="xs" w={160} placeholder="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} />
                <TextInput size="xs" style={{ flex: 1 }} classNames={{ input: 'mono' }} placeholder="Command line matches, e.g. ^java .*kafka" value={draft.match} error={ruleErr || undefined} onChange={(e) => setDraft({ ...draft, match: e.currentTarget.value })} />
                <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} disabled={!draft.name.trim() || !draft.match.trim() || !!ruleErr} onClick={() => addRule()}>
                  Add rule
                </Button>
              </Group>
            )}
          </div>

          <div>
            <Title order={6} mb={4}>
              Not counted by any service
            </Title>
            <Text size="xs" c="dimmed" mb="xs">
              The biggest processes no pm2 app, container or shown unit covers (5 MB and up).
            </Text>
            <ScrollArea.Autosize mah={260}>
              <Table verticalSpacing={4} fz="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th className="num">RAM</Table.Th>
                    <Table.Th className="num">CPU</Table.Th>
                    <Table.Th>Unit</Table.Th>
                    <Table.Th>Command</Table.Th>
                    {admin && <Table.Th />}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.unmapped.map((p) => (
                    <Table.Tr key={p.pid}>
                      <Table.Td className="num">{fmtKb(p.ramKb)}</Table.Td>
                      <Table.Td className="num">{p.cpu}%</Table.Td>
                      <Table.Td>{p.unit ? strip(p.unit) : <Text span c="dimmed" size="xs">-</Text>}</Table.Td>
                      <Table.Td>
                        <Text size="xs" ff="monospace" truncate maw={420} title={p.cmd}>
                          {p.cmd}
                        </Text>
                      </Table.Td>
                      {admin && (
                        <Table.Td>
                          <Tooltip label={p.unit && data.systemd ? `Show the unit ${strip(p.unit)}` : 'Add a rule for this command'}>
                            <Button size="compact-xs" variant="subtle" onClick={() => (p.unit && data.systemd ? toggle(p.unit, true) : setDraft(ruleFrom(p.cmd)))}>
                              Track
                            </Button>
                          </Tooltip>
                        </Table.Td>
                      )}
                    </Table.Tr>
                  ))}
                  {!data.unmapped.length && (
                    <Table.Tr>
                      <Table.Td colSpan={5}>
                        <Text size="xs" c="dimmed" ta="center">
                          Nothing big left over.
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  )}
                </Table.Tbody>
              </Table>
            </ScrollArea.Autosize>
          </div>

          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {admin ? 'Cancel' : 'Close'}
            </Button>
            {admin && (
              <Button onClick={save} disabled={!dirty} loading={busy}>
                Save
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
