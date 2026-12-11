// Colours for the file preview, by language (highlight.js, loaded only when a file is opened). The text comes back
// as HTML that highlight.js escaped itself, cut into lines with the open <span>s closed and opened again on each line.
import type { HLJSApi, LanguageFn } from 'highlight.js';

const LANGS: Record<string, () => Promise<{ default: LanguageFn }>> = {
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  json: () => import('highlight.js/lib/languages/json'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  bash: () => import('highlight.js/lib/languages/bash'),
  python: () => import('highlight.js/lib/languages/python'),
  go: () => import('highlight.js/lib/languages/go'),
  rust: () => import('highlight.js/lib/languages/rust'),
  java: () => import('highlight.js/lib/languages/java'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  dart: () => import('highlight.js/lib/languages/dart'),
  php: () => import('highlight.js/lib/languages/php'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  sql: () => import('highlight.js/lib/languages/sql'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  scss: () => import('highlight.js/lib/languages/scss'),
  ini: () => import('highlight.js/lib/languages/ini'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  lua: () => import('highlight.js/lib/languages/lua'),
  diff: () => import('highlight.js/lib/languages/diff'),
  properties: () => import('highlight.js/lib/languages/properties'),
};

const BY_EXT: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  json: 'json', jsonc: 'json', json5: 'json', map: 'json', yml: 'yaml', yaml: 'yaml', sh: 'bash', bash: 'bash', zsh: 'bash', py: 'python',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', dart: 'dart', php: 'php', rb: 'ruby', sql: 'sql', md: 'markdown',
  xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml', plist: 'xml', css: 'css', scss: 'scss', ini: 'ini', toml: 'ini', cfg: 'ini', cnf: 'ini',
  service: 'ini', timer: 'ini', socket: 'ini', properties: 'properties', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', lua: 'lua',
  diff: 'diff', patch: 'diff', example: 'bash', sample: 'bash',
};

/** The language for a file, from its name and folder; null for plain text. */
export function languageOf(path: string): string | null {
  const name = path.split('/').pop() ?? '';
  const lower = name.toLowerCase();
  if (/^dockerfile/.test(lower) || lower.endsWith('.dockerfile')) return 'dockerfile';
  if (lower === 'makefile' || lower.endsWith('.mk')) return 'makefile';
  if (/^\.env(\.|$)/.test(lower) || /^\.(bashrc|profile|bash_profile|zshrc)$/.test(lower)) return 'bash';
  if (path.startsWith('/etc/nginx/') || lower === 'nginx.conf' || (lower.endsWith('.conf') && /nginx|sites-(enabled|available)/.test(path))) return 'nginx';
  if (lower.endsWith('.conf')) return 'ini';
  if (/^(package-lock|composer)\.json$/.test(lower)) return 'json';
  const ext = lower.includes('.') ? lower.split('.').pop()! : '';
  return BY_EXT[ext] ?? null;
}

let core: Promise<HLJSApi> | null = null;
const loaded = new Set<string>();

/** The text as HTML lines with colours, or null (unknown language, too big, or it failed). */
export async function highlight(text: string, lang: string | null): Promise<string[] | null> {
  if (!lang || !LANGS[lang] || text.length > 400_000) return null;
  try {
    core ??= import('highlight.js/lib/core').then((m) => m.default);
    const hljs = await core;
    if (!loaded.has(lang)) {
      hljs.registerLanguage(lang, (await LANGS[lang]()).default);
      loaded.add(lang);
    }
    return splitLines(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
  } catch {
    return null;
  }
}

/** HTML from highlight.js cut at each newline; spans open across a newline are closed and opened again. */
function splitLines(html: string): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let line = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) {
    if (m[1]) {
      open.push(m[1]);
      line += m[1];
    } else if (m[2]) {
      open.pop();
      line += m[2];
    } else if (m[3]) {
      out.push(line + '</span>'.repeat(open.length));
      line = open.join('');
    } else line += m[4];
  }
  out.push(line + '</span>'.repeat(open.length));
  return out;
}
