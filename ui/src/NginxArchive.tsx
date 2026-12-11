// nginx changes from the page (admins, with the root helper on the server): move a site file to the archive (nginx -t
// first; put back if the rest would not work), restore it, reload nginx. Every change is in the events, with who.
import { GuideLink } from './GuidePage';
import { useEffect, useState } from 'react';
import { ActionIcon, Alert, Anchor, Button, Code, Group, Modal, Paper, Stack, Table, Text, Tooltip } from '@mantine/core';
import { IconArchive, IconRefreshDot } from '@tabler/icons-react';
import { can, type Agent, type Archived } from './agent';
import { fmtBytes, fmtTime } from './format';

export const nginxAdmin = (agent: Agent) => can(agent, 'admin') && !!agent.hello?.root;
export const archivable = (file: string) => /^\/etc\/nginx\/(sites-enabled|sites-available|conf\.d)\/[^/]+$/.test(file);

/** "Archive" under a site: moves its whole file (every site in it). */
export function ArchiveButton({ agent, file, names, onDone }: { agent: Agent; file: string; names: string[]; onDone: () => void }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!nginxAdmin(agent) || !archivable(file)) return null;
  const go = () => {
    setBusy(true);
    setError('');
    agent
      .nginxArchive(file)
      .then(() => (setAsk(false), onDone()))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Anchor
        size="xs"
        c="orange"
        onClick={(e) => {
          e.stopPropagation();
          setError('');
          setAsk(true);
        }}
      >
        Archive…
      </Anchor>
      <Modal opened={ask} onClose={() => !busy && setAsk(false)} title={`Archive ${file.split('/').pop()}?`} centered onClick={(e) => e.stopPropagation()}>
        <Stack gap="sm">
          <Text size="sm">
            The file moves to <Code>/var/backups/hostlens-nginx/</Code>. nginx -t checks the rest of the config without it; only then nginx reloads. If the
            test fails the file is put back and nothing changes. You can restore it from the Archived tab.
          </Text>
          <Text size="sm">
            {names.length > 1 ? `Every site in this file goes: ${names.join(', ')}.` : `The site ${names[0]} stops being served by this nginx.`}
          </Text>
          {error && (
            <Alert color="red">
              <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
                {error}
              </Text>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setAsk(false)} disabled={busy}>
              Cancel
            </Button>
            <Button color="orange" leftSection={<IconArchive size={14} />} onClick={go} loading={busy}>
              Archive and reload
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

export function ReloadButton({ agent }: { agent: Agent }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!nginxAdmin(agent)) return null;
  return (
    <>
      <Tooltip label="nginx -t, then reload (only if the test passes)">
        <ActionIcon
          variant="subtle"
          color="gray"
          loading={busy}
          aria-label="Test and reload nginx"
          onClick={() => {
            setBusy(true);
            agent
              .nginxReload()
              .then(() => setMsg({ ok: true, text: 'nginx -t passed; nginx reloaded.' }))
              .catch((e: Error) => setMsg({ ok: false, text: e.message }))
              .finally(() => setBusy(false));
          }}
        >
          <IconRefreshDot size={16} />
        </ActionIcon>
      </Tooltip>
      <Modal opened={!!msg} onClose={() => setMsg(null)} title={msg?.ok ? 'Reloaded' : 'Not reloaded'} centered>
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }} c={msg?.ok ? undefined : 'red'}>
          {msg?.text}
        </Text>
      </Modal>
    </>
  );
}

export function ArchivedTab({ agent, onChange }: { agent: Agent; onChange: () => void }) {
  const [files, setFiles] = useState<Archived[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = () =>
    agent
      .nginxArchived()
      .then((r) => setFiles(r.files))
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const restore = (a: Archived) => {
    setBusy(`${a.stamp}/${a.dir}/${a.name}`);
    setError('');
    agent
      .nginxRestore(a)
      .then(() => (load(), onChange()))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(''));
  };
  return (
    <Stack gap="sm">
      {!agent.hello?.root && (
        <Alert color="blue">
          Archiving and restoring need the root helper on this server: run <Code>hostlens root setup</Code> there (it asks for sudo once).{' '}
          <GuideLink sec="root" label="How it works" />
        </Alert>
      )}
      {error && (
        <Alert color="red" withCloseButton onClose={() => setError('')}>
          <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
            {error}
          </Text>
        </Alert>
      )}
      <Paper withBorder>
        <Table verticalSpacing={6}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>File</Table.Th>
              <Table.Th>Was in</Table.Th>
              <Table.Th>Archived</Table.Th>
              <Table.Th className="num">Size</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {files?.map((a) => (
              <Table.Tr key={`${a.stamp}/${a.dir}/${a.name}`}>
                <Table.Td>
                  <Text size="sm" ff="monospace">
                    {a.name}
                    {a.link ? ` → ${a.link}` : ''}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c="dimmed">
                    /etc/nginx/{a.dir}
                  </Text>
                </Table.Td>
                <Table.Td>{fmtTime(a.ts, true)}</Table.Td>
                <Table.Td className="num">{a.link ? 'link' : fmtBytes(a.size)}</Table.Td>
                <Table.Td>
                  {nginxAdmin(agent) && (
                    <Button size="compact-xs" variant="default" loading={busy === `${a.stamp}/${a.dir}/${a.name}`} onClick={() => restore(a)}>
                      Restore
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
            {files && !files.length && (
              <Table.Tr>
                <Table.Td colSpan={5}>
                  <Text size="sm" c="dimmed" ta="center" py="sm">
                    Nothing archived.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </Paper>
      <Text size="xs" c="dimmed">
        Restoring moves the file back, runs nginx -t and reloads; if the test fails it goes back to the archive.
      </Text>
    </Stack>
  );
}
