// Who changed what: every change made on this agent (restart, settings, nginx ...) by a hub's user goes to the hub
// as an audit row (feed.ts), with who and what. Never passwords or env values (only env names).

export const CHANGES = new Set([
  'action', 'app-save', 'app-delete', 'docker-rename', 'docker-remove', 'docker-env', 'compose-up', 'watch-set', 'scan', 'requests-import',
  'nginx-archive', 'nginx-restore', 'nginx-reload', 'nginx-logformat', 'download', 'read',
]);
const SECRET = new Set(['password', 'key', 'session', 'ticket']);

/** The request without secrets: env values become their names. */
export function cleanRequest(m: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === 'id' || k === 't') continue;
    if (SECRET.has(k)) out[k] = '***';
    else if (k === 'env' && v && typeof v === 'object') out.env = Object.keys(v);
    else if (k === 'config' && v && typeof v === 'object') {
      const c = v as Record<string, unknown>;
      out.config = { ...c, env: c.env && typeof c.env === 'object' ? Object.keys(c.env) : undefined };
    } else out[k] = typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v;
  }
  return out;
}
