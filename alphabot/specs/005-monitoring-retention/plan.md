# Implementation Plan: Monitoring and retention

**Branch**: `feat/alphabot-monitoring-retention` (created from `feat/alphabot-command-gateway`; spec work committed in 1522849) | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/005-monitoring-retention/spec.md`

## Summary

On top of features 001 to 004, the last MVP feature:
- **Activity tab**: the newest 100 staff requests, refreshed every 5 s while visible, filtered by user, command, result and ref, with staff names (M1, M3, M4).
- **Audit tab**: search every audit record (keyset pages of 50), view one record, CSV export up to 50,000 rows (recorded first, streamed, never cut short), the chain check run in the background, and the retention status (M5 to M7, M11).
- **Overview tab**: WhatsApp, database and upstream health, today's totals, top commands, error rate, refused attempts and a 24-hour SVG chart, from the audit and cached 30 s (M8). Upstreams are checked by reading their `/openapi.json`, only while someone views the Overview, once a minute at most, and only with a free call slot (M10).
- **Retention**: owners and admins change the audit period on Settings (90 to 3650 days; a shorter period needs a server-checked confirmation and takes effect at the next purge) (M11).
- **Session fix**: automatic refreshes no longer renew the 30-minute idle timer, on the new tabs and on the existing WhatsApp and Teams pages (M9).
- **Search speed**: migration 008 adds four indexes to the audit table; every read has a time limit (M2, M12).
- **Closing the MVP**: docs, a read-only `cli.js db-tls`, and the end-to-end operator check (M15).

## Technical Context

**Language/Version**: Node.js 22, CommonJS server; browser ES modules for the dashboard (as features 001 to 004).

**Primary Dependencies**: none new. Existing `express`, `mysql2`, `qrcode`, `@whiskeysockets/baileys` 6.7.24, `pino`; the feature 004 executor for health checks.

**Storage**: MySQL 9.3. Migration `008_audit_indexes.sql` adds four indexes to `alphabot_audit.audit_log` (no column or row change). The existing `alphabot.settings` row `audit_retention_days` becomes editable. Names are read from `alphabot.users` (`id`, `name` only).

**Testing**: `node --test` in `node:22-bookworm-slim` on `waHarness` and fakes (a new `fakeAuditReader` over the fake audit's committed records); DB tests in the throwaway `mysql:9.3` (`run.sh`), plus an opt-in size test. Min runs both (the agent can't run Docker).

**Target Platform**: the existing `alphabot` container (512 MB). Added memory: one export chunk (≤ ~2 MB), one 30 s figures cache, ≤ 50 health entries.

**Project Type**: web service plus WhatsApp client in one process (unchanged).

**Performance Goals**: SC-001 (Activity within 10 s), SC-003 (pages and Overview within 3 s at 1,000,000 records), SC-004 (check within 5 min without stopping replies).

**Constraints**:
- reads only on `alphabot_audit`; no lock held by any read; one export and one check at a time (constitution V, FR-029)
- time limit on every query; keyset paging only
- health checks: GET of a fixed path through the executor, ≤ 1 a minute per upstream, never waiting for a call slot (constitution II)
- names joined at read time, never stored in the audit; no phone, staff ID or department selected (constitution V, VII)
- CSP unchanged: SVG and DOM APIs only, `textContent` for every record value (constitution VI)

**Scale/Scope**: about 1,000 users, ≤ 150,000 staff records a day, ≤ 1,000,000 records kept; a few admins at once. 1 migration, 4 audit events, about 10 routes, 3 new tabs plus a Settings section, about 7 new server modules.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Constitution v1.2.0 at the start; v1.3.0 after amendment A1 (approved by Min 2026-12-09); v1.3.1 after the `/speckit-analyze` clarification of principle VI (approved by Min 2026-12-09).*

| Principle | Check | Pre-design | Post-design |
|---|---|---|---|
| I. Remote infrastructure is read-only for the agent | The agent writes code, SQL, docs and tests; it calls no upstream (tests use the fake `fetch`) and touches no server. Build, migrate 008, deploy and every server check are [OPERATOR] ([operator.md](contracts/operator.md)). Min runs the tests. | PASS | PASS |
| II. Narrow read-only gateway | Health checks go through `executor.get` (no method argument, `redirect: 'error'`, 1 MB cap, 5 s timeout) to `<stored upstream base>/openapi.json`; no text from anyone picks the host or path. They count against the 4 calls in flight but never wait for a slot (`trySlot`), so staff calls are never delayed. No device lock is needed: `/openapi.json` touches no device. Nothing is sent to WhatsApp, so `redact()` is not involved. | PASS | PASS |
| III. Identity from WhatsApp, authorisation in code | No change to staff identity. Every new route checks the session on the server; retention writes use the existing `writer` check (FR-002). | PASS | PASS |
| IV. In-memory state with a durability boundary | Classification below. All new runtime state is memory with a cap; the figures, the last purge and the health history come back from the audit. A restart loses a running check or export and the health states, and fails closed. **The session fix (M9) tightens IV/VI**: a background refresh can only shorten a session. | PASS | PASS |
| V. Every action audited, append-only | Reads only; no code updates or deletes a record; 008 adds indexes, not columns or rows, under the migrate account; the app account keeps `SELECT, INSERT`. Export and check write `audit_exported` / `audit_verified` (export recorded before the first byte). Retention changes write `setting_changed`. Names are never stored. **Health checks**: the spec (FR-021c, agreed with Min) records state changes, not each check. Strictly, principle V wants a record per system action; the v1.1.0 exception covers inbound messages only. **Amendment A1 (v1.3.0, approved by Min 2026-12-09)**, research M10: health checks counted and written as one summary per upstream per day; every state change still recorded. | PASS (with A1) | PASS |
| VI. JAMStack dashboard with Tailwind | Three tabs as static HTML and ES modules; SVG chart built with DOM APIs and literal classes; a text table for the chart; health in words; keyboard tabs pattern reused; no inline script or style; `blob:` downloads need no CSP change. Idle timeout now enforced for polling pages too (M9). The record view and the export include the audit's integrity values (`prev_hash`, `hash`, `sha256`, `boundary_prev_hash`); v1.3.1 clarifies that "no hashes in responses" means credential hashes, so these are allowed (M5, M6). | PASS | PASS (with v1.3.1) |
| VII. Privacy and secret hygiene | Pages and exports carry names (Min's decision, Q1) but never phone, staff ID, department or secrets; the names query reads two columns. New log lines (export, check, health change, purge status) carry refs, counts and upstream ids only, and each extends `leak-scan.test.js`. `execute` only, no `query()`. | PASS | PASS |
| VIII. Security invariants are test-first | New tests before or with the code (M14): background header, bounds, CSV formula guard, health single-flight and slot rule, leak scan over every new page and export, `EXPLAIN` checks, check-during-purge. Existing suites (audit privilege, chain, purge floor) unchanged and still required. | PASS | PASS |
| IX. Simplicity and reuse | No new dependency. Reuses `verifyAll`, `purge`, the scheduler, `dayStart`, the executor, the `writer` middleware, `setting_changed`, the tabs pattern and the visibility-paused polling of the WhatsApp tab. Rejected for YAGNI: alerts, a summary table, server-sent events, name search, PDF export. | PASS | PASS |
| Workflow gates | Agent and [OPERATOR] steps separated; done = tests pass in node:22, leak scan passes, `CLAUDE.md`, `DEPLOY.md` and `PLAN.md` updated (FR-032). | PASS | PASS |

**Gate result**: PASS. Amendment A1 was approved by Min on 2026-12-09: the constitution is v1.3.0, with PLAN.md (amendment list and §5 events) and `alphabot/CLAUDE.md` updated in the same change. `/speckit-analyze` then found that the record view and export return audit hashes, which principle VI's wording ("no hashes") forbade; Min chose the v1.3.1 clarification (credential hashes only) on 2026-12-09, with PLAN.md and `alphabot/CLAUDE.md` updated. Nothing else needs an amendment. Two PLAN.md points this feature settles are listed for review: §5's "never `ALTER` the append-only table" is reworded to "never add or change columns" (M2), and the tab list moves link/unlink off the Overview (spec Assumptions).

### State classification (constitution IV)

| State | Class | Bound and TTL | Why |
|---|---|---|---|
| Four indexes on `audit_log` | durable (schema) | n/a | SC-003 |
| `settings.audit_retention_days` | durable (exists) | n/a | The purge reads it; must survive restarts |
| Overview figures cache | memory | 1 entry, 30 s | Shared by viewers; rebuilt from the audit |
| Upstream health map | memory | ≤ 50 entries, one per upstream; dropped with the upstream | Starts `unknown` after a restart |
| Health check counts (v1.3.0) | memory | 3 integers per upstream, ≤ 50 | Daily summary; lost on stop, as A1 accepts |
| Integrity check job | memory | 1 job and its last result | A restart loses it; run again |
| Export in progress | memory | 1 flag, cleared in `finally` | One export at a time |
| Purge scheduler status | memory | 1 object | The last purge itself is read from the audit |

## Project Structure

### Documentation (this feature)

```text
specs/005-monitoring-retention/
├── plan.md              # this file
├── research.md          # Phase 0: M1 to M15, amendment A1
├── data-model.md        # Phase 1: migration 008, read models, events, classification
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   ├── admin-api.md     # Activity, Audit, export, check, Overview, retention, background header
│   └── operator.md      # migrate 008, deploy, rollback, MVP end-to-end check, feature checks
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks: T001 to T057
```

### Source Code

```text
alphabot/bot/
├── migrations/008_audit_indexes.sql     4 indexes, online (M2)
├── lib/
│   ├── monitor/
│   │   ├── auditQuery.js                SQL: filters to WHERE, id ranges, pages, activity, counts, chunks, names (store; fake in tests)
│   │   ├── filters.js                   parse and check every filter value (contracts "Filters")
│   │   ├── auditService.js              search, record view, names join, verify job (M5, M7)
│   │   ├── exportService.js             capped count, record-first, chunked stream, one at a time (M6)
│   │   ├── csv.js                       quoting, formula guard, BOM (M6)
│   │   ├── overviewService.js           figures, 30 s cache, WhatsApp and DB health (M8)
│   │   ├── upstreamHealth.js            checks, single-flight, state changes, daily counts (M10)
│   │   └── retentionService.js          view, preview, set with confirm (M11)
│   ├── gateway/executor.js              + trySlot (take a slot only if one is free now)
│   ├── purgeScheduler.js                + status(): lastRunAt, lastFailedAt, nextRunAt
│   ├── authService.js, sessions.js      authenticate(token, { touch })
│   ├── http.js                          + registerMonitorRoutes; session middleware honours X-Alphabot-Background
│   ├── audit.js                         + audit_exported, audit_verified, upstream_health_changed, health_checks
│   └── wa/msgCounter.js or flows.js     daily write of the health counts with the existing summaries (A1)
├── admin/
│   ├── app.html                         + Overview (first), Activity, Audit tabs; Settings retention section
│   └── js/overview.js, activity.js, auditlog.js, chart.js; api.js (+ background, download); settings.js, whatsapp.js, teams.js (background polls)
├── cli.js                               + `db-tls` (read-only, M15)
├── server.js                            wires the monitor services
└── test/
    ├── unit/mon-us1-activity … mon-us5-retention, mon-session-idle, mon-health, mon-bounds (the CSV format is tested in mon-us3-export)
    ├── unit/leak-scan, static, audit-coverage, cli (extended)
    ├── helpers/fakeAuditReader.js, monitorApp.js
    └── db/monitor.test.js, monitor-verify.test.js, monitor-perf.test.js (opt-in); run.sh passes AUDIT_PERF_ROWS
alphabot/CLAUDE.md, alphabot/docs/PLAN.md, DEPLOY.md (repo root)    FR-032
```

**Structure decision**: the same single service. The new server code is a `lib/monitor/` folder that only reads the audit (plus the one retention write through the existing settings path), so it stays apart from the WhatsApp and gateway code. `auditQuery.js` is the only module with SQL, behind a store interface so the functional tests run on fakes (constitution IV).

## Complexity Tracking

| Added complexity | Why needed | Simpler alternative rejected because |
|---|---|---|
| Four indexes on the append-only table | SC-003 at 1,000,000 records | Unindexed filters scan the whole table; a summary table is a second write per record |
| Background check with a job state | SC-004: minutes of work | A synchronous request would run for minutes and tie up a connection |
| Streamed export with record-first and abort-on-failure | FR-014, FR-015: never cut short, recorded first | Building the file in memory costs up to ~50 MB per export |
| `X-Alphabot-Background` header | FR-031: polling must not keep a session alive | Stopping polls in the browser alone leaves the server trusting them |
| Health checks with `trySlot` and single-flight | FR-021a, FR-021b, constitution II's 4-call limit | Waiting for a slot would delay staff; a background timer would check when nobody looks |

## As built (2026-12-09, agent tasks T001-T050 done; Min's test runs and the [OPERATOR] steps are open)

Constitution recheck (T053) against the code, row by row: no violation found.

| Principle | Result against the code |
|---|---|
| I | The agent ran nothing on the server and called no upstream; every test uses the fake `fetch`. Host Node 12 was used only for syntax checks (51 files, 0 failed). |
| II | `upstreamHealth.js` calls `executor.trySlot(() => executor.get(<base>/openapi.json))`: GET only, `redirect: 'error'`, 1 MB, 5 s. It never waits for a slot. `mon-health` checks the URL, the redirect mode and the skipped round. |
| III | Every route in `registerMonitorRoutes` sits behind `mw.session`; the preview is `writerRead`; the save is `writer('setting_changed', ...)`; the server enforces the shortening confirmation. |
| IV | Every structure is in `mon-bounds`: one 30 s figures entry (single flight), at most 50 health entries and counts, one check job, one export flag (10 min TTL, cleared in `finally`). Timer-driven requests carry `X-Alphabot-Background: 1` and never renew a session (`mon-session-idle`). |
| V | Only `auditQuery.js` holds SQL and it only reads (`no-raw-query` checks it); `audit_exported` is committed before the first byte; `audit_verified` and `health_checks` are written as the data model says. |
| VI | Tabs are static modules with literal classes; the chart is built with `createElementNS`; the export is a POST saved as a Blob. `static.test.js` covers the new files. |
| VII | New log lines hold refs, counts and upstream ids; `leak-scan` plants values in every failure path. `names` reads `id` and `name` only. |
| VIII | The tests are in step with the code; the existing audit privilege, chain and purge-floor suites are unchanged. |
| IX | No new dependency. |

Deviations from the plan, none touching a constitution rule:
- The 00:00 UTC health summary is tested by calling `flush` directly plus a wiring check in `static.test.js`; the fake clock is not run 16 hours through every other timer.
- `ping()` also carries a `MAX_EXECUTION_TIME` hint, so every statement in `auditQuery.js` has one (`no-raw-query` checks this).
- The export is oldest first (stated in `contracts/admin-api.md`); a bigger file than one chunk is checked with 1,250 records, since the chunk size is fixed at 1,000.
- `fakeAuditReader` stands in for MySQL in the functional tests; the real SQL is covered by the DB tests (`monitor`, `monitor-verify`, and the opt-in `monitor-perf`).
