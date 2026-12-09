# Research: Monitoring and retention

Decisions for [spec.md](spec.md). Each: decision, rationale, alternatives. Codes `M1` to `M14` are cited from the plan, data model and contracts.

## M1. Which audit records are "staff requests"

**Decision**: the Activity tab, the Overview figures and the hourly chart read records whose event is one of `command_ok`, `command_error`, `command_denied`, `rate_limited` and `auth_denied`, **and whose `actor_type` is `user`**. `command_test_run` (admin) and `msg_summary` (daily counts) are left out.
- "Refused attempts" (FR-018) = `command_denied` + `auth_denied` (actor type `user`). `rate_limited` is shown on its own.
- "Error rate" = `command_error` ÷ (`command_ok` with an upstream + `command_error`). `MENU` is a `command_ok` with no upstream (commandService writes `upstream: null`), so it is in the totals but not in the rate. With no call that ran, the rate shows "no data", not 0%.
- `auth_denied` has two reasons. `unresolved` (a sender whose phone can't be resolved) is written with actor type `user` (`lib/wa/router.js`), so it is a staff request (FR-005 "refused unidentified senders"). `not_approver` (someone who isn't an approver trying to approve in the admin group) is written with actor type `approver` (`lib/wa/approvals.js`): it is not a staff request, so it is left out of Activity and the Overview and found on the Audit tab.

**Rationale**: these are exactly the events a WhatsApp sender causes; feature 004's G12 already writes one per request.
**Alternatives**: a separate activity table (rejected: a second copy of the audit to keep in step, and constitution V says the audit is the record).

## M2. Query plan on the append-only table: new indexes

**Decision**: migration `008_audit_indexes.sql` adds four secondary indexes to `alphabot_audit.audit_log`: `(actor_id, id)`, `(command, id)`, `(target, id)`, `(result, id)`. The existing `ix_audit_ts`, `ix_audit_request` and `ix_audit_event_ts` stay.
- Every list is keyset-paged by `id DESC` (`?before=<id>`), never `OFFSET`, so page 50 costs what page 1 costs.
- A period filter is turned into an id range first (two lookups on `ix_audit_ts`: the first id at or after the start, the last before the end). `ts` and `id` rise together because appends are serialised under one lock, so the range is exact.
- Every read carries `/*+ MAX_EXECUTION_TIME(n) */` (5 s for a page, 10 s for the Overview and for each export chunk). A query that runs out of time (MySQL error 3024) gets "This search is too broad. Add a filter or a shorter period." (FR-029). No query ever holds a lock: plain `SELECT` under InnoDB's consistent read.

**Rationale**: SC-003 (3 s at 1,000,000 records). An index changes no row and no hash, and the app account still has only `SELECT, INSERT` (constitution V). `ADD INDEX` on InnoDB is online (`ALGORITHM=INPLACE, LOCK=NONE`), so appends continue while 008 runs.
**Alternatives**: `OFFSET` paging (slow at depth); a summary table updated on each append (a second write per record and more to keep consistent); no indexes plus a forced 7-day window (does not meet "search all records").
**Note for PLAN.md**: "later features never `ALTER` the append-only table" was about columns. 008 adds indexes only; PLAN.md §5 is reworded to say so.

## M3. Names next to user refs (Q1, FR-003)

**Decision**: names are joined when the records are read, never written into the audit. After a page (≤ 100 rows) or an export chunk (1,000 rows) is read, the `U-<id>` refs in `actor_id` and `target` are collected and one `SELECT id, name FROM alphabot.users WHERE id IN (…) AND purged_at IS NULL` fetches their names (placeholders built from the count of checked integers). Only the name column is read; phone, LID, staff ID and department are never selected. `RG-`, `AP-`, `T-`, `C-`, `UP-` refs stay refs.
- The user filter takes a ref (`U-12`). Clicking a name on any row sets the filter to that ref. There is no name search, so auditors gain no user lookup beyond the names on rows they can already see.

**Rationale**: constitution V ("registration PII must not appear in audit text") is kept, because the name is never stored in a record. A purged user shows the ref only (edge case).
**Alternatives**: a name search box (needs a user search open to auditors, which feature 002 kept from them; not asked for).

## M4. Activity feed refresh

**Decision**: every 5 s while the tab is visible, the page re-reads the newest 100 matching records (101 are read to know whether "more exist"). Paused while `document.visibilityState !== 'visible'`, read again at once when it becomes visible (the existing WhatsApp tab pattern). The request is marked as an automatic refresh (M9).
**Rationale**: simplest correct design; with the new indexes the query reads at most 101 index entries. At most a few admins look at once.
**Alternatives**: `?after=<id>` deltas (needs client-side merging with filters; not worth it); server-sent events (holds connections open, and CSP `connect-src` is `'self'` anyway).

## M5. Audit search and the single-record view

**Decision**: `GET /api/audit` with filters `from`, `to` (Malaysia dates, inclusive), `actor` (exact `actor_id`: `U-12`, an admin username, `system`, `RG-3`, `AP-2`, `-`), `event` (one of the known events), `result`, `target` (exact), `ref` (exact request ref). 50 per page, newest first, keyset. Every value is checked against a strict pattern or list before it reaches SQL; anything else is 400. `GET /api/audit/:id` returns one record with all its columns (including `client_ip`, `prev_hash` and `hash`), plus the names of M3.
- Upstreams are shown by name (from the catalog) next to the stored id.
- Viewing and searching write no audit record (spec Assumptions).

**Rationale**: FR-010, FR-011. The audit columns hold no phone numbers, staff IDs or departments (constitution V and feature 002 rules), so showing every column meets FR-004. `prev_hash`, `hash` and the digests in `detail` (`sha256`, `boundary_prev_hash`) are integrity values, not credential hashes, so constitution VI allows them (v1.3.1, approved by Min 2026-12-09 after `/speckit-analyze`).

## M6. CSV export

**Decision**: `POST /api/audit/export` with the same filters as M5.
1. One export at a time across the bot (an in-memory flag); a second gets 409 "An export is already running."
2. Count the matches with a capped count (`SELECT COUNT(*) FROM (SELECT id … LIMIT 50001)`). Over 50,000 → 422 "Too many records to export. Narrow the filters." and a `audit_exported` record with result `denied`, why `too_many` (FR-014).
3. Write the `audit_exported` record (`ok`, with the filters and the count) in its own transaction **before** the first byte. If that fails, 503 and no file (FR-015).
   - The filters are recorded only in safe forms, so no typed value can put personal data into the audit (constitution V, VII): `from`, `to`, `event`, `result` and `ref` as checked; `actor` as checked (a ref, `system`, `-` or an admin username, which are already audit actor ids); `target` only when it is a ref (`U-`, `RG-`, `AP-`, `T-`, `C-` or `UP-` plus digits) or a setting key (`[a-z_]{1,40}`), otherwise the word `other`. A phone number or WhatsApp ID typed into the target filter is therefore recorded as `other`.
4. Fix the upper id at the start (`max id` matching), then stream the file in chunks of 1,000 rows by keyset. If a chunk fails, the response is destroyed rather than ended, so the browser's download fails instead of saving a cut file.
5. The browser receives it with `fetch`, builds a `Blob` and saves it through a temporary object URL (a `POST` cannot be a plain link, and writes need the dashboard header and origin, FR-016 of feature 001). A failed stream rejects the `fetch`, so nothing is saved.

Format: UTF-8 with BOM, CRLF lines, every cell quoted, `"` doubled. A cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'` (FR-016). Times are ISO 8601 UTC, column `time_utc`. Columns: `id, time_utc, request_ref, actor_type, actor, actor_name, event, target, target_name, command, values, upstream, upstream_name, http_status, duration_ms, bytes, result, detail, client_ip, prev_hash, hash`. File name `alphabot-audit-<YYYYMMDD-HHmm>.csv` (Malaysia time of the export).

**Rationale**: memory stays at one chunk; "never cut short" holds because the file exists only when the stream finished. Including the hashes lets a reviewer show the extract came from the chain (allowed by constitution v1.3.1: they are integrity values, not credential hashes).
**Alternatives**: building the whole file in memory (up to ~50 MB in a 512 MB container); a `GET` link (a write that skips the header and origin checks).

## M7. Integrity check from the dashboard

**Decision**: `POST /api/audit/verify` starts a background check and returns 202; `GET /api/audit/verify` reports `idle | running | done` with the last result. One at a time (in-memory flag); a second start gets 409 (US2 scenario 5).
- It runs the existing `verifyAll(pool, { pageSize: 2000 })`: one pool connection per page, an `await` between pages, so commands keep flowing (SC-004). About 2,000 hashes per page is a few milliseconds of CPU each time.
- The result adds the period covered (the `ts` of the first and last records) and the record count.
- **Purge during a check**: the id of the newest `audit_purged` anchor is read before and after. If it changed and the result is "broken", the result is replaced by "The log changed while it was being checked. Run the check again." It is never reported broken because of the purge (edge case, SC-005).
- At the end one `audit_verified` record is written with who started it, one per run whatever the outcome (FR-013):
  - intact → `ok`, `status: intact`, `rows`
  - broken → `error`, `status: broken`, `rows`, `first_bad_id`, `reason`
  - changed (a purge ran during the walk) → `error`, `status: changed`, `rows`; no `first_bad_id`, because the result is not trusted
  - unavailable (the database failed mid-way) → `error`, `status: unavailable`, why `unavailable` A restart during a check loses it (the check is in memory); the admin runs it again.
- Owners, admins and auditors may run it (spec Assumptions).

**Alternatives**: holding the audit lock for the whole walk (stops every append, so every staff command, for minutes); running it synchronously in the request (a multi-minute HTTP request).

## M8. Overview figures

**Decision**: `GET /api/overview` returns WhatsApp, database and upstream health plus today's figures. The figures are computed at most once every 30 s and shared by all viewers (an in-memory cache of one entry). The page refreshes every 30 s while visible, plus one extra refresh 6 s after a response in which any upstream has `checking: true` (M10, FR-022).
- "Today" starts at 00:00 Malaysia time (UTC+8, no daylight saving): the existing `dayStart` in `lib/gateway/ratelimit.js`.
- Totals by result and top 5 commands: `GROUP BY` over today's staff events on `ix_audit_event_ts`.
- Hourly chart: `TIMESTAMPDIFF(HOUR, ?, ts)` from a bound start 24 h ago, grouped. It uses no MySQL time-zone function, so the session time zone cannot shift the buckets. 24 buckets, missing hours filled with 0 in JS.
- Database health: a `SELECT 1` timed by the app, healthy under 2 s (as `/healthz`).
- WhatsApp: `wa.status()` (status and since; the number masked as today).
- Every figure comes from the audit, so a restart changes nothing (FR-023).

**Rationale**: about 150,000 staff records a day at most (1,000 users × 150); the grouped scan over one day's index range is well under a second, and the 30 s cache keeps it to two runs a minute however many people watch.

## M9. Automatic refreshes do not renew the session (FR-031)

**Decision**: the dashboard's `api()` helper takes `{ background: true }`, which adds the header `X-Alphabot-Background: 1`. The session middleware passes `{ touch: false }` to `auth.authenticate`, which then checks the session and the admin row as before but does not update `lastSeenAt`. Used by every timer-driven call: Activity, Overview, the verify-status poll, the WhatsApp status poll and the Teams send poll.
**Rationale**: the header can only make a session end sooner, so a forged one gains nothing (fails closed, constitution IV). Fixes the existing gap where an unattended WhatsApp or Teams tab kept a session alive for 8 h instead of 30 min (constitution VI).
**Alternatives**: a separate unauthenticated status endpoint (leaks state); stopping polls after 30 min in the browser only (the server would still trust them).

## M10. Upstream health checks (Q2, FR-021 to FR-021c)

**Decision**: `lib/monitor/upstreamHealth.js`, driven only by Overview requests.
- Each `GET /api/overview` calls `health.refresh()`, which starts (without waiting) a check of each enabled upstream whose last check started more than 60 s ago. Single-flight per upstream, so many viewers make one check a minute (SC-010). With no Overview open nothing calls it, so there are no checks at all (FR-021a).
- A check is `executor.get(<upstream base URL>/openapi.json, { timeoutMs: 5000, maxBytes: 1 MB })`: the existing GET-only executor (no method argument, `redirect: 'error'`, size cap). The base URL is the stored, already validated upstream address; the path is a fixed constant. No staff or admin text chooses either.
- It takes a global call slot only if one is free at once (new `executor.trySlot`, no waiting). If all 4 are busy with staff calls, that round is skipped and the old state stays: health checks never delay a staff command, and the constitution's limit of 4 calls in flight still holds (FR-021b). It uses no device lock and no rate limit.
- Healthy = status 200 and the body parses as JSON with an `openapi` field. Anything else (timeout, refused, other status, too large, not JSON) = not reachable. The tab says "API answering (devices not checked)" (FR-021).
- States: `unknown` (not checked since start), `healthy`, `unreachable`; disabled upstreams show "switched off" and are not checked. Each upstream also reports `checking: true` while its check is in flight; the page then shows "checking" next to the last known state and refreshes once more 6 s later.
- **Timing (US4 scenario 5, within 2 minutes)**: the page refreshes every 30 s. If an upstream fails just after a healthy check at t, the first refresh at or after t + 60 s (at the latest about t + 90 s) starts the next check; it ends within 5 s, and the extra refresh 6 s later shows "Not reachable" at about t + 96 s. A 60 s page refresh would not meet this: a refresh landing just under 60 s after the last check skips it, and the result would only show a refresh later (about 3 minutes). The once-a-minute limit per upstream (constitution v1.3.0) is unchanged.
- **Audit**: a change of state, including the first result after a start, writes one `upstream_health_changed` system record (target `UP-<id>`, `from`, `to`). Checks that change nothing write no record of their own: they are counted per upstream in memory and written once a day as one `health_checks` system record per upstream (`count`, `failed`, `since`), in the existing daily summary run. This is constitution amendment A1 (below), approved by Min on 2026-12-09.
- Memory: one entry per upstream, at most 50, dropped when the upstream is deleted.

### Amendment A1: constitution v1.3.0 (approved by Min, 2026-12-09)

Principle V, after the v1.1.0 message exception, add:
> One more exception (v1.3.0): an upstream health check (a GET of the upstream's `/openapi.json`, made only while an admin views the Overview, at most once a minute per upstream) changes no state, grants nothing and returns nothing to staff. It MAY be counted in memory and written as one `system` summary record per upstream per day. Every change of an upstream's health state still writes its own record. Counts not yet written when the process stops are lost.

MINOR bump (an exception is added to a principle). Same change: PLAN.md §5 events and the amendment list; `alphabot/CLAUDE.md` audit rule.

**Rationale**: the same reasoning as v1.1.0: a record per check adds about 180 records an hour of viewing (3 upstreams), all saying nothing new, and would crowd the Audit tab this feature makes visible. The summary keeps their volume in the trail.
**Rejected alternative**: one `upstream_health_checked` record per check, which needed no amendment (bounded by active admin sessions) but crowds the Audit tab.

## M11. Retention: reading and changing the period (Q3, FR-024 to FR-025c)

**Decision**:
- `GET /api/audit/retention` (all roles): current days; the last purge from the newest `audit_purged` record (time, `deleted`, and the period it used, `ts − cutoff` in whole days); the last failed run and the next run time from the purge scheduler (memory, new `scheduler.status()`); `pending` when the current period is shorter than the one the last purge used, or, when no purge has run yet, when the next purge would remove at least one record (the preview count for the current period); `stale` when no purge record is newer than 48 h or the last run failed.
- `POST /api/settings/retention/preview {days}` (owners and admins, through the existing `writerRead` check: an auditor gets 403 and, since a preview changes nothing, the refusal is not recorded, like other refused reads): how many records are older than `days` now (`COUNT(*) … WHERE ts < ?` on `ix_audit_ts`, 10 s limit), and the next purge time. Writes nothing.
- `POST /api/settings/retention {days, confirm}` (owners and admins, `writer` middleware, so an auditor's attempt is recorded as `setting_changed` `denied`): whole number 90 to 3650, else 400. A value shorter than the current one without `confirm: true` gets 409 with the preview, and nothing is saved, so the double confirmation is enforced on the server, not only on the page (FR-025a). A save writes `setting_changed` (target `audit_retention_days`, `from`, `to`) in the same transaction as the update.
- Nothing is deleted on save: the daily purge reads the setting when it runs, so a shorter period takes effect at the next run (FR-025b). The procedure's own 90-day floor stays (FR-025c).
- The Settings tab gets the control; the Audit tab shows the period, last purge, warning and pending notice.

**Rationale**: reuses the setting, its event and the scheduler. The server-side `confirm` check means a script with a stolen session can't skip the warning silently, and the change is always recorded with who made it.

## M12. Heavy work stays bounded (FR-029)

**Decision**: per-query time limits (M2); 100 rows for Activity, 50 for a page; one export and one check at a time; the Overview cached 30 s; checks only with a free slot. The pool stays at 10 connections: export and check each use one connection at a time.

## M13. Dashboard pages

**Decision**: three new tabs in `app.html`, Overview first and selected on sign-in, then Activity and Audit; all visible to every admin role. Static HTML, ES modules `overview.js`, `activity.js`, `auditlog.js`, `chart.js`. The chart is an SVG built with `createElementNS`, bars with literal Tailwind fill classes from the existing palette, plus a visually hidden `<table>` with the same 24 numbers (FR-019, US4 scenario 4). Health shown in words ("Healthy", "Not reachable", "Switched off", "Not checked yet") with an icon, never colour alone. All record text through `textContent` (FR-027). The Settings tab gets the retention section in `settings.js`. Downloads use a temporary `blob:` object URL: navigation and downloads are not governed by `default-src`, so the CSP does not change.

## M14. Tests (constitution VIII)

**Decision** (the CSV format, formula guard, quoting and BOM, is tested inside `mon-us3-export`, following Min's preference for one functional test per story): functional tests per story on `waHarness` plus a fake audit reader over the harness's in-memory audit records (`test/helpers/fakeAuditReader.js`): `mon-us1-activity`, `mon-us2-audit`, `mon-us3-export`, `mon-us4-overview`, `mon-us5-retention`; plus `mon-session-idle` (fake clock: 31 min of 5 s background polls ends the session; one real request renews it), `mon-health` (single-flight, 60 s spacing, no checks without viewers, skip when no free slot, state-change records, daily counts), `mon-bounds` (caps on every new in-memory structure). Extended: `leak-scan` (planted phone, staff ID, department and secret never appear in any page or export; new log lines), `static` (no `innerHTML`, literal classes, no inline style in the new files), `audit-coverage` (the new events), `contrast` (new palette pairs, if any). DB tests: `monitor.test.js` (008 applies and a second run skips it; each list query's `EXPLAIN` uses the intended index; time-limit error maps to the "too broad" reply; the names query reads only `id, name`; capped count), `monitor-verify.test.js` (a check while a purge runs is never reported broken). An optional size test `monitor-perf.test.js` runs only with `AUDIT_PERF_ROWS` set (Min, e.g. `1000000`) for SC-003 and SC-004.

## M15. End-to-end check and the TLS step

**Decision**: the end-to-end check is written as operator steps ([operator.md](contracts/operator.md) §5 and §6), covering PLAN.md "Verification" items 1 to 9 plus this feature's tabs. For item 9 (TLS to MySQL, also feature 001's open T089), `cli.js` gets a read-only `db-tls` command: as the app account it runs `SHOW STATUS LIKE 'Ssl_cipher'` and prints only the cipher name, or "not encrypted" and exit code 1. It writes nothing and needs no audit record (it changes no state).
**Rationale**: the container has no `mysql` client, and the app account's password must not be typed on a command line.
**Hardening** in this feature means FR-027 to FR-031 plus these checks of what is already in place (bound address, non-root read-only container, TLS). No new infrastructure (YAGNI, constitution IX).
