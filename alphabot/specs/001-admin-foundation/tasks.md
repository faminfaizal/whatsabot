---

description: "Task list for feature 001 admin-foundation"
---

# Tasks: Admin Foundation

**Input**: Design documents from `specs/001-admin-foundation/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: required. Constitution VIII makes the security invariants test-first: write each test task before its implementation and see it fail.

**Organization**: grouped by user story (spec.md US1–US6). The [OPERATOR] tasks in the last phase are run by Min at the server and never by the agent (constitution I).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US6 from spec.md
- **[OPERATOR]**: a human-run step; the agent prepares it and does not run it

## Path conventions

- All paths are relative to `alphabot/` unless they start with `/` or `../` (the whatsabot repo root).
- **Unit tests**: `sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm test'`
- **DB tests**: `bot/test/db/run.sh`, run **without** sudo. It calls only the docker commands listed in T022 (quickstart §2).

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: project skeleton and tooling.

- [X] T001 Create the folder skeleton from plan.md "Source Code": `bot/lib/`, `bot/migrations/`, `bot/admin/{js,src,assets}/`, `bot/test/{unit,db,helpers,fixtures}/`, `deploy/`, `docs/`. Add `bot/.gitignore` covering `node_modules/`, `admin/assets/app.css` and `test/.tmp/`.
- [X] T002 Create `bot/package.json`: private, `"engines": {"node": ">=22"}`, CommonJS. Scripts:
  - `test`: `node --test 'test/unit/*.test.js'` (Node 22 doesn't expand a bare folder)
  - `test:db`: `node --test --test-concurrency=1 'test/db/*.test.js'`
  - `build:css`: `tailwindcss -i admin/src/app.css -o admin/assets/app.css --minify`

  Runtime dependencies `express` 4, `mysql2` 3 and `qrcode` 1.5, and dev dependency `@tailwindcss/cli` 4, all at exact versions released at least 14 days ago (research R2).
  Generate `bot/package-lock.json` with `npm install` in a `node:22-bookworm-slim` container. **Ask Min first**: `npm install` is outside the standing test authorisation, which covers `npm ci`.
- [X] T003 [P] Create `bot/.dockerignore` (node_modules, test, `.tmp`, `*.md`, `.git*`).
- [X] T004 [P] Create test helpers:
  - `bot/test/helpers/clock.js`: an injectable fake clock with `now()` and `advance(ms)`
  - `bot/test/helpers/captureLog.js`: captures everything written through `log.js`, for scans
- [X] T005 [P] Write `bot/test/unit/log.test.js`, then implement `bot/lib/log.js`:
  - an `[alphabot]` prefix
  - `info`, `warn` and `error` take a message plus a request ref only, never objects or bodies
  - `maskPhone('+60123456789') === '+60••••6789'` (constitution VII)
  - also create the scaffold of `bot/test/unit/leak-scan.test.js` with its planted values and a `captureLog` scan. From here on, **every task that adds a log line extends this scan in the same task** (constitution VII); T078 completes it with the full flow

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: the pure security primitives, the DB layer and schema, the audit append, and the HTTP base. Every story depends on them.

**⚠️ CRITICAL**: no user story work starts until this phase is done.

- [X] T006 [P] Write `bot/test/unit/boundedMap.test.js`:
  - cap enforced, oldest evicted first
  - TTL expiry, both lazily and through `sweep()`
  - `onEvict` called with the reason (`ttl` or `cap`)
  - 100,000 distinct inserts never exceed the cap (SC-008)
  - the sweep timer is `unref`'d
- [X] T007 [P] Implement `bot/lib/boundedMap.js` to pass T006 (research R11).
- [X] T008 [P] Write `bot/test/unit/requestRef.test.js`, then implement `bot/lib/requestRef.js`: `A-` followed by 6 Crockford base32 characters from `crypto.randomInt` (R12; `data-model.md` audit_log.request_id).
- [X] T009 [P] Write `bot/test/unit/passwords.test.js`:
  - the policy rejects passwords shorter than 12 or longer than 128 characters, the username, and every entry on the defaults list (FR-009)
  - the stored format is `scrypt$15$8$1$…` and round-trips
  - a wrong password fails
  - `verifyDummy()` runs a real scrypt
  - comparisons are constant-time
- [X] T010 Implement `bot/lib/passwords.js` to pass T009 (R3; `data-model.md` admins.password_hash).
- [X] T011 [P] Write `bot/test/unit/secretBox.test.js`:
  - encrypt and decrypt round-trip
  - the format is `v1.<iv>.<tag>.<ct>`
  - decryption fails with a different AAD (admin id), a different `BOT_SECRET`, or a tampered tag
- [X] T012 Implement `bot/lib/secretBox.js` (HKDF-SHA256 then AES-256-GCM, R5; `data-model.md` admins.totp_secret_enc).
- [X] T013 [P] Write `bot/test/unit/config.test.js`:
  - start is refused for a missing or invalid `BOT_ADMIN_USER` or a weak `BOT_ADMIN_PASSWORD`, but only when bootstrap is needed (FR-002)
  - start is always refused for a `BOT_SECRET` under 32 bytes, a missing `DB_CA_FILE`, or a missing or invalid `ADMIN_ORIGIN`
  - error messages name the setting, never its value
- [X] T014 Implement `bot/lib/config.js` to pass T013 (data-model.md "Env"). It uses `passwords.policy`.
- [X] T015 [P] Write `bot/test/unit/auditChain.test.js`:
  - byte-exact canonical v1 strings for fixed rows, including NULLs (`-1:`) and multibyte UTF-8 lengths
  - the genesis `prev_hash`
  - `verify()` returns `intact`; an edited field is reported as `hash` at the first, a middle and the last row; a re-hashed edit is reported as `link` at the next row (SC-004)
  - a first row whose `prev_hash` matches the latest `audit_purged.detail.boundary_prev_hash` is accepted
- [X] T016 Implement `bot/lib/auditChain.js` to pass T015 (research R10; field order from `data-model.md` audit_log).
- [X] T017 Write `bot/test/unit/db.test.js`, then implement `bot/lib/db.js`:
  - a mysql2/promise pool of 10 with `multipleStatements: false` and `timezone: 'Z'`
  - TLS through `ssl: { ca }` read from `DB_CA_FILE`, refusing to start without it
  - `createPool({ ssl })` accepts an injected `ssl`, used by tests
  - `withTransaction(fn)`
  - `execute` only (R15)
- [X] T018 Write `bot/migrations/001_init.sql` with statements separated by `--;;` lines: `schema_migrations`, `admins` and `settings`, plus the seed `audit_retention_days = '365'`.
  - Columns, types, collation and indexes are exactly as `data-model.md` defines them: admins.id, admins.username (UNIQUE, `utf8mb4_bin`), admins.role, admins.status, admins.password_hash, admins.must_change_password, admins.otp_expires_at, admins.totp_secret_enc, admins.totp_last_step, admins.session_version, admins.last_login_at, admins.created_at, admins.updated_at, admins.created_by, settings.name, settings.value, settings.updated_at, schema_migrations.version, schema_migrations.checksum, schema_migrations.applied_at.
- [X] T019 Write `bot/migrations/002_audit.sql`: `alphabot_audit.audit_log` with columns exactly as `data-model.md` defines audit_log.id, audit_log.ts, audit_log.request_id, audit_log.actor_type, audit_log.actor_id, audit_log.event, audit_log.target, audit_log.client_ip, audit_log.command, audit_log.params, audit_log.upstream, audit_log.http_status, audit_log.latency_ms, audit_log.bytes, audit_log.result, audit_log.detail, audit_log.prev_hash and audit_log.hash, plus the indexes `(ts)`, `(request_id)` and `(event, ts)`. Every column must exist now, because the table is append-only and the hash format (R10) covers all of them.
- [X] T020 Write `bot/test/unit/migrate.test.js`, then implement `bot/migrate.js` (R14). It exports `run(config)` for the DB test harness (T022), and its CLI entry calls the same `run()`:
  - the `--;;` splitter keeps procedure bodies intact
  - a SHA-256 checksum per file, refusing if an applied file changed
  - output lines `applied <v>` / `skip <v>` / `ok`, exit 0 or 1, and no credentials or paths in the output
  - DDL through `query()`, as constitution VII's migration exception allows (v1.0.3)
  - reads `MIGRATE_USER`, `MIGRATE_PASSWORD`, `DB_HOST`, `DB_PORT` and `DB_CA_FILE`
- [X] T021 Write `deploy/mysql-setup.sql` per contracts/operator.md §1:
  - the first statement is the guard `DO __STEP0_CLIENT_HOST__, __APP_PASSWORD__, __MIGRATE_PASSWORD__;`
  - both databases (`utf8mb4`)
  - `alphabot_app` and `alphabot_migrate` with `REQUIRE SSL` and exactly the grants listed
  - idempotent (`IF NOT EXISTS`)
- [X] T022 Write `bot/test/db/run.sh` (quickstart §2). The script itself runs **without** sudo (constitution I). The only privileged commands it may issue are:
  - `sudo docker network create alphabot-test-<random>`, and `sudo docker network rm` of that same network in a `trap` that always runs
  - `sudo docker run -d --rm --name alphabot-test-mysql-<random> --network <that network> mysql:9.3` (no `-p`), and `sudo docker stop` of that same container in the `trap`, which removes it because of `--rm`
  - `sudo docker run --rm -i --network <that network> mysql:9.3 mysql …` as a client container to wait for readiness and to apply the setup SQL as root, through stdin
  - `sudo docker run --rm --network <that network> -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm run test:db'`

  `docker exec`, `docker cp`, `docker network ls` and running the script with sudo are not used.
  The `trap` checks its own cleanup by the exit codes of `stop` and `network rm`.
  - before anything else, feed the **unfilled** `deploy/mysql-setup.sql` to the `mysql:9.3` client container and require a non-zero exit, then check that `SHOW DATABASES LIKE 'alphabot%'` returns nothing. This proves the placeholder guard (FR-034) with the real `mysql` client, which the node tests can't do.
  - copy `deploy/mysql-setup.sql` to `bot/test/.tmp/` and substitute test values (host `'%'`, random passwords generated per run and passed with `-e`, never written to a `.env*` file)
  - migrations run inside the `node --test` process: `bot/test/db/harness.js` calls `migrate.js`'s exported `run()` as the migrate account once, in `before()`, so no extra container command is needed
  - mount nothing outside `alphabot/` (constitution I)
  - never `rm` with an unguarded variable path (parking-permit lesson 5)
- [X] T023 Write `bot/test/db/setup.test.js`:
  - the grants match contracts/operator.md §1 exactly (`SHOW GRANTS`)
  - a non-TLS connection as `alphabot_app` is refused
  - running migrations twice prints `skip` for each file
- [X] T024 Write `bot/test/unit/audit.test.js` (fake connection: mutex ordering, lock timeout fails the append, `ts` set by the app, hash computed with auditChain) and `bot/test/db/audit-append.test.js` (50 concurrent appends from two pools keep the chain intact). Then implement `append(conn, record)` in `bot/lib/audit.js`:
  - in-process mutex plus `GET_LOCK('alphabot_audit', 5)`
  - read the latest hash, then `INSERT`
  - `RELEASE_LOCK` after the caller commits or rolls back (R10)
- [X] T025 Implement `bot/lib/adminStore.js`, the SQL store interface for admins and settings (`execute` only, fully qualified `alphabot.*` names), and a matching in-memory fake in `bot/test/helpers/fakeStore.js`. Methods:
  - `countAdmins`, `findByUsername`, `findById`, `insertAdmin`, `updateAdmin`
  - `lockActiveOwners` (`SELECT … FOR UPDATE`)
  - `consumeTotpStep` (the conditional update from R4, returning `affectedRows === 1`)
  - `bumpSessionVersion`, `getSetting`

  Fields follow `data-model.md` admins.totp_last_step, admins.session_version, admins.otp_expires_at and admins.must_change_password.
- [X] T026 Write `bot/test/unit/http-base.test.js`, then implement the app factory in `bot/lib/http.js`:
  - the security headers and CSP exactly as in R8
  - a 16 KB JSON limit; a malformed body gets `400 {error, ref}`
  - the CSRF check (`X-Requested-With: alphabot` plus `Origin === ADMIN_ORIGIN`) on every non-GET request, refused with `403` and nothing executed (FR-016)
  - a request ref on every request
  - an error handler that never sends `e.message` (FR-029)
  - `/api/*` sends `Cache-Control: no-store`
  - static files served from `bot/admin`
- [X] T027 Implement the `bot/server.js` skeleton: config, then pool, then http listening on 5200, with graceful shutdown on SIGTERM. Bootstrap and timers come in later tasks.

**Checkpoint**: the primitives and schema are tested and the DB test harness works. User stories can start.

---

## Phase 3: User Story 1 - First owner signs in with password and authenticator code (Priority: P1) 🎯 MVP

**Goal**: bootstrap the owner, then sign in: choose a password, enrol the authenticator, and sign in with password plus code.

**Independent Test**: empty DB plus valid bootstrap env, then sign in, change the password, enrol, sign out (by restart in this phase), and sign in with password and code (spec US1).

### Tests for User Story 1 ⚠️ (write first, see them fail)

- [x] T028 [P] [US1] Add the RFC 6238 Appendix B SHA1 vectors (6-digit truncation) in `bot/test/fixtures/rfc6238.json` and write `bot/test/unit/totp.test.js`:
  - the vectors
  - ±1 step accepted, ±2 refused
  - base32 encode and decode
  - the `otpauth://` URI matches contracts/admin-api.md
  - `match(secret, code, now, lastStep)` returns the earliest step greater than `lastStep`, or null
- [x] T029 [P] [US1] Write `bot/test/unit/sessions.test.js` with the fake clock:
  - a session ends after 30 min idle or 8 h absolute (FR-010)
  - one session per admin, and a new one replaces the old (FR-013a)
  - the admin → session index loses its entry whenever the session map drops one (expiry, cap eviction, sign-out, revoke), so it never holds more entries than the session map (constitution IV)
  - a pending flow is limited to its step, has a 10 min TTL and a cap of 200
  - a fresh store accepts no old token (FR-013, SC-005)
  - only SHA-256s are stored
- [x] T030 [P] [US1] Write `bot/test/unit/authService.test.js` with the fake store and audit:
  - bootstrap creates exactly one owner plus `owner_bootstrapped`, and a second start changes nothing (FR-001); if the audit write fails, no owner is created
  - first sign-in goes `change_password`, then `enrol`, then `done`, with `password_changed`, `2fa_enrolled` and `admin_login`
  - an enrolled sign-in needs the code
  - a reused or earlier step is refused (FR-006)
  - an expired one-time password is refused (FR-009)
  - the new password must differ from the one-time password (FR-009a)
  - changing your own password keeps the current session (FR-009b)
  - `admin_login.detail.replaced_session`
  - every failure gives the same result, and `detail.reason` is only in the audit (FR-008)
- [x] T031 [P] [US1] Write `bot/test/unit/auth-routes.test.js` against contracts/admin-api.md "Sign-in flow":
  - status codes and bodies
  - cookie flags (`HttpOnly`, `SameSite=Strict`, `Path=/`)
  - a pending cookie can't reach `/api/me` or `/api/admins` (FR-003)
  - `GET /api/auth/enrol` is the only response containing `manualKey` (FR-004)
  - `qr.svg` is `image/svg+xml` with `no-store`
  - a DB failure gives `503` with a ref
- [x] T032 [P] [US1] Write `bot/test/unit/static.test.js`:
  - no `<script>` without `src` and no `style=` in `bot/admin/*.html`
  - no `innerHTML`, `outerHTML` or `insertAdjacentHTML` in `bot/admin/js/`
  - no class name built by concatenation or a template literal (constitution VI)
- [x] T033 [P] [US1] Write `bot/test/db/auth.test.js`:
  - two concurrent sign-ins with the same valid code: exactly one succeeds (FR-007)
  - `totp_last_step` survives a new service instance, so a used code stays refused after a restart (FR-006)

### Implementation for User Story 1

- [x] T034 [P] [US1] Implement `bot/lib/totp.js` to pass T028 (R4).
- [x] T035 [P] [US1] Implement `bot/lib/sessions.js` to pass T029 (R7, R11). Use `boundedMap` and the in-memory Session and Pending flow shapes from data-model.md.
- [x] T036 [US1] Implement `bot/lib/authService.js` to pass T030:
  - `bootstrapIfEmpty`, `login`, `firstPassword`, `enrolStart`, `enrolConfirm` and `changeOwnPassword`
  - each one is a single `withTransaction` covering the store change and `audit.append`; sessions and cookies are issued only after commit (FR-025)

  Fields: `data-model.md` admins.must_change_password, admins.otp_expires_at (72 h), admins.totp_secret_enc, admins.totp_last_step, admins.session_version, admins.last_login_at.
- [x] T037 [US1] Add the auth middleware to `bot/lib/http.js`:
  - `session`: the cookie is read, then the admin row is re-read; refused if the account is disabled or `session_version` changed (R7); updates `lastSeenAt`
  - `pending:<step>`: the cookie must be for that step
  - `owner`: the current role must be owner
- [x] T038 [US1] Add the routes `POST /api/auth/login`, `POST /api/auth/first-password`, `GET /api/auth/enrol`, `GET /api/auth/enrol/qr.svg`, `POST /api/auth/enrol`, `GET /api/me` and `POST /api/me/password` to `bot/lib/http.js`, per contracts/admin-api.md, to pass T031.
- [x] T039 [US1] Call `authService.bootstrapIfEmpty()` from `bot/server.js` before listening. On a config or audit error, exit 1 with a log line that names the setting (FR-002, spec Edge Cases).
- [x] T040 [P] [US1] Create the Tailwind input `bot/admin/src/app.css` and the fixed colour pairs in `bot/admin/js/palette.js`, and write `bot/test/unit/contrast.test.js` (WCAG ratio at least 4.5:1 for text and 3:1 for UI; SC-009).
- [x] T041 [P] [US1] Implement `bot/admin/js/api.js` and `bot/admin/js/dom.js`:
  - `api.js`: fetch with `X-Requested-With: alphabot`, JSON, and errors surfaced as `{error, ref}`
  - `dom.js`: element builders that use `textContent` only, and an alert region with `role="alert"`
- [x] T042 [US1] Create `bot/admin/index.html` and `bot/admin/js/login.js`:
  - fields for username, password and code (`inputmode="numeric"`, `autocomplete="one-time-code"`)
  - navigation driven by `next`
  - the generic error is shown with its ref
  - labelled inputs, with `focus-visible` rings
- [x] T043 [US1] Create `bot/admin/password.html` and `bot/admin/js/password.js`:
  - used both for first sign-in (`/api/auth/first-password`) and for a signed-in change (`/api/me/password`, which also asks for the current password)
  - the rules are listed on the page
- [x] T044 [US1] Create `bot/admin/enrol.html` and `bot/admin/js/enrol.js`: the QR as `<img src="/api/auth/enrol/qr.svg" alt>`, the manual key in groups of 4 (from `GET /api/auth/enrol`), and a code form.
- [x] T045 [US1] Create `bot/admin/app.html` and `bot/admin/js/app.js`:
  - the shell, with `role="tablist"` (Admins only, FR-037) and arrow-key navigation
  - shows the username and role from `/api/me`
  - a "Change password" link
  - any `401` goes back to `index.html`

**Checkpoint**: US1 works with tests passing. This is the minimum usable dashboard (MVP).

---

## Phase 4: User Story 2 - Every admin and system action is audited, append-only (Priority: P1)

**Goal**: prove the audit guarantees: privileges, atomicity, verification, and no secrets in records.

**Independent Test**: per action, one record; the app account can't change or delete records; a root edit is reported at its row (spec US2).

### Tests for User Story 2 ⚠️

- [x] T046 [P] [US2] Write `bot/test/db/audit-privileges.test.js`: as `alphabot_app`, `UPDATE`, `DELETE`, `TRUNCATE`, `DROP` and `ALTER` on `audit_log` each fail with a privilege error (1142 / 1227) and leave the rows unchanged (FR-026, SC-006).
- [x] T047 [P] [US2] Write `bot/test/db/audit-atomic.test.js`:
  - an admin change whose audit insert is forced to fail (a held `GET_LOCK` from another connection causes a timeout) leaves the admin row unchanged, and the API returns `503` with a ref (FR-025)
  - bootstrap with a failing audit creates no owner
- [x] T048 [P] [US2] Write `bot/test/db/audit-verify.test.js`: a root edit of the first, a middle and the last row is reported at that id; the untouched log reports `intact` (FR-028, SC-004).
- [x] T049 [P] [US2] Write `bot/test/unit/audit-content.test.js`:
  - drive the US1 flows with planted values (password, one-time password, code, base32 secret, session token)
  - no audit row contains any of them
  - `detail` keys for each event are only those listed in the events table in `data-model.md` (FR-024)

### Implementation for User Story 2

- [x] T050 [US2] In `bot/lib/audit.js`, add a per-event `detail` allow-list built from the `data-model.md` events table (it covers audit_log.detail, audit_log.actor_type, audit_log.result and audit_log.target). An unknown key is always dropped and logged (key name only, never the value). Tests assert no key was dropped, so production and tests behave the same.
- [x] T051 [US2] Add `verifyAll(conn)` to `bot/lib/audit.js`: stream rows by id in pages of 5,000 into `auditChain.verify`.
- [x] T052 [US2] Write `bot/test/unit/cli.test.js` (output text and exit codes with a fake), then implement `bot/cli.js verify-audit` per contracts/operator.md §4 (FR-036).

**Checkpoint**: US1 and US2 are complete. This is the P1 scope.

---

## Phase 5: User Story 3 - The owner manages admins (Priority: P2)

**Goal**: every owner action plus the Admins tab.

**Independent Test**: spec US3. Add, change a role, disable a signed-in admin, re-enable, reset 2FA, reset a password, try to demote the last owner, and check an auditor is read-only.

### Tests for User Story 3 ⚠️

- [x] T053 [P] [US3] Write `bot/test/unit/adminService.test.js`:
  - add: username rules and uniqueness, role, one-time password policy, `otp_expires_at` 72 h ahead, `admin_added`
  - role change: `from`/`to`, and the new role applies on the target's next request
  - disable: the target's sessions end
  - enable: a new one-time password, TOTP cleared, `must_change_password`
  - reset 2FA: sessions end
  - reset password: TOTP kept, sessions end
  - revoke sessions
  - disabling or demoting the last active owner is refused with `409` and audited as `denied`
  - an action by a non-owner is audited as `denied` (FR-018 to FR-020)
- [x] T054 [P] [US3] Write `bot/test/unit/admin-routes.test.js` against contracts/admin-api.md "Admins":
  - every route, status code and body
  - `GET /api/admins` fields exactly as the contract lists them, including `oneTimePassword: pending|expired`, with no hashes, secrets or tokens (FR-021)
  - admin and auditor get `403` on every owner route (FR-020)
- [x] T055 [P] [US3] Write `bot/test/db/last-owner.test.js`: two owners demote each other at the same time; exactly one change commits, so one active owner always remains.

### Implementation for User Story 3

- [x] T056 [US3] Implement `bot/lib/adminService.js` to pass T053:
  - `addAdmin`, `changeRole`, `disable`, `enable`, `reset2fa`, `resetPassword` and `revokeSessions`
  - each one is a single `withTransaction` covering the store change and `audit.append`
  - the last-owner rule uses `lockActiveOwners`
  - in-memory sessions are dropped after commit, and `session_version` is bumped in the same transaction

  Fields: `data-model.md` admins.username, admins.role, admins.status, admins.session_version, admins.otp_expires_at, admins.must_change_password, admins.totp_secret_enc, admins.created_by.
- [x] T057 [US3] Add `GET /api/admins` and every owner route to `bot/lib/http.js`, per contracts/admin-api.md, to pass T054.
- [x] T058 [US3] Implement the Admins tab in `bot/admin/js/admins.js`, used by `app.html`:
  - a table with a caption
  - owner-only controls: an add form, a role select, disable/enable, reset 2FA, reset password and revoke; one-time password inputs on add, enable and reset
  - a confirm step before disable, reset and revoke
  - results and errors (with ref) announced through the alert region
  - keyboard operable, using `dom.js` only

**Checkpoint**: P1 and US3 work independently.

---

## Phase 6: User Story 4 - Sessions expire and fail closed (Priority: P2)

**Goal**: lockout, sign-out, and the expiry, restart and CSRF behaviour proved over HTTP.

**Independent Test**: spec US4.

### Tests for User Story 4 ⚠️

- [x] T059 [P] [US4] Write `bot/test/unit/lockout.test.js` with the fake clock:
  - 5 failures by IP, or by username, lock it; the 6th is refused even with correct credentials (SC-010)
  - the lockout check happens before the password is checked
  - refusals are counted; 1,000 refusals then expiry give exactly 5 `admin_login_failed`, 1 `admin_lockout` and 1 `admin_lockout_ended` with `refused: 1000` (FR-017a)
  - an entry evicted by the cap also writes `admin_lockout_ended`
  - unknown usernames are counted and recorded as `unknown`
  - a new instance starts at zero (FR-014)
- [x] T060 [P] [US4] Write `bot/test/unit/session-routes.test.js` over HTTP with the fake clock:
  - idle 30 min and absolute 8 h return `401`
  - logout gives `204`, and the old cookie then gets `401`
  - logout still ends the session when the audit write fails (spec Assumptions)
  - revoke-sessions ends the target's session
  - a second sign-in ends the first (FR-013a)
  - a new app instance rejects the old cookie (SC-005)
  - every write route without the header or with a foreign `Origin` gets `403` and changes nothing (FR-016)

### Implementation for User Story 4

- [x] T061 [US4] Implement `bot/lib/lockout.js` to pass T059, using `boundedMap` with the `onEvict` audit hook (R9). Entries follow the in-memory Lockout shape in data-model.md.
- [x] T062 [US4] Wire the lockout into `bot/lib/authService.js`:
  - `login` checks before verifying and records failures
  - a wrong current password in `changeOwnPassword` counts as a failure
  - start the 60 s sweep timer (`unref`) from `bot/server.js`
- [x] T063 [US4] Add `POST /api/auth/logout` to `bot/lib/http.js` (`admin_logout`, ending the session even if the audit write fails), and a sign-out button plus `401` handling in `bot/admin/js/app.js`.

**Checkpoint**: P1 and P2 are complete.

---

## Phase 7: User Story 5 - Old audit records are purged without breaking verification (Priority: P3)

**Goal**: the purge procedure, its grant and the daily scheduler.

**Independent Test**: spec US5.

### Tests for User Story 5 ⚠️

- [x] T064 [P] [US5] Write `bot/test/db/purge.test.js`:
  - `CALL purge_older_than(30)` is refused
  - rows back-dated by root plus a `purge_older_than(365)`: only the old rows go, exactly one `audit_purged` is written, and the Node `verifyAll` reports `intact` (the SQL and Node canonical cross-check)
  - a run with nothing old still writes exactly one anchor with `deleted: 0`, and verification stays `intact` (constitution V)
  - a purge that removes **every** row leaves only the anchor; its `boundary_prev_hash` equals its own `prev_hash`, and verification reports `intact`
  - after a partial purge, `boundary_prev_hash` equals the first kept row's `prev_hash`
  - an edit after a purge is still reported at its row (SC-004)
  - the app account can `CALL` the procedure but still can't `DELETE`
- [x] T065 [P] [US5] Write `bot/test/unit/purge-scheduler.test.js` with fake timers:
  - the first run comes 5 min after start, then every 24 h
  - it reads `audit_retention_days`, defaulting to 365, and refuses values under 90 (FR-030)
  - a zero-deletion run still results in one `audit_purged` record

### Implementation for User Story 5

- [x] T066 [US5] Write `bot/migrations/003_purge.sql`: the `SQL SECURITY DEFINER` procedure `alphabot_audit.purge_older_than(days)` (R10 steps 1–6).
  - The canonical v1 hash is built in SQL with `CONCAT(LENGTH(x), ':', x)` and `SHA2(…, 256)`, with the field order of the `data-model.md` audit_log columns.
  - This is a third migration, separate from plan.md's two, so that US5 stays independent and 002 is never edited.
- [x] T067 [US5] Write `deploy/mysql-grant-purge.sql` (contracts/operator.md §3, with the same host guard), and make `bot/test/db/run.sh` apply it after migrating.
- [x] T068 [US5] Add `purge()` to `bot/lib/audit.js` (`CALL` with the retention setting) and the scheduler to `bot/server.js` (both timers `unref`'d) to pass T065 (FR-031, FR-032).

**Checkpoint**: retention works.

---

## Phase 8: User Story 6 - Operator deploys the bot and checks its health (Priority: P3)

**Goal**: health check, recovery CLI, image and compose.

**Independent Test**: spec US6, plus quickstart §3 and §4.

### Tests for User Story 6 ⚠️

- [x] T069 [P] [US6] Write `bot/test/unit/health.test.js`:
  - `200 {"status":"ok"}` when `SELECT 1` answers within 2 s
  - otherwise `503 {"status":"unhealthy"}`
  - the body has exactly that one key and no other headers revealing versions (FR-035)
- [x] T070 [P] [US6] Write `bot/test/unit/cli-recover.test.js` with an injected stdin and stdout:
  - `recover-owner` refuses anyone who is not an active owner
  - `--reset 2fa` clears TOTP, bumps `session_version` and writes `2fa_reset` with actor `system` and `via: cli`
  - `--reset password` asks twice with echo off, applies the policy, sets a 72 h expiry, and writes `password_reset`
  - no secret ever appears in the output (FR-040)

### Implementation for User Story 6

- [x] T071 [US6] Add `GET /healthz` to `bot/lib/http.js` to pass T069.
- [x] T072 [US6] Implement `bot/cli.js recover-owner` to pass T070 (contracts/operator.md §4). It reuses `adminStore`, `audit` and `passwords`.
- [x] T073 [US6] Write `bot/Dockerfile` with three stages:
  - `css` (`node:22-bookworm-slim`): `npm ci`, then `npm run build:css`
  - `deps`: `npm ci --omit=dev`
  - `runtime` (`node:22-bookworm-slim`): `USER node`, only the app files plus `admin/assets/app.css`, `HEALTHCHECK` on `/healthz`, `CMD ["node","server.js"]`

  Pin the base image by digest at implement time.
- [x] T074 [US6] Add the services `alphabot` and `alphabot-migrate` to `../docker-compose.yml`, per PLAN.md §8:
  - `alphabot`: `container_name: alphabot`, port `${BIND_IP:-10.49.39.144}:8061:5200`, `env_file: .env.alphabot`, volume `alphabot_data:/data`, `user: node`, `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]`, `no-new-privileges`, memory 256 MB and CPU limits
  - `alphabot-migrate`: profile `tools`, `env_file: .env.alphabot-migrate`, `command: node migrate.js`
- [x] T075 [P] [US6] Create `../.env.alphabot.example` and `../.env.alphabot-migrate.example` with placeholders only (`data-model.md` "Env"; constitution I).
- [x] T076 [P] [US6] Write `docs/runbook-recovery.md`:
  - owner recovery with `recover-owner` (both modes)
  - rotating `BOT_SECRET`, which forces a 2FA reset for every admin (R5)
  - `verify-audit`, and what to do if it reports `broken`

**Checkpoint**: every story is done in code.

---

## Phase 9: Polish & Cross-Cutting Concerns

- [x] T077 Write `bot/test/unit/audit-coverage.test.js`: drive every FR-022 action once through HTTP with the fake store, and assert exactly one record per action with the right event, actor, target and result, and for sign-in events (`admin_login`, `admin_login_failed`, `admin_lockout`) the caller's `client_ip` (SC-003, FR-023).
- [x] T078 Complete `bot/test/unit/leak-scan.test.js`, started in T005 (constitution VII; parking-permit lesson 7: assert specific strings):
  - run the full flow with planted values: password, one-time password, code, base32 secret, cookie token, `scrypt$` prefix, `/app/`, `/data/`, and a phone number
  - capture every response body and header, and all stdout through `captureLog`
  - assert none of the planted values appears, apart from the one allowed `manualKey` response (SC-007, FR-039)
- [x] T079 [P] Write `bot/test/unit/no-raw-query.test.js`: no `.query(` and no `multipleStatements: true` anywhere under `bot/lib/`, `bot/server.js` or `bot/cli.js`. `migrate.js` is the only allowed exception (constitution VII, v1.0.3).
- [x] T080 Run the full unit suite and `bot/test/db/run.sh` (without sudo). Both must be green, and the script's `trap` must report that its container and network were removed.
- [x] T081 Ask Min to approve `sudo docker build -t alphabot:test bot` (quickstart §3). Check the CSS stage output and that no Tailwind binary is in the runtime image.
- [x] T082 Update the docs:
  - `docs/PLAN.md` §8: `ADMIN_ORIGIN`, `mysql-grant-purge.sql`, migration 003. (§5 columns and events were updated before implementation; only re-check them against the code.)
  - the `alphabot/CLAUDE.md` Commands section: `test/db/run.sh`, `cli.js verify-audit`, `recover-owner`
  - the root `../CLAUDE.md` and `../DEPLOY.md`: the new service, port 8061, env files, operator steps
- [x] T083 Re-check the plan.md Constitution Check against the code as built, and tick the done tasks in this file.

---

## Phase 10: Operator rollout (Min, at the server)

Prepared by the agent and run by Min. The agent never runs these (constitution I).

- [-] T084 [OPERATOR] SKIPPED by Min 2026-11-21 (the `amin_ro` login kept failing with error 1045). The TLS support and client host are confirmed at T085 instead: the `SELECT USER()` from the Docker network gives the host, and the setup script's `REQUIRE SSL` fails closed if the server has no TLS. Run the Step 0 read-only MySQL inspection (PLAN.md "MySQL design"). A MySQL admin creates `amin_ro`, and the credentials go in `~/.my.cnf` (chmod 600). Record the TLS support and the client host that `USER()` shows, then drop the account. If there is no TLS, stop and decide with the agent.
- [x] T085 [OPERATOR] Fill the placeholders in a server-local copy of `deploy/mysql-setup.sql` (host and generated passwords, never committed), then run `mysql -u root -p < mysql-setup.sql` as a MySQL admin.
- [x] T086 [OPERATOR] Create `../.env.alphabot` and `../.env.alphabot-migrate` from the examples (chmod 600), and copy the MySQL server's `ca.pem` into the `alphabot_data` volume at the `DB_CA_FILE` path.
- [x] T087 [OPERATOR] Run `sudo docker compose run --rm alphabot-migrate` → `applied 001_init`, `applied 002_audit`, `applied 003_purge`, `ok`.
- [x] T088 [OPERATOR] Run `deploy/mysql-grant-purge.sql` (with its host filled in) as a MySQL admin.
- [x] T089 [OPERATOR] Run `sudo docker compose up -d --build alphabot`, then quickstart §4 steps 4–12: healthz, first owner sign-in, keyboard walkthrough, disable, lockout with the `client_ip` check, restart, `verify-audit`, `Ssl_cipher`, and `ss -tlnp`.

---

## Dependencies & Execution Order

### Phase dependencies

- Setup (T001–T005), then Foundational (T006–T027). Foundational blocks every story.
- US1 (Phase 3) needs Foundational.
- US2 (Phase 4) needs Foundational. Its DB tests use the US1 sign-in flow as the source of actions, so in practice it comes after US1.
- US3 (Phase 5) needs US1 (sign-in to reach owner routes, and the auth middleware from T037).
- US4 (Phase 6) needs US1. It is independent of US3, except that the revoke route in T060 comes from T057.
- US5 (Phase 7) needs Foundational only (`audit_log` and the DB harness).
- US6 (Phase 8): T071 needs T026; T072 needs T025 and T024; T073–T076 have no story dependency.
- Polish (Phase 9) needs every story. Operator (Phase 10) needs T080 and T081.

### Within each story

- Tests are written and fail first, then the store or service, then routes, then UI.
- `bot/lib/http.js` is edited by T026, T037, T038, T057, T063 and T071. They are sequential and never [P] with each other.

### Parallel opportunities

- Setup: T003, T004 and T005.
- Foundational: T006/T008/T009/T011/T013/T015 (all tests), then the matching pure implementations T007/T010/T012/T014/T016. The DB-layer tasks T017–T025 run in order.
- In each story, every test task marked [P].
- US1: T034 and T035 together. T040 and T041 alongside the service work.
- US5 can run alongside US3 or US4, since it touches different files (migrations/003, deploy/, the audit purge).

---

## Parallel example: User Story 1

```bash
# Tests first, together:
Task: "T028 RFC 6238 vectors + totp.test.js"
Task: "T029 sessions.test.js"
Task: "T030 authService.test.js"
Task: "T031 auth-routes.test.js"
Task: "T032 static.test.js"
Task: "T033 test/db/auth.test.js"

# Then the pure modules together:
Task: "T034 lib/totp.js"
Task: "T035 lib/sessions.js"
Task: "T040 app.css + palette.js + contrast test"
Task: "T041 admin/js/api.js + dom.js"
```

---

## Implementation Strategy

### MVP first (P1 = US1 + US2)

1. Phases 1 and 2 (T001–T027).
2. US1 (T028–T045). Stop and validate: the unit suite plus `test/db/auth.test.js`.
3. US2 (T046–T052). Stop and validate: the audit DB suites. **That is the MVP**: a secure sign-in and a trustworthy log.

### Incremental delivery

4. US3, then US4 (P2). The dashboard becomes usable by a team.
5. US5 and US6 (P3), then Polish.
6. The operator rollout (Phase 10), done by Min.

### Notes

- Commit after each phase (only when Min says).
- Read `../parking-permit/parkpermit/tasks/lessons.md` before copying from parking-permit (headers, `safeEqual`, lockout). Never `require` from it.
- No test may leave a long timer pending (lesson 10). Use fake timers and `unref`.
- Any task that adds a stdout log line also extends `bot/test/unit/leak-scan.test.js` (T005) in that task (constitution VII).
