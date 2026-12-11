# Hostlens

A live dashboard for your servers: **pm2 apps, Docker containers, systemd units, nginx and disks**, all servers in one
page in the browser.

- **Services:** real RAM (for pm2 the whole process tree, not just the launcher), CPU, restarts, uptime, crash events
  with the last log lines before the crash, live logs, and a "RAM growing" warning for leaks.
- **History:** 10-second points for 7 days, then 5-minute, hourly and daily, kept up to 5 years.
- **Disks:** used space and inodes per disk, when each one fills up at the current rate, Docker's own use, and which
  folders grew since yesterday or last week.
- **nginx:** every site, where each location forwards to (and whether anything listens there), access and error logs
  live, API request counts per domain and route, routes nobody calls any more, domains whose DNS points elsewhere.
- **Alerts:** a service down or restarting, RAM full, a disk filling up, server errors on a domain, a server
  offline. Shown on the page and POSTed to a webhook.
- **Actions (opt-in):** restart / stop / start, edit a pm2 app or a compose service's environment, a read-only file
  browser. Every change goes to an audit log with who did it.
- **Users and roles:** viewer, operator, admin.

```
browser ──https──▶ hub (Docker image + Postgres 18)  ◀──wss── agent on each server ──▶ pm2, Docker, nginx,
                   serves the page, users, history,            (npm package; connects     systemd, disks
                   alerts, audit log                            out, opens no port)
```

Two parts:

- **The hub** ([`spidey52/hostlens-hub`](https://hub.docker.com/r/spidey52/hostlens-hub) on Docker Hub): one per
  fleet. It serves the page, signs people in, stores every server's readings in Postgres and raises alerts.
- **The agent** ([`hostlens`](https://www.npmjs.com/package/hostlens) on npm): one per server, run under pm2. It
  connects out to the hub, sends what it reads, and does what the hub's users ask. It opens no port and stores
  nothing (while the hub cannot be reached, readings wait in a buffer and are sent when it is back).

## Quick start

### 1. Run the hub

On a machine with Docker. No source code needed: two files and a `.env`.

```bash
mkdir hostlens-hub && cd hostlens-hub
base=https://raw.githubusercontent.com/spidey52/hostlens/main/hub
curl -fsS -O $base/compose.yaml -O $base/compose.db.yaml
curl -fsS $base/.env.example -o .env && chmod 600 .env
mkdir pg                       # Postgres's data, if you run it next to the hub (below)
```

Edit `.env`. The simplest setup runs Postgres 18 next to the hub: uncomment the four lines under "Or run Postgres
next to the hub" and fill them in:

```ini
COMPOSE_FILE=compose.yaml:compose.db.yaml
PG_PASSWORD=<openssl rand -hex 24>
PG_USER=<id -u>:<id -g>
DATABASE_URL=postgres://hostlens:<the same password>@db:5432/hostlens
```

(Using a Postgres 18+ you already have? Set only `DATABASE_URL` to an empty database.) Then:

```bash
docker compose pull && docker compose up -d
docker exec -it hostlens-hub hostlens-hub user add <your name>     # the first user is an admin
```

The hub listens on `127.0.0.1:9600`. Put nginx with a certificate in front of it ([hub/README.md](hub/README.md#behind-nginx-on-a-public-name)),
set `HUB_PUBLIC_URL=wss://<that name>` in `.env`, and open `https://<that name>`. On a private network (Tailscale, a
VPN) you can skip nginx instead: `HUB_BIND=0.0.0.0` and open `http://<address>:9600`.

### 2. Add a server

On the hub's page, **Add a server** shows the exact command, with the hub's join token. On each server (Node 20+ and
pm2):

```bash
npm install -g hostlens
pm2 start hostlens --name hostlens && pm2 save
echo 'hlt_…' | hostlens hub join wss://hostlens.example.com    # the line from "Add a server"
```

The server shows up on the page by itself within half a minute, under its host name (`--name <name>` for another).
Run the agent as the user that runs pm2; for Docker containers that user also needs the `docker` group, and for
nginx's logs the `adm` group (Ubuntu).

### 3. Optional: turn more on

The agent reads, and changes nothing, until you allow it. On the server:

```bash
hostlens config init --actions --files /srv     # restart/stop/start from the page; a read-only file browser on /srv
pm2 restart hostlens
hostlens root setup --units nginx               # (asks for sudo once) reload nginx, archive sites, restart listed systemd units
```

All settings: [agent/README.md](agent/README.md) and `hostlens --help`.

## Users and roles

```bash
docker exec -it hostlens-hub hostlens-hub user add <name> --role viewer     # viewer | operator | admin
docker exec -it hostlens-hub hostlens-hub user list
```

**viewer** sees everything except files; **operator** can also restart / stop / start and browse files; **admin** can
also edit apps and nginx, add servers and manage users. Admins can do the same from the hub's **Users** tab.

## Updating

- **Hub:** set `HUB_VERSION` in `.env` (or leave it on `latest`), then `docker compose pull && docker compose up -d`.
  Database changes apply by themselves when it starts.
- **Agent:** `npm install -g hostlens && pm2 restart hostlens`. It keeps its key and links again on its own.

## Removing a server

On the server: `hostlens hub leave`, `pm2 delete hostlens && pm2 save`, `npm uninstall -g hostlens`, and delete
`~/.hostlens`. On the hub: `docker exec hostlens-hub hostlens-hub server remove <name>` (its history goes too).

## Security

- The agent opens no port: it connects out to the hub. Each server has its own key (the hub keeps only its hash);
  **New token** on the hub stops the old join token without affecting servers that already joined.
- The page talks only to the hub that served it. Passwords are hashed with scrypt; sign-in tries are rate-limited.
- Logs and file previews have passwords and tokens masked. `.env` files, keys, certificates and credential folders
  are never shown. Logs are streamed, never stored.
- The agent never runs as root. The optional root helper is a short script that can do only a fixed list of things
  (test and reload nginx, move a site file, restart the systemd units you list).

## Develop

```bash
npm --prefix agent install && npm --prefix hub install && npm --prefix ui install
npm run demo:db      # Postgres 18 in Docker on 127.0.0.1:5439 (container hostlens-hub-pg-dev)
npm run demo:hub     # builds the page and the hub, runs it on http://127.0.0.1:9600
npm run demo:up      # a few demo services in an isolated pm2 (PM2_HOME=.demo/pm2); your own pm2 is untouched
npm run demo:agent   # the agent for them (join it once: hostlens-hub join-token, then hostlens hub join ...)
npm --prefix ui run dev   # the page with hot reload on :5199 (the hub allows it with HUB_ORIGINS=http://localhost:5199)
npm run demo:down    # stop the demo pm2
```

- Code: `agent/` (TypeScript, CommonJS, only dependency `ws`), `hub/` (TypeScript, Drizzle ORM, Postgres 18),
  `ui/` (Vite, React, Mantine), built into the hub's image.
- Tests: `npm --prefix agent test` (after a build); `TEST_DATABASE_URL=postgres://… npm --prefix hub test` (a scratch database).
- Schema changes: edit `hub/src/schema.ts`, then `npm --prefix hub run db:generate`, and commit the new file in `hub/drizzle/`.
- Publish: `npm --prefix hub run image:push` (amd64 + arm64 to Docker Hub), `cd agent && npm publish`.

## License

MIT
