// How a log line is shown: terminal colours (ANSI SGR codes) as colours, JSON as readable fields.
import type { ReactNode } from 'react';

// ---------- colours ----------

export interface Seg {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

// a terminal palette that reads well on the log pane's dark background
const BASE = ['#3b4048', '#f0736f', '#8fd16a', '#e6c463', '#6cb6ff', '#d38aea', '#5fd3d8', '#d7dce2'];
const BRIGHT = ['#7d8590', '#ff9a96', '#b3ef8e', '#f6dc85', '#9cd0ff', '#e7b0f7', '#8ef0f2', '#ffffff'];

function color256(n: number): string {
  if (n < 8) return BASE[n];
  if (n < 16) return BRIGHT[n - 8];
  if (n < 232) {
    const v = [0, 95, 135, 175, 215, 255];
    const i = n - 16;
    return `rgb(${v[Math.floor(i / 36)]},${v[Math.floor(i / 6) % 6]},${v[i % 6]})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[([0-9;]*)m/g;

export const plain = (s: string) => s.replace(SGR, '');

/** Splits a line at its colour codes into styled pieces. */
export function parseAnsi(line: string): Seg[] {
  const out: Seg[] = [];
  let st: Omit<Seg, 'text'> = {};
  let last = 0;
  SGR.lastIndex = 0;
  for (let m = SGR.exec(line); m; m = SGR.exec(line)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), ...st });
    last = SGR.lastIndex;
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
    st = { ...st };
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) st = {};
      else if (c === 1) st.bold = true;
      else if (c === 2) st.dim = true;
      else if (c === 3) st.italic = true;
      else if (c === 4) st.underline = true;
      else if (c === 22) st.bold = st.dim = false;
      else if (c === 23) st.italic = false;
      else if (c === 24) st.underline = false;
      else if (c >= 30 && c <= 37) st.fg = BASE[c - 30];
      else if (c >= 90 && c <= 97) st.fg = BRIGHT[c - 90];
      else if (c === 39) st.fg = undefined;
      else if (c >= 40 && c <= 47) st.bg = BASE[c - 40];
      else if (c >= 100 && c <= 107) st.bg = BRIGHT[c - 100];
      else if (c === 49) st.bg = undefined;
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) {
        st[c === 38 ? 'fg' : 'bg'] = color256(codes[i + 2] ?? 0);
        i += 2;
      } else if ((c === 38 || c === 48) && codes[i + 1] === 2) {
        st[c === 38 ? 'fg' : 'bg'] = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`;
        i += 4;
      }
    }
  }
  if (last < line.length) out.push({ text: line.slice(last), ...st });
  return out;
}

/** Marks every match of q (case-insensitive) inside a piece of text. */
export function marked(text: string, q: string): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) {
    parts.push(text.slice(from, i), <mark key={i}>{text.slice(i, i + needle.length)}</mark>);
    from = i + needle.length;
  }
  if (!parts.length) return text;
  parts.push(text.slice(from));
  return parts;
}

export function Ansi({ segs, q }: { segs: Seg[]; q: string }) {
  return (
    <>
      {segs.map((s, i) =>
        s.fg || s.bg || s.bold || s.dim || s.italic || s.underline ? (
          <span
            key={i}
            style={{
              color: s.fg,
              background: s.bg,
              fontWeight: s.bold ? 700 : undefined,
              opacity: s.dim ? 0.65 : undefined,
              fontStyle: s.italic ? 'italic' : undefined,
              textDecoration: s.underline ? 'underline' : undefined,
            }}
          >
            {marked(s.text, q)}
          </span>
        ) : (
          <span key={i}>{marked(s.text, q)}</span>
        ),
      )}
    </>
  );
}

// ---------- JSON ----------

export interface JsonPart {
  prefix: string; // text before the JSON (may hold colour codes)
  value: Record<string, unknown>;
}

/** The JSON object a line ends with (a whole-line JSON log, or "[time] INFO: msg {...}"), if any. */
export function findJson(line: string): JsonPart | null {
  const p = plain(line).trimEnd();
  if (!p.endsWith('}')) return null;
  // try the first few "{" from the left: the outermost object is usually the first one that parses to the end
  let tries = 0;
  for (let i = p.indexOf('{'); i >= 0 && tries < 4; i = p.indexOf('{', i + 1), tries++) {
    try {
      const v = JSON.parse(p.slice(i));
      if (v && typeof v === 'object' && !Array.isArray(v)) return { prefix: i ? prefixOf(line, i) : '', value: v };
    } catch {}
  }
  return null;
}

/** The first n visible characters of a line, with their colour codes. */
function prefixOf(line: string, n: number): string {
  let seen = 0;
  SGR.lastIndex = 0;
  let out = '';
  let last = 0;
  for (let m = SGR.exec(line); m; m = SGR.exec(line)) {
    const chunk = line.slice(last, m.index);
    if (seen + chunk.length >= n) return out + chunk.slice(0, n - seen);
    out += chunk + m[0];
    seen += chunk.length;
    last = SGR.lastIndex;
  }
  return out + line.slice(last, last + (n - seen));
}

// pino numbers, and the usual names
const LEVELS: Record<string, { label: string; color: string }> = {
  '10': { label: 'TRACE', color: BRIGHT[0] },
  '20': { label: 'DEBUG', color: BASE[6] },
  '30': { label: 'INFO', color: BASE[2] },
  '40': { label: 'WARN', color: BASE[3] },
  '50': { label: 'ERROR', color: BASE[1] },
  '60': { label: 'FATAL', color: BRIGHT[1] },
  trace: { label: 'TRACE', color: BRIGHT[0] },
  debug: { label: 'DEBUG', color: BASE[6] },
  info: { label: 'INFO', color: BASE[2] },
  warn: { label: 'WARN', color: BASE[3] },
  warning: { label: 'WARN', color: BASE[3] },
  error: { label: 'ERROR', color: BASE[1] },
  fatal: { label: 'FATAL', color: BRIGHT[1] },
};

const MSG_KEYS = ['msg', 'message'];
const LEVEL_KEYS = ['level', 'lvl', 'severity'];
const QUIET_KEYS = new Set(['time', 'timestamp', 'ts', '@timestamp', 'pid', 'hostname', 'v']);

export const levelOf = (v: Record<string, unknown>) => {
  for (const k of LEVEL_KEYS) if (v[k] !== undefined) return LEVELS[String(v[k]).toLowerCase()];
  return undefined;
};

const short = (x: unknown) => {
  const s = typeof x === 'string' ? x : JSON.stringify(x);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
};

/** One line: LEVEL message key=value key=value (time, pid and hostname left out). */
export function JsonSummary({ part, q }: { part: JsonPart; q: string }) {
  const v = part.value;
  const level = levelOf(v);
  const msgKey = MSG_KEYS.find((k) => typeof v[k] === 'string');
  const rest = Object.entries(v).filter(([k]) => k !== msgKey && !LEVEL_KEYS.includes(k) && !QUIET_KEYS.has(k));
  return (
    <>
      {part.prefix && <Ansi segs={parseAnsi(part.prefix)} q={q} />}
      {level && (
        <span style={{ color: level.color, fontWeight: 700 }}>
          {level.label}
          {'  '}
        </span>
      )}
      {msgKey && <span className="j-msg">{marked(v[msgKey] as string, q)} </span>}
      {rest.map(([k, x]) => (
        <span key={k} className="j-kv">
          {' '}
          <span className="j-key">{marked(k, q)}</span>=<span className={`j-${typeof x === 'object' ? 'obj' : typeof x}`}>{marked(short(x), q)}</span>
        </span>
      ))}
    </>
  );
}

/** The whole object, indented, coloured by type. */
export function JsonTree({ value }: { value: unknown }) {
  const json = JSON.stringify(value, null, 2);
  const parts: ReactNode[] = [];
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let last = 0;
  for (let m = re.exec(json); m; m = re.exec(json)) {
    parts.push(json.slice(last, m.index));
    if (m[1] && m[2]) parts.push(<span key={m.index} className="j-key">{m[1]}</span>, m[2]);
    else if (m[1]) parts.push(<span key={m.index} className="j-string">{m[1]}</span>);
    else if (m[3]) parts.push(<span key={m.index} className="j-boolean">{m[3]}</span>);
    else parts.push(<span key={m.index} className="j-number">{m[4]}</span>);
    last = re.lastIndex;
  }
  parts.push(json.slice(last));
  return <div className="j-tree">{parts}</div>;
}
