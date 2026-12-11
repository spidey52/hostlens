// ⌘K (Ctrl+K): one box to go anywhere. Pages, this server's services, nginx domains, the hub and its servers, Guide pages and a
// few actions; type to narrow, ↑ ↓ to pick, Enter to open, Esc to close.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Group, Kbd, Modal, ScrollArea, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconBook, IconBrandDocker, IconLayoutGrid, IconMoon, IconSearch, IconServer, IconServerCog, IconWorld } from '@tabler/icons-react';
import type { Agent } from './agent';
import { DOC_PAGES } from './GuidePage';
import { insightsOf } from './insights';
import { rowsOf } from './NginxPage';
import { setParams } from './url';

interface Item {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: ReactNode;
  badge?: { text: string; color: string };
  run: () => void;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const CMD_KEY = isMac ? '⌘K' : 'Ctrl K';

export function CommandPalette({
  opened,
  onClose,
  agent,
  pages,
  servers,
  current,
  onServer,
  onTheme,
}: {
  opened: boolean;
  onClose: () => void;
  agent: Agent | null;
  pages: { id: string; label: string; icon: ReactNode }[];
  servers: { id: string; name: string; sub: string }[]; // the hub first (id ''), then its servers
  current: string; // the id of the one open ('' the hub)
  onServer: (id: string) => void;
  onTheme: () => void;
}) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened) {
      setQ('');
      setAt(0);
    }
  }, [opened]);

  const items = useMemo<Item[]>(() => {
    if (!opened) return [];
    const go = (params: Record<string, string | null>) => setParams({ svc: null, tab: null, ...params }, true);
    const out: Item[] = pages.map((p) => ({ id: `page:${p.id}`, group: 'Pages', label: p.label, icon: p.icon, run: () => go({ page: p.id === 'dashboard' ? null : p.id }) }));
    if (agent && !agent.hub)
      for (const s of Object.values(agent.services).sort((a, b) => a.name.localeCompare(b.name)))
        out.push({
          id: `svc:${s.key}`,
          group: 'Services',
          label: s.name,
          sub: [s.source ?? 'pm2', s.script ?? s.cwd].filter(Boolean).join(' · '),
          icon: s.source === 'docker' ? <IconBrandDocker size={16} /> : <IconServerCog size={16} />,
          badge: s.status === 'online' ? undefined : { text: s.status, color: 'red' },
          run: () => go({ page: 'services', svc: s.key }),
        });
    const ngx = agent ? insightsOf(agent).slow.nginx : undefined;
    if (ngx)
      for (const r of rowsOf(ngx.sites))
        for (const n of r.names.filter((x) => x !== '_' && !x.includes('*')))
          out.push({ id: `dom:${n}:${r.key}`, group: 'Domains (nginx)', label: n, sub: r.site.file, icon: <IconWorld size={16} />, run: () => go({ page: 'nginx', nq: n }) });
    for (const s of servers)
      out.push({
        id: `srv:${s.id}`,
        group: s.id ? 'Servers' : 'Hub', // the hub's overview is not one of the servers
        label: s.name,
        sub: s.sub,
        icon: s.id ? <IconServer size={16} /> : <IconLayoutGrid size={16} />,
        badge: s.id === current ? { text: 'open', color: 'blue' } : undefined,
        run: () => onServer(s.id),
      });
    for (const d of DOC_PAGES) out.push({ id: `doc:${d.id}`, group: 'Guide', label: d.title, sub: d.lead, icon: <IconBook size={16} />, run: () => setParams({ page: 'guide', gsec: d.id }, true) });
    out.push({ id: 'act:theme', group: 'Actions', label: 'Switch light / dark', icon: <IconMoon size={16} />, run: onTheme });
    return out;
  }, [opened, agent, pages, servers, current]);

  // narrow: every word must appear in the label or the line under it; a label that starts with the text comes first
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return items.filter((i) => i.group !== 'Domains (nginx)' && i.group !== 'Guide').slice(0, 60);
    const score = (i: Item) => {
      const l = i.label.toLowerCase();
      const all = `${l} ${(i.sub ?? '').toLowerCase()} ${i.group.toLowerCase()}`;
      if (!words.every((w) => all.includes(w))) return -1;
      return l.startsWith(words[0]) ? 3 : l.includes(words[0]) ? 2 : 1;
    };
    const order = ['Pages', 'Services', 'Domains (nginx)', 'Hub', 'Servers', 'Guide', 'Actions'];
    return items
      .map((i) => ({ i, s: score(i) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => order.indexOf(a.i.group) - order.indexOf(b.i.group) || b.s - a.s)
      .map((x) => x.i)
      .slice(0, 80);
  }, [items, q]);

  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const pick = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };

  let lastGroup = '';
  return (
    <Modal opened={opened} onClose={onClose} withCloseButton={false} padding={0} size={600} yOffset="12vh" radius="md" transitionProps={{ duration: 80 }}>
      <TextInput
        data-autofocus
        size="md"
        variant="unstyled"
        px="md"
        py={6}
        leftSection={<IconSearch size={18} />}
        rightSection={<Kbd size="xs">Esc</Kbd>}
        rightSectionWidth={50}
        placeholder={agent?.hub ? 'Search pages, servers, the Guide…' : 'Search pages, services, domains, servers, the Guide…'}
        value={q}
        onChange={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setAt((a) => Math.min(shown.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setAt((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(shown[at]);
          }
        }}
        style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
      />
      <ScrollArea.Autosize mah="55vh" type="auto" viewportRef={list}>
        <div style={{ padding: '4px 6px 8px' }}>
          {shown.map((i, n) => {
            const head = i.group !== lastGroup;
            lastGroup = i.group;
            return (
              <div key={i.id}>
                {head && (
                  <Text size="xs" fw={700} c="dimmed" tt="uppercase" px="sm" pt="sm" pb={4}>
                    {i.group}
                  </Text>
                )}
                <UnstyledButton data-at={n} className={`cmd-item${n === at ? ' active' : ''}`} onMouseMove={() => n !== at && setAt(n)} onClick={() => pick(i)}>
                  <Group gap="sm" wrap="nowrap">
                    <span className="cmd-ic">{i.icon}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Text size="sm" truncate>
                        {i.label}
                      </Text>
                      {i.sub && (
                        <Text size="xs" c="dimmed" truncate>
                          {i.sub}
                        </Text>
                      )}
                    </div>
                    {i.badge && (
                      <Badge size="xs" variant="light" color={i.badge.color}>
                        {i.badge.text}
                      </Badge>
                    )}
                  </Group>
                </UnstyledButton>
              </div>
            );
          })}
          {!shown.length && (
            <Text size="sm" c="dimmed" ta="center" py="lg">
              Nothing found for “{q}”.
            </Text>
          )}
        </div>
      </ScrollArea.Autosize>
      <Group gap="md" px="md" py={6} className="cmd-foot">
        <Text size="xs" c="dimmed">
          <Kbd size="xs">↑</Kbd> <Kbd size="xs">↓</Kbd> to move · <Kbd size="xs">Enter</Kbd> to open · <Kbd size="xs">Esc</Kbd> to close
        </Text>
      </Group>
    </Modal>
  );
}
