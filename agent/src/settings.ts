// The agent's settings file: <data-dir>/hostlens.conf (~/.hostlens/hostlens.conf), one "key = value" per line,
// # comments. The keys are the command-line flags without "--"; a flag given on the command line wins over the file.
//
//   files = /
//   actions = on
//   nginx = off          (any of pm2, docker, nginx, scan, requests, redact, system: off turns it off)
import fs from 'node:fs';
import path from 'node:path';

export const SETTINGS_FILE = 'hostlens.conf';

// value: takes a value; switch: on / off; both: a value, or off
const KEYS: Record<string, 'value' | 'switch' | 'both'> = {
  interval: 'value', 'disk-every': 'value', 'public-ip': 'value', files: 'value', 'buffer-days': 'value', 'buffer-mb': 'value',
  pm2: 'both', docker: 'both', nginx: 'both', scan: 'both',
  requests: 'switch', redact: 'switch', system: 'switch', actions: 'switch',
};
// settings of older agents (own port, users, history): read past with a note, not an error
export const OBSOLETE = new Set(['port', 'host', 'public-url', 'ui', 'origin', 'login', 'keep-raw', 'keep', 'keep-hourly', 'keep-daily', 'history', 'prompt']);
const ON = /^(on|yes|true|1)$/i;
const OFF = /^(off|no|false|0)$/i;

export interface Settings {
  file: string;
  exists: boolean;
  values: Record<string, string>;
}

export function readSettings(dataDir: string): Settings {
  const file = path.join(dataDir, SETTINGS_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { file, exists: false, values: {} };
  }
  const values: Record<string, string> = {};
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) return;
    const m = /^([a-z][a-z0-9-]*)\s*[=:]\s*(.*)$/.exec(line);
    if (!m) throw new Error(`${file} line ${i + 1}: not "key = value": ${raw.trim()}`);
    const [, key, v] = m;
    const value = v.replace(/^(["'])(.*)\1$/, '$2').trim();
    if (OBSOLETE.has(key)) {
      console.log(`${file} line ${i + 1}: "${key}" is not used any more (the agent has no port, users or history): it can go`);
      return;
    }
    const kind = KEYS[key];
    if (!kind) throw new Error(`${file} line ${i + 1}: unknown setting "${key}" (the keys are: ${Object.keys(KEYS).join(', ')})`);
    if (kind === 'switch' && !ON.test(value) && !OFF.test(value)) throw new Error(`${file} line ${i + 1}: ${key} is on or off`);
    values[key] = value;
  });
  return { file, exists: true, values };
}

/** Put the file's settings into the flags, under any the command line already set. */
export function applySettings(s: Settings, flags: Record<string, string | boolean>) {
  for (const [key, value] of Object.entries(s.values)) {
    if (key in flags || `no-${key}` in flags) continue; // the command line wins
    const kind = KEYS[key];
    if (OFF.test(value) && kind !== 'value') flags[key === 'actions' ? '__actions-off' : `no-${key}`] = true;
    else if (ON.test(value) && kind !== 'value') {
      if (key === 'actions') flags.actions = true;
    } else flags[key] = value;
  }
}

/** A new settings file: the flags given, everything else as comments with its default. */
export function settingsTemplate(flags: Record<string, string | boolean>) {
  const v = (k: string, d: string) => {
    if (typeof flags[k] === 'string') return `${k} = ${flags[k]}`;
    if (flags[k] === true) return `${k} = on`;
    if (flags[`no-${k}`]) return `${k} = off`;
    return `# ${k} = ${d}`;
  };
  return `# Hostlens agent settings. One "key = value" per line; a command-line flag (--key value) wins over this file.
# Read when the agent starts: restart it after a change (pm2 restart hostlens).

# what it shows
${v('pm2', 'on                    # off, or the pm2 package folder when it is not found by itself')}
${v('docker', 'on                 # off, or the Docker socket')}
${v('nginx', 'on                  # off, or the path of nginx.conf')}
${v('system', 'on                 # systemd services and processes mapped by a rule')}
${v('files', '/                   # the file browser for these folders (comma separated); off when not set')}
${v('public-ip', '34.0.0.1        # this server\'s public address, for the nginx "domain points here" check')}

# changes from the page
${v('actions', 'off               # restart / stop / start, and changing pm2 apps and containers')}

# readings (sent to the hub, which keeps the history)
${v('interval', '1000             # ms between reads of pm2 and the process table')}
${v('requests', 'on               # API request counts from the nginx access logs')}
${v('disk-every', '60             # seconds between disk readings')}
${v('scan', 'on                   # off, or the folders whose sizes are recorded every night')}

# while the hub cannot be reached, readings wait in <data-dir>/buffer (oldest dropped first)
${v('buffer-days', '1             # up to 7')}
${v('buffer-mb', '512')}

# other
${v('redact', 'on                 # off: log lines are sent without masking passwords and tokens')}
`;
}
