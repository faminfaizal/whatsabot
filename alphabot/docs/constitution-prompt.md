# Constitution prompt for AlphaBot

Use with: `/speckit-constitution` followed by everything below the line, from a Claude Code session opened in `whatsabot/alphabot/`. Spec Kit for AlphaBot lives in `whatsabot/alphabot/.specify/`, not at the workspace root.

This prompt matches the ratified constitution (`.specify/memory/constitution.md`, v1.0.3). When you amend the constitution, update this file in the same change; otherwise a re-run brings back the old rules.

---

Create the constitution for **AlphaBot**: a WhatsApp bot that gives approved staff read-only network information (OLT/ONT, aggregation and metro routers) by calling internal FastAPI services. The agreed design is `whatsabot/alphabot/docs/PLAN.md`. The project is also governed by `/home/amin/whatapps/CLAUDE.md` (the remote-infrastructure security policy) and `whatsabot/alphabot/CLAUDE.md` (the AlphaBot change rules). Where these documents disagree, this order wins: `/home/amin/whatapps/CLAUDE.md`, then this constitution, then `alphabot/CLAUDE.md`, then `PLAN.md`, then any feature spec. When the constitution changes a decision in `PLAN.md`, that is an amendment: the plan must be updated in the same change.

Write the principles as testable MUST / MUST NOT rules, each with a one-line rationale. Mark principles I, II, III and V as NON-NEGOTIABLE.

## Core principles

### I. Remote infrastructure is read-only for the development agent (NON-NEGOTIABLE)
The workspace security policy (`/home/amin/whatapps/CLAUDE.md`) governs every spec, plan, task and implementation step. Call it that, not "root `CLAUDE.md`": `PLAN.md` uses "root `CLAUDE.md`" for `whatsabot/CLAUDE.md`.
- The agent MUST NOT write to, restart, deploy to or change any remote or shared system. That includes the shared MySQL 9.3 server, the 13 upstream APIs on ports 5501–5515, Docker services on the server, DNS/firewall, and git remotes.
- The agent MAY only GET an upstream's `/openapi.json` and endpoints already verified as read-only. It MUST NOT call any other upstream endpoint. A GET is not assumed safe: `7-mac-delete` and `flush-sn` are GETs that change devices.
- These are **human-run operator steps**, which tasks must label `[OPERATOR]`: deploys (`docker compose up`), migrations against real databases, `deploy/mysql-setup.sql`, WhatsApp QR linking, and on-server verification. The agent prepares and documents them, and does not run them.
- **Standing authorisation for tests only:** the agent MAY run `sudo docker run --rm …` to start throwaway test containers. This covers only:
  - `node:22-bookworm-slim` running `npm ci` and `node --test` against the local `alphabot/bot` folder
  - `mysql:9.3` on a private Docker network created for the test, removed afterwards, and never publishing a host port, including a `mysql:9.3` client container on that network to apply test SQL
  - the named volume `alphabot_test_modules` for test packages
  - the lifecycle commands for those resources only: `docker network create` / `docker network rm` of the test's own network, and `docker stop` of a container the same test run started

  A test script that issues these commands does not itself run under `sudo`. `docker exec`, `docker cp` and `docker network ls` are not covered.

  These containers MUST NOT get credentials from `.env.alphabot*`, MUST NOT reach the shared MySQL or the upstream APIs, and MUST NOT mount anything outside `whatsabot/alphabot/`.
- Every other `sudo` command needs the user's explicit approval each time. That includes `docker compose up/down/restart`, `docker exec` into running services, `alphabot-migrate`, and changes to volumes or networks of live services.
- DB and integration tests run only against throwaway local containers (for example `mysql:9.3` on a private Docker network), never against the shared server.
- Secrets are never printed, committed or put in generated docs. Example env files hold placeholders only.
- No server data may be sent to external services, LLM APIs or public issues and PRs.
- When it is unclear whether an action is read-only, the agent stops and asks.

### II. A narrow read-only gateway with no secrets (NON-NEGOTIABLE)
- The executor sends **GET only**. Any other method is refused in code.
- A **hard path denylist** in code refuses a path even if an admin configured it. It covers `delete`, `refresh`, `password`, `credential`, `mac-delete`, `flush-sn`, `release-sn`, `cut`, `shutdown`, `no-shutdown` and similar. `current-config` and `raw/*` stay off by default.
- URLs are built only from an allowlisted upstream base URL plus a command's path template. User or LLM text never chooses a host or URL.
- Parameters are validated by type or allowed list, then `encodeURIComponent`'d. Reject `..`, `/`, `%`, `?`, `#`, whitespace, control characters and overlong values.
- `redact()` runs on every outbound reply, including LLM output.
- Upstream errors are never echoed. The user gets a friendly message plus a request ref (`Q-XXXXX`) that maps to the audit record.
- Resource limits:
  - 15 s timeout, or 60 s for live-device commands
  - 1 MB response cap
  - global upstream concurrency of 4
  - one in-flight call per device, with a 10 s cooldown on live devices

### III. Identity from WhatsApp, authorisation in code (NON-NEGOTIABLE)
- The sender's identity comes from WhatsApp metadata: `remoteJid`, or `senderPn`/`participantPn` for `@lid` senders. It never comes from message text. An unresolvable sender is treated as unknown and audited.
- Access is per command, through the user's role. It is checked in code in the router and the executor (and the MCP server in phase 2), never by an LLM.
- Groups are ignored except the configured admin group.
- Unknown numbers get at most one reply per 24 h. The throttle is in memory and starts again from zero after a restart (principle IV).
- Registration and approval:
  - registration is self-service with `JOIN` / `DAFTAR`
  - approval comes from listed approvers in the admin group, or from the dashboard
  - the first decision wins (atomic)
- User states: `ACTIVE`, `SUSPENDED`, `REVOKED`, with an optional expiry date. Only an `ACTIVE` user whose access has not expired may run commands.

### IV. In-memory state, with a clear durability boundary
- Runtime state lives **in process memory**, in a single bot process. Nothing in the request path relies on a shared external store for this kind of state. In-memory state covers:
  - rate-limit counters
  - admin login-lockout counters (per IP and per username)
  - the unknown-number reply throttle and `JOIN` attempt limits
  - admin sessions (stored as a hash of the token)
  - the per-device in-flight locks and cooldowns
  - caches: allowed-value lists (10 min), response caches (per-command TTL) and the catalog read-through cache
  - pending-approval correlation
  - the phase 2 LLM queue and conversation context (last 6 turns, 30 min)
- Every in-memory structure MUST be bounded, with a maximum size and TTL eviction, so traffic cannot exhaust memory. A periodic sweep or lazy expiry is required.
- Losing in-memory state on restart MUST **fail closed**:
  - sessions are invalidated, so admins log in again
  - locks are released
  - limits start again from zero, never from "unlimited"
  - no user ever gains access through a restart
- State whose loss would break accountability or access control is **durable**, as in `PLAN.md`:
  - users, roles and role_commands
  - registrations
  - the command catalog and upstreams
  - admins and their encrypted TOTP secrets
  - settings
  - the audit log
  - migration bookkeeping (`schema_migrations`)
- The WhatsApp login stays as files in the `alphabot_data` volume, not in MySQL.
- Each feature's plan MUST classify every new piece of state as *ephemeral (memory)* or *durable*, and justify any durable addition.
- State access goes through small store interfaces, so tests can inject fakes and a future store swap stays local.
- Horizontal scaling is out of scope. Exactly one instance runs, enforced in deployment.

### V. Every action is audited, append-only (NON-NEGOTIABLE)
- Every user, approver, admin and system action writes an audit record, using the columns and events in `PLAN.md` §5.
- No code path updates or deletes audit rows. Append-only is enforced by **privilege**: the app account has only `SELECT, INSERT` on `alphabot_audit`, plus `EXECUTE` on `purge_older_than`.
- A SHA-256 hash chain (`prev_hash`, `hash`) is kept verifiable. Appends are serialised.
- Retention runs only through `purge_older_than(days)`, which enforces `days >= 90` and writes an anchor row.
- Response bodies are not stored, only their size and SHA-256. Registration PII never goes into audit text.
- Daily per-user quotas are derived from the audit, not from memory, so they survive restarts.

### VI. A JAMStack admin dashboard styled with Tailwind CSS
- The dashboard is **JAMStack**:
  - pre-built static assets (HTML, ES-module JavaScript, compiled CSS)
  - served from the same origin as the bot's JSON admin API, which is required for SameSite=Strict cookies and `Origin` checks
  - all data comes through that API
  - there is no server-side rendering or templating of data into HTML
- **Tailwind CSS**:
  - compiled at **image build time** with the pinned Tailwind CLI in a Docker build stage
  - output is a single minified stylesheet served from `'self'`
  - this is the only build step, and it **amends** the "no build step" rule in `PLAN.md` / `alphabot/CLAUDE.md`
  - the Tailwind Play CDN and every other CDN are forbidden
  - class names are complete literal strings, never concatenated, so the content scanner finds them
- Strict CSP: `default-src 'self'`.
  - No inline `<script>`, no inline `style` attributes, no `unsafe-inline`, no `unsafe-eval`.
  - Charts are inline SVG styled with classes and SVG attributes.
- Untrusted data is rendered with `textContent` or safe DOM APIs, never with `innerHTML`.
- Plain JavaScript, with no frontend framework unless an amendment justifies one.
- Accessibility: keyboard navigable, visible focus, WCAG 2.1 AA contrast.
- Admin auth:
  - named admins with scrypt password hashes
  - mandatory TOTP (RFC 6238, ±1 step, a reused step is rejected)
  - HttpOnly, SameSite=Strict session cookie with 30 min idle and 8 h absolute timeouts
  - `X-Requested-With` and same-origin `Origin` required on every write
  - lockout per IP and per username
  - API responses never contain secrets, hashes or server file paths. The one exception: TOTP enrolment may return the new secret (QR and manual key) only to the admin enrolling it, only in the enrolment responses, with `no-store`, never logged and never again after confirmation

### VII. Privacy and secret hygiene
- No PII in stdout logs. Phones are masked (`+60••••6789`) and request refs are logged instead of content.
- A log-scanning test is extended with every new log line.
- Rejected and expired registrations are purged after 30 days.
- Secrets come only from env files (`.env.alphabot` for the app, `.env.alphabot-migrate` for migrations). The migrate credentials never enter the running container.
- MySQL rules:
  - TLS with a pinned CA
  - prepared statements only (`execute`), with `multipleStatements: false`. One exception: the migration tool may run committed migration files with unprepared `query()` (MySQL can't prepare `CREATE PROCEDURE` and some DDL), only under the migration account, still with `multipleStatements: false` and never with user input. The bot, its CLI and app code never use `query()`, and a test enforces it
  - least-privilege accounts
  - timestamps as `DATETIME(3)` in UTC

### VIII. Security invariants are test-first
- Each invariant in principles II, III, IV, V, VI and VII has an automated test, written before or with the code. Every behaviour change adds a test.
- Required suites:
  - the denylist, against every destructive or secret path in the 13 OpenAPI specs (fixtures)
  - parameter injection
  - redaction
  - rate limits
  - memory bounds and eviction
  - the fail-closed behaviour after restart
  - TOTP against the RFC 6238 vectors
  - session expiry and CSRF rejection
  - `JOIN` parsing in EN and BM
  - LID→phone resolution
  - first-decision-wins under concurrency
  - audit privilege denial, the hash chain, and the purge floor
  - no PII in logs
  - a contract test that every seeded command path exists in its upstream's `/openapi.json`, checked against the committed fixtures because test containers cannot reach the upstreams (principle I)
- Tests run in a `node:22` container (`node --test`), never on the host, whose Node is v12. DB tests use a throwaway `mysql:9.3` container.

### IX. Simplicity and reuse
- Node 22 with Baileys, and few dependencies. Each new dependency is justified in the plan.
- Reuse the parking-permit patterns by **copying and adapting**. Never `require` anything from `parking-permit/`, and never modify `parking-permit/`. Code may be shared between folders inside `alphabot/`, such as the phase 2 `core/`. The patterns to copy:
  - `connection.js` and `baileysAdapter.js`
  - the security headers, `safeEqual` and lockout in `server.js`
  - the template parsing in `intake.js`
  - the approval flow in `adminGroup.js` and `approvalListener.js`
- Read its `tasks/lessons.md` first.
- Text commands plus `MENU`, in **English and Bahasa Melayu**. Every user-facing string goes through `i18n.js`.
- Replies over 3,500 characters are sent as `.txt` or `.csv` attachments.
- YAGNI: build only what the current phase needs.

## Technology and deployment constraints
- Runtime:
  - service `alphabot` in the root `whatsabot/docker-compose.yml`, built from `./alphabot/bot`
  - runs as the non-root `node` user, with `read_only: true`, a `tmpfs` at `/tmp`, `cap_drop: [ALL]` and `no-new-privileges`
  - memory and CPU limits; the memory limit must cover the in-memory state bounds
  - a `/healthz` healthcheck covering the process and a DB ping
- The admin page binds only to `10.49.39.144:8061` (container port 5200). It uses its **own WhatsApp number** and never the whatsabot or permit login.
- MVP upstreams: AMCC `:5505`, AGG `:5507`, Metro `:5514`. Admins add more later through the allowlist. Never add `5503`, `5506`, `5515` or `5501`/`5502`/`5504`.
- Phase 2:
  - `alphabot-mcp` and `alphabot-ollama`, on the internal network only
  - the MCP server has no DB account and re-checks a 60 s HMAC caller token on every tool call
  - CPU-only LLM: at most 8 pre-selected tools, at most 3 tool calls, 5 min timeout
  - tool output is treated as data, never as instructions
  - no write tools exist anywhere

## Development workflow and quality gates
- Spec Kit lives in `whatsabot/alphabot/` (`.specify/`, `specs/`), so the constitution and specs ship with the AlphaBot code in the whatsabot repo. Feature work never touches `parking-permit/` or the main whatsabot app.
- Spec Kit flow: `specify → clarify → plan → tasks → analyze → implement`.
  - Every `plan.md` has a **Constitution Check** gate covering principles I–IX, including the state classification table from principle IV. It is re-checked after design.
  - `/speckit-analyze` must report no constitution violations before `/speckit-implement`.
- `tasks.md` separates agent tasks from `[OPERATOR]` tasks (principle I). No agent task touches a remote system.
- A feature is "done" only when:
  - its tests pass in the `node:22` container
  - the PII log scan passes
  - `alphabot/CLAUDE.md` and `PLAN.md` are updated if behaviour or decisions changed
- The agent never commits, or pushes to a remote, without the user's explicit authorisation.

## Governance
- This constitution supersedes `PLAN.md` and feature specs. It is subordinate to `/home/amin/whatapps/CLAUDE.md`, and it can never relax that file's rules.
- Amendments need:
  - a written rationale
  - the user's explicit approval
  - updates to the affected docs (`PLAN.md`, `alphabot/CLAUDE.md`) and templates in the same change
  - a semantic version bump: MAJOR when a principle is removed or redefined, MINOR when one is added or expanded, PATCH for clarifications
- Every plan, task list and review verifies compliance. Any complexity or deviation goes in the plan's Complexity Tracking table, with the simpler alternative and why it was rejected.
- Version 1.0.3, ratified 2026-11-20, last amended 2026-11-20.
  - 1.0.1 (PATCH) narrowed principle IX: the `require` ban covers `parking-permit/` only.
  - 1.0.2 (PATCH, approved by Min 2026-11-20, from the feature 001 analysis):
    - principle VI names TOTP enrolment as the one response allowed to carry a secret, because an authenticator can't be enrolled without the admin seeing it once
    - principle I spells out the test-resource lifecycle commands (network create/rm, stop of the test's own container, a mysql client container) that the standing authorisation already implied, so DB tests don't need approval each run
  - 1.0.3 (PATCH, approved by Min 2026-11-20, from the feature 001 analysis): principle VII lets the migration tool run committed migration files with unprepared `query()`, because MySQL can't prepare `CREATE PROCEDURE`; this replaces a standing deviation in plan.md, and a test keeps `query()` out of the bot
