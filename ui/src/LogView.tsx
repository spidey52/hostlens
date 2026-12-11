// Logs of one service, like a terminal: the tail the agent sends on subscribe, then live lines, in colour.
// JSON lines read as LEVEL message key=value (click one for the whole object). Enter leaves a gap, Clear (⌘K / Ctrl+L)
// empties the view; it follows the newest line until you scroll up. Nothing is stored in the browser.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Group, Kbd, SegmentedControl, Text, TextInput } from '@mantine/core';
import { IconArrowDown, IconClearAll, IconPlayerPause, IconPlayerPlay, IconSearch } from '@tabler/icons-react';
import type { Agent, LogLine } from './agent';
import { useAgent } from './ServerView';
import { useParam } from './url';
import { fmtTime } from './format';
import { Ansi, findJson, JsonSummary, JsonTree, parseAnsi, plain, type JsonPart, type Seg } from './logfmt';

interface Access {
  ip: string;
  method: string;
  path: string;
  status: number;
  size: string;
  ua: string;
}

interface Parsed {
  segs: Seg[];
  text: string; // without colour codes, for the filter
  json: JsonPart | null;
  colored: boolean;
  access: Access | null; // an nginx access line in the combined format
  status: number; // its HTTP status (also from JSON access logs), 0 = none
}

const COMBINED = /^(\S+) \S+ \S+ \[[^\]]+\] "(\S+)(?: ([^"]*?))?(?: HTTP\/[\d.]+)?" (\d{3}) (\d+|-)(?: "[^"]*" "([^"]*)")?/;
const JSON_STATUS = /"status"\s*:\s*"?(\d{3})/;

const cache = new WeakMap<LogLine, Parsed>();
function parse(l: LogLine): Parsed {
  let p = cache.get(l);
  if (!p) {
    const segs = parseAnsi(l.line);
    const m = COMBINED.exec(l.line);
    const access = m ? { ip: m[1], method: m[2], path: m[3] ?? '', status: Number(m[4]), size: m[5], ua: m[6] ?? '' } : null;
    const json = access ? null : findJson(l.line);
    const status = access?.status ?? Number((json && JSON_STATUS.exec(l.line)?.[1]) || 0);
    p = { segs, text: plain(l.line), json, colored: segs.some((s) => s.fg || s.bg), access, status };
    cache.set(l, p);
  }
  return p;
}

const Row = memo(function Row({ l, q, open, toggle }: { l: LogLine; q: string; open: boolean; toggle: (l: LogLine) => void }) {
  const p = parse(l);
  return (
    <div className={`l${l.err ? ' err' : ''}${l.err && !p.colored ? ' err-text' : ''}${l.old ? ' old' : ''}${p.json ? ' json' : ''}`}>
      <span className="ts">{l.old ? 'earlier ' : fmtTime(l.ts)}</span>
      <span className="body" onClick={p.json ? () => toggle(l) : undefined}>
        {p.json && <span className="chev">{open ? '▾' : '▸'}</span>}
        {p.access ? <AccessRow a={p.access} q={q} /> : p.json ? <JsonSummary part={p.json} q={q} /> : <Ansi segs={p.segs} q={q} />}
        {p.json && open && <JsonTree value={p.json.value} />}
      </span>
    </div>
  );
});

const mark = (s: string, q: string) => {
  if (!q) return s;
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  return i < 0 ? s : (
    <>
      {s.slice(0, i)}
      <mark>{s.slice(i, i + q.length)}</mark>
      {s.slice(i + q.length)}
    </>
  );
};

/** status, method and path first; size, browser and address quieter */
function AccessRow({ a, q }: { a: Access; q: string }) {
  return (
    <>
      <span className={`st st-${String(a.status)[0]}`}>{a.status}</span> <span className="ac-m">{a.method}</span> {mark(a.path, q)}{' '}
      <span className="ac-dim">
        {a.size === '-' ? '' : `${a.size} B`} {mark(a.ua, q)} {mark(a.ip, q)}
      </span>
    </>
  );
}

type NginxKind = { kind: 'access' | 'error'; format: string };

export function LogView({ agent, svcKey, height = 320, nginx }: { agent: Agent; svcKey: string; height?: number | string; nginx?: NginxKind }) {
  useAgent(agent);
  const [streamParam, setStreamParam] = useParam('stream', 'all');
  const streams = nginx ? (nginx.kind === 'access' ? ['all', '4xx', '5xx'] : ['all', 'err']) : ['all', 'out', 'err'];
  const stream = streams.includes(streamParam) ? streamParam : 'all';
  const setStream = (v: string) => setStreamParam(v);
  const [q, setQParam] = useParam('logq');
  const setQ = (v: string) => setQParam(v);
  const [paused, setPaused] = useState<LogLine[] | null>(null);
  const [clearedAt, setClearedAt] = useState(-1); // lines up to this time are hidden (the "earlier" ones too)
  const [gaps, setGaps] = useState<Map<LogLine | null, number>>(new Map()); // Enter: blank lines after a line
  const [open, setOpen] = useState<Set<LogLine>>(new Set());
  const [following, setFollowing] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastCount = useRef(0);

  useEffect(() => {
    agent.followLogs(svcKey);
    setClearedAt(-1);
    setGaps(new Map());
    setOpen(new Set());
    return () => agent.followLogs(null);
  }, [agent, svcKey]);

  const source = paused ?? agent.logs;
  const lines = useMemo(() => {
    const needle = q.toLowerCase();
    return source.filter((l) => {
      if (clearedAt >= 0 && (l.old || l.ts <= clearedAt)) return false;
      if (stream === '4xx' || stream === '5xx') {
        if (String(parse(l).status)[0] !== stream[0]) return false;
      } else if (stream !== 'all' && (stream === 'err') !== l.err) return false;
      return !needle || parse(l).text.toLowerCase().includes(needle);
    });
  }, [source, stream, q, clearedAt]);

  // follow the newest line while at the bottom; count what arrives while scrolled up
  useEffect(() => {
    const el = box.current;
    const added = Math.max(0, lines.length - lastCount.current);
    lastCount.current = lines.length;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (added) setUnseen((n) => n + added);
  }, [lines, gaps]);

  const toBottom = () => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    setFollowing(true);
    setUnseen(0);
  };

  const clear = () => {
    setClearedAt(source.reduce((m, l) => Math.max(m, l.ts), 0));
    setGaps(new Map());
    setOpen(new Set());
    requestAnimationFrame(toBottom);
  };

  const gap = () => {
    const after = lines.length ? lines[lines.length - 1] : null;
    setGaps((g) => new Map(g).set(after, (g.get(after) ?? 0) + 1));
    stick.current = true;
    setFollowing(true);
  };

  const toggle = useMemo(
    () => (l: LogLine) =>
      setOpen((s) => {
        const n = new Set(s);
        if (n.has(l)) n.delete(l);
        else n.add(l);
        return n;
      }),
    [],
  );

  const blank = (n: number, key: string) => Array.from({ length: n }, (_, i) => <div key={`${key}-${i}`} className="l gap" />);

  return (
    <div>
      <Group justify="space-between" mb="xs">
        <Text fw={600} size="sm">
          Logs {paused ? '(paused)' : following ? '(live)' : '(live, scrolled up)'}
        </Text>
        <Group gap="xs">
          <TextInput size="xs" placeholder="Filter lines" leftSection={<IconSearch size={14} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} w={200} />
          <SegmentedControl
            size="xs"
            value={stream}
            onChange={setStream}
            data={
              nginx
                ? nginx.kind === 'access'
                  ? [
                      { value: 'all', label: 'All' },
                      { value: '4xx', label: '4xx' },
                      { value: '5xx', label: '5xx' },
                    ]
                  : [
                      { value: 'all', label: 'All' },
                      { value: 'err', label: 'Errors' },
                    ]
                : [
                    { value: 'all', label: 'All' },
                    { value: 'out', label: 'stdout' },
                    { value: 'err', label: 'stderr' },
                  ]
            }
          />
          <Button size="xs" variant="default" leftSection={<IconClearAll size={14} />} onClick={clear}>
            Clear
          </Button>
          <Button size="xs" variant="default" leftSection={paused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />} onClick={() => setPaused(paused ? null : agent.logs)}>
            {paused ? 'Resume' : 'Pause'}
          </Button>
        </Group>
      </Group>
      <div style={{ position: 'relative' }}>
        <div
          ref={box}
          className="logs"
          tabIndex={0}
          style={{ height }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            stick.current = atBottom;
            if (atBottom !== following) setFollowing(atBottom);
            if (atBottom) setUnseen(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              gap();
            } else if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === 'l' && e.ctrlKey)) {
              e.preventDefault();
              clear();
            } else if (e.key === 'End') toBottom();
          }}
        >
          {blank(gaps.get(null) ?? 0, 'top')}
          {!lines.length && !gaps.size && (
            <div className="l hint">{clearedAt >= 0 ? 'Cleared. New lines show here.' : agent.logs.length ? 'No lines match.' : 'Waiting for log lines…'}</div>
          )}
          {lines.map((l, i) => (
            <div key={i}>
              <Row l={l} q={q} open={open.has(l)} toggle={toggle} />
              {blank(gaps.get(l) ?? 0, `g${i}`)}
            </div>
          ))}
        </div>
        {!following && (
          <Button size="compact-xs" radius="xl" leftSection={<IconArrowDown size={12} />} onClick={toBottom} style={{ position: 'absolute', right: 18, bottom: 10 }}>
            {unseen ? `${unseen} new line${unseen > 1 ? 's' : ''}` : 'Latest'}
          </Button>
        )}
      </div>
      <Text size="xs" c="dimmed" mt={4}>
        Click the logs, then <Kbd size="xs">Enter</Kbd> for a gap, <Kbd size="xs">⌘K</Kbd> to clear, <Kbd size="xs">End</Kbd> for the latest. Click a JSON line to open it. Passwords and
        tokens are masked by the agent; older logs stay{' '}
        {nginx ? 'in the rotated files next to this one (.1, .gz)' : agent.services[svcKey]?.source === 'docker' ? 'with Docker' : "in pm2's log files"} on the server.
      </Text>
    </div>
  );
}
