# AlphaBot Constitution

AlphaBot is a WhatsApp bot that gives approved staff read-only network information (OLT/ONT,
aggregation and metro routers) by calling internal FastAPI services. The agreed design is
`alphabot/docs/PLAN.md`. The workspace security policy (`/home/amin/whatapps/CLAUDE.md`) and the
AlphaBot change rules (`alphabot/CLAUDE.md`) also govern the project; Governance sets which
document wins when they disagree. Paths are relative to the whatsabot repo root unless absolute.

## Core Principles

### I. Remote infrastructure is read-only for the development agent (NON-NEGOTIABLE)

The workspace security policy governs every spec, plan, task and implementation step.

- The agent MUST NOT write to, restart, deploy to or change any remote or shared system. That
  includes the shared MySQL 9.3 server, the 13 upstream APIs on ports 5501–5515, Docker services
  on the server, DNS and firewall settings, and git remotes.
- The agent MAY send GET requests only to an upstream's `/openapi.json` and to endpoints already
  verified as read-only. It MUST NOT call any other upstream endpoint, and MUST NOT judge a call
  safe by its method: `7-mac-delete` and `flush-sn` are GETs that change devices.
- Tasks MUST label these human-run operator steps `[OPERATOR]`: deploys (`docker compose up`),
  migrations against real databases, running `deploy/mysql-setup.sql`, WhatsApp QR linking, and
  on-server verification. The agent prepares and documents them, and MUST NOT run them.
- Standing authorisation, for tests only: the agent MAY run `sudo docker run --rm …` to start
  throwaway test containers. It covers only:
  - `node:22-bookworm-slim` running `npm ci` and `node --test` against the local `alphabot/bot`
    folder
  - `mysql:9.3` on a private Docker network created for the test and removed afterwards, never
    publishing a host port, including a `mysql:9.3` client container on that network to apply
    test SQL
  - the named volume `alphabot_test_modules` for test packages
  - the lifecycle commands for those resources only: `docker network create` and
    `docker network rm` of the test's own network, and `docker stop` of a container the same test
    run started

  A test script that issues these commands MUST NOT itself run under `sudo`. `docker exec`,
  `docker cp` and `docker network ls` are not covered.

  These containers MUST NOT receive credentials from `.env.alphabot*`, MUST NOT reach the shared
  MySQL server or the upstream APIs, and MUST NOT mount anything outside `alphabot/`.
- Every other `sudo` command MUST get the user's explicit approval each time. That includes
  `docker compose up/down/restart`, `docker exec` into running services, `alphabot-migrate`, and
  changes to the volumes or networks of live services.
- DB and integration tests MUST run only against throwaway local containers, never against the
  shared server.
- Secrets MUST NOT be printed, committed or put in generated docs. Example env files MUST hold
  placeholders only.
- Server data MUST NOT be sent to external services, LLM APIs, or public issues and pull requests.
- When it is unclear whether an action is read-only, the agent MUST stop and ask.

**Rationale:** the upstream APIs are unauthenticated and some calls change live network devices,
so a single mistaken call from the agent could cause an outage.

### II. A narrow read-only gateway with no secrets (NON-NEGOTIABLE)

- The executor MUST send GET requests only, and MUST refuse any other method in code.
- A hard path denylist in code MUST refuse a path even when an admin has configured it. It covers
  `delete`, `refresh`, `password`, `credential`, `mac-delete`, `flush-sn`, `release-sn`, `cut`,
  `shutdown`, `no-shutdown` and similar. `current-config` and `raw/*` MUST stay off by default.
- URLs MUST be built only from an allowlisted upstream base URL plus a command's path template.
  User or LLM text MUST NOT choose a host or URL.
- Parameters MUST be validated by type or allowed list, then `encodeURIComponent`'d. A value that
  contains `..`, `/`, `%`, `?`, `#`, whitespace or control characters, or that exceeds its
  maximum length, MUST be rejected. The one exception (v1.2.0) is a typed interface-name value
  such as `GigabitEthernet0/0/1` or `1/1/1`, whose name contains `/`. It MUST match a strict
  interface pattern, MUST be rebuilt by the gateway from its parsed parts, and MUST appear only as
  an encoded query value, never in a path. A command that takes one MUST stay disabled until the
  operator turns the `allow_iface` setting on.
- `redact()` MUST run on every outbound reply, including LLM output.
- Upstream errors MUST NOT be echoed to the user. The user MUST instead get a friendly message
  plus a request ref (`Q-XXXXX`) that maps to the audit record.
- The executor MUST enforce these limits:
  - a 15 s timeout, or 60 s for live-device commands
  - a 1 MB response cap
  - a global upstream concurrency of 4
  - one in-flight call per device, with a 10 s cooldown on live devices

**Rationale:** the upstream APIs mix reads with destructive and secret-returning calls, so the bot
must be a gateway that can only read and never leaks what it reads.

### III. Identity from WhatsApp, authorisation in code (NON-NEGOTIABLE)

- The sender's identity MUST come from WhatsApp metadata: `remoteJid`, or
  `senderPn`/`participantPn` for `@lid` senders. It MUST NOT come from message text. A sender whose
  phone cannot be resolved MUST be treated as unknown, and the event MUST be audited.
- Access MUST be granted per command through the user's role, and checked in code in the router
  and the executor (and in the MCP server in phase 2). An LLM MUST NOT make an authorisation
  decision.
- Group messages MUST be ignored, except those from the configured admin group.
- An unknown number MUST get at most one reply per 24 h. The throttle is in memory and starts
  again from zero after a restart (principle IV).
- Registration and approval:
  - registration is self-service, with `JOIN` / `DAFTAR`
  - approval MUST come only from listed approvers in the admin group, or from the dashboard
  - the first decision MUST win, atomically
- User states are `ACTIVE`, `SUSPENDED` and `REVOKED`, with an optional expiry date. Only an
  `ACTIVE` user whose access has not expired MAY run commands.

**Rationale:** message text can be forged and an LLM can be talked round, so only WhatsApp
metadata and code decide who a sender is and what they may run.

### IV. In-memory state, with a clear durability boundary

- Runtime state MUST live in process memory, in a single bot process. Nothing in the request path
  may rely on a shared external store for this state. In-memory state covers:
  - rate-limit counters
  - admin login-lockout counters (per IP and per username)
  - the unknown-number reply throttle and `JOIN` attempt limits
  - admin sessions, stored as a hash of the token
  - per-device in-flight locks and cooldowns
  - caches: allowed-value lists (10 min), response caches (per-command TTL) and the catalog
    read-through cache
  - pending-approval correlation
  - the daily message counts and upstream health-check counts for the audit summaries
    (principle V)
  - the phase 2 LLM queue and conversation context (last 6 turns, 30 min)
- Every in-memory structure MUST be bounded, with a maximum size and TTL eviction, so traffic
  cannot exhaust memory. Each MUST have a periodic sweep or lazy expiry.
- Losing in-memory state on restart MUST fail closed:
  - sessions are invalidated, so admins log in again
  - locks are released
  - limits start again from zero, never from "unlimited"
  - no user ever gains access through a restart
- State whose loss would break accountability or access control MUST be durable in MySQL, as in
  `PLAN.md`:
  - users, roles and role_commands
  - registrations
  - the command catalog and upstreams
  - admins and their encrypted TOTP secrets
  - settings
  - the audit log
  - migration bookkeeping (`schema_migrations`)
- The WhatsApp login MUST stay as files in the `alphabot_data` volume, not in MySQL.
- Each feature's plan MUST classify every new piece of state as *ephemeral (memory)* or
  *durable*, and MUST justify every durable addition.
- State access MUST go through small store interfaces, so tests can inject fakes and a future
  store swap stays local.
- Horizontal scaling is out of scope. Exactly one instance MUST run, enforced in deployment.

**Rationale:** one process with bounded memory is the simplest design that works, and failing
closed means a crash or restart can never widen anyone's access.

### V. Every action is audited, append-only (NON-NEGOTIABLE)

- Every user, approver, admin and system action MUST write an audit record, using the columns and
  events in `PLAN.md` §5.
  - One exception (v1.1.0): an inbound WhatsApp message that changes no state, grants nothing and
    reaches no upstream MAY instead be counted in memory and written as one `system` summary record
    (`msg_summary`) per day per kind. This covers messages from unknown, suspended, revoked or
    expired senders, and non-command messages from active users.
  - One more exception (v1.3.0): an upstream health check (a GET of the upstream's
    `/openapi.json`, made only while an admin views the dashboard Overview, at most once a minute
    per upstream) changes no state, grants nothing and returns nothing to staff. It MAY be counted
    in memory and written as one `system` summary record per upstream per day. Every change of an
    upstream's health state MUST still write its own record.
  - Everything else still writes its own record: every registration and decision, every change to
    a user, role, setting or the WhatsApp link, every refused approval attempt, and every command.
  - A sender whose identity cannot be resolved writes one `auth_denied` record per sender per
    24 h; later messages from it are counted in the summary.
  - Counts not yet written when the process stops are lost. This is accepted.
- No code path MAY update or delete audit rows. Append-only MUST be enforced by privilege: the
  app account has only `SELECT, INSERT` on `alphabot_audit`, plus `EXECUTE` on
  `purge_older_than`.
- The SHA-256 hash chain (`prev_hash`, `hash`) MUST stay verifiable, and appends MUST be
  serialised.
- Retention MUST run only through `purge_older_than(days)`, which enforces `days >= 90` and writes
  an anchor row.
- The audit MUST NOT store response bodies, only their size and SHA-256. Registration PII MUST NOT
  appear in audit text.
- Daily per-user quotas MUST be derived from the audit, not from memory, so they survive restarts.

**Rationale:** the bot reads production network data on staff's behalf, so every action must be
traceable, and the trail must hold even against the app's own database account. The message
exception exists because a stranger can send messages without limit: a record per message would
let anyone grow the audit log without bound, the same risk feature 001 bounded for admin sign-in
lockouts. Messages that change nothing are still counted, so the trail keeps their volume. The
health-check exception (v1.3.0) follows the same reasoning: a record per check would add about 180
records an hour of dashboard viewing that say nothing new, while each change of state, the part
that matters, is still recorded on its own.

### VI. A JAMStack admin dashboard styled with Tailwind CSS

- The dashboard MUST be JAMStack:
  - pre-built static assets (HTML, ES-module JavaScript, compiled CSS)
  - served from the same origin as the bot's JSON admin API, which SameSite=Strict cookies and
    `Origin` checks require
  - all data loaded through that API
  - no server-side rendering or templating of data into HTML
- Tailwind CSS:
  - MUST be compiled at image build time, with the pinned Tailwind CLI in a Docker build stage
  - MUST produce a single minified stylesheet served from `'self'`
  - is the only build step; it amends the "no build step" rule in `PLAN.md` and
    `alphabot/CLAUDE.md`
  - the Tailwind Play CDN and every other CDN MUST NOT be used
  - class names MUST be complete literal strings, never concatenated, so the content scanner
    finds them
- The CSP MUST be `default-src 'self'`, with no inline `<script>`, no inline `style` attributes,
  no `unsafe-inline` and no `unsafe-eval`. Charts MUST be inline SVG styled with classes and SVG
  attributes.
- Untrusted data MUST be rendered with `textContent` or other safe DOM APIs, never `innerHTML`.
- The dashboard MUST use plain JavaScript, with no frontend framework unless an amendment
  justifies one.
- The dashboard MUST be keyboard navigable, with visible focus and WCAG 2.1 AA contrast.
- Admin auth MUST use:
  - named admins with scrypt password hashes
  - mandatory TOTP (RFC 6238, ±1 step, rejecting a reused step)
  - an HttpOnly, SameSite=Strict session cookie with a 30 min idle and an 8 h absolute timeout
  - `X-Requested-With` and a same-origin `Origin` on every write
  - lockout per IP and per username
- Admin API responses MUST NOT contain secrets, hashes or server file paths. The one exception
  is TOTP enrolment: the new authenticator secret MAY be returned, as a QR code and a manual key,
  only to the admin enrolling it, only in the enrolment responses, with `Cache-Control: no-store`.
  It MUST never be logged, and MUST never be returned again after enrolment is confirmed.
  - "Hashes" here means credential hashes: password, TOTP, session and token hashes (v1.3.1).
    The audit's own integrity values, the chain's `prev_hash` and `hash` and the SHA-256 digests
    an audit record already holds (such as a response's `sha256` or a purge anchor's
    `boundary_prev_hash`), are not credential hashes. They MAY be shown to signed-in admins and
    included in audit exports.

**Rationale:** this page controls who can query the network, and static assets under a strict CSP
leave little room for XSS; compiling Tailwind ahead of time keeps that CSP strict with no CDN. The
audit's integrity values reveal no secret, and showing them lets a reviewer check a record or an
export against the chain (v1.3.1 clarification).

### VII. Privacy and secret hygiene

- Stdout logs MUST NOT contain PII. Phones MUST be masked (`+60••••6789`), and logs MUST carry
  request refs instead of message content.
- Every new log line MUST be covered by an extension of the log-scanning test.
- Rejected and expired registrations MUST be purged after 30 days.
- Secrets MUST come only from env files: `.env.alphabot` for the app and `.env.alphabot-migrate`
  for migrations. The migrate credentials MUST NOT enter the running container.
- MySQL access MUST use:
  - TLS with a pinned CA
  - prepared statements only (`execute`), with `multipleStatements: false`. The one exception is
    the migration tool: it MAY run committed migration files with unprepared `query()`, because
    MySQL can't prepare `CREATE PROCEDURE` and some other DDL. It runs only under the migration
    account, still with `multipleStatements: false`, and never with user input. The running bot,
    its CLI and its tests of app code MUST NOT use `query()`, and a test MUST enforce that.
  - least-privilege accounts
  - `DATETIME(3)` timestamps in UTC

**Rationale:** registrations hold staff PII and the env files hold database credentials, so
neither may leak into logs or reach a process that does not need it.

### VIII. Security invariants are test-first

- Each invariant in principles II, III, IV, V, VI and VII MUST have an automated test, written
  before or with the code. Every behaviour change MUST add a test.
- These suites are required:
  - the denylist, against every destructive or secret path in the 13 OpenAPI specs (fixtures)
  - parameter injection
  - redaction
  - rate limits
  - memory bounds and eviction
  - fail-closed behaviour after a restart
  - TOTP against the RFC 6238 test vectors
  - session expiry and CSRF rejection
  - `JOIN` parsing in EN and BM
  - LID→phone resolution
  - first decision wins under concurrency
  - audit privilege denial, the hash chain and the purge floor
  - no PII in logs
  - a contract test that every seeded command path exists in its upstream's `/openapi.json`,
    checked against the committed fixtures because test containers cannot reach the upstreams
    (principle I)
- Tests MUST run in a `node:22` container (`node --test`), never on the host, whose Node is v12.
  DB tests MUST use a throwaway `mysql:9.3` container.

**Rationale:** these invariants are what make a bot with network access safe, so each needs a test
that fails the moment it breaks.

### IX. Simplicity and reuse

- The bot MUST use Node 22 with Baileys and few dependencies. The plan MUST justify each new
  dependency.
- Parking-permit patterns MUST be reused by copying and adapting. Code MUST NOT `require`
  anything from `parking-permit/`, and `parking-permit/` MUST NOT be modified. Code MAY be shared
  between folders inside `alphabot/`, such as the phase 2 `core/`. The patterns to copy:
  - `connection.js` and `baileysAdapter.js`
  - the security headers, `safeEqual` and lockout in `server.js`
  - the template parsing in `intake.js`
  - the approval flow in `adminGroup.js` and `approvalListener.js`
- Parking-permit's `tasks/lessons.md` MUST be read before copying.
- Users interact through text commands plus `MENU`, in English and Bahasa Melayu. Every
  user-facing string MUST go through `i18n.js`.
- Replies over 3,500 characters MUST be sent as `.txt` or `.csv` attachments.
- Each phase MUST build only what that phase needs (YAGNI).

**Rationale:** a small codebase built from patterns already proven in parking-permit is easier to
audit, and auditability matters more here than features.

## Technology and Deployment Constraints

- Runtime:
  - the `alphabot` service lives in the whatsabot repo's root `docker-compose.yml`, built from
    `./alphabot/bot`
  - it MUST run as the non-root `node` user, with `read_only: true`, a `tmpfs` at `/tmp`,
    `cap_drop: [ALL]` and `no-new-privileges`
  - it MUST have memory and CPU limits, and the memory limit MUST cover the in-memory state
    bounds from principle IV
  - it MUST have a `/healthz` healthcheck covering the process and a DB ping
- The admin page MUST bind only to `10.49.39.144:8061` (container port 5200).
- AlphaBot MUST use its own WhatsApp number, never the whatsabot or parking-permit login.
- The MVP upstreams are AMCC `:5505`, AGG `:5507` and Metro `:5514`. Admins add more later through
  the allowlist. Ports `5501`, `5502`, `5503`, `5504`, `5506` and `5515` MUST NOT be added.
- Phase 2:
  - `alphabot-mcp` and `alphabot-ollama` MUST be on the internal network only
  - the MCP server MUST have no DB account, and MUST re-check a 60 s HMAC caller token on every
    tool call
  - the CPU-only LLM gets at most 8 pre-selected tools, at most 3 tool calls and a 5 min timeout
  - tool output MUST be treated as data, never as instructions
  - write tools MUST NOT exist anywhere

## Development Workflow and Quality Gates

- Spec Kit lives in `alphabot/` (`.specify/`, `specs/`), so the constitution and specs ship with
  the AlphaBot code in the whatsabot repo. Feature work MUST NOT touch `parking-permit/` or the
  main whatsabot app.
- The Spec Kit flow is `specify → clarify → plan → tasks → analyze → implement`.
  - Every `plan.md` MUST have a Constitution Check gate covering principles I–IX, including the
    state classification table from principle IV. The gate MUST be re-checked after design.
  - `/speckit-analyze` MUST report no constitution violations before `/speckit-implement` runs.
- `tasks.md` MUST separate agent tasks from `[OPERATOR]` tasks (principle I). No agent task MAY
  touch a remote system.
- A feature is done only when:
  - its tests pass in the `node:22` container
  - the PII log scan passes
  - `alphabot/CLAUDE.md` and `PLAN.md` are updated wherever behaviour or decisions changed
- The agent MUST NOT commit, or push to a remote, without the user's explicit authorisation.

## Governance

- Precedence: where documents disagree, this order wins:
  1. the workspace security policy, `/home/amin/whatapps/CLAUDE.md`
  2. this constitution
  3. `alphabot/CLAUDE.md`
  4. `alphabot/docs/PLAN.md`
  5. any feature spec
- This constitution MUST NOT relax any rule in the workspace security policy.
- A constitution change that alters a decision in `PLAN.md` is an amendment, and `PLAN.md` MUST
  be updated in the same change.
- An amendment needs:
  - a written rationale
  - the user's explicit approval
  - updates to the affected docs (`PLAN.md`, `alphabot/CLAUDE.md`) and templates in the same
    change
  - a semantic version bump: MAJOR when a principle is removed or redefined, MINOR when one is
    added or materially expanded, PATCH for clarifications and wording
- Every plan, task list and review MUST verify compliance. Any complexity or deviation MUST be
  recorded in the plan's Complexity Tracking table, with the simpler alternative and why it was
  rejected.

**Version**: 1.3.1 | **Ratified**: 2026-11-20 | **Last Amended**: 2026-12-09
