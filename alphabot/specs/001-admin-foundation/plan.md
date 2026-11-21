# Implementation Plan: Admin Foundation

**Branch**: `alphabot-constitution` (no feature branch) | **Date**: 2026-11-20 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-admin-foundation/spec.md`

## Summary

Build steps 0–1 of PLAN.md: the bot skeleton and deployment, plus three capabilities.
- **Named admins**: scrypt passwords, mandatory TOTP, owner-set one-time passwords that expire after 72 h, and a forced password change at first sign-in.
- **Owner admin management**: add, role, disable/enable, 2FA reset, password reset, session revoke.
- **Audit log**: append-only and SHA-256-chained in `alphabot_audit`, enforced by grants, with a definer-rights purge procedure that leaves an anchor record.

Sessions, pending sign-in flows and lockout counters live in bounded memory and are gone after a restart. Three per-admin values are durable on the `admins` row:
- the last TOTP step, so codes stay unreplayable after a restart
- a `session_version`, so the operator CLI can end sessions from another process
- the one-time password's expiry

Each admin change and its audit record commit in one MySQL transaction across the two databases, so nothing changes without an audit record. The dashboard is static HTML with ES modules and Tailwind compiled at image build, under a strict CSP. Decisions and rejected alternatives are in [research.md](research.md).

## Technical Context

**Language/Version**: Node.js 22 LTS, CommonJS on the server (matching the parking-permit code it copies); browser ES modules for the dashboard.

**Primary Dependencies**: `express` 4, `mysql2` 3, `qrcode` 1.5. Build-time only: `@tailwindcss/cli` 4. Exact versions are pinned in `package-lock.json` (R2).

**Storage**: MySQL 9.3 (shared server), databases `alphabot` (admins, settings, schema_migrations) and `alphabot_audit` (audit_log, purge procedure). TLS with a pinned CA. Bounded in-process maps for ephemeral state.

**Testing**: `node --test` in `node:22-bookworm-slim`.
- `test/unit` uses in-memory fake stores and an injectable clock.
- `test/db` runs against a throwaway `mysql:9.3` on a private network, using the real `mysql-setup.sql` and migrations.

**Target Platform**: Linux Docker container (Ubuntu 22.04 host, Docker 29). Non-root `node`, read-only root filesystem, `tmpfs /tmp`, `cap_drop: ALL`.

**Project Type**: a web service (JSON admin API plus static dashboard), inside the future WhatsApp bot process.

**Performance Goals**: a few admins. Sign-in under 1 s at p95 (scrypt is about 100 ms). Admin API reads under 200 ms on the LAN. The audit append is serialised, and is fine at well under 50 appends/s.

**Constraints**:
- CSP `default-src 'self'`, no inline script or style, no CDN
- every in-memory store bounded (R11)
- container memory limit 256 MB
- generic errors with refs
- no PII or secrets in logs or responses
- no remote writes by the agent

**Scale/Scope**:
- ≤ 20 admin accounts
- 4 dashboard pages
- about 15 API routes
- 3 migrations
- 2 setup SQL scripts
- 1 operator CLI with 2 commands

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design.*

| Principle | Check | Pre-design | Post-design |
|---|---|---|---|
| I. Remote infrastructure is read-only for the agent | The agent writes code, SQL and docs only. Every run against the shared MySQL, every deploy, migrate, grant, `docker compose exec` and on-server check is [OPERATOR] (contracts/operator.md, quickstart §4). DB tests run on a throwaway `mysql:9.3` with no published port. No upstream API is called by this feature. | PASS | PASS |
| II. Narrow read-only gateway | Not in scope (there is no executor yet). Request refs (`A-`) and the never-echo-errors rule are set up for reuse. | N/A | N/A |
| III. Identity from WhatsApp, authorisation in code | Admin authorisation comes from the role re-read from the DB on every request (R7), checked in code on every write route. WhatsApp identity is out of scope. | PASS | PASS |
| IV. In-memory state with a durability boundary | State classification table below (detail in data-model.md). Every store is bounded with TTL (R11). Restart: sessions gone, limits at zero, no access gained (SC-005). The three durable additions are justified. Store interfaces with fakes are used in tests. One instance (`container_name`). | PASS | PASS |
| V. Every action audited, append-only | All FR-022 events, actions atomic with their audit record (R10), app account only `SELECT, INSERT` plus `EXECUTE` on the purge, the hash chain, `GET_LOCK` serialisation, the purge floor of 90 with an anchor, no bodies or secrets in records. | PASS | PASS |
| VI. JAMStack dashboard with Tailwind | Static pages, same-origin API, Tailwind compiled in a Docker build stage, literal class names, CSP without inline code, QR served as an SVG file (R6), the enrolment secret returned only under VI's enrolment exception (v1.0.2), `textContent` only, keyboard and AA (R17). Admin auth exactly as listed: scrypt, TOTP ±1 with reuse refused, HttpOnly SameSite=Strict cookie, 30 min / 8 h, `X-Requested-With` and `Origin`, lockout per IP and per username. | PASS | PASS |
| VII. Privacy and secret hygiene | `log.js` masks, and refs instead of content. The log-scan test covers every new log line. Secrets only from the env files, and the migrate credentials stay out of the bot container. TLS with a pinned CA, `execute` only in the app, `multipleStatements: false`, least privilege, `DATETIME(3)` UTC. | PASS | PASS (`migrate.js` uses `query()` for DDL under VII's migration exception, v1.0.3; T079 keeps it out of the bot) |
| VIII. Security invariants are test-first | The suites this feature owns: TOTP vectors, session expiry and CSRF, memory bounds and eviction, fail-closed restart, audit privilege denial, chain, purge floor, no PII in logs. Each one is in quickstart §1 and §2. | PASS | PASS |
| IX. Simplicity and reuse | 3 runtime dependencies plus 1 build dependency, each justified (R2). Security headers, `safeEqual`, the lockout shape and `/healthz` are copied from parking-permit, which itself is not modified or `require`d. `tasks/lessons.md` has been read: assert specific strings, no long timers in tests, in-flight guards. The dashboard is English-only until WhatsApp text arrives (R17). | PASS | PASS |
| Workflow gates | Agent and [OPERATOR] tasks are separated in tasks.md. Done = tests pass in node:22, the PII scan passes, and CLAUDE.md and PLAN.md are updated (§5 events and columns, new env names). | PASS | PASS |

**Gate result**: PASS. No constitution deviations remain: the enrolment secret is covered by VI's exception (v1.0.2) and `migrate.js`'s `query()` by VII's migration exception (v1.0.3). Complexity Tracking lists one added step. Nothing is unresolved.

### As built (re-checked 2026-11-21, T083)

Every row above still holds against the code. Differences from the design, none of which touches a principle:

- **Purge deletes a contiguous prefix** (`id <=` the newest row older than the cutoff), not `ts < cutoff`, so a clock step backwards can't leave a gap in the chain. R10 step 4 says the same now.
- **Owner check lives in `adminService`**, not only in the `owner` middleware, so a refused attempt is audited as `denied` (FR-020). The `owner` middleware exists and is tested but no route needs it.
- **`safeEqual` was not copied** from parking-permit: nothing in this feature compares a shared secret in constant time (passwords use scrypt `verify`, sessions use hashed lookups).
- **DB test setup**: `run.sh` migrates through `test/db/prepare.js` before applying `mysql-grant-purge.sql`, because the grant needs migration 003's procedure to exist.
- **Not yet verified on a real image**: T073 (Dockerfile) and T074 (compose services) were written and read, never built (`sudo docker` is [OPERATOR]/Min-approved only).
- **Log lines and the leak scan**: each new stdout line is asserted clean in `leak-scan.test.js` (health, purge, recover-owner, admin list, lockout summary, sign-out, dropped audit key, session check, bootstrap).

### State classification (constitution IV)

Full detail and in-memory shapes: [data-model.md](data-model.md).

| State | Class | Why |
|---|---|---|
| Admin accounts (`alphabot.admins`) | durable | Losing them breaks access control; already durable in the constitution |
| `admins.totp_last_step` | durable (new) | FR-006: a used code stays refused after a restart; in memory, a captured code could be replayed |
| `admins.session_version` | durable (new) | Lets the operator CLI, a separate process, end sessions (R7); in memory, the CLI path would fail open |
| `admins.otp_expires_at` | durable (new) | An expired one-time password must stay expired after a restart |
| Settings (`audit_retention_days`) | durable | Already durable in the constitution |
| Audit log | durable, append-only | Constitution V |
| `schema_migrations` | durable | Already durable in the constitution |
| Admin sessions, plus the admin → session index | ephemeral (memory) | A restart signs everyone out (fails closed). Cap 1,000, idle 30 min / absolute 8 h |
| Pending sign-in flows (including the unconfirmed TOTP secret) | ephemeral (memory) | Cap 200, TTL 10 min; losing one means signing in again |
| Lockout counters by IP and by username | ephemeral (memory) | Cap 10,000 each, TTL 15 min; a restart resets them to zero, as the spec accepts |
| Audit append mutex | ephemeral (memory) | Paired with MySQL `GET_LOCK` for cross-process order |

## Project Structure

### Documentation (this feature)

```text
specs/001-admin-foundation/
├── plan.md              # this file
├── research.md          # Phase 0: R1–R17
├── data-model.md        # Phase 1: tables, state classification, in-memory stores
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   ├── admin-api.md     # HTTP API
│   └── operator.md      # setup SQL, migrate, CLI, bootstrap checks
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks (not yet)
```

### Source Code

```text
whatsabot/                          (repo root; files outside alphabot/ that this feature touches)
├── docker-compose.yml              + services alphabot, alphabot-migrate (profile tools)
├── .env.alphabot.example           placeholders only
├── .env.alphabot-migrate.example   placeholders only
├── CLAUDE.md, DEPLOY.md            new service, port, env files, operator steps
└── alphabot/
    ├── deploy/
    │   ├── mysql-setup.sql         databases, accounts, grants; Step 0 placeholders with a guard
    │   └── mysql-grant-purge.sql   EXECUTE on the purge procedure after the first migrate
    ├── docs/runbook-recovery.md    owner recovery and BOT_SECRET rotation (FR-040)
    └── bot/
        ├── Dockerfile              stages: css (Tailwind) → deps (npm ci --omit=dev) → runtime (node user)
        ├── package.json, package-lock.json, .dockerignore
        ├── server.js               entry: config → db → bootstrap → http → purge timer
        ├── cli.js                  verify-audit, recover-owner
        ├── migrate.js              schema_migrations, `--;;` splitter, checksums
        ├── migrations/001_init.sql, 002_audit.sql, 003_purge.sql
        ├── lib/
        │   ├── config.js           env parsing and bootstrap validation (FR-002)
        │   ├── db.js               mysql2 pool, TLS with pinned CA, withTransaction()
        │   ├── log.js              prefix, maskPhone(), never logs bodies
        │   ├── requestRef.js       A-XXXXXX
        │   ├── boundedMap.js       cap + TTL + sweep + onEvict
        │   ├── passwords.js        scrypt, policy, dummy hash
        │   ├── totp.js             RFC 6238, base32, otpauth URI
        │   ├── secretBox.js        HKDF + AES-256-GCM
        │   ├── auditChain.js       canonical v1, hash, verify
        │   ├── audit.js            append (mutex + GET_LOCK), purge call
        │   ├── adminStore.js       SQL for admins/settings (interface; fake in tests)
        │   ├── sessions.js         sessions + pending flows
        │   ├── lockout.js          per-IP/username, audit hooks
        │   ├── authService.js      login, first password, enrol, change password
        │   ├── adminService.js     owner actions, last-owner rule, session_version
        │   └── http.js             express app: headers, CSRF, auth middleware, routes, error handler
        ├── admin/
        │   ├── index.html, password.html, enrol.html, app.html
        │   ├── js/api.js, dom.js, login.js, password.js, enrol.js, app.js, admins.js, palette.js
        │   └── src/app.css         Tailwind input → assets/app.css at build
        └── test/
            ├── unit/*.test.js      (fakes, injectable clock)
            ├── fixtures/rfc6238.json
            └── db/run.sh, *.test.js
```

**Structure decision**: one service under `alphabot/bot`, as PLAN.md "Layout" sets out. Server modules sit in `lib/` so the later WhatsApp modules can sit beside them. The dashboard is served from `bot/admin`. No separate frontend project, since Tailwind is the only build step.

## Phase notes for /speckit-tasks

- **Order**: config and log → boundedMap → passwords, totp, secretBox (pure, test-first) → auditChain → db, migrations, setup SQL with DB tests → audit, adminStore → sessions, lockout → authService, adminService → http → dashboard pages → CLI → Dockerfile, compose, env examples → docs.
- **[OPERATOR] tasks**:
  - the Step 0 inspection and filling the placeholders
  - running `mysql-setup.sql` and `mysql-grant-purge.sql`
  - migrate, deploy, and the quickstart §4 checks
  - copying the CA into `alphabot_data`
- **On completion**:
  - PLAN.md §5: the new events, the `target` and `client_ip` columns, and `params` as `TEXT`
  - PLAN.md §8: `ADMIN_ORIGIN`, the grant-purge step
  - `alphabot/CLAUDE.md` Commands: the DB test runner and CLI commands
  - root `CLAUDE.md` and `DEPLOY.md`

## Complexity Tracking

| Added complexity | Why needed | Simpler alternative rejected because |
|---|---|---|
| A second grant script (`mysql-grant-purge.sql`) after the first migrate | `GRANT EXECUTE ON PROCEDURE` needs the procedure to exist, and the migrate account must not hold `GRANT OPTION` (PLAN.md) | Granting `EXECUTE ON alphabot_audit.*` is broader than constitution V allows. Giving migrate `GRANT OPTION` breaks least privilege |
