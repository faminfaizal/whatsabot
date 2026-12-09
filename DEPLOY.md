# Deploying whatsabot + parking permit with Docker

| App | URL | Container port | Data volume |
|---|---|---|---|
| whatsabot (multi-user sender + admin) | http://10.49.39.144:8058 | 5000 | `whatsabot_data` (SQLite, settings, contacts CSV, logs) and `whatsabot_sessions` (WhatsApp logins) |
| parking permit (own number + admin page) | http://10.49.39.144:8059 | 5100 | `permit_data` (permit.db, settings, WhatsApp login, letters, logo/map) |
| alphabot (admin page; WhatsApp bot to come) | http://10.49.39.144:8061 | 5200 | `alphabot_data` (MySQL CA file; later its own WhatsApp login). App data is in the shared MySQL |

Each app holds a WhatsApp login, so each runs as **exactly one container** (never scale or run a second copy
against the same volume: WhatsApp disconnects the older one).

## 1. Configure
```bash
cp .env.whatsabot.example .env.whatsabot     # ADMIN_PASSWORD, ADMIN_JWT_SECRET (32+ chars), scraper URLs
cp .env.permit.example   .env.permit         # PERMIT_ADMIN_PASSWORD, PERMIT_JWT_SECRET (32+ chars)
```
Both admin logins are refused until their password/secret are set and not defaults.
Ports bind to `10.49.39.144` by default; set `BIND_IP` (shell or a root `.env`) to change it, or `0.0.0.0` for all interfaces.
Allow TCP 8058 and 8059 in the host firewall.

## 2. Build and start
**Server with internet (can reach Docker Hub, Debian mirrors, npmjs and github.com):**
```bash
docker compose up -d --build
docker compose ps            # both should become (healthy)
docker compose logs -f
```
**Server without internet:** build on any machine that has it, then ship the images:
```bash
docker compose build
docker save whatsabot:latest parking-permit:latest | gzip > whatsabot-images.tar.gz
# copy whatsabot-images.tar.gz, docker-compose.yml, .env.whatsabot, .env.permit to the server, then there:
gunzip -c whatsabot-images.tar.gz | docker load
docker compose up -d --no-build
```
The build needs github.com once (Baileys fetches `libsignal` from GitHub). The parking image is ~1 GB because it contains Chromium.

## 3. First run
- **whatsabot:** open `:8058`, each user clicks *Connect New WhatsApp* and scans their QR. Admin panel: `:8058/admin`.
- **parking permit:** open `:8059`, sign in, *Status → Link WhatsApp* (scan with the bot's own phone), then *Approvals* (admin group, approvers) and *Letter* (letterhead, logo, map, preview).
  Then run the checklist in `parking-permit/parkpermit/tasks/todo.md` (task 10) with a test group and phone.

## 4. Moving existing whatsabot data from the old server (D:\whatsabot)
Users keep their credits and schedules, but browsers must re-link once (a bare session id no longer logs anyone in).
Stop the old app first, then copy into the volumes (the container runs as user `node`, uid 1000):
```bash
docker compose up --no-start whatsabot
docker cp /path/to/old/server/data/.        whatsabot:/app/server/data/
docker cp /path/to/old/server/sessions/.    whatsabot:/app/server/sessions/
docker compose run --rm --no-deps --user root --entrypoint chown whatsabot -R node:node /app/server/data /app/server/sessions
docker compose up -d
```
Never run the old and the new app on the same WhatsApp sessions at the same time.

## 5. Operations
```bash
docker compose logs -f whatsabot            # or: parking
docker compose restart whatsabot            # reconnects all linked WhatsApp sessions by itself
docker compose pull; docker compose up -d --build     # update after `git pull`
docker run --rm -v whatsabot_whatsabot_data:/d -v "$PWD":/b alpine tar czf /b/whatsabot-data.tgz -C /d .   # back up data
```
(Volume names are prefixed with the compose project name `whatsabot_`.) Back up all three volumes: they hold
WhatsApp logins and, for the permit app, applicant data until it is purged.

## Notes
- Time zone is `Asia/Kuala_Lumpur` in both containers (schedules, safe hours, letter dates).
- Traffic is plain HTTP on the LAN. For HTTPS or a friendlier URL, put a reverse proxy in front (IIS ARR, nginx); both apps work behind one.
- If a container is `unhealthy`: `docker compose logs <service>`. The permit page shows "Chrome found" on Status once the renderer is available.

## 4. AlphaBot (admin page, audit log)
AlphaBot keeps its data in the shared MySQL 9.3 (databases `alphabot` and `alphabot_audit`), not in a volume. Steps marked
[OPERATOR] are run by a person on the server; the agent only prepares them. Full detail: `alphabot/specs/001-admin-foundation/quickstart.md`
and `alphabot/docs/runbook-recovery.md`.
1. [OPERATOR] A MySQL admin runs `alphabot/deploy/mysql-setup.sql` once, after filling its placeholders in a server-local copy (never committed).
2. `cp .env.alphabot.example .env.alphabot` and `cp .env.alphabot-migrate.example .env.alphabot-migrate`, fill in, `chmod 600`. Copy the MySQL `ca.pem` into the `alphabot_data` volume at the `DB_CA_FILE` path.
3. [OPERATOR] `sudo docker compose run --rm alphabot-migrate` prints `applied 001_init`, `applied 002_audit`, `applied 003_purge`, `ok`.
4. [OPERATOR] A MySQL admin runs `alphabot/deploy/mysql-grant-purge.sql` (host filled in) so the bot can run the audit purge.
5. [OPERATOR] `sudo docker compose up -d --build alphabot`, then check `:8061/healthz`, sign in as the bootstrap owner and run the quickstart §4 checks.
Allow TCP 8061 in the host firewall. Run exactly one `alphabot` container: sessions and lockout counters live in memory.

## AlphaBot command gateway (feature 004)

- Build, then `sudo docker compose run --rm alphabot-migrate` (applies `007_commands`), then `sudo docker compose up -d alphabot`.
- Optional in `.env.alphabot`: `UPSTREAM_HOST` (private IPv4 of the network APIs; default `10.49.39.144`).
- The first start seeds 3 upstreams and 26 commands, granted to no role. Grant them on the dashboard (Roles tab).
- Interface-name commands stay off until `sudo docker compose exec alphabot node cli.js set-flag allow_iface 1`.

## AlphaBot monitoring and retention (feature 005)

- Build, then `sudo docker compose run --rm alphabot-migrate` (applies `008_audit_indexes`: four indexes, built online, appends continue), then `sudo docker compose up -d --build alphabot`.
- No new environment variable and no new grant: the bot reads the audit with the account it already has.
- The dashboard opens on **Overview**, then **Activity** and **Audit**. The audit retention period (default 365 days, 90 to 3650) is on the Settings tab; shortening it removes nothing until the next daily purge.
- `sudo docker compose exec alphabot node cli.js db-tls` prints the cipher of the bot's MySQL connection, or `not encrypted` (exit 1).
- Rollback: start the previous image. The 008 indexes can stay (the old code ignores them). Only if they cause trouble, a MySQL admin drops them and deletes the `008_audit_indexes` row from `alphabot.schema_migrations`; no audit row is touched. Details: `alphabot/specs/005-monitoring-retention/contracts/operator.md` §4.
