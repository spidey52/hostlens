# Hostlens agent

The agent for a [Hostlens](https://github.com/spidey52/hostlens) hub (start there: how to run the hub, then add servers): run it on a server and it sends the hub that
server's **pm2 apps, Docker containers, systemd units, nginx and disks**: real RAM (pm2: the whole process tree, as
pm2's own column counts only the first process; Docker: what `docker stats` shows), CPU, restarts, crash events with
the last lines before the crash, and logs on request. It connects **out** to the hub and keeps one connection open:
it opens no port, has no users and keeps no history (the hub stores everything). One agent per server: it watches
pm2 if pm2 is there and Docker if its socket is there.

## Install

```bash
npm install -g hostlens
pm2 start hostlens --name hostlens && pm2 save
echo 'hlt_…' | hostlens hub join wss://hostlens.example.com     # the exact line: Add a server on the hub's page
hostlens hub status                                             # linked / not, since when, what waits in the buffer
```

The server shows up on the hub by itself, under its host name (`hostlens hub join … --name <name>` for another;
`--token hlt_…` or `--key hlj_…` instead of stdin).
Run it as the same user that runs pm2; for Docker that user also needs the Docker socket (the `docker` group).
Node 20+, nothing to compile. `hostlens hub leave` stops using the hub.

## While the hub cannot be reached

Readings (10-second points, disk readings, events, folder sizes, request counts, audit rows) go to the hub as they
are taken, and the hub confirms each batch once it is stored. What it has not confirmed waits in files in
`~/.hostlens/buffer`, one an hour; when the hub is back they are sent oldest first and each file is deleted once all of
it is stored. A batch sent twice is stored once. The files are kept **1 day** by default (`buffer-days`, up to 7) and
at most 512 MB (`buffer-mb`): past that the oldest go first. Stopping the agent writes what is unconfirmed to the
buffer too. An agent that has not joined a hub yet buffers from its start.

## What it keeps

In `~/.hostlens`: `hub.json` (the hub's address and this server's key, mode 600), `hub-state.json` (how the link is
doing, for `hostlens hub status`), `logpos.json` (where it read nginx's logs up to), `buffer/`, the settings file,
`watch.json` (the systemd units and process rules picked in the Watch dialog) and, with `--actions`, `apps/` and
`compose/` (the settings and env vars Hostlens set on pm2 apps and compose services; mode 600, they hold secrets).
History, request counts, users and the audit log are the hub's. The file browser never shows this folder.

## nginx

When the server runs nginx (found at `/etc/nginx/nginx.conf` and the other usual places, or `--nginx <file>`), the
UI has an Nginx page: every site with its ports and where each location forwards to, matched to the pm2 app or
container listening on that port (a port where nothing listens is flagged: nginx answers 502 there), the log files
followed live (access lines by status, 4xx / 5xx filters), and every config file nginx.conf includes. The agent
itself only reads: only files the config includes and the logs it writes can be opened, with passwords and tokens
masked. Changes (archive or restore a site, reload, the request log) go only through the root helper, after
`nginx -t`, for admins. On Ubuntu the logs belong to the `adm` group: the agent's user needs it to
read them. `--no-nginx` leaves the page out.


## Disks and files

**Storage** (always on): every disk's size, used and free space and inodes, read every minute (`--disk-every`) and
sent to the hub, which keeps the history and estimates when each disk fills up at the rate of the last 7 days. Docker's own use (images, containers, volumes, build
cache) comes from Docker's API. Once a night after 03:00 (server time) the agent records the size of every folder two
levels deep on each disk with `du` at the lowest priority (`--scan <folders>` to choose, `--no-scan` to turn it off),
so the page can show which folder grew in a day or a week. Folders the agent's user may not read are not counted.

**Files** (off unless asked): `--files /` (the whole server) or `--files /srv,/var/log` turns on a read-only file
browser. It shows what the agent's user may read; previews have passwords and tokens masked; downloads are capped at
10 MB. Never shown, in any folder: `.env` files (not `.env.example`), keys and certificates, `~/.ssh`, `~/.aws`,
`~/.docker` and other credential folders, any file holding a private key or a cloud service-account key (checked by
content, whatever its name), `.htpasswd`, `.npmrc`, `.pgpass`, shell histories, pm2's `dump.pm2`, the
agent's own data folder, and `/proc`, `/sys`, `/dev`.

## Settings file

Instead of flags, put the settings in `~/.hostlens/hostlens.conf`: one `key = value` a line, `#` for comments, keys
named like the flags (`files = /`, `actions = on`, `pm2 = off`, `buffer-days = 3`). `hostlens config init [flags]` writes
a commented one from the flags you give, and `hostlens config` shows what the file sets. A flag on the command line
wins over the file, and an unknown key stops the start with its line number. Then the agent starts with just
`pm2 start hostlens --name hostlens`. `HOSTLENS_DATA_DIR`, `HOSTLENS_FILES`, `HOSTLENS_ACTIONS=1` and
`HOSTLENS_PUBLIC_IP` work too; a flag or the file wins over them.

## Roles

Users and their roles live on the hub: **viewer** (sees everything except files), **operator** (also
restart/stop/start, files, folder sizes) or **admin** (also app settings, nginx changes, what is watched). The hub
passes each request on with the user's name and role; the agent checks the role on every request, and its own limits
(`--actions`, `--files`, the root helper) hold for everyone. Every change goes to the hub's audit log as `name@hub`.

## Root helper (nginx, systemd)

The agent never runs as root. `hostlens root setup [--units nginx,mongod,…]` (sudo asks once) installs
`/usr/local/sbin/hostlens-root`, a short shell script owned by root, plus a sudoers line that lets the agent's user run
only that script. It can test and reload nginx, move a site file to `/var/backups/hostlens-nginx/<time>/` and back,
add the request log (below), and restart, stop, start or reload the systemd units listed in `/etc/hostlens/units`.
After every nginx change it runs `nginx -t` and undoes the change if the test fails. Running `hostlens root setup` again
without `--units` keeps the units allowed before; `--units none` allows none (`redis-server` and `redis-server.service`
are the same unit). `hostlens root status` shows what is installed, and `hostlens root remove` takes it away again.

## systemd and other processes

Running systemd units are listed with the services (RAM and CPU of all their processes), except plumbing such as ssh,
containerd and pm2's own unit. The Watch dialog (admins) picks which units to show, and can add **process rules**: a
name and a pattern on the command line, for programs started by hand (a `node` in a `screen`, say). It also lists the
processes nothing counts yet, with a Track button. Docker containers' processes are never counted twice.

## Managing apps (with --actions, admins)

The gear in a service's dialog edits it. For a **pm2 app**: name, folder, command, arguments, instances and its own
environment variables. Saving restarts it with the new settings, puts the old ones back if the start fails, then runs
`pm2 save`. A **Docker container** can be renamed. For a compose service, environment variables go into an override
file Hostlens keeps in `~/.hostlens/compose/`, and the service is recreated with it, never editing your compose file.
**New service** starts a pm2 app or a compose file. Values of environment variables are masked in the UI.

## Requests (nginx access logs)

The Requests page counts requests per domain and per route (ids, numbers and dates folded: `GET /api/orders/:n`),
with 4xx/5xx, response times, traffic over time, and an **Unused** tab: the domains in the nginx config and the routes
nobody called for 7–90 days. Only counts are sent to the hub, never IP addresses or query strings.
nginx's default log line has no domain, so an admin can add a second log with one JSON line per request (the
**Add the request log** button, through the root helper; the existing logs stay as they are). **Import the old log
files** counts the rotated logs nginx still keeps, once (the hub remembers that it was done). `requests = off` turns it off.

## Actions

`--actions` lets operators and admins restart, reload (pm2 cluster apps, no downtime), stop and start pm2 apps and Docker
containers from the service dialog. Every action asks first and is written to the service's events with who did it and
whether it worked. The agent's own pm2 process may be restarted, never stopped. Off unless the flag is given.

## Unused nginx sites

The Sites tab checks where each domain's DNS points: to this server, to another one (that server block gets no
traffic), nowhere, or to Cloudflare (then it cannot be told). This server's addresses are its network interfaces, its
Google Cloud public address (from the metadata server) and `--public-ip`. Checking is read only. With the root helper
(above), an admin can archive a site file from the Sites tab and restore it from the Archived tab.
