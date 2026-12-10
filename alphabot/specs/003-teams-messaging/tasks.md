---

description: "Task list for feature 003 teams-messaging"
---

# Tasks: Teams and Team Messages

**Input**: Design documents from `specs/003-teams-messaging/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: required. Constitution VIII makes the security invariants test-first: write each test task before its implementation. Following Min's preference, each story has **one functional test** through HTTP and the fake WhatsApp module, plus small tests only for the invariants (no duplicate delivery, lane priority, the daily-limit race, no PII in audit or logs).

**Organization**: grouped by user story (spec.md US1–US4). [OPERATOR] tasks in the last phase are run by Min and never by the agent (constitution I).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US4 from spec.md
- **(Min runs)**: a docker command the agent can't run; the agent writes the files and gives Min the command

## Path conventions

- Paths are relative to `alphabot/` unless they start with `../`.
- Unit tests and DB tests: the commands in feature 002's tasks.md "Path conventions" (node:22 with `git`; `bot/test/db/run.sh` without sudo).
- New test files are prefixed `teams-` so they don't collide with feature 002's `us1`…`us6` names.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: test plumbing for teams. No new dependency (plan.md Technical Context).

- [x] T001 Extend `bot/test/helpers/waHarness.js` with an optional `teamStore` (default: the fake from T006) passed to the flows, and helpers `h.teamSends()` / `h.deliveriesOf(sendId)` reading the fake store; keep every feature 002 test passing unchanged.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: schema, store, audit rules, the outbox lane and the message texts every story uses.

**⚠️ CRITICAL**: no user story work can begin until this phase is complete.

### Tests first ⚠️

- [x] T002 [P] Write `bot/test/db/teams-schema.test.js`: migration 006 applies on top of 005 and a second run reports `skip 006_teams`; data-model.md `teams.name` unique ignoring case; data-model.md `user_teams` primary key `(user_id, team_id)` and `ON DELETE CASCADE` from `teams` (deleting a team removes its rows) and from `users`; data-model.md `team_deliveries` primary key `(send_id, user_id)` refuses a second delivery for one person; data-model.md `team_send_teams.team_name` survives deleting the team (no FK); data-model.md `settings.team_send_guard` row exists.
- [x] T003 [P] Extend `bot/test/unit/audit-coverage.test.js` with the 8 events of data-model.md "Audit events added by this feature": exact actor types, results, target rule, detail keys and `why` values; `why` kept only on `denied`/`error` as listed.
- [x] T004 [P] Extend `bot/test/unit/outbox.test.js` (research T3): with 3 low-lane entries and then 2 normal entries queued, the 2 normal ones go out before the remaining low ones; every two sends stay at least 2 s apart across both lanes; low entries count towards the cap of 500.

### Implementation

- [x] T005 Create `bot/migrations/006_teams.sql` exactly as data-model.md: `teams` (data-model.md `teams.name`), `user_teams` (data-model.md `user_teams.user_id`, `user_teams.team_id`, `user_teams.opted_out_at`; primary key and both FKs `ON DELETE CASCADE` as listed there, index `team_id`), `team_sends` (data-model.md `team_sends.sent_by`, `team_sends.text`, `team_sends.status`, `team_sends.recipients`, `team_sends.skipped_at_start`, `team_sends.created_at`, `team_sends.ended_at`, `team_sends.expires_at`, with the three indexes), `team_send_teams` (data-model.md `team_send_teams.team_id` with no FK, `team_send_teams.team_name`), `team_deliveries` (data-model.md `team_deliveries.user_id` with no FK, `team_deliveries.team_names`, `team_deliveries.status`, `team_deliveries.reason`, primary key `(send_id, user_id)`, index `(send_id, status)`), and `INSERT IGNORE` of data-model.md `settings.team_send_guard`. Never edited once applied. Makes T002 pass.
- [x] T006 Create `bot/lib/teamStore.js` (the only SQL for the five tables, `execute` only, `x` per call like `registrationStore.js`) and `bot/test/helpers/fakeTeamStore.js` (same interface in memory, same unique keys and cascades, `snapshot()`/`restore()`). Functions: teams (list with member counts, get, insert, rename, delete returning memberships removed), memberships (teams of a user with opt-out, members of a team, set a user's teams returning added/removed, set or clear opt-out, delete all of a user's rows), sends (insert with chosen teams and deliveries in one call, get, list newest first with counts by delivery status, count since a moment, lock the guard row `FOR UPDATE`, set status conditionally, running-or-waiting oldest first, expired), deliveries (claim next `waiting` → `sending` conditionally, set final status and reason, `sending` → `failed`/`interrupted` for one send or all, waiting → skipped/cancelled, counts by status, recipients with names for owners), retention (deliveries of sends ended before a moment, sends ended before a moment).
- [x] T007 [P] Add the 8 rules of data-model.md "Audit events added by this feature" to `EVENTS` in `bot/lib/audit.js` (with their `why` lists; `team_message_delivered` keeps `why` on `error` as well as `denied`, so extend `applyPolicy` to allow `why` on the results each rule lists). Makes T003 pass.
- [x] T008 [P] Add the low-priority lane to `bot/lib/wa/outbox.js`: `send(jid, text, { lane: 'low' })`; the pump takes a low entry only when no normal entry waits; shared pacing, cap and 10-minute drop. Makes T004 pass.
- [x] T009 [P] Add to `bot/lib/wa/messages.js` every text in contracts/whatsapp.md: `teamHeader(names)` (under 120 characters, names cut with `…`), and staff texts `teamStopped`, `teamStarted`, `teamList`, `teamNotMember`, `teamNone` in `en` and `ms`.
- [x] T010 [P] Add the kinds `team_cmd_same`, `team_cmd_help`, `team_cmd_unknown` to `bot/lib/wa/msgCounter.js` and its kinds test in `bot/test/unit/msgCounter.test.js`.

**Checkpoint**: schema, store, audit rules, lanes and texts are in place and tested.

---

## Phase 3: User Story 1 - An admin creates teams (Priority: P1) 🎯 MVP

**Goal**: the Teams tab with create, rename and delete, member counts, auditors read-only.

**Independent Test**: create two teams, rename one, delete one with members; list, counts and audit records match; an auditor sees names and counts only (quickstart §1 "US1 teams").

### Tests for User Story 1 ⚠️

- [x] T011 [US1] Write `bot/test/unit/teams-us1.test.js` through HTTP with the fakes: `POST /api/teams` creates with 0 members and one `team_changed` (`created`, target `T-…`, no name in the record); `"noc north"` after `"NOC North"` → 409; a name of 1 or 41 characters or with `_` → 400 (data-model.md `teams.name`); rename → `team_changed` (`renamed`); `DELETE` of a team with 3 members → `{"membersRemoved":3}`, the users untouched, one `team_changed` (`deleted`, `members: 3`); an auditor gets 200 on `GET /api/teams` (names and counts), 403 on create, rename and delete with one `denied` record each, and 403 on `GET /api/teams/:id/members` (FR-001 to FR-004).

### Implementation for User Story 1

- [x] T012 [US1] Create `bot/lib/teamService.js` with create, rename and delete per data-model.md `teams.name` (trim, collapse inner spaces, validate, duplicate → `taken`), each with its `team_changed` record in one transaction; delete returns the memberships removed (FR-002).
- [x] T013 [US1] Add `registerTeamRoutes(app, { teams, mw, log })` to `bot/lib/http.js` per contracts/admin-api.md "Teams" (`session` list, `writer` changes, `writer-read` members).
- [x] T014 [P] [US1] Add the Teams tab to `bot/admin/app.html` (shown to everyone) and create `bot/admin/js/teams.js`: list with member counts; for owners and admins: create, rename, delete with a confirmation showing the member count. Literal Tailwind classes from the palette, `textContent` only, keyboard reachable; update the tab list in `bot/test/unit/static.test.js`. Wire it in `bot/admin/js/app.js` and `bot/server.js`. Makes T011 pass.

**Checkpoint**: teams can be managed.

---

## Phase 4: User Story 2 - An admin assigns users to teams (Priority: P1)

**Goal**: set a user's teams on the Users tab; the list shows teams and filters by team.

**Independent Test**: assign one user to two teams and another to one; filter; remove one; counts and records follow (quickstart §1 "US2 membership").

### Tests for User Story 2 ⚠️

- [x] T015 [US2] Write `bot/test/unit/teams-us2.test.js` through HTTP with the fakes: `PUT /api/users/:id/teams {"teamIds":[a,b]}` → `{"added":[a,b],"removed":[]}` and one `user_teams_changed` with `added: "T-a,T-b"`; setting `[b]` → removed `[a]`; an unknown team id → 400; the same set again → no record; `GET /api/users?teamId=b` lists only members; each user item carries `teams` with `optedOut`; a suspended user can be assigned (FR-007); the Teams tab count follows; an auditor gets 403 on `PUT` with one `denied` record (FR-005 to FR-008).

### Implementation for User Story 2

- [x] T016 [US2] Add `setUserTeams(actor, userId, teamIds)` to `bot/lib/teamService.js` (diff in one transaction, data-model.md `user_teams.opted_out_at` cleared by removing the row, one `user_teams_changed` only when something changed), and extend `searchUsers` in `bot/lib/registrationStore.js` and `bot/test/helpers/fakeRegistrationStore.js` with a `teamId` filter, with each user's teams added from `teamStore`.
- [x] T017 [US2] Add `PUT /api/users/:id/teams` and the `teamId` query and `teams` field to `registerUserRoutes` in `bot/lib/http.js` per contracts/admin-api.md "Users".
- [x] T018 [P] [US2] In `bot/admin/js/users.js` and the Users panel of `bot/admin/app.html`: a Teams column (stopped teams marked), a team filter, and a "Teams" action with one checkbox per team (FR-005, FR-006, FR-024a). Makes T015 pass.

**Checkpoint**: teams have members.

---

## Phase 5: User Story 3 - An admin sends a message to one or more teams (Priority: P2)

**Goal**: preview, send, progress, cancel and history, delivered at most once per person, overtaken by replies.

**Independent Test**: two overlapping teams with a shared, a suspended and an opted-out member; one send; each eligible person gets one message with the right header; skips, progress, cancel and history match (quickstart §1 "US3 send").

### Tests for User Story 3 ⚠️

- [x] T019 [US3] Write `bot/test/unit/teams-us3.test.js` through HTTP and `waHarness`: teams A (5 with access, 1 suspended, 1 revoked, 1 expired) and B (3, one also in A, one opted out of B only) → preview says 7 recipients, 3 no access, 1 opted out; confirm → `201`, one `team_message_sent` with `teams` ids, `recipients: 7`, `skipped: 4` and no text; 7 messages arrive, each once, at least 2 s apart, each starting with the header naming only that person's not-stopped chosen teams (contracts/whatsapp.md); a member suspended after confirm is skipped at delivery with a `denied` `no_access` record; each sent person has one `team_message_delivered` `ok`; while the send runs, a stranger's message is answered before the next team message; cancel mid-send → `cancelled`, waiting → skipped, `team_message_cancelled` with counts; the finished send writes `team_message_ended`; `GET /api/team-sends` shows text and counts to an auditor but `/recipients` is 403 for them; an auditor's send and cancel are refused and audited; on the fake clock, a separate 100-recipient send to connected members finishes within 5 minutes (SC-003's upper bound, not just the 2 s minimum gap) (FR-010 to FR-020, SC-002, SC-003, SC-004, SC-007).
- [x] T020 [P] [US3] Write `bot/test/unit/teamSender.test.js` (research T2; the invariant the functional test can't reach cheaply): a delivery left `sending` by a "crash" becomes `failed` with reason `interrupted` on start and is never sent; the WhatsApp connection dropping mid-send pauses and resumes with no duplicate; a send still running 24 h after confirm ends `incomplete` with the rest `failed`/`expired` (data-model.md `team_sends.expires_at`, `team_deliveries.reason`); every outgoing team message passes through the injected `redact` function (research T8, constitution II).

### Implementation for User Story 3

- [x] T021 [US3] Create `bot/lib/teamSendService.js`: `preview(teamIds, text)` and `confirm(actor, teamIds, text)` per research T5 (data-model.md `team_sends.sent_by` from the admin, `team_sends.created_at` at confirmation) (recipients grouped by user, data-model.md `team_deliveries.team_names` from the chosen not-stopped teams, skips written as `skipped` rows); data-model.md `team_sends.text` cleaned of control characters other than newline and tab (research T8); `cancel(actor, id)` per research T9; `history(page)`, `get(id)`, `recipients(id)`; every change with its audit record in one transaction.
- [x] T022 [US3] Create `bot/lib/wa/teamSender.js` per research T2: on start, `sending` → `failed`/`interrupted`; a loop that picks the oldest `waiting`/`running` send (data-model.md `team_sends.status`), claims one delivery, re-checks access and opt-out, sends through the outbox's low lane with `messages.teamHeader`, records data-model.md `team_deliveries.status`/`reason` with `team_message_delivered` in one transaction, re-reads the send status before each claim (cancel), passes each outgoing message (header and text) through an injected `redact(text)` (identity until feature 004; research T8, constitution II), and ends the send with `team_message_ended` (data-model.md `team_sends.ended_at`); idle while WhatsApp is disconnected; the 24 h expiry joins the flows' sweep. Logs carry `TS-…` ids and counts only.
- [x] T023 [US3] Start and stop the team sender in `bot/lib/wa/flows.js`; add `registerTeamSendRoutes(app, { sends, mw, log })` to `bot/lib/http.js` per contracts/admin-api.md "Team messages"; wire both in `bot/server.js`.
- [x] T024 [P] [US3] In `bot/admin/js/teams.js` and the Teams panel: the "Send to teams" form (team checkboxes, text with a 1,000-character counter, preview showing recipients, skips and the time estimate, confirm), progress polled every 3 s while the send runs and the tab is visible, cancel with confirmation, and the history (owners and admins can open recipients). Makes T019 and T020 pass.

**Checkpoint**: team messages are delivered safely.

---

## Phase 6: User Story 4 - Team messages stay within safe limits (Priority: P2)

**Goal**: the length, recipient and daily limits, and per-team opt-out from WhatsApp.

**Independent Test**: each limit refused before sending and audited; `STOP`/`START <team>`, bare `STOP`, an unknown team and a repeated command behave as the contract says (quickstart §1 "US4 limits").

### Tests for User Story 4 ⚠️

- [x] T025 [US4] Write `bot/test/unit/teams-us4.test.js` through HTTP and `waHarness`: 1,001 characters → 400 `too_long`; 301 eligible recipients → 409 with the count and `too_many`; an 11th confirmed send in one Malaysia day (cancelled ones counting) → 429 with `nextAt` at the next 00:00 MYT and `daily_limit`; after 00:00 MYT a send is allowed again; each refusal writes one `team_message_sent` `denied` with its `why` and no text; from WhatsApp, `STOP noc north` → the stopped reply naming "NOC North" as stored, one `team_opt_changed` (`stop`, target `T-…`), and a later send to that team skips them as opted out; `START NOC North` → started reply and record; `STOP NOC North` twice → second gets no reply and counts `team_cmd_same`; bare `STOP` → the list reply; `STOP Unknown Team` → not-member reply that names no other team; a user in no team → the none reply; a 4th help or not-member reply within 24 h gets no reply and is only counted (FR-024's 3-a-day limit), while the user's ordinary daily reply is unaffected; a suspended user's `STOP` gets feature 002's stranger reply (FR-021 to FR-024a, SC-008).
- [x] T026 [P] [US4] Write `bot/test/db/teams-limit.test.js`: two confirmations of the 10th send fired at the same moment against real MySQL → exactly one succeeds (data-model.md `settings.team_send_guard`); the daily count resets at 00:00 Malaysia time.

### Implementation for User Story 4

- [x] T027 [US4] Add the limits to `confirm` in `bot/lib/teamSendService.js` per research T4 (constants 1,000 / 300 / 10, the guard row locked in the confirming transaction, the day counted on data-model.md `team_sends.created_at` from 00:00 MYT), each refusal audited with its `why`; `preview` returns `sendsLeftToday`.
- [x] T028 [US4] Add `setOptOut(user, teamName, stop, ref)` to `bot/lib/teamService.js` (match on the user's own teams, data-model.md `user_teams.opted_out_at`, `team_opt_changed` only on a change) and the `STOP`/`BERHENTI`/`START`/`MULA` handling to the active-user path in `bot/lib/wa/router.js` per research T6 and contracts/whatsapp.md, before `LANG`; help, not-member and no-team replies use their own `teamHelp` throttle (3 per user per 24 h; data-model.md state classification) added to `bot/lib/wa/throttles.js`. Makes T025 and T026 pass.

**Checkpoint**: limits and opt-out hold.

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T029 Extend `bot/lib/retention.js` and `bot/lib/registrationStore.js` `purgeRevokedUsers` per research T10: deliveries of sends ended over 90 days ago, sends ended over 365 days ago (data-model.md `team_sends.ended_at`, `team_sends.status`), one `team_sends_purged` when anything was removed; a purged revoked user's `user_teams` rows go too (FR-009). Test in `bot/test/db/teams-retention.test.js` with back-dated rows.
- [x] T030 [P] Extend `bot/test/unit/leak-scan.test.js`: drive a team send, a cancel, an interrupted delivery, an opt-out and every refusal with a planted message text, member name, staff ID and number; assert none appears in stdout (FR-029).
- [x] T031 [P] Extend `bot/test/unit/audit-content.test.js`: the same flows; no audit record contains the message text, a team name, or any member's name, number or staff ID (FR-027, SC-006).
- [x] T032 [P] Confirm `bot/test/unit/static.test.js`, `contrast.test.js` and `no-raw-query.test.js` cover `teams.js`, `teamStore.js`, `teamService.js`, `teamSendService.js` and `wa/teamSender.js` (add them to the no-raw-query file check).
- [x] T033 Update `docs/PLAN.md` (feature 3 as built: tables, events, the lane, limits) and `alphabot/CLAUDE.md` (status line, test notes).
- [x] T034 Re-check the Constitution Check in `plan.md` against the code and add an "As built" note, as feature 002's T060 did.

---

## Phase 8: Verification and operator rollout (Min)

- [x] T035 (Min runs) the unit tests → all pass, including features 001 and 002.
- [x] T036 (Min runs) `bot/test/db/run.sh` → all pass, container and network removed.
- [x] T037 [OPERATOR] `sudo docker compose build alphabot`, `sudo docker compose run --rm alphabot-migrate` → `applied 006_teams`, `ok`; `sudo docker compose up -d alphabot` (contracts/operator.md).
- [x] T038 [OPERATOR] quickstart §3 steps 1–6: teams and members, preview and send to two test phones, opt-out, a reply during a send, the auditor view, `verify-audit` and clean logs. **Done 2026-12-10 (Min): steps 1 and 2 through the TS-8 send (2 sent); steps 3 to 6 pass.**

---

## Dependencies & Execution Order

### Phase dependencies

- Setup (T001) → Foundational (T002–T010) → stories. Foundational blocks every story.
- US1 (Phase 3) needs Foundational.
- US2 (Phase 4) needs US1 (teams must exist to assign).
- US3 (Phase 5) needs US2 (members to send to).
- US4 (Phase 6) needs US3 (`confirm` exists to limit; opt-out skips need sends).
- Polish needs every story; Phase 8 needs T035 and T036 before T037.

### Within each story

- Test first, then services, then routes, then UI.
- `bot/lib/http.js` is edited by T013, T017 and T023, `bot/lib/teamService.js` by T012, T016 and T028, `bot/lib/teamSendService.js` by T021 and T027: sequential, never [P] with each other.

### Parallel opportunities

- Foundational tests T002–T004 together; then T007–T010 together (T005 and T006 first).
- US1: T014 alongside T012–T013 once T011 exists.
- US3: T020 with T019; T024 alongside T021–T023.
- US4: T026 with T025.
- Polish: T030–T032 together.

---

## Parallel example: User Story 3

```bash
# Tests first, together:
Task: "T019 teams-us3.test.js (functional)"
Task: "T020 teamSender.test.js (no duplicate across a restart, 24 h stop)"

# Then the UI alongside the services:
Task: "T021 lib/teamSendService.js"
Task: "T024 admin/js/teams.js send form, progress, history"
```

---

## Implementation Strategy

### MVP first (P1 = US1 + US2)

1. Setup and Foundational.
2. US1 and US2: teams exist and have members. Stop and have Min run the tests. Usable on its own (the Users list by team).
3. US3 and US4 together before any live send: sending without the limits and opt-out is not deployed (ban risk).

### Incremental delivery

- Deploy after US2 if Min wants teams set up early; deploy US3 only with US4.
- Each story ends with Min running the unit tests and pasting the summary.

### Notes

- Copy nothing from parking-permit for this feature; reuse feature 002's modules.
- No message text, names or numbers in logs or audit (T030, T031 catch any left).
- Commit only when Min asks.
