# Implementation Plan: WhatsApp Registration

**Branch**: `main` (no feature branch) | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/002-whatsapp-registration/spec.md`

## Summary

Build steps 2 and 3 of PLAN.md on top of feature 001:
- **WhatsApp link**: the bot's own number, linked and unlinked from the dashboard by QR. The connection code is copied from parking-permit (Baileys 6.7.24) and reconnects by itself (research W1, W2).
- **Sender identity and message pipeline**: the number comes only from WhatsApp metadata, with `@lid` fallbacks. Duplicates, stale messages (over 10 minutes) and other groups are dropped. Replies are paced at least 2 s apart (W3 to W5).
- **Registration**: `JOIN`/`DAFTAR`, a labelled template, refs `RG-0001`, one pending request per number enforced by a unique key, and a fixed 72 h expiry (W8, W13).
- **Approval**: picked approvers in the admin group (matched by number or LID) or owners and admins on the dashboard. First decision wins in one transaction with its audit record (W9, W14, W15).
- **Users and roles**: states, access expiry, `LANG`, and roles with a "can be granted from the group" flag and a seeded `STAFF` default (W10, W16).
- **Dashboard**: WhatsApp, Registrations, Users, Roles and Settings tabs. Auditors can't open Registrations or Users (W17).
- **Audit**: 19 new events. Ordinary messages are counted into one daily `msg_summary` per kind (constitution v1.1.0, W7, W11).

## Technical Context

**Language/Version**: Node.js 22 LTS, CommonJS on the server (as feature 001); browser ES modules for the dashboard.

**Primary Dependencies**: existing `express` 4.22.3, `mysql2` 3.24.6, `qrcode` 1.5.4. New: `@whiskeysockets/baileys` 6.7.24 and `pino` 8.21.0 (silent logger), pinned exactly (W1). Build-time `@tailwindcss/cli` unchanged.

**Storage**: MySQL 9.3, database `alphabot`: new tables `roles`, `users`, `registrations`, `approvers` and three `settings` rows (migration `004_registration.sql`). Audit in `alphabot_audit.audit_log`, unchanged schema. WhatsApp login as files in `/data/auth` (volume `alphabot_data`).

**Testing**: `node --test` in `node:22-bookworm-slim` (with `git` for the `libsignal` fetch, W1). Unit tests use a fake Baileys socket, fake stores and an injectable clock; DB tests use the throwaway `mysql:9.3` from feature 001's `run.sh`. Min runs both and pastes results (the agent can't run docker).

**Target Platform**: the existing `alphabot` container: non-root `node`, read-only root filesystem, `tmpfs /tmp`, `cap_drop: ALL`; memory limit raised to 512 MB (W20).

**Project Type**: web service plus WhatsApp client in one process.

**Performance Goals**: a few hundred staff, tens of messages an hour. Replies within 30 s of a message when connected (SC-002), most of that being the 2 s pacing and WhatsApp itself. Link status within 30 s of a scan (SC-001). Reconnect within 5 minutes after a restart (SC-003).

**Constraints**:
- WhatsApp ban risk: one reply per message, at least 2 s between sends, no first contact except outcomes (FR-014)
- every in-memory store bounded with a TTL (constitution IV)
- no PII in audit text, logs or error replies (FR-040, constitution VII)
- CSP `default-src 'self'`, `textContent` only (constitution VI)
- no remote writes by the agent (constitution I)

**Scale/Scope**:
- up to about 1,000 users and 20 roles
- 5 new dashboard tabs, about 25 new API routes
- 1 migration
- 19 new audit events
- about 14 new server modules under `bot/lib/wa/` and `bot/lib/`

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Constitution v1.1.0 (amended 2026-12-08).*

| Principle | Check | Pre-design | Post-design |
|---|---|---|---|
| I. Remote infrastructure is read-only for the agent | The agent writes code, SQL and docs only. Migrate, build, deploy, QR linking, group tests and on-server checks are [OPERATOR] ([operator.md](contracts/operator.md), quickstart §4). The test commands are run by Min. No upstream API is called. | PASS | PASS |
| II. Narrow read-only gateway | No executor yet (feature 003). Error replies to staff carry a `W-` ref and never echo internal errors (W12). | N/A | N/A |
| III. Identity from WhatsApp, authorisation in code | Number from `remoteJid`/`senderPn`/`participantPn` only, LID fallback lookups, unresolved = unknown + `auth_denied` (W3). Groups ignored except the admin group (W4). Stranger reply once per 24 h, in memory (W6). `JOIN`/`DAFTAR` self-service; approval only from picked approvers in the admin group or from the dashboard; first decision wins atomically (W9). States `ACTIVE`/`SUSPENDED`/`REVOKED` plus expiry; access computed in code per message (W10). | PASS | PASS |
| IV. In-memory state with a durability boundary | Classification table below and in [data-model.md](data-model.md). Every in-memory store is a `BoundedMap` or a fixed-size counter. Restart: throttles at zero, no access gained (an expired or revoked user is re-checked from MySQL on each message). Three durable additions justified (`notify_state`, `approvers`, `last_seen_at`). WhatsApp login stays as files. Store interfaces with fakes. One instance. | PASS | PASS |
| V. Every action audited, append-only | Every registration, decision, user, role, setting and link change writes its own record in the same transaction as the change (W9, FR-044). Refused attempts (role, ref, already decided, not allowed) write a `denied` record (FR-042a). Starting a link writes `wa_link_started`. Ordinary messages use v1.1.0's summary exception (W7); `auth_denied` for unresolved senders once per 24 h. No PII in audit text: actors and targets are ids and refs (W11). No schema change to `audit_log`. | PASS | PASS |
| VI. JAMStack dashboard with Tailwind | Five new tabs as static HTML and ES modules on the same origin; literal Tailwind classes; no inline script or style; QR served as SVG to owners and admins only (W17); `textContent` for staff text; keyboard and AA contrast; same CSRF and session rules as feature 001. | PASS | PASS |
| VII. Privacy and secret hygiene | `log.js` masks numbers; log lines carry `W-`/`A-` refs, never message text or QR (W2, W12). Each new log line extends `leak-scan.test.js`. Rejected and expired registrations purged after 30 days, revoked users' details after 365 (W19). `execute` only; `multipleStatements: false`; `DATETIME(3)` UTC. | PASS | PASS |
| VIII. Security invariants are test-first | Test-first suites: sender identity and spoofed text, approver matching (number and LID), first-decision-wins race, one pending per number, throttles and bounds, stale and duplicate messages, auditor refusals, no PII in audit or logs (quickstart §1, §2). | PASS | PASS |
| IX. Simplicity and reuse | Two new runtime dependencies, both already in use on this server (W1). `connection.js`, `sentCache.js`, the adapter, the template parser and the approval command pattern are copied from parking-permit and adapted; nothing is `require`d from it. Lessons 3, 4, 5, 6 and 7 applied (W13, W5, W2, W14, leak scan). | PASS | PASS |
| Workflow gates | Agent and [OPERATOR] tasks separated. Done = tests pass in node:22, the PII scan passes, CLAUDE.md and PLAN.md updated (see "On completion"). | PASS | PASS |

**Gate result**: PASS. The one deviation from the earlier constitution (no per-message audit record) was settled by the v1.1.0 amendment before planning, so it needs no Complexity Tracking entry.

### As built (re-checked 2026-12-08, T060)

Every row above still holds against the code. Differences from the design, none of which breaks a principle:

- **`detail.why` on refusals** (V): kept only on `denied` records and only with each event's listed values. Every event a dashboard write can produce accepts `why: not_allowed` for the `writer` refusal (data-model.md note). Role-rule refusals record the `change` tried; user state conflicts record the event `denied`.
- **Bookkeeping that writes no audit record** (V): saving a newly seen LID on a user (FR-009), marking an outcome `sent` and a summary posted. None is a person's action or a change of access; each follows from WhatsApp metadata or a send already covered by the decision's record.
- **Two more bounded in-memory maps** (IV): `registrationService`'s recently-sent ids (cap 2,000, 10 min; stops overlapping sweeps sending twice) and `groupMembers`' picker keys (cap 2,000, 1 h). Both fail closed on restart (a sweep may resend once; a stale key must be listed again).
- **Dashboard decisions are confirmed in the admin group** (FR-030 read as "each decision"), not only group ones.
- **`GET /api/roles`** was added with US3 (the approve picker) instead of US4.
- **Decisions by reply** (Min, 2026-12-08, during rollout; amends W15): migration 005 adds `registrations.group_msg_id` (durable: a request lives up to 30 days); `approvals.js` takes the ref from the replied-to summary. Tests: `us2-reply-approve.test.js`, `registration-schema.test.js` (migration 005).
- **Retention** also deletes a purged user's old approved registrations, which hold the same personal details (FR-039a).
- **Build**: `package.json` `overrides` pins `libsignal` to `bcea72d` (a fresh lock took the newer `64345d0`); `WA_AUTH_DIR` (optional) sets the login folder; `bot/test/db/run.sh` is now executable.
- **Test-first** (VIII): every test task was written before its code, but the agent can't run Node 22 or Docker here, so the first run of each was Min's, after the code existed. All suites pass in node:22 (unit 270 at US6; DB 41), with the polish tests (T054-T058) still to run.
- **Not yet verified on a real image or phone**: the Dockerfile's `git` stages were never built; linking a real phone, group approval on real WhatsApp, Baileys' real `participant` fields for LID-only members, and memory under 512 MB are [OPERATOR] checks (T063-T064, quickstart §4).
- **Log lines and the leak scan** (VII): every new stdout line is asserted clean in `leak-scan.test.js` (connection, reconnect, link, unlink, send failure, sweeps, retention, handler errors) with a planted number, name, staff ID, reason and QR.

### State classification (constitution IV)

Full detail and caps: [data-model.md](data-model.md).

| State | Class | Why |
|---|---|---|
| `roles`, `users`, `registrations` | durable | Already durable in the constitution |
| `registrations.notify_state` | durable (new) | An outcome message must survive a restart or unlink without being sent twice (FR-024) |
| `approvers` | durable (new) | Part of the settings; losing it would silently stop group approvals |
| `users.last_seen_at` | durable (new) | The 90-day idle flag must survive restarts (FR-035) |
| Settings rows (group, expiry, default role) | durable | Settings are already durable |
| WhatsApp login | files in `/data/auth` | Constitution IV |
| Connection status, QR, pairing admin | memory | Rebuilt on connect |
| `seenIds`, throttles, outbox, resend cache, recent group members, last-seen buffer, daily counts, summary-posting in-flight guard | memory | Bounded (caps and TTLs in data-model.md); a restart fails closed |

## Project Structure

### Documentation (this feature)

```text
specs/002-whatsapp-registration/
├── plan.md              # this file
├── research.md          # Phase 0: W1–W21
├── data-model.md        # Phase 1: tables, states, audit events, state classification
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   ├── admin-api.md     # new HTTP routes
│   ├── whatsapp.md      # message grammar and reply texts
│   └── operator.md      # migrate, deploy, link, rollback
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks (not yet)
```

### Source Code

```text
whatsabot/                              (repo root; files outside alphabot/ that this feature touches)
├── docker-compose.yml                  alphabot mem_limit 256m → 512m
└── alphabot/
    ├── CLAUDE.md                       test command needs git (W1); Commands section
    ├── docs/PLAN.md                    §1 and §5 already updated by the spec; add as-built notes on completion
    └── bot/
        ├── Dockerfile                  deps stage: git + HTTPS rewrite for libsignal (W1)
        ├── package.json, package-lock.json   + @whiskeysockets/baileys 6.7.24, pino 8.21.0
        ├── server.js                   + WhatsApp service start/stop, flush on SIGTERM
        ├── migrations/004_registration.sql   roles, users, registrations, approvers, settings rows, STAFF
        ├── lib/
        │   ├── log.js, requestRef.js   W- refs
        │   ├── audit.js                + 19 event rules (data-model.md)
        │   ├── purgeScheduler.js       + registration and revoked-user purges (W19)
        │   ├── http.js                 + writer / writer-read middleware, route registration
        │   ├── registrationStore.js    SQL for registrations, users, roles, approvers, settings (interface; fake in tests)
        │   ├── registrationService.js  create, decide (first wins), expire, notify sweep
        │   ├── userService.js          suspend, reactivate, revoke, role, expiry, last seen
        │   ├── roleService.js          role rules (W16)
        │   ├── settingsService.js      group, approvers, default role, expiry hours
        │   └── wa/
        │       ├── connection.js       copied from parking-permit, adapted (W2)
        │       ├── sentCache.js        copied as is
        │       ├── adapter.js          incoming message → plain object (W3)
        │       ├── identity.js         sender resolution (W3)
        │       ├── pipeline.js         filters, de-dup, stale (W4)
        │       ├── router.js           group vs direct; stranger / suspended / user paths
        │       ├── registrationForm.js template parsing and validation (W13)
        │       ├── approvals.js        group APPROVE / REJECT (W15)
        │       ├── outbox.js           paced send queue (W5)
        │       ├── throttles.js        the four throttles (W6)
        │       ├── msgCounter.js       daily msg_summary (W7)
        │       ├── groupMembers.js     member list + learned numbers (W14)
        │       └── messages.js         reply texts EN/BM (contracts/whatsapp.md)
        ├── admin/
        │   ├── app.html                + 5 tabs and panels
        │   └── js/whatsapp.js, registrations.js, users.js, roles.js, settings.js
        └── test/
            ├── unit/*.test.js          functional test per story + invariant suites (quickstart §1)
            ├── fixtures/fakeBaileys.js
            └── db/*.test.js            migration 004, races, purges (quickstart §2)
```

**Structure decision**: the same single service under `alphabot/bot`. WhatsApp code sits in `lib/wa/` so feature 003's command router can join it there; the services that the dashboard and WhatsApp both use (registration, users, roles, settings) sit in `lib/` beside feature 001's services.

## Phase notes for /speckit-tasks

- **Order**: migration 004 + store (DB tests) → audit events → messages, registrationForm, identity, throttles, msgCounter (pure, test-first) → registrationService, roleService, userService, settingsService → connection, sentCache, adapter, outbox, pipeline, router, approvals, groupMembers (fake Baileys) → http routes → dashboard tabs → server wiring, Dockerfile, compose → docs.
- **Tests**: one functional test per user story through the router or HTTP layer (Min's preference for functional tests), plus the constitution VIII invariant suites. No separate small unit test where the functional test already covers the behaviour.
- **[OPERATOR] tasks**: image build, migrate 004, deploy, the quickstart §4 checks (link, restart, settings, register, approve, strangers, keyboard, verify-audit, memory, logs).
- **On completion**:
  - `alphabot/CLAUDE.md`: the test command with `git`, and the new Commands
  - PLAN.md: as-built notes for §1 (identity, approvers), §5 (final event list), §7 (tabs), §8 (memory limit, migration 004)
  - spec FR-042: add `user_lang_changed`, `registrations_purged` and `users_purged` (found in design; done in this plan run)

## Complexity Tracking

| Added complexity | Why needed | Simpler alternative rejected because |
|---|---|---|
| `git` in the Dockerfile `deps` stage and in the test command | Baileys 6.7.24 depends on `libsignal` from GitHub (W1) | A newer Baileys with a registry `libsignal` is untested on this server; vendoring a tarball adds a file to maintain |
| `notify_state` column and a notify sweep | An outcome must reach the registrant once even across restarts and unlinks (FR-024) | Sending only in memory loses outcomes on restart; a full outbox table would make every reply durable, against constitution IV |
| Learned group members map (W14) | WhatsApp may show approvers only by LID with no number, so the picker needs another source | Typed numbers fail for LID-only groups (spec review) |
