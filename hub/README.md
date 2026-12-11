# Hostlens hub

The one place for all your Hostlens servers: it serves the page, signs people in, stores every server's readings in
Postgres and works out alerts all the time. Each server's agent connects **out** to it and keeps one connection open;
the agents store nothing. Published as the Docker image `spidey52/hostlens-hub`.

```
browser ──https──▶ nginx ──▶ hub :9600 ──▶ Postgres 18 (hostlens)
                               ▲
agent ──wss /link──────────────┘  (one per server: readings in, the hub's users' requests out)
```

## Run it

Step by step: the [Quick start](../README.md#quick-start). A server needs only `compose.yaml` and `.env` from this folder (plus `compose.db.yaml` to run Postgres next to it), no source code. The hub needs a **Postgres 18+**
database of its own (ids come from Postgres 18's `uuidv7()`) and makes its tables itself when it starts.

```bash
cp .env.example .env && chmod 600 .env      # DATABASE_URL, HUB_PUBLIC_URL (HUB_BIND, HUB_VERSION optional)
docker compose pull && docker compose up -d
docker exec -it hostlens-hub hostlens-hub user add <name>       # the first user is an admin
```

No Postgres yet? `compose.db.yaml` runs one next to the hub with its data in `./pg` (see its header; turn it on with
`COMPOSE_FILE=compose.yaml:compose.db.yaml` in `.env`).

Update: `HUB_VERSION` in `.env`, then `docker compose pull && docker compose up -d` (new migrations apply on start).

## Add a server

On the hub's page, **Add a server** (admins) shows one command with the hub's join token; run it on the server, after
installing the agent there:

```bash
npm install -g hostlens && pm2 start hostlens --name hostlens
echo 'hlt_…' | hostlens hub join wss://hostlens.example.com
```

The server shows up on its own under its host name (`--name <name>` for another); it gets a key of its own (the hub
keeps only its hash). A server joining again under the name of a server that is down takes that one's place and keeps
its history. **New token** makes the old token stop working; servers that joined keep working. From the command line:
`docker exec hostlens-hub hostlens-hub join-token [--new]`.

## What it keeps

Postgres 18+, schema in `src/schema.ts` (Drizzle ORM). Users, servers, alerts and audit rows have UUID v7 ids; a
server's id is also its address (`/agent/<id>`). The history and request tables have no id column: a row is its
server + service (or mount, route) + time. A change to the schema: edit it, `npm run db:generate` (drizzle-kit writes
`drizzle/NNNN_*.sql`; commit it). The hub applies new migrations itself when it starts.

| Table | What | Kept (env) |
|---|---|---|
| users, sessions | the hub's users (scrypt), sessions as sha256 | |
| servers | each server, its key hash, its last live state | |
| batches | the agents' batches stored (one sent twice is stored once) | 8 d |
| samples, samples_5m, samples_1h, samples_1d | RAM / CPU / restarts per service and the server | 7 d / 90 d / 365 d / 5 y (KEEP_RAW_DAYS, KEEP_DAYS, KEEP_HOURLY_DAYS, KEEP_DAILY_DAYS) |
| disk, disk_5m, disk_1h, disk_1d | used space per mount | same |
| folders | nightly folder sizes | 90 d |
| events | restarts, exits, actions | 90 d |
| req_1m, req_1h, req_1d, req_seen | API request counts from nginx | 7 d / 90 d / 5 y |
| audit | every change, on the hub and on every server | 5 y (KEEP_AUDIT_DAYS) |
| alerts, settings | alerts open and closed; the webhook, the join token | |

The agents send 10-second points and 1-minute disk readings; the hub makes the 5-minute, hourly and daily tiers
every minute for what came in (hours and days start at the server's own midnight), and works out from the hourly disk
readings of the last 7 days when each disk fills up. While a server is offline the page shows its last live state and
everything stored.

## Alerts

Every 30 s, for every server, whether or not a page is open: offline (2 min), pm2 / Docker down, a service not running
(2 min), restarted, RAM growing, the server's RAM 90%+, a disk 85%+ or full within 3 weeks, a domain with 5%+ server
errors in the last hour. Each new alert, and its end, is POSTed as JSON to the webhook (Settings tab, or
`HOSTLENS_ALERT_WEBHOOK`):

```json
{"source":"hostlens","server":"web-1","state":"open","level":"critical","title":"orders is errored","detail":"…","at":1796920000000}
```

## Commands

```
hostlens-hub start | migrate
hostlens-hub join-token [--new]
hostlens-hub servers | server remove <name>
hostlens-hub user add|passwd|remove <name> [--role admin|operator|viewer] [--password-stdin] | user role <name> <role> | user list
```

## Behind nginx on a public name

```nginx
server {
    server_name hostlens.example.com;
    location / {
        proxy_pass http://127.0.0.1:9600;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;   # replace, never append: the hub counts sign-in tries by it
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
    listen 80;
}
```

then `sudo certbot --nginx -d hostlens.example.com`. Agents join with `wss://hostlens.example.com`.

## Develop and publish

From the repository root: `npm run demo:db` and `npm run demo:hub` (see its README). Tests:
`TEST_DATABASE_URL=postgres://…/scratch npm test`. The image: `npm run image` (this machine) or `npm run image:push`
(amd64 + arm64 to Docker Hub, after `docker login`).
