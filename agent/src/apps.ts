// Create and change services from the page (admins only):
//   pm2:    a new app, or an app's name, script, folder, arguments, instances and env vars. A change is applied as
//           delete + start with the new settings (a restart), then `pm2 save` so a reboot brings back the new ones.
//           What Hostlens set is kept in <data-dir>/apps/<name>.json: the app's own env vars, apart from the
//           environment of the shell that started pm2 (which pm2 mixes into every app).
//   Docker: rename any container; for compose containers, env vars in an override file in <data-dir>/compose/
//           (the project's own files are never written), then `docker compose ... up -d` of that one service.
//           `docker compose up -d` of a compose file, to start a project.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Docker } from './docker.js';
import type { Pm2, Pm2App } from './pm2.js';

export interface AppConfig {
  name: string;
  script: string;
  cwd: string;
  args: string; // one string, split on spaces (quotes keep spaces)
  interpreter: string; // '' = pm2 decides (node for .js)
  instances: number; // 0 = one per CPU (cluster)
  execMode: 'fork' | 'cluster';
  maxMemory: string; // '' or like 500M
  env: Record<string, string>;
}

const NAME_RE = /^[A-Za-z0-9._:@-]{1,60}$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// never an app's own setting: pm2's and npm's, and what every shell has
const SHELLISH = /^(PM2_|pm_|npm_|NODE_APP_INSTANCE$|unique_id$|INIT_CWD$|COLOR$|EDITOR$|NODE$|_$|OLDPWD$|PWD$|SHLVL$|HOME$|PATH$|USER$|LOGNAME$|SHELL$|LANG$|LC_|TERM|SSH_|XDG_|MAIL$|MOTD_SHOWN$|DBUS_|LS_COLORS$|LESS|SUDO_|HOSTNAME$)/;

const splitArgs = (s: string) => (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'));
const joinArgs = (a: unknown) => (Array.isArray(a) ? a.map((x) => (/\s/.test(String(x)) ? `"${x}"` : String(x))).join(' ') : typeof a === 'string' ? a : '');

const run = (cmd: string, args: string[], cwd?: string) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd, timeout: 10 * 60_000, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || stdout || err.message).trim().split('\n').slice(-8).join('\n'))) : resolve(stdout + stderr),
    ),
  );

export class Apps {
  private dir: string;
  private composeDir: string;
  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'apps');
    this.composeDir = path.join(dataDir, 'compose');
  }

  private recordOf(name: string): AppConfig | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${name}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  private keep(cfg: AppConfig, oldName?: string) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (oldName && oldName !== cfg.name) fs.rmSync(path.join(this.dir, `${oldName}.json`), { force: true });
    fs.writeFileSync(path.join(this.dir, `${cfg.name}.json`), JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 }); // env values: secrets
  }

  /** An app's settings as pm2 runs it; env = its own variables: Hostlens' record when it has one, else what is not
   *  the same in every pm2 app (pm2 gives each app the whole environment of the shell that started it). */
  describe(a: Pm2App, others: Pm2App[] = []): { config: AppConfig; inherited: string[]; recorded: boolean } {
    const e = a.pm2_env ?? {};
    const rec = this.recordOf(a.name);
    const all: Record<string, unknown> = e.env ?? {};
    let env: Record<string, string> = {};
    const peers = others.filter((o) => o.name !== a.name).map((o) => (o.pm2_env?.env ?? {}) as Record<string, unknown>);
    const shared = (k: string, v: unknown) =>
      peers.length ? peers.every((p) => p[k] !== undefined && String(p[k]) === String(v)) : process.env[k] !== undefined && process.env[k] === String(v);
    if (rec) env = rec.env;
    else
      for (const [k, v] of Object.entries(all)) {
        if (SHELLISH.test(k) || k === a.name || typeof v === 'object' || others.some((o) => o.name === k)) continue;
        if (shared(k, v)) continue; // the shell's
        env[k] = String(v);
      }
    const inherited = Object.keys(all).filter((k) => !(k in env) && k !== a.name && !/^(pm_|unique_id$)/.test(k)).sort();
    const mode = String(e.exec_mode ?? 'fork_mode').replace('_mode', '') === 'cluster' ? 'cluster' : 'fork';
    const interp = String(e.exec_interpreter ?? '');
    return {
      recorded: !!rec,
      inherited,
      config: {
        name: a.name,
        script: String(e.pm_exec_path ?? ''),
        cwd: String(e.pm_cwd ?? ''),
        args: joinArgs(e.args),
        interpreter: interp === 'node' || interp === 'none' ? (rec?.interpreter ?? (interp === 'none' ? 'none' : '')) : interp,
        instances: mode === 'cluster' ? Number(e.instances) || 0 : 1,
        execMode: mode,
        maxMemory: e.max_memory_restart ? `${Math.round(Number(e.max_memory_restart) / 1048576)}M` : '',
        env: Object.fromEntries(Object.entries(env).sort(([x], [y]) => x.localeCompare(y))),
      },
    };
  }

  static check(c: AppConfig): AppConfig {
    const cfg: AppConfig = {
      name: String(c.name ?? '').trim(),
      script: String(c.script ?? '').trim(),
      cwd: String(c.cwd ?? '').trim(),
      args: String(c.args ?? '').trim(),
      interpreter: String(c.interpreter ?? '').trim(),
      instances: Math.max(0, Math.min(64, Math.round(Number(c.instances) || 0))),
      execMode: c.execMode === 'cluster' ? 'cluster' : 'fork',
      maxMemory: String(c.maxMemory ?? '').trim().toUpperCase(),
      env: {},
    };
    if (!NAME_RE.test(cfg.name)) throw new Error('a name is 1-60 letters, digits or . _ : @ -');
    if (!cfg.cwd || !path.isAbsolute(cfg.cwd) || !fs.statSync(cfg.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the folder ${cfg.cwd || '(empty)'} does not exist on the server`);
    if (!cfg.script) throw new Error('the script is empty');
    const scriptPath = path.resolve(cfg.cwd, cfg.script);
    // a script can also be a command on PATH (bun, python3 ...) when an interpreter is "none"
    if (!fs.existsSync(scriptPath) && cfg.interpreter !== 'none') throw new Error(`no file ${scriptPath} on the server`);
    if (cfg.interpreter && !/^[A-Za-z0-9._/-]+$/.test(cfg.interpreter)) throw new Error('an interpreter is one program, like node, bun or python3');
    if (cfg.maxMemory && !/^\d+[KMG]$/.test(cfg.maxMemory)) throw new Error('memory limit: a number with K, M or G, like 500M');
    if (cfg.execMode === 'fork') cfg.instances = 1;
    for (const [k, v] of Object.entries(c.env ?? {})) {
      if (!ENV_RE.test(k)) throw new Error(`"${k}" is not an env var name (letters, digits, _; not starting with a digit)`);
      cfg.env[k] = String(v);
    }
    return cfg;
  }

  private toPm2(c: AppConfig): Record<string, unknown> {
    return {
      name: c.name,
      script: c.script,
      cwd: c.cwd,
      args: splitArgs(c.args),
      ...(c.interpreter ? { interpreter: c.interpreter } : {}),
      exec_mode: c.execMode,
      instances: c.execMode === 'cluster' ? c.instances || 'max' : 1,
      ...(c.maxMemory ? { max_memory_restart: c.maxMemory } : {}),
      env: c.env,
    };
  }

  /** New app (from = null) or a change to one (delete + start; the old settings come back if the new start fails). */
  async savePm2(pm2: Pm2, apps: Pm2App[], from: Pm2App | null, input: AppConfig): Promise<{ changed: string[] }> {
    const cfg = Apps.check(input);
    if ((!from || from.name !== cfg.name) && apps.some((a) => a.name === cfg.name)) throw new Error(`pm2 has an app named ${cfg.name} already`);
    if (from && process.env.pm_id !== undefined && apps.filter((a) => a.name === from.name).some((a) => a.pm_id === Number(process.env.pm_id)))
      throw new Error('this is the Hostlens agent itself: change it on the server');
    if (!from) {
      await pm2.start(this.toPm2(cfg));
      this.keep(cfg);
      await pm2.dump().catch(() => {});
      return { changed: ['created'] };
    }
    const before = this.describe(from, apps).config;
    const changed: string[] = (Object.keys(cfg) as (keyof AppConfig)[]).filter((k) => JSON.stringify(cfg[k]) !== JSON.stringify(before[k]));
    if (changed.includes('env')) {
      const keys = new Set([...Object.keys(cfg.env), ...Object.keys(before.env)]);
      changed.splice(changed.indexOf('env'), 1, ...[...keys].filter((k) => cfg.env[k] !== before.env[k]).map((k) => `env ${k}`));
    }
    if (!changed.length) return { changed };
    const ids = apps.filter((a) => a.name === from.name).map((a) => a.pm_id);
    for (const id of ids) await pm2.delete(id);
    try {
      await pm2.start(this.toPm2(cfg));
    } catch (e) {
      await pm2.start(this.toPm2(before)).catch(() => {});
      throw new Error(`pm2 could not start it with the new settings, the old ones are back: ${(e as Error).message}`);
    }
    this.keep(cfg, from.name);
    await pm2.dump().catch(() => {});
    return { changed };
  }

  async deletePm2(pm2: Pm2, apps: Pm2App[], name: string) {
    if (process.env.pm_id !== undefined && apps.some((a) => a.name === name && a.pm_id === Number(process.env.pm_id))) throw new Error('this is the Hostlens agent itself: remove it on the server');
    const ids = apps.filter((a) => a.name === name).map((a) => a.pm_id);
    if (!ids.length) throw new Error(`no pm2 app ${name}`);
    for (const id of ids) await pm2.delete(id);
    fs.rmSync(path.join(this.dir, `${name}.json`), { force: true });
    await pm2.dump().catch(() => {});
  }

  // ---- Docker

  private overrideFile(project: string) {
    return path.join(this.composeDir, `${project}.override.yaml`);
  }

  private overrides(project: string): Record<string, Record<string, string>> {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.composeDir, `${project}.json`), 'utf8'));
    } catch {
      return {};
    }
  }

  async describeDocker(docker: Docker, id: string) {
    const c = await docker.inspectRaw(id);
    const labels: Record<string, string> = c?.Config?.Labels ?? {};
    const project = labels['com.docker.compose.project'] ?? '';
    const service = labels['com.docker.compose.service'] ?? '';
    const imageEnv = new Set(await docker.imageEnv(c?.Config?.Image ?? c?.Image));
    const env: Record<string, string> = {};
    for (const kv of (c?.Config?.Env ?? []) as string[]) {
      if (imageEnv.has(kv)) continue; // set by the image, not by this container
      const i = kv.indexOf('=');
      env[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return {
      name: String(c?.Name ?? '').replace(/^\//, ''),
      image: c?.Config?.Image ?? '',
      env,
      compose: project
        ? {
            project,
            service,
            workingDir: labels['com.docker.compose.project.working_dir'] ?? '',
            files: (labels['com.docker.compose.project.config_files'] ?? '').split(',').filter((f) => f && f !== this.overrideFile(project)), // compose lists Hostlens' own file too
            override: this.overrides(project)[service] ?? {},
            overrideFile: this.overrideFile(project),
          }
        : null,
    };
  }

  /** Env vars for one compose service, in Hostlens' override file; then that service is recreated. */
  async dockerEnv(docker: Docker, id: string, env: Record<string, string>) {
    const d = await this.describeDocker(docker, id);
    if (!d.compose) throw new Error('only containers from docker compose can get env vars here (others would have to be created again by hand)');
    for (const k of Object.keys(env)) if (!ENV_RE.test(k)) throw new Error(`"${k}" is not an env var name`);
    const { project, service, workingDir, files } = d.compose;
    for (const f of files) if (!fs.existsSync(f)) throw new Error(`the compose file ${f} is not on this server (any more)`);
    const all = this.overrides(project);
    if (Object.keys(env).length) all[service] = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)]));
    else delete all[service];
    fs.mkdirSync(this.composeDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(this.composeDir, `${project}.json`), JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
    // JSON strings are valid YAML double-quoted strings
    const yaml = [
      `# Written by Hostlens: env vars set from its page for compose project ${project}.`,
      `# Used by Hostlens as an extra -f file; when you run docker compose yourself, add -f ${this.overrideFile(project)}`,
      `# or move these values into your own compose file.`,
      'services:',
      ...Object.entries(all).flatMap(([svc, e]) => [`  ${JSON.stringify(svc)}:`, '    environment:', ...Object.entries(e).map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)]),
      ...(Object.keys(all).length ? [] : ['  {}']),
    ].join('\n');
    fs.writeFileSync(this.overrideFile(project), yaml.replace('services:\n  {}', 'services: {}') + '\n', { mode: 0o600 });
    const args = ['compose', '-p', project, '--project-directory', workingDir, ...files.flatMap((f) => ['-f', f]), ...(Object.keys(all).length ? ['-f', this.overrideFile(project)] : []), 'up', '-d', '--no-deps', '--force-recreate', service];
    return run('docker', args, workingDir);
  }

  async rename(docker: Docker, id: string, name: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error('a container name is letters, digits, _ . - (starting with a letter or digit)');
    await docker.rename(id, name);
  }

  /** docker compose up -d for a compose file on this server. */
  async composeUp(file: string) {
    if (!path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`no file ${file} on the server`);
    if (!/\.(ya?ml)$/.test(file)) throw new Error('a compose file ends in .yml or .yaml');
    return run('docker', ['compose', '-f', file, 'up', '-d'], path.dirname(file));
  }
}
