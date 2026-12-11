// The file browser: read only, and off unless the agent is started with --files <folders> (e.g. --files / for the
// whole server). It sees what the agent's own user may read. Never shown, whatever the folder: files that usually hold
// secrets (.env, keys and certificates, ~/.ssh, cloud and registry credentials, shell histories, pm2's dump of every
// app's environment) and this agent's own data folder (hub key, buffer, app settings); /proc, /sys and /dev are left out (a process's
// environment is readable there). Text previews have passwords and tokens masked; a download is the file as it is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderSize } from './disk.js';

export interface Entry {
  name: string;
  type: 'dir' | 'file' | 'link' | 'other';
  size: number;
  mtime: number;
  mode: string; // rwxr-x---
  owner: string;
  target?: string; // a link's target
  dir?: boolean; // a link to a folder
  secret?: boolean; // never opened (see SECRET)
  denied?: boolean; // the agent's user may not read it
}

const MAX_ENTRIES = 5000;
const PREVIEW = 512 * 1024;
const MAX_IMAGE = 3 << 20;
const MAX_DOWNLOAD = 10 << 20;
const OFF_LIMITS = ['/proc', '/sys', '/dev', '/run/secrets'];
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

// names (of a file or of any folder on the way) that are never opened
const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store']);
const SECRET_FILES = [
  /^\.env$/,
  /^\.env\.(?!example$|sample$|template$|dist$)/,
  /\.env$/,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|gpg|asc)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/,
  /^(\.htpasswd|\.netrc|\.pgpass|\.npmrc|\.yarnrc|\.pypirc|\.git-credentials|\.my\.cnf|\.vault-token|shadow|gshadow|shadow-|gshadow-)$/,
  /history$/i, // .bash_history, .psql_history, .node_repl_history ...
  /^dump\.pm2/, // pm2 saves every app's environment there
  /^(credentials|credentials\.json|service[-_]?account.*\.json|secrets?\.(json|ya?ml|toml))$/i,
];

// whatever the name: a private key (PEM) or a cloud service-account key file
const SECRET_TEXT = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|"private_key"\s*:|"type"\s*:\s*"service_account"/;
const holdsSecret = (buf: Buffer) => SECRET_TEXT.test(buf.toString('latin1'));
const SECRET_TEXT_ERR = 'not shown: this file holds a private key';

export const isSecretName = (name: string) => SECRET_DIRS.has(name) || SECRET_FILES.some((re) => re.test(name));

const modeString = (m: number) => ['r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x'].map((c, i) => (m & (1 << (8 - i)) ? c : '-')).join('');

let owners: Map<number, string> | null = null;
const ownerName = (uid: number) => {
  if (!owners) {
    owners = new Map();
    try {
      for (const l of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
        const [name, , id] = l.split(':');
        if (name && id) owners.set(Number(id), name);
      }
    } catch {}
  }
  if (!owners.has(uid) && uid === process.getuid?.()) owners.set(uid, os.userInfo().username); // macOS keeps users outside /etc/passwd
  return owners.get(uid) ?? String(uid);
};

/** The real path (links resolved), or the path as given when it cannot be resolved. */
const realOr = (p: string) => {
  try {
    return fs.realpathSync(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
};

export class Files {
  private roots: string[];
  private hidden: string[];

  constructor(roots: string[], hidden: string[], private prep: (line: string) => string) {
    // real paths on both sides: a data folder or root reached through a link is still matched
    this.roots = roots.map(realOr);
    this.hidden = hidden.map(realOr);
  }

  get rootList() {
    return this.roots;
  }

  /** The real path, if the browser may look at it: inside a root, not off limits, no secret name on the way. */
  private check(p: unknown): string {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('give a full path');
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(p)); // through links: a link cannot lead out
    } catch (e) {
      throw new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file or folder' : (e as Error).message);
    }
    const inside = (root: string) => real === root || real.startsWith(root === '/' ? '/' : `${root}/`);
    if (!this.roots.some(inside)) throw new Error(`outside the folders this agent shows (${this.roots.join(', ')})`);
    if (OFF_LIMITS.some((o) => real === o || real.startsWith(`${o}/`))) throw new Error(`${real} is not shown (process and device files)`);
    if (this.hidden.some((h) => real === h || real.startsWith(`${h}/`))) throw new Error("the agent's own data folder is not shown (hub key, buffer, app settings)");
    const parts = real.split('/').filter(Boolean);
    for (const part of parts) if (SECRET_DIRS.has(part)) throw new Error(`not shown: ${part} may hold secrets`);
    if (isSecretName(parts[parts.length - 1] ?? '')) throw new Error('not shown: this file may hold secrets');
    return real;
  }

  ls(p: unknown) {
    const dir = this.check(p);
    const st = fs.statSync(dir);
    if (!st.isDirectory()) throw new Error('not a folder');
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      throw new Error((e as NodeJS.ErrnoException).code === 'EACCES' ? "the agent's user may not read this folder" : (e as Error).message);
    }
    const total = names.length;
    names.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const entries: Entry[] = [];
    for (const d of names.slice(0, MAX_ENTRIES)) {
      const full = path.join(dir, d.name);
      const e: Entry = { name: d.name, type: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'link' : 'other', size: 0, mtime: 0, mode: '', owner: '' };
      try {
        const l = fs.lstatSync(full);
        e.size = l.size;
        e.mtime = l.mtimeMs;
        e.mode = modeString(l.mode);
        e.owner = ownerName(l.uid);
        if (e.type === 'link') {
          e.target = fs.readlinkSync(full);
          try {
            const t = fs.statSync(full);
            e.dir = t.isDirectory();
            if (!e.dir) e.size = t.size;
          } catch {}
        }
      } catch {}
      const real = e.type === 'link' ? realOr(full) : full; // a link to the data folder is marked too
      if (OFF_LIMITS.includes(full) || this.hidden.some((h) => real === h || real.startsWith(`${h}/`)) || isSecretName(d.name)) e.secret = true;
      else {
        try {
          fs.accessSync(full, fs.constants.R_OK);
        } catch {
          e.denied = true;
        }
      }
      entries.push(e);
    }
    return { path: dir, parent: dir === '/' || this.roots.includes(dir) ? null : path.dirname(dir), entries, total };
  }

  /** A file to look at: text (masked; its first 512 KB, or its last with tail), an image, or "binary". */
  read(p: unknown, tail = false) {
    const file = this.check(p);
    const st = fs.statSync(file);
    if (st.isDirectory()) throw new Error('a folder');
    if (!st.isFile()) throw new Error('not a regular file');
    const base = { path: file, size: st.size, mtime: st.mtimeMs };
    const mime = IMAGES[path.extname(file).toLowerCase()];
    if (mime) {
      if (st.size > MAX_IMAGE) return { ...base, kind: 'binary' as const, note: 'image larger than 3 MB: download it' };
      return { ...base, kind: 'image' as const, mime, data: fs.readFileSync(file).toString('base64') };
    }
    const len = Math.min(st.size, PREVIEW);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, len, tail ? st.size - len : 0);
    } finally {
      fs.closeSync(fd);
    }
    if (holdsSecret(buf)) throw new Error(SECRET_TEXT_ERR);
    if (buf.subarray(0, 8192).includes(0)) return { ...base, kind: 'binary' as const };
    let text = buf.toString('utf8');
    if (len < st.size) {
      const lines = text.split('\n');
      if (tail) lines.shift();
      else lines.pop(); // a cut line
      text = lines.join('\n');
    }
    return { ...base, kind: 'text' as const, text: text.split('\n').map(this.prep).join('\n'), cut: len < st.size ? (tail ? 'start' : 'end') : null };
  }

  download(p: unknown) {
    const file = this.check(p);
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error('not a file');
    if (st.size > MAX_DOWNLOAD) throw new Error(`larger than ${MAX_DOWNLOAD >> 20} MB: too big to download through the browser`);
    const data = fs.readFileSync(file);
    if (holdsSecret(data)) throw new Error(SECRET_TEXT_ERR);
    return { path: file, name: path.basename(file), size: st.size, data: data.toString('base64') };
  }

  async size(p: unknown) {
    const dir = this.check(p);
    return { path: dir, ...(await folderSize(dir)) };
  }
}
