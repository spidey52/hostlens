// Files, read only: browse the folders the agent was started with (--files), look at a text file (secrets masked) or
// an image, download a file, and work out a folder's whole size. Files that usually hold secrets are listed with a
// lock and never opened. State in the URL: fpath (folder), ffile (file open beside it), fq (filter), fsort.
import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Button, Group, Loader, Paper, Switch, Table, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { IconArrowUp, IconDownload, IconFile, IconFolder, IconLink, IconLock, IconPencil, IconRefresh, IconSearch, IconX } from '@tabler/icons-react';
import type { Agent, FileEntry, FileView } from './agent';
import { useAgent } from './ServerView';
import { setParams, useParam } from './url';
import { fmtBytes, fmtKb } from './format';
import { highlight, languageOf } from './highlight';
import { TableFooter, Total, usePaged } from './TableFooter';

type Sort = 'name' | 'size' | 'time';

const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`);
const isDir = (e: FileEntry) => e.type === 'dir' || (e.type === 'link' && e.dir);
const fmtWhen = (ms: number) =>
  ms ? new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: Date.now() - ms > 300 * 86400e3 ? 'numeric' : undefined, hour: '2-digit', minute: '2-digit', hour12: false }) : '';

export function FilesPage({ agent }: { agent: Agent }) {
  useAgent(agent);
  const roots = agent.hello?.files?.roots ?? [];
  const [pathParam] = useParam('fpath');
  const [fileParam] = useParam('ffile');
  const [q, setQ] = useParam('fq');
  const [sortParam, setSort] = useParam('fsort', 'name');
  const sort: Sort = (['name', 'size', 'time'] as const).includes(sortParam as Sort) ? (sortParam as Sort) : 'name';
  const path = pathParam || roots[0] || '/';
  const [list, setList] = useState<{ path: string; parent: string | null; entries: FileEntry[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [typed, setTyped] = useState(path);
  const [editing, setEditing] = useState(false);
  const [dotsParam, setShowDots] = useParam('fdots');
  const showDots = dotsParam === '1';
  const edit = () => {
    setTyped(path);
    setEditing(true);
  };
  const [sizes, setSizes] = useState<Record<string, { kb: number; partial: boolean } | 'busy' | string>>({});
  const open = agent.state === 'open';

  const go = (p: string) => setParams({ fpath: p === roots[0] ? null : p, ffile: null, fq: null }, true);
  const load = () => {
    setLoading(true);
    agent
      .ls(path)
      .then((l) => {
        setList(l);
        setError('');
      })
      .catch((e: Error) => {
        setList(null);
        setError(e.message);
      })
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    setTyped(path);
    if (open && agent.hello?.files) load();
  }, [agent, open, path]);

  const measure = (p: string) => {
    setSizes((s) => ({ ...s, [p]: 'busy' }));
    agent
      .folderSize(p)
      .then((r) => setSizes((s) => ({ ...s, [p]: { kb: r.kb, partial: r.partial } })))
      .catch((e: Error) => setSizes((s) => ({ ...s, [p]: e.message })));
  };

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const l = (list?.entries ?? []).filter((e) => (showDots || !e.name.startsWith('.')) && (!needle || e.name.toLowerCase().includes(needle)));
    const dirsFirst = (a: FileEntry, b: FileEntry) => Number(isDir(b)) - Number(isDir(a));
    if (sort === 'size') l.sort((a, b) => dirsFirst(a, b) || b.size - a.size);
    else if (sort === 'time') l.sort((a, b) => b.mtime - a.mtime);
    else l.sort((a, b) => dirsFirst(a, b) || a.name.localeCompare(b.name));
    return l;
  }, [list, q, sort, showDots]);
  const dotCount = list?.entries.filter((e) => e.name.startsWith('.')).length ?? 0;
  const shownCount = (list?.entries.length ?? 0) - (showDots ? 0 : dotCount);
  const paged = usePaged(rows, `${path}|${q}|${sort}|${showDots}`);
  const folderCount = rows.filter(isDir).length;
  const fileCount = rows.length - folderCount;
  const fileBytes = rows.reduce((a, e) => a + (isDir(e) ? 0 : e.size), 0);

  const crumbs = useMemo(() => {
    const root = roots.find((r) => path === r || path.startsWith(r === '/' ? '/' : `${r}/`)) ?? '/';
    const rest = path.slice(root.length).split('/').filter(Boolean);
    const out = [{ label: root, path: root }];
    let at = root;
    for (const part of rest) {
      at = join(at, part);
      out.push({ label: part, path: at });
    }
    return out;
  }, [path, roots.join()]);

  if (agent.hello && !agent.hello.files)
    return (
      <Text c="dimmed">
        The file browser is off on this server. Start its agent with <code>--files /</code> (the whole server) or <code>--files /srv,/var/log</code>; it only reads, and never shows .env files,
        keys, ~/.ssh or credentials.
      </Text>
    );

  return (
    <div className="page-fill">
      <Group gap="xs" wrap="nowrap" className="toolbar">
        <Tooltip label="Up one folder">
          <ActionIcon variant="default" size={30} disabled={!list?.parent} onClick={() => list?.parent && go(list.parent)} aria-label="Up one folder">
            <IconArrowUp size={16} />
          </ActionIcon>
        </Tooltip>
        {/* one bar: the path as breadcrumbs; click its empty space (or the pencil) to type a path */}
        {editing ? (
          <form
            style={{ flex: 1, minWidth: 0 }}
            onSubmit={(e) => {
              e.preventDefault();
              const p = typed.trim();
              setEditing(false);
              if (p) go(p.length > 1 ? p.replace(/\/+$/, '') : p);
            }}
          >
            <TextInput
              size="xs"
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.currentTarget.value)}
              onBlur={() => setEditing(false)}
              onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
              onFocus={(e) => e.currentTarget.select()}
              className="mono"
              aria-label="Go to folder"
            />
          </form>
        ) : (
          <div className="fb-path" onClick={(e) => e.target === e.currentTarget && edit()} title="Click to type a path">
            {crumbs.map((c, i) => (
              <span key={c.path} className="fb-crumb">
                {i > 0 && !(i === 1 && crumbs[0].label === '/') && <span className="fb-sep">/</span>}
                <Anchor component="button" size="sm" c={i === crumbs.length - 1 ? undefined : 'dimmed'} fw={i === crumbs.length - 1 ? 600 : undefined} onClick={() => go(c.path)}>
                  {c.label === '/' ? '/' : c.label}
                </Anchor>
              </span>
            ))}
            <span className="fb-path-fill" onClick={edit} />
            <ActionIcon variant="subtle" color="gray" size="sm" onClick={edit} aria-label="Type a path">
              <IconPencil size={14} />
            </ActionIcon>
          </div>
        )}
        <Tooltip label="Show files and folders whose name starts with a dot">
          <Switch size="xs" label="Hidden files" checked={showDots} onChange={(e) => setShowDots(e.currentTarget.checked ? '1' : null)} style={{ whiteSpace: 'nowrap' }} />
        </Tooltip>
        <TextInput size="xs" placeholder="Filter" leftSection={<IconSearch size={14} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} w={160} />
        <Tooltip label="Read the folder again">
          <ActionIcon variant="default" size={30} onClick={load} aria-label="Read the folder again">
            {loading ? <Loader size={14} /> : <IconRefresh size={16} />}
          </ActionIcon>
        </Tooltip>
      </Group>
      {error && (
        <Alert color="red" py={6}>
          {error}
        </Alert>
      )}
      <div className="ng-split">
        <Paper withBorder className="table-fill fb-list" style={{ flex: fileParam ? '0 0 46%' : 1 }}>
          <Table stickyHeader highlightOnHover verticalSpacing={4} fz="sm">
            <Table.Thead>
              <Table.Tr>
                <SortHead label="Name" k="name" sort={sort} setSort={setSort} />
                <SortHead label="Size" k="size" sort={sort} setSort={setSort} right />
                <SortHead label="Modified" k="time" sort={sort} setSort={setSort} wide />
                <Table.Th className="fb-wide">Owner · mode</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {paged.rows.map((e) => {
                const full = join(list!.path, e.name);
                const dir = isDir(e);
                const off = e.secret || e.denied;
                const icon = e.secret ? <IconLock size={15} /> : dir ? <IconFolder size={15} /> : e.type === 'link' ? <IconLink size={15} /> : <IconFile size={15} />;
                const act = () => (off ? undefined : dir ? go(full) : setParams({ ffile: full }, true));
                return (
                  <Table.Tr
                    key={e.name}
                    className={`fb-tr${full === fileParam ? ' active' : ''}${off ? ' off' : ' row-click'}`}
                    onClick={act}
                    onKeyDown={(k) => k.key === 'Enter' && act()}
                    tabIndex={off ? -1 : 0}
                    title={e.secret ? 'Never opened: this may hold secrets' : e.denied ? "The agent's user may not read this" : e.target ? `→ ${e.target}` : undefined}
                  >
                    <Table.Td>
                      <span className="fb-name">
                        <span className={dir ? 'fb-ic dir' : 'fb-ic'}>{icon}</span>
                        <span className="fb-label">{e.name}</span>
                        {e.target && (
                          <Text span size="xs" c="dimmed" truncate>
                            → {e.target}
                          </Text>
                        )}
                        {e.secret && (
                          <Badge size="xs" variant="light" color="gray">
                            secret
                          </Badge>
                        )}
                      </span>
                    </Table.Td>
                    <Table.Td className="num" w={90}>
                      {dir ? <SizeOf p={full} sizes={sizes} measure={measure} compact disabled={!!off} /> : fmtBytes(e.size)}
                    </Table.Td>
                    <Table.Td className="fb-wide fb-dim" w={130}>
                      {fmtWhen(e.mtime)}
                    </Table.Td>
                    <Table.Td className="fb-wide fb-dim mono" w={170}>
                      {e.owner} {e.mode}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
              {list && !rows.length && (
                <Table.Tr>
                  <Table.Td colSpan={4}>
                    <Text size="sm" c="dimmed" ta="center" py="sm">
                      {q ? 'Nothing matches the filter.' : dotCount && !showDots ? `Only hidden files here (${dotCount}): turn on Hidden files to see them.` : 'Empty folder.'}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
          {list && (
            <TableFooter paged={paged} noun="items" of={shownCount}>
              <Total label="folders" value={folderCount} />
              <Total label="files" value={`${fileCount} · ${fmtBytes(fileBytes)}`} />
              {dotCount > 0 && !showDots && <Total label="hidden" value={dotCount} />}
              {list.entries.length < list.total && <Total label="listed" value={`first ${list.entries.length} of ${list.total}`} color="orange" />}
              <SizeOf p={list.path} sizes={sizes} measure={measure} />
            </TableFooter>
          )}
        </Paper>
        {fileParam && <Preview key={fileParam} agent={agent} path={fileParam} />}
      </div>
    </div>
  );
}

function SortHead({ label, k, sort, setSort, right, wide }: { label: string; k: Sort; sort: Sort; setSort: (v: string) => void; right?: boolean; wide?: boolean }) {
  return (
    <Table.Th className={`${right ? 'num' : ''}${wide ? ' fb-wide' : ''}`}>
      <UnstyledButton onClick={() => setSort(k)} fw={700} fz="inherit" tt="inherit" c="inherit">
        {label}
        {sort === k ? ' ↓' : ''}
      </UnstyledButton>
    </Table.Th>
  );
}

function SizeOf({ p, sizes, measure, compact, disabled }: { p: string; sizes: Record<string, { kb: number; partial: boolean } | 'busy' | string>; measure: (p: string) => void; compact?: boolean; disabled?: boolean }) {
  const s = sizes[p];
  if (s === 'busy') return <Loader size={12} />;
  if (s && typeof s === 'object')
    return (
      <Tooltip label="Some folders inside could not be read and are not counted" disabled={!s.partial}>
        <Text span size={compact ? 'sm' : 'xs'} c={compact ? undefined : 'dimmed'} className="num">
          {compact ? '' : 'whole folder '}
          {fmtKb(s.kb)}
          {s.partial ? '+' : ''}
        </Text>
      </Tooltip>
    );
  if (typeof s === 'string')
    return (
      <Tooltip label={s}>
        <Text span size="xs" c="red">
          failed
        </Text>
      </Tooltip>
    );
  if (disabled) return null;
  return (
    <Anchor
      component="button"
      size="xs"
      c="dimmed"
      onClick={(e) => {
        e.stopPropagation();
        measure(p);
      }}
    >
      {compact ? 'size?' : 'Folder size'}
    </Anchor>
  );
}

function Preview({ agent, path }: { agent: Agent; path: string }) {
  useAgent(agent);
  const [view, setView] = useState<FileView | null>(null);
  const [error, setError] = useState('');
  const [tail, setTail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [colored, setColored] = useState<string[] | null>(null);
  const lang = languageOf(path);

  useEffect(() => {
    setColored(null);
    if (view?.kind !== 'text') return;
    let live = true;
    void highlight(view.text, lang).then((h) => live && setColored(h));
    return () => {
      live = false;
    };
  }, [view, lang]);

  const open = agent.state === 'open';
  useEffect(() => {
    setView(null);
    if (!open) return; // asked again once connected (a link straight to a file)
    agent
      .readFile(path, tail)
      .then((v) => {
        setView(v);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  }, [agent, path, tail, open]);

  const download = () => {
    setBusy(true);
    agent
      .download(path)
      .then((d) => {
        const bin = Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bin]));
        const a = document.createElement('a');
        a.href = url;
        a.download = d.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const lines = view?.kind === 'text' ? view.text.split('\n') : [];
  return (
    <Paper withBorder className="ng-main ng-code-wrap">
      <Group className="ng-code-head" justify="space-between" px="sm" py={6} wrap="nowrap" gap="xs">
        <div style={{ minWidth: 0 }}>
          <Text size="sm" fw={600} truncate className="mono">
            {path.split('/').pop()}
          </Text>
          {view && (
            <Text size="xs" c="dimmed">
              {fmtBytes(view.size)} · {fmtWhen(view.mtime)}
              {view.kind === 'text' && view.cut && ` · ${view.cut === 'end' ? 'first' : 'last'} 512 KB shown`}
              {view.kind === 'text' && lang && ` · ${lang}`}
              {view.kind === 'text' && ' · passwords and tokens masked'}
            </Text>
          )}
        </div>
        <Group gap={4} wrap="nowrap">
          {view && view.size > 512 * 1024 && view.kind === 'text' && (
            <Button size="compact-xs" variant="default" onClick={() => setTail(!tail)}>
              {tail ? 'Start' : 'End'}
            </Button>
          )}
          <Tooltip label="Download the file as it is (up to 10 MB; nothing masked)">
            <ActionIcon variant="default" size="sm" onClick={download} loading={busy} disabled={!view || view.size > 10 << 20} aria-label="Download">
              <IconDownload size={14} />
            </ActionIcon>
          </Tooltip>
          <ActionIcon variant="subtle" color="gray" size="sm" onClick={() => setParams({ ffile: null })} aria-label="Close">
            <IconX size={14} />
          </ActionIcon>
        </Group>
      </Group>
      {error ? (
        <Text size="sm" c="red" p="sm">
          {error}
        </Text>
      ) : !view ? (
        <Loader size="sm" m="sm" />
      ) : view.kind === 'image' ? (
        <div className="fb-img">
          <img src={`data:${view.mime};base64,${view.data}`} alt={path} />
        </div>
      ) : view.kind === 'binary' ? (
        <Text size="sm" c="dimmed" p="sm">
          {view.note ?? 'Not a text file.'} Download it to open it.
        </Text>
      ) : (
        <div className="ng-code">
          {lines.map((l, i) => (
            <div key={i} className="ng-cl">
              <span className="ln">{i + 1}</span>
              {/* highlight.js escapes the text itself; its HTML holds only its own <span class="hljs-..."> tags */}
              {colored ? <span dangerouslySetInnerHTML={{ __html: colored[i] ?? '' }} /> : <span>{l}</span>}
            </div>
          ))}
        </div>
      )}
    </Paper>
  );
}
