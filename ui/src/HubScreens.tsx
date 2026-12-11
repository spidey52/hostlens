// Hub admin screens. Servers add themselves: on a new server the agent runs the hub's join command (with the hub's
// join token) and shows up under its hostname. Here: that command, a new token, renaming and removing servers, alerts.
import { useEffect, useState } from 'react';
import { ActionIcon, Button, Code, CopyButton, Group, Menu, Modal, Paper, Stack, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconCheck, IconCopy, IconDots, IconEye, IconEyeOff, IconPencil, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react';
import { type Agent, type JoinToken } from './agent';

/** The join command for a new server (hub admins): the token hidden until "show", a copy button, a new token. */
export function JoinCommand({ agent }: { agent: Agent }) {
  const [j, setJ] = useState<JoinToken | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    agent.joinToken().then(setJ, (e: Error) => setError(e.message));
  }, [agent]);
  const renew = () => {
    if (!confirm('Make a new join token? The old one stops working for new servers; servers already joined keep working.')) return;
    setBusy(true);
    setError('');
    agent
      .joinTokenNew()
      .then(setJ, (e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const shown = j ? (show ? j.command : j.command.split(j.token).join('•'.repeat(12))) : 'loading…';
  return (
    <Stack gap="sm">
      <Text size="sm">
        On a new server, start the agent (<Code>npm install -g hostlens && pm2 start hostlens --name hostlens</Code>), then run:
      </Text>
      <Group gap={6} wrap="nowrap" align="flex-start">
        <Code block style={{ flex: 1, wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>
          {shown}
        </Code>
        <Tooltip label={show ? 'Hide the token' : 'Show the token'}>
          <ActionIcon variant="light" color="gray" disabled={!j} onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide the token' : 'Show the token'}>
            {show ? <IconEyeOff size={16} /> : <IconEye size={16} />}
          </ActionIcon>
        </Tooltip>
        <CopyButton value={j?.command ?? ''}>
          {({ copied, copy }) => (
            <Tooltip label={copied ? 'Copied' : 'Copy'}>
              <ActionIcon variant="light" disabled={!j} onClick={copy} aria-label="Copy the command">
                {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
              </ActionIcon>
            </Tooltip>
          )}
        </CopyButton>
      </Group>
      {error && (
        <Text size="sm" c="red">
          {error}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        The server shows up here by itself within 30 seconds, under its hostname (add <Code>--name &lt;name&gt;</Code> to the join to choose another). It
        needs no open port. Anyone with this token can add a server to this hub.
      </Text>
      <Group>
        <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} loading={busy} disabled={!j} onClick={renew}>
          New token
        </Button>
      </Group>
    </Stack>
  );
}

/** On the hub's page (hub admins): the join command, in a dialog. */
export function AddServerButton({ agent }: { agent: Agent }) {
  const [open, setOpen] = useState(false);
  if (agent.hub?.role !== 'admin') return null;
  return (
    <>
      <Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => setOpen(true)}>
        Add a server
      </Button>
      <Modal opened={open} onClose={() => setOpen(false)} title="Add a server" size="lg">
        {open && (
          <Stack>
            <JoinCommand agent={agent} />
            <Group justify="flex-end">
              <Button onClick={() => setOpen(false)}>Done</Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}

/** A server's menu on the hub's page (hub admins): rename, remove. */
export function HubServerMenu({ agent, name }: { agent: Agent; name: string }) {
  if (agent.hub?.role !== 'admin') return null;
  const fail = (e: Error) => alert(e.message);
  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label={`${name}: more`} onClick={(e) => e.stopPropagation()}>
            <IconDots size={16} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown onClick={(e) => e.stopPropagation()}>
          <Menu.Item
            leftSection={<IconPencil size={14} />}
            onClick={() => {
              const to = prompt(`New name for ${name}`, name)?.trim();
              if (to && to !== name) agent.hubServerRename(name, to).catch(fail);
            }}
          >
            Rename
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item
            color="red"
            leftSection={<IconTrash size={14} />}
            onClick={() => {
              if (!confirm(`Remove "${name}" from this hub? Its agent is disconnected and its history on the hub is deleted. To add it again, run the join command there.`)) return;
              agent.hubServerRemove(name).catch(fail);
            }}
          >
            Remove from the hub
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </>
  );
}

/** The hub's settings (hub admins): the join command for new servers, where new alerts are sent. */
export function HubSettings({ agent }: { agent: Agent }) {
  const [url, setUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    agent.webhook().then((r) => setUrl(r.url ?? ''), (e: Error) => setMsg({ ok: false, text: e.message }));
  }, [agent]);
  const run = (job: Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    job.then(() => setMsg({ ok: true, text: ok }), (e: Error) => setMsg({ ok: false, text: e.message })).finally(() => setBusy(false));
  };
  return (
    <Stack maw={720}>
      <Paper withBorder p="md">
        <Stack gap="sm">
          <Title order={5}>Add a server</Title>
          <JoinCommand agent={agent} />
        </Stack>
      </Paper>
      <Paper withBorder p="md">
        <Stack gap="sm">
          <Title order={5}>Alerts</Title>
          <Text size="sm" c="dimmed">
            The hub works out alerts all the time, also when no page is open: a server offline, a service down or restarting, RAM growing, a disk
            filling up, server errors on a domain. Each new alert (and when it clears) can be sent as JSON to a webhook.
          </Text>
          <TextInput
            label="Webhook"
            placeholder="https://example.com/hooks/hostlens"
            value={url ?? ''}
            disabled={url === null}
            onChange={(e) => setUrl(e.currentTarget.value)}
            description={'POST {"source":"hostlens","server","state":"open"|"closed","level","title","detail","at"}'}
          />
          <Group gap="xs">
            <Button size="xs" loading={busy} onClick={() => run(agent.webhookSet(url?.trim() || null), url?.trim() ? 'Saved.' : 'Webhook removed.')}>
              Save
            </Button>
            <Button size="xs" variant="default" disabled={busy || !url?.trim()} onClick={() => run(agent.webhookTest(), 'Sent a test alert.')}>
              Send a test
            </Button>
            {msg && (
              <Text size="sm" c={msg.ok ? 'green' : 'red'}>
                {msg.text}
              </Text>
            )}
          </Group>
        </Stack>
      </Paper>
    </Stack>
  );
}
