---

description: "Task list for feature 005 monitoring-retention"
---

# Tasks: Monitoring and retention

**Input**: Design documents from `specs/005-monitoring-retention/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: required. Constitution VIII makes the security invariants test-first: write each test task before its implementation. Following Min's preference, each story has **one functional test** over HTTP on the fakes; the extra suites are the ones the constitution requires (bounds, leak scan, audit coverage, the session rule) plus the DB tests that only real MySQL can prove (indexes, time limits, check during a purge).

**Organization**: grouped by user story (spec.md US1 to US5). [OPERATOR] tasks in the last phase are run by Min and never by the agent (constitution I).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US5 from spec.md
- **(Min runs)**: a docker command the agent can't run; the agent writes the files and gives Min the command
- Field citations like data-model.md `Overview.today` point at the canonical definition; tasks do not restate it.

## Path conventions

- Paths are relative to `alphabot/` unless they start with `../`.
- Test commands: [quickstart.md](quickstart.md) §1 and §2.
- New test files are prefixed `mon-` so they don't collide with features 002 to 004.
- No test opens a socket to an upstream: health checks run against the injected fake `fetch` (constitution I).
- Constitution v1.3.0 (amendment A1, approved 2026-12-09) governs health-check auditing: state changes one by one, unchanged checks as one daily summary per upstream.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: test plumbing every story uses. No new dependency (plan.md Technical Context).

- [x] T001 Create `bot/test/helpers/fakeAuditReader.js`: the same interface as `bot/lib/monitor/auditQuery.js` (T011), working over the fake audit's committed `records` and `timeOf` from `bot/test/helpers/fakeEnv.js` and the fake user store's names. It applies the same filters, newest-first keyset paging, 101-row Activity cap, capped count, chunked reads with a fixed upper id, newest `audit_purged` lookup and "older than" count as the SQL. For the chain check it builds each row's hash with `hashRow` from `bot/lib/auditChain.js` and lets a test edit a stored row after the fact. A `slow(ms)` and `timeout()` switch lets tests hit the "too broad" path (contracts/admin-api.md "Filters").

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: schema, audit rules, filters, the query store, the session rule, the tab shell and the route wiring that every story uses.

**⚠️ CRITICAL**: no user story work can begin until this phase is complete.

### Tests first ⚠️

- [x] T002 [P] Extend `bot/test/unit/audit-coverage.test.js` with the four events in data-model.md "Audit events added by this feature" (`audit_exported`, `audit_verified`, `upstream_health_changed`, `health_checks`): exact actor types, results, target rule, detail keys and `why` values; nothing is dropped for a record built from each event's allowed detail; `setting_changed` with target `audit_retention_days` passes unchanged.
- [x] T003 [P] Write `bot/test/db/monitor.test.js` (throwaway `mysql:9.3`): migration 008 applies on top of 007 and a second run reports `skip 008_audit_indexes`; the four indexes of data-model.md "`alphabot_audit.audit_log`" exist with those columns; the app account still has only `SELECT, INSERT` on `alphabot_audit` (an `UPDATE` still fails); with a few thousand seeded rows, `EXPLAIN` of each `auditQuery` list query (actor, command, target, result, ref, period) shows its intended index and no filesort; a period becomes the right id range; a query that exceeds its `MAX_EXECUTION_TIME` fails with errno 3024 and `auditQuery` maps it to `{ code: 'too_broad' }`; the names query returns only `id` and `name` and skips purged users; the capped count stops at 50,001; the "older than" count matches.
- [x] T004 [P] Write the functional test `bot/test/unit/mon-session-idle.test.js` (FR-031, research M9) over HTTP on the fake clock: a signed-in admin whose only requests for 31 minutes are `GET /api/wa/status` and `GET /api/team-sends/:id` every 5 s with `X-Alphabot-Background: 1` gets 401 after 30 minutes; the same polls without the header keep the session alive (today's behaviour, proving the header is what changes it); one ordinary request at minute 20 renews the idle timer; the 8 h absolute limit is unchanged; a background request with a disabled admin is refused as before. Also assert, by reading the files, that `bot/admin/js/whatsapp.js` and `bot/admin/js/teams.js` send their timer-driven calls through `api(…, { background: true })`.
- [x] T005 [P] Write `bot/test/unit/mon-bounds.test.js` (constitution IV): each memory structure in data-model.md "State classification" stays within its cap (Overview cache 1 entry for 30 s; health map ≤ 50 and an entry removed with its upstream; health counts ≤ 50 upstreams; one check job; one export flag, cleared after a thrown error); after a simulated restart (new services) nothing is carried over and every route still requires a session.
- [x] T006 Create `bot/test/helpers/monitorApp.js` (after T013, whose `registerMonitorRoutes` it loads): a linked service on `waHarness` with `gatewayApp`'s catalog, users and fake `fetch`, `fakeAuditReader`, a fake purge scheduler status, the monitor routes, and three signed-in admins (owner, admin, auditor) with helpers `get(path, as, { background })`, `post(path, body, as)` and `download(body, as)` (returns status, headers and the raw bytes, or `aborted: true` when the server destroyed the response).

### Implementation

- [x] T007 Create `bot/migrations/008_audit_indexes.sql` with the four indexes of data-model.md "`alphabot_audit.audit_log`" (`ix_audit_actor`, `ix_audit_command`, `ix_audit_target`, `ix_audit_result`), each `ALGORITHM=INPLACE, LOCK=NONE`, qualified names, `--;;` between statements, a header saying it adds indexes only and must never be edited once applied. Makes the schema part of T003 pass (Min runs it).
- [x] T008 [P] Add the events of data-model.md "Audit events added by this feature" to `EVENTS` in `bot/lib/audit.js` with their detail keys and `why` lists. Makes T002 pass.
- [x] T009 [P] Create `bot/lib/monitor/filters.js`: `parseFilters(query, { allow })` checks each value by the rules in contracts/admin-api.md "Filters" (reusing `USERNAME_RE` from `bot/lib/passwords.js`, `isAnyRef` from `bot/lib/requestRef.js`, the event names from `EVENTS`), converts Malaysia dates to UTC bounds with `dayStart` from `bot/lib/gateway/ratelimit.js`, and returns `{ ok, filters }` or `{ ok: false }` (→ 400). No value reaches SQL unchecked.
- [x] T010 [P] Session rule (research M9): `authenticate(token, { touch = true } = {})` in `bot/lib/authService.js` skips `sessions.touch` when `touch` is false; the `session` middleware in `bot/lib/http.js` passes `touch: false` when the request carries `X-Alphabot-Background: 1`; `api()` in `bot/admin/js/api.js` takes an options argument `{ background }` that adds the header; the status poll in `bot/admin/js/whatsapp.js` and the send poll in `bot/admin/js/teams.js` use it. Makes T004 pass.
- [x] T011 Create `bot/lib/monitor/auditQuery.js`, the only SQL of this feature (`execute` only, reader passed per call like `teamStore.js`), per research M2: `idRange(fromTs, toTs)`, `page(filters, { before, limit })`, `activity(filters)` (101 rows, staff events of research M1: the five events with `actor_type = 'user'`), `record(id)`, `count(filters, cap)` (capped subquery), `chunk(filters, { after, upTo, limit })`, `maxId(filters)`, `names(userIds)` (only `id, name`, `purged_at IS NULL`), `latestPurge()`, `olderThanCount(cutoff)`, `todayFigures(start)`, `hourly(start)` (`TIMESTAMPDIFF(HOUR, ?, ts)`; both over the same staff events as `activity`), `ping()`, and `verify({ pageSize })` wrapping `verifyAll` plus `anchorId()` and `span()` (first and last `ts`). Every SELECT carries `/*+ MAX_EXECUTION_TIME(n) */` (5 s pages, 10 s figures, chunks and counts); errno 3024 becomes `{ code: 'too_broad' }`. Fake (T001) and real behave the same on the cases T003 lists.
- [x] T012 Add the tab shell to `bot/admin/app.html` and `bot/admin/js/app.js`: tabs Overview (first, selected after sign-in), Activity and Audit, visible to every admin role, with empty panels `panel-overview`, `panel-activity`, `panel-audit` following the existing WAI-ARIA tabs pattern; an empty retention section in the Settings panel. Literal Tailwind classes only, no inline script or style.
- [x] T013 Add `registerMonitorRoutes(app, deps)` to `bot/lib/http.js` (empty; each story adds its routes) and wire it in `bot/server.js` with the reader `pool`, the catalog, `wa`, the executor and the purge scheduler; export it.

**Checkpoint**: schema, events, filters, query store, session rule and the empty tabs are in place and tested.

---

## Phase 3: User Story 1 - See what staff are doing now (Priority: P1) 🎯 MVP

**Goal**: the Activity tab lists recent staff requests with names, refreshes itself, and filters.

**Independent Test**: on the Activity tab, run one allowed command, one refused command and one that fails; all three appear with the right result and ref, and each filter shows only the matching ones.

### Tests for User Story 1 ⚠️

- [x] T014 [US1] Write the functional test `bot/test/unit/mon-us1-activity.test.js` on `monitorApp` for spec US1: after a `command_ok`, a `command_denied` (`not_allowed`), a `command_error` (`timeout`), a `rate_limited`, an `auth_denied` `unresolved` (actor type `user`), an `auth_denied` `not_approver` (actor type `approver`) and a `command_test_run`, `GET /api/activity` lists the first five newest first and not the approver's refusal, the test run or any `msg_summary`, with every field of data-model.md "Activity entry" (`userName` set for an active user, null for a purged one and for `-`; `upstreamName` from the catalog); each filter (`user`, `command`, `result`, `ref`) alone and together returns only matches; a bad filter is 400; 150 records give 100 items and `more: true`; a "too broad" query is 422 with its message; owner, admin and auditor all get the same items; no item contains a planted phone, staff ID, department or secret; a value like `<img src=x>` comes back as plain text. A `background` call does not renew the session (shared with T004).

### Implementation for User Story 1

- [x] T015 [US1] Create `bot/lib/monitor/auditService.js` with `activity(filters)` per research M1 and M3: reads `auditQuery.activity`, joins names with one `names()` call per page, maps the upstream id to its catalog name, and shapes data-model.md "Activity entry" (`Activity entry.userName`, `Activity entry.reason`, `Activity entry.ms`).
- [x] T016 [US1] Add `GET /api/activity` (`session`) to `registerMonitorRoutes` in `bot/lib/http.js` per contracts/admin-api.md "Activity": `parseFilters` with `user`, `command`, `result`, `ref`; 400, 422 and 503 replies as the contract says. Makes T014 pass (Min runs it).
- [x] T017 [US1] Create `bot/admin/js/activity.js` and the Activity panel markup in `bot/admin/app.html`: filter form (user ref, command, result, ref), a table with time (Malaysia), user (name and ref, a button that sets the user filter), command and values, upstream, result, reason in words, duration, ref; "More requests exist; use the Audit tab" when `more`; refresh every 5 s with `{ background: true }` only while the panel is shown and the page is visible, at once when it becomes visible again; every value through `textContent`.

**Checkpoint**: staff requests are visible from the dashboard.

---

## Phase 4: User Story 2 - Search the audit log and prove it is intact (Priority: P2)

**Goal**: search every audit record, view one, and run the chain check from the dashboard.

**Independent Test**: search for one admin's actions on one day, open a record, and run the check on an unaltered log (intact) and on one with an edited record (broken at that record).

### Tests for User Story 2 ⚠️

- [x] T018 [US2] Write the functional test `bot/test/unit/mon-us2-audit.test.js` on `monitorApp` for spec US2: `GET /api/audit/events` lists every `EVENTS` key; each filter of contracts/admin-api.md "Filters" (period, actor, event, result, target, ref including `PURGE`) narrows correctly; 120 matches come back as pages of 50, 50, 20 through `next`; `GET /api/audit/:id` returns every column of data-model.md "Audit record view" (including `prev_hash`, `hash` and the `sha256` in `detail`, allowed by constitution v1.3.1) plus `actorName`/`targetName`, and 404 for an unknown id; searching writes no audit record. Check: `POST /api/audit/verify` → 202, a second start → 409, `GET /api/audit/verify` → `running` then `done` with data-model.md "Integrity check result" `status: intact`, `rows`, `from`, `to`; one `audit_verified` `ok` naming who ran it; after editing one stored row, `broken` with that `firstBadId` and an `audit_verified` `error`; an anchor written during the walk plus a broken result → `changed`, never `broken`, and an `audit_verified` `error` with `status: changed` and no `first_bad_id`; a reader failure → `unavailable` and an `audit_verified` `error`. An auditor may search, view and check.
- [x] T019 [P] [US2] Write `bot/test/db/monitor-verify.test.js` (throwaway `mysql:9.3`, as `alphabot_app`): with a valid chain of a few thousand records, run `auditService` verify while `purge(pool, 90)` runs on back-dated rows and appends continue; the result is `intact` or `changed`, never `broken`; afterwards a plain verify is `intact`.

### Implementation for User Story 2

- [x] T020 [US2] Add to `bot/lib/monitor/auditService.js` (research M5, M7): `search(filters, before)`, `record(id)` (data-model.md "Audit record view": every `audit_log` column plus `Audit record view.actorName` and `Audit record view.targetName`, names joined as in US1), `events()`, and the check job: `startVerify(admin, ref)` (one at a time; records `anchorId` before, runs `auditQuery.verify({ pageSize: 2000 })` without awaiting in the request, then `span()`, compares the anchor id after, sets data-model.md "Integrity check result" `Integrity check result.state`, `Integrity check result.status`, `Integrity check result.rows`, `Integrity check result.from`, `Integrity check result.to`, `Integrity check result.firstBadId` and `Integrity check result.reason`, writes one `audit_verified` record in its own transaction with the result and detail that data-model.md `audit_verified` gives for each status) and `verifyStatus()` (`Integrity check result.startedAt`, `Integrity check result.startedBy`). Log lines carry the ref, status and counts only.
- [x] T021 [US2] Add `GET /api/audit/events`, `GET /api/audit`, `GET /api/audit/:id`, `POST /api/audit/verify` and `GET /api/audit/verify` (`session`) per contracts/admin-api.md "Audit". Makes T018 pass (Min runs it).
- [x] T022 [US2] Create `bot/admin/js/auditlog.js` and the Audit panel markup in `bot/admin/app.html`: filter form (period, actor, event list from `/api/audit/events`, result, target, ref), results table with "Newer"/"Older" keyset buttons, a record detail view (every field as text, names next to `U-` refs), and a "Check the log" button whose status is polled every 3 s with `{ background: true }` until done, showing intact (count and period), broken (first bad record, with a button that opens it), changed ("run the check again") or unavailable. Every value through `textContent`.

**Checkpoint**: the audit log is searchable and checkable without server access.

---

## Phase 5: User Story 3 - Export audit records (Priority: P3)

**Goal**: download the records matching the current filters as a safe CSV file.

**Independent Test**: filter to one day and export; the file holds exactly the matching records, no cell runs as a formula, and the export is in the audit log.

### Tests for User Story 3 ⚠️

- [x] T023 [US3] Write the functional test `bot/test/unit/mon-us3-export.test.js` on `monitorApp` for spec US3 and research M6: 120 matches with a page size of 50 give a file of 120 data rows plus the header in the column order of research M6, UTF-8 BOM, CRLF, every cell quoted, `"` doubled, `time_utc` in ISO UTC, names in `actor_name`/`target_name`; cells starting with `=`, `+`, `-`, `@`, tab or CR start with `'`; the file includes the `prev_hash` and `hash` columns (constitution v1.3.1); the `audit_exported` `ok` record (with `rows` and the filters) is committed before the first byte; a target filter holding a phone number or a WhatsApp ID is recorded as `target: "other"`, while `U-12` and `audit_retention_days` are recorded as typed; 50,001 matches → 422 and an `audit_exported` `denied` `too_many`, no file; a second export while one runs → 409 and `denied` `busy`; the audit write failing → 503 and no bytes; a chunk failing after the first byte → the response is destroyed (`aborted: true`), never ended normally, and the in-progress flag is cleared; owner, admin and auditor may export; no planted phone, staff ID, department or secret in the file.

### Implementation for User Story 3

- [x] T024 [P] [US3] Create `bot/lib/monitor/csv.js`: `header()`, `row(values)` with quoting, the formula guard and CRLF, and the BOM constant (research M6).
- [x] T025 [US3] Create `bot/lib/monitor/exportService.js` (research M6): one-at-a-time flag released in `finally`; capped count of 50,001; `audit_exported` written in its own transaction before streaming (`denied` `too_many`/`busy`, `error` `unavailable` as data-model.md "Audit events" says), with the filters in the safe forms of data-model.md `audit_exported` (`target` kept only as a ref or setting key, else `other`); fixed `maxId`; chunks of 1,000 by keyset with names joined per chunk; writes to the response and destroys it on a failure after the first byte.
- [x] T026 [US3] Add `POST /api/audit/export` (`session`) per contracts/admin-api.md "Audit" with `Content-Type: text/csv; charset=utf-8` and `Content-Disposition` (file name in Malaysia time). Makes T023 pass (Min runs it).
- [x] T027 [US3] Add `download(path, body)` to `bot/admin/js/api.js` (POST with the dashboard header, response read as a `Blob`, saved through a temporary `URL.createObjectURL` link that is revoked afterwards; a rejected or aborted fetch saves nothing and returns the error) and an "Export CSV" button in `bot/admin/js/auditlog.js` that sends the current filters and shows the 409, 422 and 503 messages.

**Checkpoint**: an export matches the screen and is recorded.

---

## Phase 6: User Story 4 - Check the bot's health at a glance (Priority: P4)

**Goal**: the Overview shows WhatsApp, database and upstream health and today's figures.

**Independent Test**: with a known set of requests, every Overview figure equals a count from the Audit tab for the same period.

### Tests for User Story 4 ⚠️

- [x] T028 [US4] Write the functional test `bot/test/unit/mon-us4-overview.test.js` on `monitorApp` for spec US4: with known records today and yesterday, `GET /api/overview` returns data-model.md "Overview" with `Overview.today` totals by result, `refused` (`command_denied` + `auth_denied` with actor type `user`; an approver's `not_approver` is not counted), `rateLimited`, `errorRate` excluding `MENU` (no upstream) from the denominator, `top` (≤ 5) and `Overview.hourly` (24 buckets, missing hours 0) all equal to counts over the same records; an empty day gives zeros and `errorRate: null`; records just before and after 00:00 Malaysia time fall on the right day; the figures are reused for 30 s and recomputed after; a new service over the same records gives the same figures (restart); `Overview.wa` mirrors `wa.status()` with the number masked; `Overview.db` turns unhealthy when `ping` fails; owner, admin and auditor get the same body.
- [x] T029 [P] [US4] Write the functional test `bot/test/unit/mon-health.test.js` on `monitorApp` with the fake `fetch` and clock (research M10, constitution v1.3.0): with no `GET /api/overview` for 10 minutes, the fake `fetch` sees no request; the first Overview call starts one GET of exactly `<base>/openapi.json` per enabled upstream with `redirect: 'error'` and returns without waiting (`state: unknown`, `checking: true`); a call after the check ended shows `checking: false`; with a viewer calling every 30 s (plus the extra call 6 s after any `checking: true`), an upstream that starts failing just after a healthy check shows `unreachable` within 2 minutes on the fake clock (US4 scenario 5), and no upstream is checked twice within 60 s; three admins polling every 10 s cause one check per upstream per minute; a disabled upstream shows `off` and is never fetched; with 4 staff calls in flight the round is skipped and the old state stays, and no staff call waits; 200 with an `openapi` field → `healthy`, any other answer, a timeout over 5 s, a redirect or a body over 1 MB → `unreachable`; the first result and each change write one `upstream_health_changed` (`from`, `to`) and an unchanged check writes none; at 00:00 UTC and on stop, one `health_checks` record per checked upstream with `count`, `failed`, `since`, then the counts reset; a deleted upstream's entry and counts are dropped; no log line contains the base URL.
- [x] T030 [P] [US4] Extend `bot/test/unit/gw-executor.test.js`: `trySlot(fn)` runs `fn` when fewer than 4 calls are in flight and returns `{ ok: false, why: 'busy' }` at once otherwise, never queues, and releases its slot in `finally`.

### Implementation for User Story 4

- [x] T031 [P] [US4] Add `trySlot(fn)` to `bot/lib/gateway/executor.js` (no waiting; shares the 4-call count with `withSlot`). Makes T030 pass.
- [x] T032 [US4] Create `bot/lib/monitor/upstreamHealth.js` (research M10): `refresh()` starts due checks without awaiting (single-flight per upstream, 60 s since the last start, enabled upstreams only, `executor.trySlot` + `executor.get(<base>/openapi.json, { timeoutMs: 5000 })`), `states()` for data-model.md "Overview" `Overview.upstreams` (including `checking` while a check is in flight), state-change records, per-upstream counts, `flush(write)` for the daily summary, a cap of 50 entries and removal of upstreams no longer in the catalog.
- [x] T033 [US4] Write the daily `health_checks` summary alongside the existing message summary: in `bot/lib/wa/flows.js` (`start()`, next to `counter.start(writeSummary)`, and `stop()`) call `upstreamHealth.flush` at the same 00:00 UTC run and on a graceful stop, each record in its own transaction. Makes the summary part of T029 pass.
- [x] T034 [US4] Create `bot/lib/monitor/overviewService.js` (research M8): `get()` returns data-model.md "Overview": `Overview.today` and `Overview.hourly` from `auditQuery.todayFigures` and `hourly`, cached 30 s with `Overview.generatedAt`; `Overview.db` from `ping` timed against 2 s; `Overview.wa` from `wa.status()`; `upstreamHealth.refresh()` then `states()`.
- [x] T035 [US4] Add `GET /api/overview` (`session`) per contracts/admin-api.md "Overview". Makes T028 and T029 pass (Min runs them).
- [x] T036 [US4] Create `bot/admin/js/chart.js` (an SVG bar chart built with `createElementNS`, bars with literal palette classes from `bot/admin/js/palette.js`, axis labels as SVG text, plus a visually hidden `<table>` with the same 24 numbers) and `bot/admin/js/overview.js` with the Overview panel markup in `bot/admin/app.html`: WhatsApp state in words with a link to the WhatsApp tab; database and each upstream with an icon and a word ("Healthy", "Not reachable", "Switched off", "Not checked yet"), the time of the last check and "API answering (devices not checked)"; today's totals, top commands, error rate ("No data" when null), refused and rate-limited counts; refresh every 30 s with `{ background: true }` only while visible, plus one extra refresh 6 s after a response with any upstream `checking: true` (research M10); show "Checking…" next to the last known state while `checking`. If a new colour pair is added, extend `bot/test/unit/contrast.test.js`.

**Checkpoint**: health and today's figures at a glance.

---

## Phase 7: User Story 5 - See and set how long records are kept (Priority: P5)

**Goal**: the retention period, last purge and warnings are visible, and owners and admins can change the period safely.

**Independent Test**: after a purge run, the Audit tab shows its time and count; as an admin, shortening the period shows how many records would go, asks twice, and removes nothing before the next purge.

### Tests for User Story 5 ⚠️

- [x] T037 [US5] Write the functional test `bot/test/unit/mon-us5-retention.test.js` on `monitorApp` for spec US5 (scenarios 1 to 8) and contracts/admin-api.md "Settings: audit retention": no stored value → `days: 365`; data-model.md "Retention view" `Retention view.lastPurge` from the newest `audit_purged` (time, `deleted`, `daysUsed`); `Retention view.stale` when the last anchor is older than 48 h or the scheduler reports a failed run; `preview` for 200 days returns the count of records older than 200 days and `nextPurgeAt`, writes nothing; an auditor's preview → 403 and no audit record; with no `audit_purged` yet, a saved shorter period that would remove records still shows `Retention view.pending`; saving 60, 4000, `"abc"` or 365.5 → 400, value unchanged; saving a shorter value without `confirm` → 409 with `wouldRemove`, nothing saved, no record; with `confirm: true` → saved and one `setting_changed` (`from`, `to`; actor is the admin's username, no name in the details); `Retention view.pending` then shows the new days and the next purge time, and no audit record has been removed; a longer value saves without `confirm`; an auditor's save → 403 and a `setting_changed` `denied` `not_allowed`; an auditor may read the view; two saves in a row → the last wins, both recorded; after a retention save the purge jobs for registrations, revoked users' details and team sends keep their own periods (FR-026).
- [x] T038 [P] [US5] Extend `bot/test/unit/purge-scheduler.test.js`: `status()` returns `nextRunAt` (5 min after start, then every 24 h), `lastRunAt`, and `lastFailedAt` after a failed run, cleared by the next good one.

### Implementation for User Story 5

- [x] T039 [P] [US5] Add `status()` to `bot/lib/purgeScheduler.js` (memory only, per data-model.md "Retention view" `Retention view.nextPurgeAt` and `Retention view.lastFailedAt`). Makes T038 pass.
- [x] T040 [US5] Create `bot/lib/monitor/retentionService.js` (research M11): `view()` per data-model.md "Retention view" (`Retention view.days`, `Retention view.lastPurge`, `Retention view.pending` including the no-purge-yet case, `Retention view.stale`); `preview(days)`; `set(actor, days, confirm)` validating data-model.md `settings.audit_retention_days` (the bounds `MIN_DAYS`/`MAX_DAYS` from `bot/lib/purgeScheduler.js`), refusing a shorter value without `confirm` with the preview, and saving with one `setting_changed` in the same transaction through the existing settings store.
- [x] T041 [US5] Add `GET /api/audit/retention` (`session`), `POST /api/settings/retention/preview` (`writerRead`: 403 for an auditor, not recorded) and `POST /api/settings/retention` (`writer('setting_changed', () => 'audit_retention_days')`) per contracts/admin-api.md. Makes T037 pass (Min runs it).
- [x] T042 [US5] Dashboard: the retention section in `bot/admin/js/settings.js` (owners and admins: a number field 90 to 3650; on a shorter value, call preview, show "N records older than D days will be permanently removed at the next purge (time). They can't be recovered." and save only after a second confirm with `confirm: true`; auditors see the value read-only) and a retention block in `bot/admin/js/auditlog.js` (period, last purge time and count, the stale warning, the pending-shortening notice with the purge time).

**Checkpoint**: retention is visible and changeable with the safeguards; every user story works on its own.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [x] T043 [P] Extend `bot/test/unit/leak-scan.test.js` with every new log line (export done or refused, check result, health state change and daily summary, retention changed, purge status) and planted phone, staff ID, department, secret, base URL and filter text; nothing appears.
- [x] T044 [P] Extend `bot/test/unit/audit-content.test.js` with the records written by `monitorApp` flows: no name, phone, staff ID, department, file content or base URL in any `audit_exported`, `audit_verified`, `upstream_health_changed`, `health_checks` or retention `setting_changed` record.
- [x] T045 [P] Extend `bot/test/unit/static.test.js` to cover `overview.js`, `activity.js`, `auditlog.js`, `chart.js` and the new markup: no `innerHTML`, no inline `style` or script, class names literal, no `http://` or `https://` address in any new HTML or JS (FR-028: nothing loads from outside the dashboard's own origin), every new tab reachable by keyboard.
- [x] T046 [P] Confirm `bot/test/unit/no-raw-query.test.js` covers `bot/lib/monitor/` (no `query()`), adding the folder if it lists folders.
- [x] T047 [P] Add `db-tls` to `bot/cli.js` (research M15: app account, `SHOW STATUS LIKE 'Ssl_cipher'`, prints only the cipher or "not encrypted" with exit 1, writes nothing) and its case to `bot/test/unit/cli.test.js`; update the usage line.
- [x] T048 [P] Write the opt-in `bot/test/db/monitor-perf.test.js` (skipped unless `AUDIT_PERF_ROWS` is set): seed that many valid chained rows in multi-row inserts, then time a page per filter, the Activity list, the Overview figures and a full check while a loop keeps appending single rows (SC-003, SC-004); and make `bot/test/db/run.sh` pass `AUDIT_PERF_ROWS` into the test container.
- [x] T049 [P] Update docs (FR-032): `CLAUDE.md` (Status line, Commands section with `db-tls` and the feature 005 test list, the background-header rule); `docs/PLAN.md` ("As built after feature 005": migration 008, events, tabs and who sees what; §5 "never `ALTER`" reworded to "never add or change columns"; the tab list without link/unlink on the Overview; auditors see staff names through Activity and Audit (Min, 2026-12-09)); `specs/002-whatsapp-registration/spec.md` (a dated note under Clarifications that auditors now see staff names, never phone, staff ID or department, through the Activity and Audit tabs of feature 005); the root `../DEPLOY.md` (migrate 008, the three tabs, retention, rollback per contracts/operator.md §4).
- [x] T050 Syntax-check every new or changed file on the host Node with the rewriting helper used for features 003 and 004 (host Node is v12; the agent cannot run the tests); report any file it can't read.
- [x] T051 (Min runs) Unit tests in the `node:22` container: quickstart.md §1. Expect `# fail 0`; paste the summary. Fix any failure the agent can reproduce from the output. **Done 2026-12-09: 494 pass, 0 fail.**
- [x] T052 (Min runs) DB tests: `bot/test/db/run.sh` (no sudo), quickstart.md §2. Expect `# fail 0`. Optionally the size run with `AUDIT_PERF_ROWS=1000000`. **Done 2026-12-09: 74 pass, 0 fail, 2 skipped (size run not run).**
- [x] T053 Re-check every row of plan.md's Constitution Check against the code (add an "As built" block to plan.md with any deviation) and run `/speckit-analyze` before the operator tasks.

---

## Phase 9: [OPERATOR] (Min runs these; the agent prepares and never runs them)

- [x] T054 [OPERATOR] Build and migrate: contracts/operator.md §1 (expect `applied 008_audit_indexes`). **Done 2026-12-09: all 8 migrations `skip` (008 already applied by an earlier run), `ok`.**
- [x] T055 [OPERATOR] Deploy: contracts/operator.md §3; `docker logs` shows no `refusing to start`; `/healthz` OK; sign in again. **Done 2026-12-09: logs show "admin page listening", no "refusing to start"; /healthz 200; signed in again. Open: repeating `outbox: a WhatsApp send failed` (2 per minute), cause unknown, not from 005.**
- [x] T056 [OPERATOR] MVP end-to-end check: contracts/operator.md §5 steps 1 to 9; tick only when all pass (this also closes feature 001's T089 through step 9). **Done 2026-12-09: all 9 steps pass (3: OLT LIST matches the API; 9: encrypted, TLS_AES_128_GCM_SHA256; log check intact).**
- [x] T057 [OPERATOR] Feature checks: contracts/operator.md §6 steps 1 to 8; tick only when all pass. **Done 2026-12-10 (Min): steps 1 to 4, 6 and 8 on 2026-12-09; step 7 (31 min idle, back to sign-in) on 2026-12-10; optional step 5 not run (no upstream was down).**

---

## Addendum (2026-12-10): People today on the Overview

Min asked for each user's usage today instead of a limit line on the Requests per hour chart.

- [x] T058 `today.users` (≤ 50 `{user, userName, total, ok, error, refused, rateLimited, lastAt}`, busiest first) and `today.usersMore` in `/api/overview`: `auditQuery.usersToday`, `overviewService`, the fake reader, the "People today" table in `admin/js/overview.js`; tests in `test/unit/mon-us4-overview.test.js` (2) and `test/db/monitor.test.js` (1).
- [x] T059 Run the unit and DB tests (Min, node:22 and `bot/test/db/run.sh`). **Done 2026-12-10: unit 503 pass; DB 77 (75 pass, 2 skipped, 0 fail).**
- [x] T060 [OPERATOR] Deploy, then on the Overview: People today lists the people who sent commands today with the same counts as the Activity tab, names only, no phone numbers. **Done 2026-12-10 (Min): rebuilt with `rebuild.sh --name people-today`; People today shows on the Overview.**

---

## Dependencies and order

- Phase 1 → Phase 2 → stories. Inside phase 2: the tests T002 to T005 in parallel; then T007 to T010 in parallel, T011 (needs T009), T012, T013 (needs T011); then T006 (needs T001 and T013). T004 runs once T006 exists.
- US1 needs Phase 2. **US2 needs US1's `auditService.js`** (T015 creates it). US3 needs US2 (same filters and the Audit panel). US4 needs Phase 2 only. US5 needs US2's Audit panel for its display block (T042); its server side needs only Phase 2.
- Within a story: test first, then modules, then routes, then the page.
- Phase 8 after the stories; Phase 9 after Min's test runs (T051, T052) pass and T053 reports no violation.
- Commit and branch: the work happens on `feat/alphabot-monitoring-retention` (spec, plan, tasks and constitution v1.3.0 committed in 1522849). Every later commit only when Min says so (constitution workflow gate).

## Parallel opportunities

- Phase 2 tests T002 to T005 together; T007, T008, T009 and T010 together (different files).
- US4 (Overview and health) can run alongside US1 to US3 once Phase 2 is done: T029, T030 and T031 in parallel, then T032 to T036.
- US5's server side (T038 to T041) can run alongside US2 and US3.
- Phase 8: T043 to T049 together.

## Implementation strategy

1. **MVP**: Phases 1 to 3 (US1). Staff activity is visible, which is what the open feature 004 server checks need.
2. Then US2 (search and check) and US3 (export), the accountability pair; US4 (Overview) in parallel; US5 (retention) last.
3. Deploy once after T053; run contracts/operator.md §5 and §6 on the server. That completes the MVP (PLAN.md build order step 5).

## Notes on citations

Constrained fields from [data-model.md](data-model.md) are cited where they are implemented: the migration (T007), the query store and services (T011, T015, T020, T025, T032, T034, T039, T040), the audit rules (T008) and the tests that check them (T003, T014, T018, T028, T037). Constraints are not restated here; the data model is canonical.
