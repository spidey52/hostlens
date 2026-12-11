// Masks secrets in log lines before they leave the server.
const RULES: [RegExp, string][] = [
  // scheme://user:password@host  (database / redis / amqp URLs)
  [/\b([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)([^@\s]+)(@)/gi, '$1***$3'],
  // Authorization: Bearer xxx / Basic xxx
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/g, '$1 ***'],
  // password=..., "token": "...", api_key: ..., and env style names around them: DB_PASSWORD=, JWT_SECRET_KEY:
  [/\b([\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization)[\w.-]*)(["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi, '$1$2***'],
];

export const redact = (line: string) => RULES.reduce((s, [re, to]) => s.replace(re, to), line);

/**
 * Terminal control sequences other than colours (cursor moves, clear line, window titles...): junk in a browser.
 * Colour codes (ESC [ ... m) stay: the UI shows them as colours.
 */
export const stripControls = (line: string) =>
  line
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC: ESC ] ... BEL
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-ln-~]/g, '') // CSI except "m"
    .replace(/\x1b[@-Z\\-_]/g, '') // other two-byte escapes
    .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g, ''); // other control characters (ESC itself stays, for colours)
