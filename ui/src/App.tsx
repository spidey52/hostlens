import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActionIcon, AppShell, Badge, Box, Burger, Button, Center, Group, Kbd, Menu, NavLink, Paper, PasswordInput, ScrollArea, Stack, Text, TextInput, Title, Tooltip, UnstyledButton, useMantineColorScheme } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconApi, IconBook, IconLayoutDashboard, IconCheck, IconChevronDown, IconDatabase, IconFolders, IconLayoutGrid, IconLayoutList, IconWorldWww, IconLogout, IconMoon, IconSearch, IconServer, IconSun } from '@tabler/icons-react';
import { HUB_HTTP, HUB_URL, loadSession, saveSession, serverUrl } from './servers';
import { setParams, useParam, escGoesBack } from './url';
import { HostSummary, ServerFrame, ServicesPage, stateColor, stateLabel, useAgent, useConnection, type Login } from './ServerView';
import { RequestsPage } from './RequestsPage';
import { GuidePage } from './GuidePage';
import { DashboardPage } from './DashboardPage';
import { AlertBell, AlertToasts } from './Alerts';
import { CMD_KEY, CommandPalette } from './CommandPalette';
import { FleetPage } from './FleetPage';
import { NginxPage } from './NginxPage';
import { StoragePage } from './StoragePage';
import { FilesPage } from './FilesPage';
import { Logo } from './Logo';
import { can, type Agent, type FleetServer } from './agent';

type Page = 'dashboard' | 'services' | 'nginx' | 'requests' | 'storage' | 'files' | 'guide';
const PAGES: { id: Page; label: string; icon: React.ReactNode }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: <IconLayoutDashboard size={18} /> },
  { id: 'services', label: 'Services', icon: <IconLayoutList size={18} /> },
  { id: 'nginx', label: 'Nginx', icon: <IconWorldWww size={18} /> }, // only for an agent that found nginx
  { id: 'requests', label: 'Requests', icon: <IconApi size={18} /> }, // agents from 0.11 that count nginx requests
  { id: 'storage', label: 'Storage', icon: <IconDatabase size={18} /> }, // agents from 0.9.0
  { id: 'files', label: 'Files', icon: <IconFolders size={18} /> }, // only when the agent was started with --files
  { id: 'guide', label: 'Guide', icon: <IconBook size={18} /> }, // always, even on the hub's own page
];

// the Storage and Files pages' own params, dropped when another page is picked
const PAGE_PARAMS = { rmode: null, rview: null, gsec: null, htab: null, rrange: null, rhost: null, rtab: null, rdays: null, disk: null, drange: null, fsort: null, fq: null, fpath: null, ffile: null, fdots: null };
const SVC_PARAMS = { svc: null, tab: null, range: null, logq: null, stream: null };

const noSubscribe = () => () => {};
const SELECTED = 'hostlens.selected'; // the server shown ('' or none: the hub's own page), kept in this browser

const fleetColor = (s: FleetServer) => (s.state === 'up' ? 'green' : s.state === 'down' ? 'red' : 'yellow');

export function App() {
  // the hub that served this page: its session (the only thing kept), or a password typed on the sign-in screen
  const [session, setSession] = useState<string | null>(loadSession);
  const [login, setLogin] = useState<Login | null>(null);
  const onSession = (s: string | undefined) => {
    saveSession(s ?? null);
    setSession(s ?? null);
    if (s) setLogin(null); // signed in: the password is not kept
  };
  const signIn = (user: string, password: string) => {
    saveSession(null);
    setSession(null);
    setLogin({ user, password, n: Date.now() });
  };
  const signInAgain = () => {
    saveSession(null);
    setSession(null);
    setLogin(null);
  };
  const hub = useConnection(HUB_URL, session, login, onSession);
  // App redraws when the hub's list of servers (or its state) changes, not on every update
  useSyncExternalStore(hub?.subscribe ?? noSubscribe, () =>
    hub ? JSON.stringify([hub.state, hub.error, hub.hub?.hub, hub.hub?.user, hub.hub?.servers.map((f) => [f.id, f.name, f.state])]) : '',
  );

  const [nav, { toggle: toggleNav }] = useDisclosure();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const fleet = hub?.hub?.servers ?? [];
  const hubName = hub?.hub?.hub ?? 'Hub';

  const [selected, setSelectedId] = useState<string>(() => localStorage.getItem(SELECTED) ?? '');
  const current = fleet.find((s) => s.id === selected); // undefined: the hub's own page
  const [pageParam, setPageParam] = useParam('page', 'dashboard');
  const page: Page = PAGES.some((p) => p.id === pageParam) ? (pageParam as Page) : 'dashboard';
  const setSelected = (id: string) => {
    if (id !== (current?.id ?? '')) setParams(SVC_PARAMS); // another server's service is not open there
    if (!id && page !== 'guide') setPageParam(null); // the hub has only its own page
    setSelectedId(id);
  };
  useEffect(() => localStorage.setItem(SELECTED, selected), [selected]);
  useEffect(() => setParams({ server: null }), []); // links from before: the server is not in the URL any more

  const srv = useConnection(session && current ? serverUrl(current.id) : null, session, null, onSession);
  const agent = current ? srv : hub; // what the pages, the bell and ⌘K look at
  // which pages this server has (nginx, storage, ...): they arrive with its hello, after the first draw
  const has = useSyncExternalStore(agent?.subscribe ?? noSubscribe, () => `${agent?.hello?.nginx ? 'n' : ''}${agent?.hello?.storage ? 's' : ''}${agent?.hello?.files && can(agent, 'operator') ? 'f' : ''}${agent?.hello?.requests ? 'r' : ''}`);
  const shown = (p: Page) => p === 'guide' || (!!current && (page === p || (p === 'nginx' ? has.includes('n') : p === 'requests' ? has.includes('r') : p === 'storage' ? has.includes('s') : p === 'files' ? has.includes('f') : true)));
  // the open service (or '@host'), in a dialog: opening it is a step Back undoes; closing drops its own params too
  const [svcParam] = useParam('svc');
  const detail = svcParam || null;
  const setDetail = (k: string | null) => (k ? setParams({ svc: k }, true) : setParams(SVC_PARAMS));
  useEffect(() => escGoesBack(), []);
  const [cmdOpen, setCmdOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!session) return <SignIn hub={hub} onSignIn={signIn} />;

  // '' is the hub's own page (every server at a glance), not a server: the picker shows it apart
  const entries = [
    { id: '', name: 'All servers', sub: `${hubName} · ${fleet.filter((s) => s.state === 'up').length} of ${fleet.length} up` },
    ...fleet.map((s) => ({ id: s.id, name: s.name, sub: s.state === 'up' ? (s.host?.hostname ?? '') : s.state === 'down' ? 'offline' : 'connecting' })),
  ];

  return (
    <AppShell header={{ height: 52 }} navbar={{ width: 200, breakpoint: 'sm', collapsed: { mobile: !nav } }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
            <Burger opened={nav} onClick={toggleNav} hiddenFrom="sm" size="sm" />
            <Group gap={8} wrap="nowrap" visibleFrom="xs">
              <Logo />
              <Title order={4}>Hostlens</Title>
            </Group>
            {hub && <ServerMenu hub={hub} agent={agent} entries={entries} fleet={fleet} current={current?.id ?? ''} onPick={setSelected} />}
            {agent && current && (
              <Box visibleFrom="md" style={{ minWidth: 0, overflow: 'hidden' }}>
                <HostSummary agent={agent} onHost={() => setParams({ page: 'services', svc: '@host' }, true)} />
              </Box>
            )}
          </Group>
          <Group gap="xs" wrap="nowrap">
            <UnstyledButton className="cmd-hint" onClick={() => setCmdOpen(true)} aria-label="Search" title="Search pages, services, domains, servers">
              <IconSearch size={14} />
              <Kbd size="xs">{CMD_KEY}</Kbd>
            </UnstyledButton>
            {agent && <AlertBell agent={agent} onServer={setSelected} />}
            <Tooltip label={colorScheme === 'dark' ? 'Light mode' : 'Dark mode'}>
              <ActionIcon variant="default" onClick={() => setColorScheme(colorScheme === 'dark' ? 'light' : 'dark')} aria-label="Toggle colour scheme">
                {colorScheme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="sm">
        <AppShell.Section grow>
          {PAGES.filter((p) => shown(p.id)).map((p) => (
            <NavLink
              key={p.id}
              label={p.label}
              leftSection={p.icon}
              active={page === p.id}
              onClick={() => {
                setParams({ page: p.id === 'dashboard' ? null : p.id, ...SVC_PARAMS, ntab: null, nq: null, nshow: null, file: null, line: null, log: null, ...PAGE_PARAMS }, true);
                if (nav) toggleNav();
              }}
              style={{ borderRadius: 6 }}
            />
          ))}
        </AppShell.Section>
      </AppShell.Navbar>

      {agent && <AlertToasts agent={agent} onServer={setSelected} />}
      <CommandPalette
        opened={cmdOpen}
        onClose={() => setCmdOpen(false)}
        agent={agent}
        pages={PAGES.filter((p) => shown(p.id))}
        servers={entries}
        current={current?.id ?? ''}
        onServer={setSelected}
        onTheme={() => setColorScheme(colorScheme === 'dark' ? 'light' : 'dark')}
      />
      <AppShell.Main className="main-fill">
        {page === 'guide' ? (
          <GuidePage />
        ) : !current ? (
          hub && (
            <ServerFrame agent={hub} name={hubName} onSignIn={signInAgain}>
              <FleetPage agent={hub} onOpen={setSelected} />
            </ServerFrame>
          )
        ) : (
          srv && (
            <ServerFrame agent={srv} name={current.name} onSignIn={signInAgain}>
              {page === 'dashboard' ? (
                <DashboardPage agent={srv} onServer={setSelected} />
              ) : page === 'nginx' ? (
                <NginxPage agent={srv} />
              ) : page === 'requests' ? (
                <RequestsPage agent={srv} />
              ) : page === 'storage' ? (
                <StoragePage agent={srv} />
              ) : page === 'files' ? (
                <FilesPage agent={srv} />
              ) : (
                <ServicesPage agent={srv} detail={detail} setDetail={setDetail} />
              )}
            </ServerFrame>
          )
        )}
      </AppShell.Main>
    </AppShell>
  );
}

/** No session: sign in to the hub that served this page. */
function SignIn({ hub, onSignIn }: { hub: Agent | null; onSignIn: (user: string, password: string) => void }) {
  useSyncExternalStore(hub?.subscribe ?? noSubscribe, () => hub?.version ?? 0);
  const [name, setName] = useState('Hostlens');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    fetch(`${HUB_HTTP}/hub.json`, { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((h: { name?: string; hub?: string } | null) => h?.name === 'hostlens hub' && h.hub && setName(h.hub))
      .catch(() => {});
  }, []);
  const busy = hub?.state === 'connecting';
  const ok = !!user.trim() && !!password && !busy;
  const submit = () => ok && onSignIn(user.trim(), password);
  return (
    <Center h="100vh" p="md">
      <Paper withBorder p="lg" w={340}>
        <Stack>
          <Group gap={8} wrap="nowrap">
            <Logo />
            <Title order={4}>{name}</Title>
          </Group>
          <TextInput label="User name" autoComplete="username" value={user} onChange={(e) => setUser(e.currentTarget.value)} data-autofocus autoFocus />
          <PasswordInput
            label="Password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
          {hub?.error && !busy && (
            <Text size="sm" c="red">
              {hub.error}
            </Text>
          )}
          <Button onClick={submit} disabled={!ok} loading={busy}>
            Sign in
          </Button>
          <Text size="xs" c="dimmed">
            This browser keeps only the session the hub gives back, never the password.
          </Text>
        </Stack>
      </Paper>
    </Center>
  );
}

/** The top bar's picker: the hub and its servers, what is open, sign out. */
function ServerMenu({
  hub,
  agent,
  entries,
  fleet,
  current,
  onPick,
}: {
  hub: Agent;
  agent: Agent | null;
  entries: { id: string; name: string; sub: string }[];
  fleet: FleetServer[];
  current: string;
  onPick: (id: string) => void;
}) {
  const cur = entries.find((e) => e.id === current) ?? entries[0];
  return (
    <Menu position="bottom-start" width={300} shadow="md">
      <Menu.Target>
        <Button variant="default" size="sm" leftSection={current ? <IconServer size={16} /> : <IconLayoutGrid size={16} />} rightSection={<IconChevronDown size={14} />} maw={300} miw={150} style={{ flexShrink: 0 }}>
          <Text span size="sm" fw={600} truncate="end">
            {cur.name}
          </Text>
          {agent && <ConnDot agent={agent} />}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {/* the hub's overview first, on its own; then the servers */}
        {entries
          .filter((e) => !e.id)
          .map((e) => (
            <Menu.Item key="hub" onClick={() => onPick('')} leftSection={<IconLayoutGrid size={14} />} rightSection={current === '' ? <IconCheck size={14} /> : null}>
              <Text size="sm" fw={600}>
                {e.name}
              </Text>
              <Text size="xs" c="dimmed" truncate="end">
                {e.sub}
              </Text>
            </Menu.Item>
          ))}
        <Menu.Divider />
        <Menu.Label>Servers</Menu.Label>
        <ScrollArea.Autosize mah="50vh" type="auto">
          {entries.filter((e) => e.id).length === 0 && (
            <Text size="xs" c="dimmed" px="sm" py={6}>
              None yet: Add a server on All servers.
            </Text>
          )}
          {entries
            .filter((e) => e.id)
            .map((e) => {
              const f = fleet.find((x) => x.id === e.id);
              return (
                <Menu.Item
                  key={e.id}
                  onClick={() => onPick(e.id)}
                  leftSection={<span className="srv-dot" style={f ? { background: `var(--mantine-color-${fleetColor(f)}-filled)` } : undefined} />}
                  rightSection={e.id === current ? <IconCheck size={14} /> : null}
                >
                  <Text size="sm">{e.name}</Text>
                  {e.sub && (
                    <Text size="xs" c="dimmed" truncate="end">
                      {e.sub}
                    </Text>
                  )}
                </Menu.Item>
              );
            })}
        </ScrollArea.Autosize>
        <Menu.Divider />
        {agent && (
          <Menu.Label>
            <AgentInfo agent={agent} />
          </Menu.Label>
        )}
        <SignOutItem hub={hub} />
      </Menu.Dropdown>
    </Menu>
  );
}

function ConnDot({ agent, dotOnly }: { agent: Agent; dotOnly?: boolean }) {
  useAgent(agent);
  if (dotOnly)
    return (
      <Tooltip label={stateLabel(agent)}>
        <span className="srv-dot" style={{ background: `var(--mantine-color-${stateColor(agent)}-filled)` }} />
      </Tooltip>
    );
  return (
    <Badge variant="dot" color={stateColor(agent)} size="sm" ml={8} style={{ cursor: 'inherit' }}>
      {stateLabel(agent)}
    </Badge>
  );
}

/** Its own component so it follows the hub's connection (signed in or not) as it changes. */
function SignOutItem({ hub }: { hub: Agent }) {
  useAgent(hub);
  const user = hub.hub?.user;
  if (!user || hub.state !== 'open') return null;
  return (
    <Menu.Item leftSection={<IconLogout size={14} />} onClick={() => hub.signOut()}>
      Sign out {user}
    </Menu.Item>
  );
}

function AgentInfo({ agent }: { agent: Agent }) {
  useAgent(agent);
  const h = agent.hello;
  if (agent.hub)
    return (
      <Text size="xs" c="dimmed" fw={400} tt="none">
        hub {agent.hub.version} · signed in as {agent.hub.user} ({agent.hub.role})
      </Text>
    );
  if (!h) return null;
  return (
    <Text size="xs" c="dimmed" fw={400} tt="none">
      agent {h.agent}
      {h.pm2 && ` · pm2 ${h.pm2}`}
      {h.docker && ` · Docker ${h.docker}`}
      {h.user && ` · signed in as ${h.user}`}
    </Text>
  );
}
