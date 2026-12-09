# Feature Specification: Monitoring and retention

**Feature Branch**: `feat/alphabot-monitoring-retention` (spec folder `specs/005-monitoring-retention/`)

**Created**: 2026-12-09

**Status**: Draft

**Input**: User description: "Feature 005 monitoring-retention (docs/PLAN.md build order step 5, the last MVP feature): the admin page gains an Overview tab (WhatsApp status and link/unlink, today's totals, requests per hour over 24 h, top commands, error rate, denied attempts, upstream and MySQL health, charts as inline SVG with no CDN), an Activity tab (live feed polled every 5 s, filters by user, command and result) and an Audit tab (search, CSV export, verify the hash chain); plus audit and data retention, hardening, docs (CLAUDE.md, DEPLOY.md) and the end-to-end check on the server."

## Clarifications

### Session 2026-12-09 (answers from Min)

- Q: May auditors see staff names in Activity, Audit and exports? → A: Yes. Owners, admins and auditors all see staff names on screen and in exports. Only the name is added: never a phone number, staff ID or department (FR-003, FR-004).
- Q: How is upstream health judged? → A: The bot itself checks each upstream while an Overview is open, by reading its API description. It is not judged from staff requests alone (FR-021 to FR-021c).
- Q: Who may change the audit retention period? → A: Owners and admins, on the dashboard (Settings tab). Auditors cannot. Never below 90 days (FR-025 to FR-025c).

## Why

AlphaBot records every action, but the people who run it cannot see those records from the dashboard. To find out why a staff member got no answer, or whether the audit log is intact, someone has to work on the server. This feature makes the records visible, searchable and checkable from the dashboard, and closes the MVP.

## Who

- **Owner**: sees everything here and has the extra rights this spec names.
- **Admin**: sees the three new tabs.
- **Auditor**: read-only. Reviews what happened; never changes anything.
- **Operator**: runs the server steps.

## Scope

In: the Overview, Activity and Audit tabs; audit search, CSV export and chain verification; showing the audit retention period and the last purge, and letting owners and admins change the period; the idle-session fix (FR-031); documentation; and the end-to-end check on the server.

Already built, unchanged here: the daily audit purge (feature 001), the purges of old registrations, revoked users' details (feature 002) and team sends (feature 003), WhatsApp link and unlink on its own tab (feature 002), and the operator's `verify-audit` command.

Out: phase 2 (natural language and any LLM); alerts or notifications; reports sent on a schedule; HTTPS in front of the dashboard; database backups; authentication on the upstream APIs; any command that changes a device or returns a secret.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See what staff are doing now (Priority: P1)

On the Activity tab, an owner, admin or auditor sees recent staff requests, newest first: time, who, command and values, result, how long it took, and the request ref. New requests appear without reloading. The list can be narrowed by user, command and result.

**Why this priority**: it answers the most common question ("why did my command not work?") and is what the open server checks of feature 004 need.

**Independent Test**: with a signed-in admin on the Activity tab, run one allowed command, one refused command and one that fails; all three appear with the right result and ref, and each filter shows only the matching ones.

**Acceptance Scenarios**:

1. **Given** the Activity tab is open, **When** a staff member runs a command, **Then** it appears at the top within 10 seconds, without a reload.
2. **Given** requests with different results, **When** the admin filters by result, user or command (alone or together), **Then** only matching requests are listed.
3. **Given** a staff member quotes the ref `Q-XXXXX` from a failure reply, **When** the admin looks for it, **Then** the matching record is found with its result and reason.
4. **Given** a request was refused or rate limited, **When** it is listed, **Then** the reason is shown in words.
5. **Given** the Activity tab is open and nobody touches the page, **When** 30 minutes pass, **Then** the session has ended and the page shows the sign-in prompt.

---

### User Story 2 - Search the audit log and prove it is intact (Priority: P2)

On the Audit tab, an owner, admin or auditor searches all audit records (staff, approver, admin and system) by period, actor, event, result, target and request ref, pages through the matches, and runs a check that the log has not been altered.

**Why this priority**: accountability is the reason the log exists, and today it can only be checked on the server.

**Independent Test**: search for one admin's actions on one day, open a record, and run the check on an unaltered log (reported intact) and on a copy with one edited record (reported broken at that record).

**Acceptance Scenarios**:

1. **Given** records of many kinds, **When** the auditor filters by period, actor and event, **Then** only matching records are listed, newest first, in pages.
2. **Given** an unaltered log, **When** someone runs the check, **Then** it reports intact, with how many records were checked and the period they cover, and the check itself is recorded.
3. **Given** a record was altered outside the app, **When** the check runs, **Then** it reports broken and names the first bad record.
4. **Given** older records were removed by the purge, **When** the check runs, **Then** the log still reports intact.
5. **Given** a check is already running, **When** another is asked for, **Then** it is refused with a plain message.

---

### User Story 3 - Export audit records (Priority: P3)

From the Audit tab, an admin downloads the records that match the current filters as a CSV file, for an incident report or a review.

**Why this priority**: useful for reviews, but searching on screen already answers most questions.

**Independent Test**: filter to one day, export, open the file in a spreadsheet; it holds exactly the matching records, no cell runs as a formula, and the export appears in the audit log.

**Acceptance Scenarios**:

1. **Given** a filtered search, **When** the admin exports, **Then** the file holds every matching record (not only the page on screen) and the export is recorded with its filters and record count.
2. **Given** more matches than the export limit, **When** the admin exports, **Then** nothing is downloaded and the message asks for narrower filters.
3. **Given** a record value that starts with `=`, `+`, `-` or `@`, **When** it is exported, **Then** a spreadsheet shows it as text.
4. **Given** the export cannot be recorded, **When** the admin exports, **Then** no file is produced.

---

### User Story 4 - Check the bot's health at a glance (Priority: P4)

The Overview tab shows whether WhatsApp is linked and connected, whether the database and each upstream API are healthy, today's totals, requests per hour for the last 24 hours, the most used commands, the error rate and the refused attempts.

**Why this priority**: it saves time, but every figure can also be worked out from the Activity and Audit tabs.

**Independent Test**: with a known set of requests, every figure on the Overview matches a count made from the Audit tab for the same period.

**Acceptance Scenarios**:

1. **Given** known requests today, **When** the Overview opens, **Then** totals, top commands, error rate and refused attempts match them.
2. **Given** WhatsApp is disconnected or an upstream is failing, **When** the Overview opens, **Then** that item shows as unhealthy in words, not by colour alone.
3. **Given** no requests yet, **When** the Overview opens, **Then** zeros and "no data" are shown, never an error or a misleading 0% or 100%.
4. **Given** a screen reader or keyboard user, **When** they reach the hourly chart, **Then** the same numbers are available as text.
5. **Given** the Overview is open, **When** an upstream stops answering, **Then** within 2 minutes it shows as not reachable with the time of the last check, and one audit record notes the change; further failed checks add none.
6. **Given** nobody has the Overview open, **When** time passes, **Then** the bot makes no health checks.
7. **Given** one upstream is very slow, **When** the Overview opens, **Then** the other figures and upstreams appear without waiting for it.

---

### User Story 5 - See and set how long records are kept (Priority: P5)

The Audit tab shows the audit retention period, and when the last purge ran and how many records it removed. An owner or admin can change the period on the Settings tab, with a warning of what a shorter period will delete.

**Why this priority**: the purge already runs every day; this makes it visible and lets the people who run the bot tune it without a server visit.

**Independent Test**: after a purge run, the tab shows its time and count and the stored period. As an admin, shorten the period: the page shows how many records would go, asks twice, and nothing is removed until the next purge; put the period back before then and nothing is removed.

**Acceptance Scenarios**:

1. **Given** no period has been set, **When** the tab opens, **Then** it shows 365 days.
2. **Given** a purge has run, **When** the tab opens, **Then** its time and removed count are shown.
3. **Given** the last purge failed or none has run for more than 48 hours, **When** the tab opens, **Then** this is stated.
4. **Given** an admin enters 60 or 4000 days, **When** they save, **Then** it is refused and the period is unchanged.
5. **Given** an admin enters a shorter valid period, **When** they save, **Then** the page first shows how many records the next purge would remove, asks for confirmation, then saves and records the old and new values with their name.
6. **Given** a shortened period was saved, **When** the Audit tab is opened before the next purge, **Then** a notice shows the new period and the purge time, and no record has been removed yet.
7. **Given** an auditor, **When** they try to change the period, **Then** it is refused and the refusal is recorded.
8. **Given** a longer period is saved, **When** the next purge runs, **Then** nothing extra is removed and no confirmation was needed.

### Edge Cases

- The database is unreachable: the dashboard cannot check who is signed in, so it can only say the service is unavailable. It must not show old figures as current.
- A user was revoked and their personal details purged: their records still show, by user ref only.
- A sender could not be identified: the record shows no user.
- A record names a command, role or team that has since been renamed or deleted: it shows what was recorded.
- Thousands of requests arrive between two refreshes: the Activity tab shows the newest ones, says more exist, and points to the Audit tab.
- The purge runs while a search, export or check is in progress: the operation finishes correctly or says to run it again. It never reports a broken log because of the purge.
- The Overview or Activity tab is left in a background browser tab: it stops refreshing until it is looked at again.
- A record holds text that looks like HTML or a script: it is shown as plain text.
- A day boundary: "today" changes at midnight Malaysia time.
- An upstream's API description is large or not valid: the check reads only a bounded amount, and reports the upstream as not reachable rather than failing the tab.
- Two admins change the retention period at nearly the same time: the last save wins, and both changes are recorded.
- The retention period is shortened and then lengthened again before the next purge: nothing is removed.

## Requirements *(mandatory)*

### Functional Requirements

**Access**

- **FR-001**: Owners, admins and auditors MUST be able to open the Overview, Activity and Audit tabs. The tabs MUST offer no action that changes users, settings, commands or the WhatsApp link.
- **FR-002**: Every request behind these tabs MUST require a signed-in admin, checked on the server.
- **FR-003**: Wherever a record names a staff user (`U-12`), the tabs and the CSV export MUST show the user's name next to the ref, for owners, admins and auditors alike. A user whose details were purged, or a record with no user, shows the ref only. Registration refs (`RG-3`) stay refs.
- **FR-004**: These tabs MUST NOT show or export phone numbers, staff IDs, departments, secrets, password or code hashes, upstream response bodies or server file paths. The audit's own integrity values (chain hashes and response digests) are not secrets and are shown (constitution v1.3.1).

**Activity**

- **FR-005**: The tab MUST list staff requests from WhatsApp, newest first: commands that ran (including `MENU`), commands that failed, commands that were refused, rate-limited requests, and refused unidentified senders. Admin test runs are not staff requests.
- **FR-006**: Each entry MUST show the time (Malaysia time), user, command and values, upstream, result, reason when not successful, duration and request ref.
- **FR-007**: While the tab is visible it MUST refresh by itself every 5 seconds.
- **FR-008**: It MUST filter by user, command and result, alone or together, and MUST find an entry by its request ref.
- **FR-009**: It MUST show at most the 100 newest matching entries and say when there are more.

**Audit**

- **FR-010**: The tab MUST search all audit records by period, actor, event, result, target and request ref, newest first, 50 to a page.
- **FR-011**: A record MUST be viewable with all its recorded fields except those FR-004 excludes.
- **FR-012**: Searching and viewing MUST NOT change or remove any record.
- **FR-013**: Owners, admins and auditors MUST be able to run the integrity check over the whole log. It reports intact (records checked, period covered) or broken (first bad record). Only one check runs at a time, and each run is recorded with who ran it and the outcome.
- **FR-014**: Owners, admins and auditors MUST be able to export all records matching the current filters as CSV, up to 50,000 records. A larger match is refused, never cut short.
- **FR-015**: Each export MUST be recorded (who, filters, record count) before the file is delivered. If it cannot be recorded, no file is delivered.
- **FR-016**: Exported values MUST NOT be able to run as spreadsheet formulas. Times in the file are UTC and marked as such.

**Overview**

- **FR-017**: The tab MUST show the WhatsApp state (linked, connected) with a way to reach the WhatsApp tab, where linking and unlinking stay.
- **FR-018**: It MUST show, for today (Malaysia day): staff requests in total and by result, the five most used commands, the error rate (failed calls as a share of calls that ran), and refused attempts (refused commands plus refused unidentified senders; rate-limited requests are counted separately).
- **FR-019**: It MUST chart staff requests per hour for the last 24 hours, with the same numbers available as text.
- **FR-020**: It MUST show whether the database is healthy.
- **FR-021**: It MUST show the health of each configured upstream (healthy, not reachable, or not checked yet) and when it was last checked. The bot MUST check by reading the upstream's API description (`/openapi.json`) and nothing else, from the upstream's configured address plus that fixed path. The check proves the API is up, not that its devices answer, and the tab says so.
- **FR-021a**: Checks MUST run only while at least one Overview is open and visible, at most once a minute per upstream however many people are looking, with a short timeout (5 seconds), and MUST NOT run in the background otherwise.
- **FR-021b**: A check MUST NOT use a staff request's rate limit or device lock, and a failing upstream MUST NOT slow the tab: its status shows as "checking" or "not reachable" while the rest of the Overview appears.
- **FR-021c**: A check that finds no change MUST NOT write an audit record. A change of state (healthy to not reachable, or back) MUST write one, naming the upstream. Checks that find no change are counted and written as one summary record per upstream per day (constitution v1.3.0, approved by Min 2026-12-09).
- **FR-022**: While the tab is visible it MUST refresh by itself every 30 seconds, and once more a few seconds after a refresh that shows an upstream check still running, so a change of health shows within 2 minutes (US4 scenario 5).
- **FR-023**: The figures MUST come from the durable records, so a restart does not reset them.

**Retention**

- **FR-024**: The Audit tab MUST show the retention period, the last purge's time and removed count, and a warning when the last purge failed or none has run for more than 48 hours.
- **FR-025**: Owners and admins MUST be able to change the audit retention period on the Settings tab. It is a whole number of days from 90 to 3650; anything else, and any change by an auditor, MUST be refused on the server. Each change MUST be recorded with who made it and the old and new values.
- **FR-025a**: Before a change that shortens the period is saved, the page MUST show how many records the next purge would remove, say that they cannot be recovered, and ask for a second confirmation.
- **FR-025b**: A shortened period MUST take effect only at the next scheduled purge, not at once. Until then the Audit tab MUST show a notice with the new period and the time of that purge, so a mistaken or unwanted change can be put back before anything is removed.
- **FR-025c**: The purge's own floor of 90 days MUST stay in force whatever the setting holds.
- **FR-026**: The existing purges of registrations, revoked users' details and team sends MUST keep their current periods.

**Safety and limits**

- **FR-027**: Everything shown from records MUST be shown as plain text, never as page markup.
- **FR-028**: No part of these pages may load anything from outside the dashboard's own origin.
- **FR-029**: Heavy work (search, export, check, Overview figures) MUST be bounded so that it cannot stop the bot from answering staff.
- **FR-030**: All new pages MUST be usable by keyboard and meet the dashboard's contrast rules.
- **FR-031**: Automatic refreshes MUST NOT count as activity for the 30-minute idle timeout. This applies to the new tabs and to the existing pages that refresh themselves (WhatsApp and Teams), where today each refresh renews the session.

**Closing the MVP**

- **FR-032**: `CLAUDE.md`, `DEPLOY.md` and `docs/PLAN.md` MUST describe the finished MVP: the tabs, who sees what, retention, and how to deploy, roll back and recover.
- **FR-033**: An end-to-end check on the server MUST be written as operator steps, covering the list in `docs/PLAN.md` "Verification" (including the encrypted database connection, the single bound address, and the non-root read-only container).

### Key Entities

- **Audit record** (exists, append-only): time, request ref, actor, event, target, command, values, upstream, outcome, duration, size and detail, chained to the record before it. This feature reads it and adds four kinds: log checked, log exported, upstream health changed, and the daily upstream health-check summary (constitution v1.3.0).
- **Activity entry** (view): an audit record of a staff request, with the user's name where FR-003 allows.
- **Health item** (not stored): the current state of WhatsApp, the database or one upstream, with when it was last known.
- **Retention period** (exists): the number of days audit records are kept, default 365.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A staff request appears on an open Activity tab within 10 seconds.
- **SC-002**: Given a request ref, an admin finds why the request failed in under 1 minute, without server access.
- **SC-003**: With 1,000,000 audit records, the Overview, a search page and the Activity tab each appear within 3 seconds.
- **SC-004**: The integrity check of 1,000,000 records finishes within 5 minutes, and staff commands are still answered while it runs.
- **SC-005**: Every altered record in a test copy of the log is reported by the check, and an unaltered or purged log is never reported broken.
- **SC-006**: Every figure on the Overview equals a count from the Audit tab for the same period.
- **SC-007**: No export or page in the tests contains a phone number, staff ID, department or secret planted in the test data.
- **SC-008**: An unattended signed-in browser is signed out after 30 minutes, whichever tab is open.
- **SC-009**: Shortening the retention period never removes a record before the next scheduled purge, and a period under 90 days is never accepted.
- **SC-010**: With nobody on the Overview, the bot makes zero health checks; with several people on it, each upstream is checked at most once a minute.

## Assumptions

- Viewing and searching records is not itself recorded; exporting and checking the log are.
- All three admin roles may run the check and export, since reviewing records is what auditors are for.
- Link and unlink stay on the WhatsApp tab; the Overview does not repeat them (a change to the PLAN.md tab list).
- Showing staff names to auditors (Min, 2026-12-09) widens what feature 002 allowed them (no Users or Registrations tab). `docs/PLAN.md` and the feature 002 notes get updated to say names are visible through Activity and Audit.
- A health check reads only the upstream's API description, which the dashboard's Commands tab already reads. It is a read-only GET to a fixed path, and no staff or admin text chooses the address.
- Changing the retention period reuses the existing settings record and its audit event; the daily purge and its 90-day floor are unchanged.
- An admin with a stolen login could shorten the period to 90 days (accepted by Min, 2026-12-09). FR-025a to FR-025b, the audit record and the 90-day floor limit the harm.
- "Today" and the hourly chart use Malaysia time, like the daily rate limits.
- Messages that change nothing are only counted once a day (constitution v1.1.0), so they are not in the Activity tab or the hourly chart; their daily counts are on the Audit tab.
- At most about 1,000,000 audit records are kept at one time.
- The server steps are run by the operator; the agent prepares them and does not run them.
- Open server checks of features 002, 003 and 004 stay in their own task lists.
