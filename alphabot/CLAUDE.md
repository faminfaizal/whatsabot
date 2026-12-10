# CLAUDE.md: AlphaBot

A WhatsApp bot that lets approved staff query the network APIs (OLT/ONT, AGG, Metro) from WhatsApp.
- Phase 1: text commands (`MENU`, `OLT VERSION <olt>`, …).
- Phase 2: natural-language questions, answered by a local LLM through an MCP server.

Admins approve sign-ups and watch an activity and audit dashboard.

**Status: feature 001 (`specs/001-admin-foundation/`) is live (T089 checked by Min 2026-12-08). Feature 002 (`specs/002-whatsapp-registration/`: WhatsApp link, registration, approvals, users, roles, settings) is built (T001-T060); next are Min's final test runs (T061-T062), then the [OPERATOR] rollout (T063-T064: migrate 004, deploy, QR link, quickstart §4). Feature 003 (`specs/003-teams-messaging/`: teams, membership, team messages) is built, deployed (2026-12-08) and closed (T038 checked by Min 2026-12-10). Feature 002 is closed (2026-12-10: T067 done; T064 steps 7-8 skipped by Min). Feature 004 (`specs/004-command-gateway/`: command gateway) is built (T001-T060, 2026-12-09) and its tests pass (T061-T062: 396 unit, 60 DB); and it is deployed (2026-12-09, T064-T065); T066 to T068 are closed (2026-12-09; T068 with only AGG HW IPINT tested, the other 7 interface commands stay disabled and untested), see `specs/004-command-gateway/server-checks.md`. Monitoring (feature 005, `specs/005-monitoring-retention/`: Overview, Activity and Audit tabs, audit search, CSV export, chain check, upstream health, retention setting) is built (agent tasks T001-T050, 2026-12-09); its tests pass (T051-T052, 2026-12-09: 494 unit, 74 DB); it is deployed (2026-12-09, T054-T056 done); T057 passed (Min, 2026-12-10). Addendum (2026-12-10): "People today" on the Overview is built, tested (T059: 503 unit, 77 DB) and deployed (T060). Feature 005 has no open tasks.**
- The rules are in the constitution, `.specify/memory/constitution.md`. The agreed design is in `docs/PLAN.md`.
- Update `PLAN.md` when a decision changes. Changing a decision that the constitution fixes needs an amendment: a written rationale, the user's approval and a version bump.
- Fill in the Commands section below as modules land.

Where documents disagree, this order wins:
1. `/home/amin/whatapps/CLAUDE.md`, the workspace security policy
2. the constitution
3. this file
4. `docs/PLAN.md`
5. feature specs

## Where it runs
- Part of the whatsabot repo (`whatsabot/alphabot/`, next to `parking-permit/`).
- Service `alphabot` in the root `docker-compose.yml` serves the admin page at http://10.49.39.144:8061 (container port 5200), bound to that IP only.
- **Server:** Ubuntu 22.04 at 10.49.39.144 with Docker 29. It **has internet**, so npm and apt work.
  - `amin` is not in the `docker` group, so use `sudo docker …`.
  - **Host Node is v12**: never run the app or its tests on the host. Use a `node:22` container.
- **Own WhatsApp number**, with its own login folder (`/data/auth` in volume `alphabot_data`). Never point it at a whatsabot or parking-permit session: two processes on one login kick each other off (`connectionReplaced`).
- **MySQL 9.3**, a shared server: container 192.100.0.6, reached at `10.49.39.144:3306` over TLS with a pinned CA.
  - Databases: `alphabot` (app data) and `alphabot_audit` (append-only audit).
  - Accounts:
    - `alphabot_app`, for the running bot: only `SELECT`/`INSERT` on `alphabot_audit`, plus `EXECUTE` on `purge_older_than`
    - `alphabot_migrate`, for migrations only
  - `deploy/mysql-setup.sql` creates the databases and accounts; a MySQL admin runs it once.
- **Env files:** `.env.alphabot` and `.env.alphabot-migrate` sit at the repo root. They are gitignored; `.example` copies are committed. The migrate credentials never go into the running container.

## Upstream APIs
All are FastAPI and all are **unauthenticated**. Each spec is at `http://10.49.39.144:<port>/openapi.json`.

| Port | API | Use |
|---|---|---|
| 5505 | AMCC (Huawei/ZTE/FiberHome/Nokia OLT, ONT, interfaces) | MVP: Huawei OLT/ONT reads |
| 5507 | AGG (Huawei/ZTE aggregation) | MVP |
| 5514 | METRO ALPHALAB (Nokia/Huawei metro) | MVP |
| 5510–5513 | ZTE / Huawei / FiberHome / Nokia SNMP | later, added from the dashboard |
| 5503, 5506, 5515 | NE-I backend, IBSE, TCONT Nokia port | not planned: they include credential, `cut` and `shutdown` endpoints |
| 5501, 5502, 5504 | login, CPE inventory, user admin apps | not for the bot |

## Rules for changes (security invariants; each one needs a test)
- **Read-only.**
  - The executor sends GET only.
  - A hard path denylist refuses a path even if an admin configured it. It covers `delete`, `refresh`, `password`, `credential`, `mac-delete`, `flush-sn`, `release-sn`, `cut`, `shutdown` and similar.
  - The method alone is not a safety check: some GETs on these APIs change devices (`7-mac-delete`, `flush-sn`).
- **URLs** come only from an `upstreams` base URL plus a command's path template.
  - Params are validated by type or allowed list, then `encodeURIComponent`'d.
  - Reject `..`, `/`, `%`, `?`, `#`, whitespace and control characters. One exception (constitution v1.2.0): a typed interface name (`GigabitEthernet0/0/1`, `1/1/1`) matching its strict pattern, rebuilt from parsed parts, sent only as an encoded query value, and only when `allow_iface` is on.
  - Never let user or LLM text choose a host or URL.
- **Authorization** is by the user's role, checked in code (router, executor, MCP), never by the LLM.
- **Replies:** run `redact()` on everything sent to WhatsApp, LLM answers included. Never echo upstream errors; reply with a request ref that maps to the audit row.
- **Audit:**
  - Every user and admin action writes an audit row. One exception (constitution v1.1.0): inbound messages that change nothing (strangers, suspended users, non-command chat) are counted in memory and written as one daily `msg_summary` row per kind.
  - Second exception (constitution v1.3.0): upstream health checks (the Overview's `/openapi.json` reads) are counted in memory and written as one daily `health_checks` row per upstream; each change of health state still writes its own `upstream_health_changed` row.
  - No code path updates or deletes `alphabot_audit.audit_log`. Retention runs only through `purge_older_than()` (90 days minimum).
  - Keep the hash chain verifiable.
- **Identity:** the sender's identity comes from WhatsApp (`remoteJid`, or `senderPn` for `@lid`), never from message text.
  - Unknown numbers get one reply per 24 h. The throttle is in memory and resets on restart.
  - Groups are ignored, except the configured admin group.
- **State:** runtime state lives in process memory, and durable state lives in MySQL. Each feature plan classifies every new piece of state as one or the other.
  - In memory:
    - rate-limit and lockout counters
    - the unknown-number and `JOIN` throttles
    - admin sessions (token hash only)
    - per-device locks and cooldowns
    - how often WhatsApp refused a retried message (outcome messages, group summaries): 5 refusals and it is given up
    - caches
    - pending-approval correlation
    - the phase 2 LLM queue and context
  - Every in-memory structure has a maximum size and TTL eviction.
  - Losing in-memory state on restart fails closed: admins log in again, limits restart from zero, and no one gains access.
  - Durable in MySQL: users, roles, registrations, the command catalog and upstreams, admins and their TOTP secrets, settings, and the audit log.
  - Exactly one bot instance runs.
- **No PII in stdout logs.** Log request refs and mask phones (`+60••••6789`). Add or extend the log-scanning test with every new log line.
- **MySQL:**
  - prepared statements only (`execute`), with `multipleStatements: false` (only `migrate.js` may run committed migration files with `query()`; constitution VII)
  - timestamps as `DATETIME(3)` in UTC
  - the app connection has no default database: qualify every table (`alphabot.…`) and never use `DELETE alias FROM … JOIN` (it fails with `ER_NO_DB_ERROR`); use a subquery
  - schema changes go in new numbered files in `migrations/`; never edit an applied one
- **Admin API:**
  - a timer-driven refresh of the dashboard (Activity, Overview, the WhatsApp poll, the team-send poll, the check poll) sends `X-Alphabot-Background: 1`, so the server does not renew the 30 min idle timer; only the user's own actions do. The header can only end a session sooner, so a forged one gains nothing
  - session cookie (HttpOnly, SameSite=Strict), plus `X-Requested-With` and a same-origin `Origin` on writes
  - TOTP is mandatory
  - responses never include secrets, credential hashes (password, TOTP, session, token) or server file paths (one exception: TOTP enrolment returns the new secret once, to the admin enrolling; constitution VI)
  - the audit's integrity values (`prev_hash`, `hash`, a record's `sha256` or `boundary_prev_hash`) are not credential hashes: the Audit tab and its export may show them (constitution v1.3.1)
- **Admin page:** JAMStack static files (HTML and plain ES-module JS, no framework), served from the same origin as the JSON admin API.
  - Tailwind CSS is the only build step. The pinned Tailwind CLI compiles it in a Docker build stage.
  - Class names are complete literal strings, never concatenated.
  - No CDN, and no inline script or style (strict CSP).
  - Untrusted data is rendered with `textContent`, never `innerHTML`.
- Add a test for every behaviour change.

## Reuse from parking-permit
Copy from `../parking-permit/parkpermit/` and adapt. Never `require` from `parking-permit/`; sharing code inside `alphabot/`, such as the phase 2 `core/`, is fine. The patterns to copy:
- `connection.js` and `baileysAdapter.js`
- the security headers, `safeEqual` and login lockout in `server.js`
- the template parsing in `intake.js`
- the admin-group approval flow in `adminGroup.js` and `approvalListener.js`

Read its `tasks/lessons.md` first: in-flight guards for work with two triggers, fallbacks for WhatsApp ID formats, and no `rm` with a shell-variable path.

## Spec Kit
Spec Kit lives in this folder (`.specify/`, `specs/`). The flow is `specify → clarify → plan → tasks → analyze → implement`.
- Every `plan.md` passes the Constitution Check, including the state classification table.
- `tasks.md` labels human-run steps `[OPERATOR]`: deploys, migrations against real databases, `mysql-setup.sql`, QR linking and on-server checks. The agent prepares these steps and does not run them.
- The agent may start the throwaway test containers below without asking, plus `docker network create/rm` of the test's own network and `docker stop` of a container the same test run started (constitution I). The test script itself never runs under sudo. Every other `sudo` command needs the user's approval each time.

## Commands (planned; update as built)
```sh
cd /home/amin/whatapps/whatsabot
# git: the repo is root-owned, so add this to every git command (never change the global config)
git -c safe.directory=/home/amin/whatapps/whatsabot status --short
git -c safe.directory=/home/amin/whatapps/whatsabot -c core.fileMode=false status --short   # hides the 100644→100755 mode noise
sudo docker compose up -d --build alphabot      # [OPERATOR] build + start
sudo docker compose run --rm alphabot-migrate   # [OPERATOR] apply migrations (profile `tools`, .env.alphabot-migrate)
sudo docker logs --tail 100 -f alphabot         # logs (sudo: ask first)
# unit tests in node:22 (host Node is v12); packages go in a named volume, not the repo folder.
# git + the HTTPS rewrite: Baileys pulls libsignal from GitHub (feature 002 research W1)
sudo docker run --rm -v "$PWD/alphabot/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm ci --no-audit --no-fund --ignore-scripts && npm test'
```
```sh
cd /home/amin/whatapps/whatsabot/alphabot
bot/test/db/run.sh        # DB tests: run WITHOUT sudo; it issues only the sudo docker commands constitution I allows
                          # (executable since 2026-12-08; `bash bot/test/db/run.sh` also works)
```
DB tests run against a throwaway `mysql:9.3` (private network, no published port, random per-run credentials), never the shared server. `run.sh` first proves the setup script's placeholder guard, applies the setup, then runs `npm run test:db` (migrations run inside the tests) and removes its container and network.
- `run.sh` also migrates first (`test/db/prepare.js`) and applies `deploy/mysql-grant-purge.sql` (checking that its unfilled placeholder guard refuses), then runs the DB tests.
- Operator commands inside the running container [OPERATOR]: `sudo docker compose exec alphabot node cli.js verify-audit`, and `... node cli.js recover-owner --username <u> --reset 2fa|password` (needs a terminal). See `docs/runbook-recovery.md`.
- Quick rerun once `alphabot_test_modules` is filled (no install; also takes single files): `sudo docker run --rm -v "$PWD/alphabot/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim node --test --test-timeout=60000 --test-reporter=spec 'test/unit/*.test.js'` (from the repo root).
- Fake timers: a WhatsApp send, and `gateway.idle()`, finish only while the test advances the clock. Use `h.finishCommands()`, or drain before awaiting; otherwise the test hangs.
- `npm test` runs `test/unit/*.test.js` (60 s timeout per test); `npm run test:db` runs `test/db/*.test.js` one file at a time. Node 22 doesn't expand a bare folder passed to `node --test`.
- Feature 004 tests: `gw-us1-run` to `gw-us7-lists` (functional, on `waHarness` with `commands: true`: an in-memory catalog `h.catalog` and a fake fetch `h.fetch`; `test/helpers/gatewayApp.js` adds a small catalog, users, grants and the admin routes), `gw-executor`, `gw-denylist-fixtures` (all 13 `/openapi.json` copies in `test/fixtures/openapi/`), `gw-params-injection`, `gw-redact`, `gw-bounds`, `gw-seed-contract`, and the DB test `commands`. No test opens a socket to an upstream.
- Operator [OPERATOR]: `sudo docker compose exec alphabot node cli.js set-flag allow_iface 0|1` turns the interface-name commands on or off.
- Operator [OPERATOR]: `sudo docker compose exec alphabot node cli.js db-tls` prints the cipher of the bot's MySQL connection, or `not encrypted` (exit 1); it reads one status value and writes nothing.
- Feature 005 tests: `mon-us1-activity` to `mon-us5-retention`, `mon-health`, `mon-bounds` and `mon-session-idle` (functional, through HTTP on `test/helpers/monitorApp.js`: the gateway harness plus the monitor routes, `fakeAuditReader` (an in-memory copy of `auditQuery`'s interface with real chain hashes and switches `slow`, `timeout`, `down`, `duringVerify`, `tamper`), a fake purge-scheduler status, three signed-in admins `owner`, `siti` (admin) and `carol` (auditor), `plant(record)` to commit an audit record and `download()` for the CSV export), extensions of `leak-scan`, `audit-content`, `static`, `no-raw-query`, `purge-scheduler`, `cli` and `gw-executor`, and DB tests `monitor`, `monitor-verify` and the opt-in `monitor-perf` (`AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh`).
- The agent can't run any of them; Min does. Host Node 12 can only syntax-check: rewrite `node:` prefixes, `?.`, `??` and `1_000` in a temporary copy (admin scripts as `.mjs`), then `node --check` it; keep that helper in the scratchpad, not the repo.
- Feature 003 tests: `teams-us1` to `teams-us4` (functional, through HTTP and `waHarness`, which now also carries the in-memory team store `h.teams`; `test/helpers/teamsApp.js` adds the admin routes, three signed-in people and `addUser`), `teamSender.test.js` (no duplicate delivery, restart, 24 h stop, redact), `test/helpers/teamsFlow.js` (every flow with planted values, for the audit-content and leak-scan tests), and DB tests `teams-schema`, `teams-limit` (the daily-limit race) and `teams-retention`. The agent can't run them: Min does.
- Feature 002 tests: one functional test per story (`test/unit/us1-link` … `us6-settings`) on the fake Baileys module (`test/fixtures/fakeBaileys.js`) and `test/helpers/waHarness.js` (a linked service with fake clock, timers and stores). `npm ci` needs `git` (Baileys pulls `libsignal` from GitHub; `package.json` `overrides` pins it to `bcea72d`).
- **Docker from the agent session:** `amin`'s sudo needs a password and `amin` isn't in the `docker` group, so the agent can't run any container itself. Min runs the two test commands above and pastes the summary. (Options discussed 2026-11-20: keep that, a narrow passwordless sudoers wrapper, or the docker group, which is root-equivalent; undecided.)

## Phase 2 notes
- `alphabot-mcp` is on the internal network only and has no DB account. On every tool call it re-checks a short-lived signed caller token (user and role).
- `alphabot-ollama` runs on CPU only: Xeon E5-2650 v2, AVX but **no AVX2**, no GPU. It will be slow, so keep prompts small:
  - pre-select at most 8 role-allowed tools
  - at most 3 tool calls
  - 5 min timeout
- Pick the model from the `bench/` results.
- The LLM queue and conversation context (last 6 turns, 30 min) live in memory.
