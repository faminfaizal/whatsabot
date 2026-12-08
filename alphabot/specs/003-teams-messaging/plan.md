# Implementation Plan: Teams and Team Messages

**Branch**: `main` (no feature branch) | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/003-teams-messaging/spec.md`

## Summary

On top of feature 002:
- **Teams**: a Teams tab to create, rename and delete teams; the Users tab assigns each user to any number of teams and shows per-team opt-outs (T1, T11).
- **Team messages**: owners and admins send a message to one or more teams from the dashboard. A preview shows recipients, skips and time. Delivery is at most once per person, survives restarts, can be cancelled, and stops after 24 h (T2, T5, T9).
- **Safety**: 1,000 characters, 300 recipients per send, 10 sends a day; team deliveries share the 2-second pacing on a low-priority lane so replies are never stuck behind a long send (T3, T4).
- **Opt-out per team**: `STOP <team>` / `START <team>` (and BM) from WhatsApp (T6).
- **Audit**: eight new events, ids only, one record per delivery outcome (T7).

## Technical Context

**Language/Version**: Node.js 22, CommonJS server; browser ES modules for the dashboard (as features 001 and 002).

**Primary Dependencies**: none new. Existing `express`, `mysql2`, `qrcode`, `@whiskeysockets/baileys` 6.7.24 (with the pinned `libsignal`), `pino`.

**Storage**: MySQL 9.3, database `alphabot`: migration `006_teams.sql` adds `teams`, `user_teams`, `team_sends`, `team_send_teams`, `team_deliveries` and the `settings.team_send_guard` row. Audit in `alphabot_audit.audit_log`, schema unchanged.

**Testing**: `node --test` in `node:22-bookworm-slim` (with `git`), the fake WhatsApp module and `waHarness`; DB tests in the throwaway `mysql:9.3` (`run.sh`). Min runs both.

**Target Platform**: the existing `alphabot` container (512 MB, measured 83.5 MiB connected).

**Project Type**: web service plus WhatsApp client in one process (unchanged).

**Performance Goals**: a 100-recipient send in under 5 minutes (SC-003: 100 × 2 s ≈ 3.5 min); a reply during a send within 30 s (SC-004); a `STOP` confirmed within 30 s (SC-008).

**Constraints**:
- at least 2 s between any two WhatsApp sends, shared with replies (feature 002 FR-014, W5)
- at most once per person per send, even across a restart (FR-017, T2)
- no message text, names, numbers or staff IDs in audit or logs (FR-027, FR-029; constitution VII)
- every in-memory structure bounded (constitution IV)

**Scale/Scope**: up to about 1,000 users and 50 teams; at most 10 sends × 300 recipients a day; 1 migration, 8 audit events, about 14 routes, 1 new tab plus Users tab changes, about 4 new server modules.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Constitution v1.1.0.*

| Principle | Check | Pre-design | Post-design |
|---|---|---|---|
| I. Remote infrastructure is read-only for the agent | The agent writes code, SQL and docs. Build, migrate 006, deploy and the on-server checks are [OPERATOR] ([operator.md](contracts/operator.md), quickstart §3); Min runs the tests. | PASS | PASS |
| II. Narrow read-only gateway | No executor change. `redact()` (feature 004) gets a call site on team messages so it applies once it exists (T8). | N/A | N/A |
| III. Identity from WhatsApp, authorisation in code | `STOP`/`START` act only on the sender resolved from WhatsApp metadata, on that user's own teams (T6). Sending, cancelling and team changes are checked server-side (`writer`). Teams grant no access (FR-004); access for delivery is re-checked from MySQL just before each message (FR-013). | PASS | PASS |
| IV. In-memory state with a durability boundary | Classification in [data-model.md](data-model.md): teams, memberships with opt-outs, sends and deliveries durable (justified); the sender loop and the outbox lane in memory and bounded (at most one team message queued). A restart fails closed: `sending` deliveries become `failed`, never resent; limits are counted from MySQL, so a restart can't widen them (T2, T4). | PASS | PASS |
| V. Every action audited, append-only | Every team change, membership change, send, refusal, cancel, end and opt-out change writes its own record; **every delivery outcome** writes `team_message_delivered` (T7). The spec's original "deliveries not audited one by one" was changed to comply (FR-026). Volume bounded at 3,000 delivery records a day by FR-021. Commands that change nothing are counted in `msg_summary` (v1.1.0 exception). No schema change to `audit_log`. | PASS (after FR-026 change) | PASS |
| VI. JAMStack dashboard with Tailwind | One new tab and Users tab changes as static HTML and ES modules; literal classes; `textContent` for message text and names; keyboard reachable; the dark palette's tokens only. | PASS | PASS |
| VII. Privacy and secret hygiene | Message text stored in `team_sends.text` only, never in audit or logs; log lines carry `TS-` ids, counts and refs; each new line in `leak-scan.test.js`. Retention 90 days for deliveries, 365 for sends (T10). `execute` only. | PASS | PASS |
| VIII. Security invariants are test-first | Test-first: no duplicate delivery across a restart, replies overtaking a long send, the daily limit under a race, dedup across overlapping teams, opt-out per team, auditor refusals, no text or PII in audit or logs (quickstart §1, §2). | PASS | PASS |
| IX. Simplicity and reuse | No new dependency. Reuses feature 002's outbox (one lane added), sweeps, retention jobs, `writer` middleware, `waHarness` and the Users tab. | PASS | PASS |
| Workflow gates | Agent and [OPERATOR] steps separated; done = tests pass in node:22, leak scan passes, CLAUDE.md and PLAN.md updated. | PASS | PASS |

**Gate result**: PASS. The only deviation found (per-delivery audit) was resolved by changing the spec, not the constitution.

### As built (re-checked 2026-12-08, T034)

Every row above still holds against the code. Differences from the design, none of which breaks a principle:

- **`detail.why`** (V): the audit rules gained a `whyOn` list (default `denied`). Only `team_message_delivered` also keeps `why` on `error`, which is where a failed delivery says why (`send_failed`, `interrupted`, `expired`); a `denied` one carries `no_access` or `opted_out`.
- **One more store function**: `chosenTeams(sendId)` returns the teams as named at confirmation, so the sender can re-check each person's membership and opt-out just before sending (FR-013). A person taken out of every chosen team since the confirmation is skipped as `no_access`; one who stopped them all is skipped as `opted_out`; the header names only the chosen teams they still receive.
- **A send whose last delivery's result was lost** (a delivery stuck `sending` while the process keeps running) is passed over by the sender (`oldestActiveSend` takes an exclusion list) and settled by the 24 h expiry, which fails it as `interrupted`. A restart settles it at once.
- **Preview is `writer-read`**, not `writer`: it is a read, so an auditor's attempt is refused with 403 and not audited (contracts/admin-api.md says "not audited").
- **`teamHelp` throttle** has no value of its own beyond a count: `BoundedMap`, cap 10,000, TTL 24 h from the first reply, three replies per user.
- **Users search** (`registrationStore.searchUsers`) filters by team with an `EXISTS` on `user_teams`; the revoked-user purge deletes the memberships before it clears the user (FR-009).
- **Test-first** (VIII): every test task was written before or with its code, but the agent can't run Node 22 or Docker here, so the first run of each is Min's (T035, T036). Syntax was checked on the host's old Node with a rewriting helper only.
- **Not yet verified**: all of the above in node:22 and on MySQL; the Dockerfile CSS build with the new classes; real WhatsApp delivery and pacing on the server (T037, T038).
- **Log lines and the leak scan** (VII): `team send TS-n started`, `... ended finished|incomplete` with counts, `n team deliveries were interrupted by a restart`, and the error lines (preview, confirm, list, history, opt-out, sender step, delivery not recorded) are asserted clean in `leak-scan.test.js` with a planted team name, member name, staff ID, number and message text; the audit records are scanned the same way in `audit-content.test.js`.

### State classification (constitution IV)

| State | Class | Why |
|---|---|---|
| `teams`, `user_teams` (with opt-out) | durable | Who receives team messages; opt-outs must survive restarts |
| `team_sends`, `team_send_teams` | durable | History, daily limit, resume after restart |
| `team_deliveries` | durable | At-most-once delivery across restarts |
| `settings.team_send_guard` | durable | Serialises confirmations for the daily limit |
| Team sender loop, outbox low lane | memory | Rebuilt from MySQL on start; at most one team message queued |
| New `msg_summary` kinds | memory | One integer each |

## Project Structure

### Documentation (this feature)

```text
specs/003-teams-messaging/
├── plan.md              # this file
├── research.md          # Phase 0: T1–T14
├── data-model.md        # Phase 1: tables, states, audit events, classification
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   ├── admin-api.md     # Teams, Users additions, team sends
│   ├── whatsapp.md      # the delivered message, STOP/START grammar and replies
│   └── operator.md      # migrate 006, deploy, rollback
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks (not yet)
```

### Source Code

```text
alphabot/bot/
├── migrations/006_teams.sql          teams, user_teams, team_sends, team_send_teams, team_deliveries, settings row
├── lib/
│   ├── audit.js                      + 8 event rules (T7)
│   ├── teamStore.js                  SQL for the five tables (fake in tests)
│   ├── teamService.js                teams and memberships: create, rename, delete, set a user's teams, opt-out
│   ├── teamSendService.js            preview, confirm (limits, guard row), cancel, history, the 24 h sweep
│   ├── retention.js                  + delivery and send purges; revoked-user purge removes memberships (T10)
│   ├── registrationStore.js          users search gains teamId filter and teams per user
│   ├── http.js                       + Teams and team-send routes, Users additions
│   └── wa/
│       ├── outbox.js                 + low-priority lane (T3)
│       ├── teamSender.js             the delivery loop: claim, re-check, send, record (T2)
│       ├── router.js                 + STOP/START/BERHENTI/MULA in the active-user path (T6)
│       ├── msgCounter.js             + team_cmd_same, team_cmd_help, team_cmd_unknown
│       ├── messages.js               + header, opt-out replies EN/BM
│       └── flows.js                  starts the team sender; its sweep joins feature 002's
├── admin/
│   ├── app.html                      + Teams tab; Users tab: teams column, filter, Teams action
│   └── js/teams.js, users.js
└── test/
    ├── unit/us1-teams … us4-limits   functional tests (quickstart §1)
    ├── helpers/fakeTeamStore.js
    └── db/teams.test.js              migration 006, guard-row race, cascade, retention
```

**Structure decision**: the same single service. Team management and sends are services beside feature 002's; the delivery loop sits in `lib/wa/` next to the outbox it feeds.

## Complexity Tracking

| Added complexity | Why needed | Simpler alternative rejected because |
|---|---|---|
| A second outbox lane | Replies must not wait behind a 10-minute team send (FR-016, SC-004) | One FIFO queue would hold replies for up to 300 × 2 s |
| Per-delivery `sending` state | At most once across a crash (FR-017) | Resending unknown deliveries could message someone twice |
| Guard row for the daily limit | Two admins confirming the 10th send together must not both pass | An in-memory count is reset by a restart |
