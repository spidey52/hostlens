// Change a service's settings from the page (admins, agents started with --actions): a pm2 app's name, script,
// folder, arguments, instances and env vars (pm2 restarts it with them), or a container's name and, for compose
// containers, env vars (the container is created again). Also a new pm2 app, and starting a compose file.
import { useEffect, useState } from 'react';
import { ActionIcon, Alert, Button, Code, Group, Modal, NumberInput, PasswordInput, SegmentedControl, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { IconPlus, IconSettings, IconTrash } from '@tabler/icons-react';
import { can, type Agent, type AppConfig, type AppInfo, type Svc } from './agent';

const EMPTY: AppConfig = { name: '', script: '', cwd: '', args: '', interpreter: '', instances: 1, execMode: 'fork', maxMemory: '', env: {} };
type Row = { k: string; v: string };
const toRows = (e: Record<string, string>): Row[] => Object.entries(e).map(([k, v]) => ({ k, v }));
const toEnv = (rows: Row[]) => Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]));
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Env vars as name / value rows; values hidden until shown (they are often passwords). */
function EnvEditor({ rows, setRows, readOnly }: { rows: Row[]; setRows?: (r: Row[]) => void; readOnly?: boolean }) {
  const dupes = new Set(rows.map((r) => r.k.trim()).filter((k, i, a) => k && a.indexOf(k) !== i));
  return (
    <Stack gap={4}>
      {rows.map((r, i) => (
        <Group key={i} gap={6} wrap="nowrap" align="flex-start">
          <TextInput
            size="xs"
            w={220}
            classNames={{ input: 'mono' }}
            placeholder="NAME"
            value={r.k}
            readOnly={readOnly}
            error={r.k && !ENV_RE.test(r.k.trim()) ? 'Letters, digits, _' : dupes.has(r.k.trim()) ? 'Twice' : undefined}
            onChange={(e) => setRows?.(rows.map((x, j) => (j === i ? { ...x, k: e.currentTarget.value } : x)))}
          />
          <PasswordInput size="xs" style={{ flex: 1 }} classNames={{ input: 'mono' }} placeholder="value" value={r.v} readOnly={readOnly} onChange={(e) => setRows?.(rows.map((x, j) => (j === i ? { ...x, v: e.currentTarget.value } : x)))} />
          {!readOnly && (
            <ActionIcon size={30} variant="subtle" color="red" onClick={() => setRows?.(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.k || 'this variable'}`}>
              <IconTrash size={14} />
            </ActionIcon>
          )}
        </Group>
      ))}
      {!rows.length && (
        <Text size="xs" c="dimmed">
          None.
        </Text>
      )}
      {!readOnly && (
        <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} w="fit-content" onClick={() => setRows?.([...rows, { k: '', v: '' }])}>
          Add variable
        </Button>
      )}
    </Stack>
  );
}
const envOk = (rows: Row[]) => {
  const keys = rows.map((r) => r.k.trim()).filter(Boolean);
  return keys.every((k) => ENV_RE.test(k)) && new Set(keys).size === keys.length;
};

/** The pm2 app form: a new app (svc null) or the settings of one. */
function Pm2Form({ agent, svc, info, onDone }: { agent: Agent; svc: string | null; info: { config: AppConfig; inherited: string[]; recorded: boolean } | null; onDone: () => void }) {
  const [cfg, setCfg] = useState<AppConfig>(info?.config ?? EMPTY);
  const [rows, setRows] = useState<Row[]>(toRows(info?.config.env ?? {}));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof AppConfig>(k: K, v: AppConfig[K]) => setCfg({ ...cfg, [k]: v });
  const next = { ...cfg, env: toEnv(rows) };
  const dirty = !info || JSON.stringify(next) !== JSON.stringify(info.config);
  const ok = !!cfg.name.trim() && !!cfg.script.trim() && cfg.cwd.startsWith('/') && envOk(rows) && dirty;

  const save = () => {
    setBusy(true);
    setError('');
    agent
      .appSave(svc, next)
      .then(onDone)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const remove = () => {
    if (!svc) return;
    setBusy(true);
    agent
      .appDelete(svc)
      .then(onDone)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <Stack gap="sm">
      {error && <Alert color="red">{error}</Alert>}
      <Group grow align="flex-start">
        <TextInput label="Name" value={cfg.name} onChange={(e) => set('name', e.currentTarget.value)} data-autofocus />
        <TextInput label="Folder" description="Where it runs, on the server" classNames={{ input: 'mono' }} value={cfg.cwd} onChange={(e) => set('cwd', e.currentTarget.value)} placeholder="/srv/app" />
      </Group>
      <Group grow align="flex-start">
        <TextInput label="Script" description="A file in the folder, or a command when the interpreter is none" classNames={{ input: 'mono' }} value={cfg.script} onChange={(e) => set('script', e.currentTarget.value)} placeholder="dist/server.js" />
        <TextInput label="Arguments" classNames={{ input: 'mono' }} value={cfg.args} onChange={(e) => set('args', e.currentTarget.value)} placeholder="--port 3001" />
      </Group>
      <Group grow align="flex-start">
        <TextInput label="Interpreter" description="Empty: node for .js; bun, python3, or none" classNames={{ input: 'mono' }} value={cfg.interpreter} onChange={(e) => set('interpreter', e.currentTarget.value)} />
        <div>
          <Text size="sm" fw={500}>
            Mode
          </Text>
          <SegmentedControl
            mt={4}
            size="xs"
            value={cfg.execMode}
            onChange={(v) => setCfg({ ...cfg, execMode: v as 'fork' | 'cluster', instances: v === 'fork' ? 1 : cfg.instances })}
            data={[
              { value: 'fork', label: 'One process' },
              { value: 'cluster', label: 'Cluster' },
            ]}
          />
        </div>
        {cfg.execMode === 'cluster' && <NumberInput label="Instances" description="0: one per CPU" min={0} max={64} value={cfg.instances} onChange={(v) => set('instances', Number(v) || 0)} />}
        <TextInput label="Restart above" description="Memory, like 500M; empty: never" value={cfg.maxMemory} onChange={(e) => set('maxMemory', e.currentTarget.value)} />
      </Group>
      <div>
        <Text size="sm" fw={500} mb={4}>
          Env vars
        </Text>
        <EnvEditor rows={rows} setRows={setRows} />
        {info && !!info.inherited.length && (
          <Text size="xs" c="dimmed" mt={4}>
            Also {info.inherited.length} from the shell that started pm2 (PATH, HOME, …): not shown; {info.recorded ? 'the app keeps getting them' : 'it gets the agent’s environment for those after a change'}.
          </Text>
        )}
      </div>
      <Text size="xs" c="dimmed">
        {svc ? 'Saving restarts the app with these settings (pm2 deletes and starts it), then runs pm2 save.' : 'pm2 starts it now, and pm2 save keeps it after a reboot.'} Who changed what is kept in its events; values are not.
      </Text>
      <Group justify="space-between">
        {svc ? (
          confirmDelete ? (
            <Group gap="xs">
              <Text size="sm" c="red">
                Remove {cfg.name} from pm2?
              </Text>
              <Button size="xs" color="red" loading={busy} onClick={remove}>
                Remove
              </Button>
              <Button size="xs" variant="default" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </Group>
          ) : (
            <Button size="xs" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => setConfirmDelete(true)}>
              Remove from pm2
            </Button>
          )
        ) : (
          <span />
        )}
        <Button onClick={save} disabled={!ok} loading={busy}>
          {svc ? 'Save and restart' : 'Start'}
        </Button>
      </Group>
    </Stack>
  );
}

function DockerForm({ agent, svc, info, onDone }: { agent: Agent; svc: string; info: Extract<AppInfo, { kind: 'docker' }>; onDone: () => void }) {
  const [name, setName] = useState(info.name);
  const [rows, setRows] = useState<Row[]>(toRows(info.compose?.override ?? {}));
  const [error, setError] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  const own = toRows(Object.fromEntries(Object.entries(info.env).filter(([k]) => !(k in (info.compose?.override ?? {})))));
  const envDirty = JSON.stringify(toEnv(rows)) !== JSON.stringify(info.compose?.override ?? {});

  const rename = () => {
    setBusy(true);
    setError('');
    agent
      .dockerRename(svc, name.trim())
      .then(onDone)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const saveEnv = () => {
    setBusy(true);
    setError('');
    agent
      .dockerEnv(svc, toEnv(rows))
      .then((r) => (setOut(r.out), onDone()))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <Stack gap="md">
      {error && <Alert color="red">{error}</Alert>}
      {out && <Code block>{out}</Code>}
      <Group align="flex-end" gap="xs">
        <TextInput label="Container name" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Button variant="default" onClick={rename} disabled={!name.trim() || name.trim() === info.name} loading={busy}>
          Rename
        </Button>
      </Group>
      {info.compose ? (
        <div>
          <Text size="sm" fw={500}>
            Env vars set here
          </Text>
          <Text size="xs" c="dimmed" mb={6}>
            Kept in Hostlens’ own file, not in your project: <Code>{info.compose.overrideFile}</Code>. Saving creates {info.compose.service} again with
            docker compose (your files plus that one). When you run docker compose yourself, add that file with -f, or move the values into your compose file.
          </Text>
          <EnvEditor rows={rows} setRows={setRows} />
          <Group justify="flex-end" mt="xs">
            <Button onClick={saveEnv} disabled={!envDirty || !envOk(rows)} loading={busy}>
              Save and recreate
            </Button>
          </Group>
        </div>
      ) : (
        <Text size="xs" c="dimmed">
          Not from docker compose: env vars cannot be changed from here (the container would have to be created again by hand).
        </Text>
      )}
      <div>
        <Text size="sm" fw={500} mb={4}>
          Env vars it runs with now (from its compose file or docker run; the image’s own left out)
        </Text>
        <EnvEditor rows={own} readOnly />
      </div>
    </Stack>
  );
}

/** The ⚙ button in a service's header. */
export function AppSettingsButton({ agent, svc }: { agent: Agent; svc: Svc }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setInfo(null);
    setError('');
    agent
      .appGet(svc.key)
      .then(setInfo)
      .catch((e: Error) => setError(e.message));
  }, [open, agent, svc.key]);
  if (!agent.hello?.actions || !can(agent, 'admin') || (svc.source !== 'docker' && svc.source !== 'pm2' && svc.source)) return null;
  return (
    <>
      <Tooltip label="Settings">
        <ActionIcon variant="default" size={26} onClick={() => setOpen(true)} aria-label="Settings">
          <IconSettings size={15} />
        </ActionIcon>
      </Tooltip>
      <Modal opened={open} onClose={() => setOpen(false)} title={`Settings of ${svc.name}`} size="xl">
        {error && <Alert color="red">{error}</Alert>}
        {!info && !error && <Text c="dimmed">Loading…</Text>}
        {info?.kind === 'pm2' && <Pm2Form agent={agent} svc={svc.key} info={info} onDone={() => setOpen(false)} />}
        {info?.kind === 'docker' && <DockerForm agent={agent} svc={svc.key} info={info} onDone={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

/** New pm2 app, or docker compose up of a file: the + button on the services page. */
export function NewServiceButton({ agent }: { agent: Agent }) {
  const [open, setOpen] = useState<'pm2' | 'compose' | null>(null);
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [out, setOut] = useState('');
  if (!agent.hello?.actions || !can(agent, 'admin')) return null;
  const pm2 = agent.sources.pm2 !== 'off';
  const docker = agent.sources.docker !== 'off';
  const up = () => {
    setBusy(true);
    setError('');
    agent
      .composeUp(file.trim())
      .then((r) => setOut(r.out))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Tooltip label="Start a new service">
        <ActionIcon variant="default" size={30} onClick={() => (setError(''), setOut(''), setOpen(pm2 ? 'pm2' : 'compose'))} aria-label="Start a new service">
          <IconPlus size={16} />
        </ActionIcon>
      </Tooltip>
      <Modal opened={!!open} onClose={() => setOpen(null)} title="Start a new service" size="xl">
        {pm2 && docker && (
          <SegmentedControl
            mb="md"
            value={open ?? 'pm2'}
            onChange={(v) => setOpen(v as 'pm2' | 'compose')}
            data={[
              { value: 'pm2', label: 'pm2 app' },
              { value: 'compose', label: 'docker compose file' },
            ]}
          />
        )}
        {open === 'pm2' && <Pm2Form agent={agent} svc={null} info={null} onDone={() => setOpen(null)} />}
        {open === 'compose' && (
          <Stack gap="sm">
            {error && <Alert color="red">{error}</Alert>}
            {out && <Code block>{out}</Code>}
            <TextInput label="Compose file on the server" classNames={{ input: 'mono' }} placeholder="/srv/app/compose.yaml" value={file} onChange={(e) => setFile(e.currentTarget.value)} />
            <Text size="xs" c="dimmed">
              docker compose -f that file up -d, in its folder: starts every service in it that is not running.
            </Text>
            <Group justify="flex-end">
              <Button onClick={up} disabled={!file.trim().startsWith('/')} loading={busy}>
                Start
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
