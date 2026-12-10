---

description: "Task list for feature 002 whatsapp-registration"
---

# Tasks: WhatsApp Registration

**Input**: Design documents from `specs/002-whatsapp-registration/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: required. Constitution VIII makes the security invariants test-first: write each test task before its implementation and see it fail. Following Min's preference, each story has **one functional test** through the router or HTTP layer, plus small tests only for the security invariants; don't add unit tests that the functional test already covers.

**Organization**: grouped by user story (spec.md US1–US6). [OPERATOR] tasks in the last phase are run by Min at the server and never by the agent (constitution I).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US6 from spec.md
- **[OPERATOR]**: a human-run step; the agent prepares it and does not run it
- **(Min runs)**: a docker command the agent can't run (auto-memory "AlphaBot docker access"); the agent writes the files and gives Min the command, Min pastes the result

## Path conventions

- All paths are relative to `alphabot/` unless they start with `../` (the whatsabot repo root).
- **Unit tests** (Min runs; `git` is needed for `libsignal`, research W1):
  `sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm ci --no-audit --no-fund --ignore-scripts && npm test'`
- **DB tests** (Min runs): `bot/test/db/run.sh`, **without** sudo.
- WhatsApp modules live in `bot/lib/wa/`; services shared with the dashboard live in `bot/lib/`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: dependencies, build and test tooling for Baileys.

- [X] T001 Add `"@whiskeysockets/baileys": "6.7.24"` and `"pino": "8.21.0"` (exact, research W1) to `bot/package.json` dependencies. (Min runs) regenerate the lock with `sudo docker run --rm -v "$PWD/bot":/app -w /app node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm install --package-lock-only --ignore-scripts --no-audit --no-fund'` and check `bot/package-lock.json` resolves `libsignal` to commit `bcea72d…`.
- [X] T002 [P] In `bot/Dockerfile`, make the `deps` stage install `git` and `ca-certificates` (`apt-get install --no-install-recommends`, then clean the apt lists) and set the GitHub SSH→HTTPS rewrite before `npm ci` (research W1). The `css` stage gets the same lines, since it also runs `npm ci`. The runtime stage stays unchanged and must not contain `git`.
- [X] T003 [P] Update the unit-test command in `CLAUDE.md` (Commands) and the `node:22` step in `bot/test/db/run.sh` to install `git` and set the HTTPS rewrite before `npm ci`, as in "Path conventions" above. Keep `run.sh`'s list of allowed docker commands unchanged.
- [X] T004 [P] In `../docker-compose.yml`, raise the `alphabot` service's `mem_limit` from `256m` to `512m` (research W20), with a comment naming Baileys.
- [X] T005 [P] Create `bot/test/fixtures/fakeBaileys.js`: a fake `@whiskeysockets/baileys` module for tests, exporting `makeWASocket`, `useMultiFileAuthState` (writes a `creds.json` with `me` into the given folder when "paired"), `DisconnectReason` (`loggedOut`, `connectionReplaced`, `restartRequired`, `forbidden`), and `fetchLatestWaWebVersion`. The socket is an event emitter (`ev.on`) with `sendMessage` (records calls, returns a key), `logout`, `end`, `groupFetchAllParticipating`, `groupMetadata`, and test helpers `emitQr()`, `open(user)`, `close(code)`, `deliver(messages)`. Copy the shape of parking-permit's `connection.test.js` and `baileysAdapter.test.js` fakes; never `require` them.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: schema, store, audit events, identity and the message pipeline that every story uses.

**⚠️ CRITICAL**: no user story work can begin until this phase is complete.

### Tests first ⚠️

- [X] T006 [P] Write `bot/test/db/registration-schema.test.js`: migration 004 applies on top of 001–003 and a second run reports `skip`; `STAFF` exists, is enabled and group-grantable, and `settings.default_role_id` points to it; inserting two `pending` registrations for one phone fails on `pending_phone` while a `pending` and a `rejected` one may coexist (data-model.md `registrations.pending_phone`); `roles.name` is unique ignoring case (data-model.md `roles.name`); `users.phone` and `users.lid` are unique (data-model.md `users.phone`, `users.lid`).
- [X] T007 [P] Write `bot/test/unit/identity.test.js` (constitution III invariant): a direct chat `…@s.whatsapp.net` gives its digits; `…@lid` uses `senderPn`, else a stored `users.lid`; in a group, `participant` phone JID or `participantPn`, else a stored `approvers.lid`; device suffixes (`:12@`) are stripped; message text that names another number or says "I am an approver" never changes the result; nothing resolvable → `{ unresolved: true }`. Cite research W3.
- [X] T008 [P] Write `bot/test/unit/pipeline.test.js`: drops `fromMe`, `status@broadcast`, broadcast lists, newsletters and every group except the configured admin group; drops a message whose server timestamp is more than 10 minutes old on the injected clock (11 min dropped, 9 min kept); drops a message id already seen; `seenIds` never exceeds its cap of 20,000 (research W4; FR-011 to FR-013).
- [X] T009 [P] Extend `bot/test/unit/audit-coverage.test.js` and `bot/test/unit/audit.test.js`: every event in data-model.md "Audit events added by this feature" is in `EVENTS` with exactly the listed actor types, results, target rule and detail keys; a detail key not in the list is dropped; `actor_id` `-` is accepted for `auth_denied` with actor type `user` or `approver`; `user_approved`/`user_rejected` accept `why` only with result `denied`; `wa_link_started` is present.

### Implementation

- [X] T010 Create `bot/migrations/004_registration.sql` (statements split by `--;;`, never edited once applied). Tables and columns exactly as data-model.md: `roles` (`roles.name`, `roles.description`, `roles.enabled`, `roles.group_grantable`), `users` (`users.phone`, `users.lid`, `users.name`, `users.staff_id`, `users.department`, `users.lang`, `users.role_id` FK, `users.state`, `users.access_expires_at`, `users.last_seen_at`, `users.registration_id`, `users.revoked_at`, `users.purged_at`), `registrations` (`registrations.ref`, `registrations.phone`, `registrations.lid`, `registrations.name`, `registrations.staff_id`, `registrations.department`, `registrations.reason`, `registrations.lang`, `registrations.status`, `registrations.pending_phone` as a STORED generated column with a unique key, `registrations.expires_at`, `registrations.decided_at`, `registrations.decided_via`, `registrations.decided_by`, `registrations.role_id`, `registrations.reject_reason`, `registrations.user_id`, `registrations.notify_state`, `registrations.group_posted_at`) with the indexes listed, `approvers` (`approvers.group_jid`, `approvers.phone`, `approvers.lid`, `approvers.display_name`, `approvers.added_by`) with both unique keys. Seed `STAFF` (enabled, group-grantable) and `INSERT IGNORE` the settings rows per data-model.md `settings.admin_group_jid` (`''`), `settings.registration_expiry_hours` (`72`) and `settings.default_role_id` (STAFF's id). Makes T006 pass.
- [X] T011 Create `bot/lib/registrationStore.js`: the only SQL for the new tables, `execute` only, taking a `conn` (pool or transaction) per call like `adminStore.js`. Functions grouped by table: roles (list with user counts, get, create, update, delete-if-unused `FOR UPDATE`), users (get by id/phone/lid, search with `q`/state/role and paging, insert-or-refresh per research W10, set state, role, expiry, lang, lid, batch last-seen), registrations (insert returning id and ref `RG-` + id padded to 4 per data-model.md `registrations.ref`, get by ref, list by status with paging, conditional decide `WHERE status='pending'` returning affected rows per research W9, due-for-expiry, notify queue and mark, mark posted, unposted pending), approvers (list by group, add, delete, delete all for group, match by phone or lid), settings (get/set the three rows). Also create `bot/test/helpers/fakeRegistrationStore.js` with the same interface in memory, including the `pending_phone` uniqueness and the conditional decide.
- [X] T012 [P] Add the 19 event rules from data-model.md "Audit events added by this feature" to `EVENTS` in `bot/lib/audit.js`. Makes T009 pass.
- [X] T013 [P] Add `W-` refs: allow `newRef('W')` and an `isAnyRef` check in `bot/lib/requestRef.js`, and change `REF_RE` in `bot/lib/log.js` to `^[AQW]-…`. Extend `bot/test/unit/requestRef.test.js` and `bot/test/unit/log.test.js` by one case each (research W12).
- [X] T014 [P] Create `bot/lib/wa/messages.js`: every reply text from contracts/whatsapp.md as functions keyed by name, each with `en` and `ms` (the stranger reply English only, FR-016), and the admin-group texts. No other module holds reply text.
- [X] T015 [P] Create `bot/lib/wa/adapter.js` from parking-permit's `baileysAdapter.js` (copy, then trim per research W3): `toIncoming(baileysMessage)` returns `{ id, chatJid, isGroup, fromMe, senderJid, senderPn, senderLid, text, tsMs, pushName }`, unwrapping ephemeral and view-once messages; no ack, PDF or delete code.
- [X] T016 Create `bot/lib/wa/identity.js` (`resolveSender(incoming, { findUserByLid, findApproverByLid })`), research W3. Makes T007 pass.
- [X] T017 Create `bot/lib/wa/pipeline.js` (`accept(incoming)` with the admin-group JID read on each call, the 10-minute rule and a `BoundedMap` `seenIds`, cap 20,000, TTL 24 h), research W4. Makes T008 pass.
- [X] T018 [P] Create `bot/lib/wa/outbox.js` (research W5): FIFO, at least 2 s between sends on an injectable clock and timer, cap 500, entries dropped after 10 minutes unsent, `send(jid, text)` resolves when WhatsApp accepts or rejects; a send while disconnected waits in the queue. Test in `bot/test/unit/outbox.test.js`: 10 queued sends are at least 2 s apart; the 501st is refused; a 10-minute-old entry is dropped (FR-014).
- [X] T019 [P] Create `bot/lib/wa/throttles.js` (research W6): `strangerReply`, `joinAttempts` (3 per 24 h from the first), `userNotice`, `deniedOnce`, each a `BoundedMap` with the caps and TTLs in data-model.md. Test in `bot/test/unit/throttles.test.js`: 100,000 distinct senders never push any map past its cap (constitution IV).
- [X] T020 [P] Create `bot/lib/wa/msgCounter.js` (research W7): `count(kind)` for the kinds `stranger`, `stranger_join`, `inactive_user`, `active_user_other`, `unresolved`, `group_ignored`, `lang_same`; `flush(writeRecord)` writes one `msg_summary` per non-zero kind with `{kind, count, since}` and resets; `start()` schedules a flush at each 00:00 UTC. Test in `bot/test/unit/msgCounter.test.js` on a fake clock.
- [X] T021 Add `writer` (owner or admin) and `writerRead` (GET for owner or admin only) middleware to `bot/lib/http.js` next to `mw.session`, per contracts/admin-api.md "Auth levels"; `writer(event)` takes the route's audit event and, for an auditor, writes that event with result `denied` and `detail.why: not_allowed` before answering `403 {"error":"Not allowed.","ref"}` (FR-042a, research W11). Extend `bot/test/unit/session-routes.test.js` with one auditor case each, asserting the 403 and the `denied` record.
- [X] T022 Create `bot/lib/wa/router.js` with only the dispatch skeleton: `handle(incoming)` runs `pipeline.accept`, then sends admin-group messages to an injected `groupHandler` and direct messages through `resolveSender` to an injected `directHandler(sender, user, incoming)`. Each handler gets a `W-` ref. Stories add the handlers.

**Checkpoint**: the schema, store, audit rules, identity and pipeline are in place and tested.

---

## Phase 3: User Story 1 - An admin links the bot's WhatsApp number from the dashboard (Priority: P1) 🎯 MVP

**Goal**: link, show status, reconnect on restart, unlink, all from the dashboard.

**Independent Test**: with the fake Baileys socket, an admin links, the status becomes connected, a restart reconnects without a QR, and unlink returns to not linked (quickstart §1 "US1").

### Tests for User Story 1 ⚠️ (write first, see them fail)

- [X] T023 [US1] Write the functional test `bot/test/unit/us1-link.test.js` through the HTTP app with `fakeBaileys` and a temp auth folder: `POST /api/wa/link` → one `wa_link_started` naming the admin, `waiting_for_scan`, and `GET /api/wa/qr.svg` returns an SVG; `open()` → `connected`, masked number, `since`, one `wa_linked` naming the admin; a new service on the same folder reconnects with no QR; 3 unscanned QR rounds → `not_linked` with no further retries; `close(connectionReplaced)` → `replaced`, no reconnect, one `wa_unlinked` (actor `system`, `reason: replaced`); `close(forbidden)` → `refused` with the fixed message, no reconnect, one `wa_unlinked` (`reason: refused`); `close(loggedOut)` → auth folder removed, `logged_out`, `wa_unlinked` actor `system`; `POST /api/wa/unlink` without `{"confirm":"UNLINK"}` → 400, with it → folder removed and `wa_unlinked` (`reason: admin`); an auditor gets 403 on link, unlink and the QR but 200 on status, and the refused link and unlink each write one `denied` record (`wa_link_started`, `wa_unlinked`); the QR text never appears in captured stdout (FR-001 to FR-008, SC-001).

### Implementation for User Story 1

- [X] T024 [P] [US1] Copy `../parking-permit/parkpermit/sentCache.js` to `bot/lib/wa/sentCache.js` unchanged except the header comment naming its source.
- [X] T025 [US1] Copy `../parking-permit/parkpermit/connection.js` to `bot/lib/wa/connection.js` and adapt per research W2: take `baileys`, `qrcode`, `logger`, `log`, `now` and `authDir` as injected options (no `deps.js`); statuses `not_linked`, `waiting_for_scan`, `connected`, `reconnecting`, `logged_out`, `replaced`, `refused` (a `forbidden` close: no retry, fixed message) with `since`; `status()` returns the masked number only; `pair(adminUsername)` remembers the requester until open; hooks `onLinked(actor)` and `onUnlinked(actor, reason)`, the latter also on `connectionReplaced` (`replaced`) and `forbidden` (`refused`) with actor `system`; `unlink()` and the `loggedOut` path delete the auth folder only after checking it is an absolute path under `/data` or the test temp root; all logging through `log.js` with no QR, no full number; the QR kept as raw text for SVG rendering.
- [X] T026 [US1] Create `bot/lib/waService.js`: owns the connection, the adapter, the outbox and the router; writes `wa_link_started` (when `link()` starts pairing), `wa_linked` and `wa_unlinked` through `audit.append` in a transaction (data-model.md "Audit events added by this feature"); exposes `status()`, `link(admin, ref)`, `unlink(admin, ref)`, `qrSvg()` (`qrcode.toString(…, {type:'svg'})`), `groups()`, `groupMembers(jid)`, `start()`, `stop()`; on connect it triggers the notify and unposted-summary sweeps that US2 registers.
- [X] T027 [US1] Add `registerWaRoutes(app, { wa, mw })` to `bot/lib/http.js` for `GET /api/wa/status` (session), `POST /api/wa/link`, `GET /api/wa/qr.svg`, `POST /api/wa/unlink` (writer), per contracts/admin-api.md "WhatsApp link". `qr.svg` sets `Content-Type: image/svg+xml` and `Cache-Control: no-store`.
- [X] T028 [P] [US1] Add the WhatsApp tab to `bot/admin/app.html` and create `bot/admin/js/whatsapp.js`: status text, masked number and since; Link and Unlink buttons (owner and admin only; Unlink asks for confirmation by typing UNLINK); the QR as an `<img>` of `/api/wa/qr.svg?t=<time>` refreshed every 3 s while waiting; polling `/api/wa/status` every 3 s only while the tab is visible. Literal Tailwind classes, `textContent` only, keyboard reachable.
- [X] T029 [US1] Wire `waService` into `bot/server.js`: create it after the HTTP app with `authDir` `/data/auth` (from config, overridable in tests), call `start()` after listen, and `stop()` in the shutdown handler before the pool closes. Extend `bot/test/unit/server.test.js` so a start with no auth folder reports `not_linked`. Makes T023 pass.

**Checkpoint**: the bot can be linked, reconnects after a restart and can be unlinked.

---

## Phase 4: User Story 2 - A staff member asks for access and an approver decides in the admin group (Priority: P1)

**Goal**: `JOIN`/`DAFTAR`, template submission, registration with a ref, group summary, `APPROVE`/`REJECT` in the group, outcome messages.

**Independent Test**: through the router with fakes, a stranger registers, a picked approver approves in the group, and the registrant becomes an active user and gets a welcome (quickstart §1 "US2").

### Tests for User Story 2 ⚠️

- [X] T030 [US2] Write the functional test `bot/test/unit/us2-register.test.js` through `router.handle` with `fakeBaileys`, `fakeRegistrationStore` and a fake clock, seeding an admin group and one approver directly in the store: `JOIN` → the EN template, `DAFTAR` → the BM template; a submission missing Department → "Please check: Department", no registration; a valid submission → `RG-0001`, the pending reply, one `join_requested` (actor `RG-0001`), a group summary with `+60••••…` and no full number; `JOIN` again → "still waiting" with `RG-0001`; `APPROVE 1` from the approver → status approved, user active with `STAFF`, the group line `✅ RG-0001 approved (STAFF).`, the welcome to the registrant, one `user_approved` (actor `AP-1`); an approver known only by LID is matched; `APPROVE 2 NOSUCHROLE` and a role not marked group-grantable → the "can't be given here" line, still pending, and one `user_approved` `denied` (`why: role_refused`); `APPROVE 99` → "not found" and one `denied` (`why: not_found`); `REJECT 3 not staff` → the registrant's message has no "not staff"; an expiry past 72 h → `registration_expired`, the expiry notice in the group once, the registrant told once; an approval while disconnected is sent after reconnect within 24 h, and after 24 h is marked `dropped` with one `outcomes_dropped` record (FR-015 to FR-030, SC-002).
- [X] T031 [P] [US2] Write `bot/test/unit/registrationForm.test.js` (only the cases the functional test can't reach cheaply): labels in EN and BM with `*bold*` markers; a label in the middle of a line is not a label (parking-permit lesson 3); each limit at its edge for data-model.md `registrations.name`, `registrations.staff_id`, `registrations.department`, `registrations.reason`; control and zero-width characters removed.
- [X] T032 [P] [US2] Write `bot/test/db/registration.test.js`: two submissions from one number at the same moment → one row, the loser gets the existing ref (FR-020); approve, reject and the expiry sweep on one registration at the same moment → exactly one wins with one `ok` record, and each losing approve or reject writes one `denied` record (`why: already_decided`); a losing sweep writes nothing (FR-027, FR-042a); a decision with the audit insert forced to fail leaves the registration pending and no user (FR-044); refs keep counting after rejected rows are deleted (FR-019).

### Implementation for User Story 2

- [X] T033 [P] [US2] Create `bot/lib/wa/registrationForm.js` from parking-permit's `intake.js` label parser (copy, then adapt per research W13): `isSubmission(text)`, `parse(text)` → `{ fields, problems }` with the limits of data-model.md `registrations.name`, `registrations.staff_id`, `registrations.department`, `registrations.reason`. Makes T031 pass.
- [X] T034 [US2] Create `bot/lib/registrationService.js`: `create(sender, form, lang, ref)` (insert with `expires_at` = now + data-model.md `settings.registration_expiry_hours`, fixed at creation per data-model.md `registrations.expires_at`; duplicate `pending_phone` → the existing ref; `join_requested` in the same transaction); `decide(ref, decision, actor, via, roleId?, reason?)` per research W9 and W10, with the group-grantable check only for `via: 'group'` (FR-026); a refused attempt (not found, role refused, already decided) rolls back and writes `user_approved`/`user_rejected` `denied` with `why` in a second transaction (FR-042a, research W9); `expireDue()`; `notifySweep()` (queue `notify_state = 'pending'` within 24 h, mark older `dropped` and write one `outcomes_dropped` record with the count in the same transaction, mark `sent` after the outbox resolves, per data-model.md `registrations.notify_state`); `postUnposted()` with an in-flight guard (parking-permit lesson 4). Every change and its audit record in one transaction.
- [X] T035 [US2] Create `bot/lib/wa/approvals.js` from parking-permit's `approvalListener.js` (copy the `COMMAND` pattern; drop quote-reply support, research W15): matches the sender against approvers by phone, then LID; a non-approver's command → no reply, one `auth_denied` (`why: not_approver`, actor type `approver`, actor `-`); otherwise calls `registrationService.decide` and replies with the fixed group texts from `messages.js`; a non-command message is counted as `group_ignored`. Makes the group half of T030 pass.
- [X] T036 [US2] Add the stranger path to `bot/lib/wa/router.js`: for no user, a revoked user or an expired user, `JOIN`/`DAFTAR` → the template, a submission → `registrationService.create`, both limited by `joinAttempts`; anything else → the stranger reply limited by `strangerReply`. Start the expiry and notify sweeps (every minute) and run them on connect from `waService`. Makes T030 and T032 pass.

**Checkpoint**: staff can register and approvers can decide in the group.

---

## Phase 5: User Story 3 - An admin decides registrations on the dashboard (Priority: P1)

**Goal**: the Registrations tab with approve and reject, sharing the first-decision-wins rule.

**Independent Test**: through HTTP, approve with any enabled role; a simultaneous group approval and dashboard rejection give one decision; auditors are refused (quickstart §1 "US3").

### Tests for User Story 3 ⚠️

- [X] T037 [US3] Write the functional test `bot/test/unit/us3-dashboard-decide.test.js` through the HTTP app with the fakes: `GET /api/registrations?status=pending` lists oldest first with the full number and `expiresAt`; approve with a role that is enabled but not group-grantable → 200, `user_approved` actor the admin username; a group `APPROVE` and a dashboard reject fired together → one 200 and one 409 `Already decided.` (or one group "already" line), one `ok` and one `denied` record (SC-005, FR-042a); a write with a foreign `Origin` → 403 with an `A-` ref in the body and nothing changed (FR-047, FR-049); `duplicateStaffId` is true when another pending or user shares the staff ID (FR-050); an auditor gets 403 on the list and on both actions, and the refused actions are audited `denied` (FR-045a).

### Implementation for User Story 3

- [X] T038 [US3] Add `registerRegistrationRoutes(app, { registrations, mw })` to `bot/lib/http.js` per contracts/admin-api.md "Registrations" (`writerRead` for the list, `writer` for approve and reject), calling `registrationService.decide(…, via: 'dashboard')`.
- [X] T039 [P] [US3] Add the Registrations tab to `bot/admin/app.html` (shown only to owners and admins) and create `bot/admin/js/registrations.js`: status filter, pending list with time to expiry, approve (role picker of enabled roles) and reject (optional reason); a 409 shows the stored outcome; the duplicate staff ID and "not notified" flags; all staff text through `textContent` (FR-048). Makes T037 pass.

**Checkpoint**: every registration can be decided without the admin group.

---

## Phase 6: User Story 4 - Admins manage users and roles (Priority: P2)

**Goal**: the Users and Roles tabs, user states, access expiry, idle flag, `LANG`.

**Independent Test**: suspend, reactivate, revoke and an expiry in the past each take effect on the next message; role rules hold; `LANG BM` switches replies (quickstart §1 "US4").

### Tests for User Story 4 ⚠️

- [X] T040 [US4] Write the functional test `bot/test/unit/us4-users-roles.test.js` through HTTP and the router with the fakes: suspend → the user's next message gets the stranger reply and `user_suspended`, and their `JOIN` also gets the stranger reply, never the template (FR-021); reactivate → the user reply; revoke → `JOIN` gives the template again; an expiry 1 minute in the past → no access on the next message, `expired: true` in the list (SC-010); a user not seen for 91 days → `idle: true`; create a role → `groupGrantable: false`; delete a role in use → 409 with the count; disable the default role → 409; change a user's role → one `role_changed` with `from`/`to`; `LANG BM` → the BM reply and `user_lang_changed`, `LANG BM` again → only counted (`lang_same`); an active user's other messages → one reply per 24 h (FR-031 to FR-037).
- [X] T041 [P] [US4] Write `bot/test/db/users.test.js`: re-approving a revoked user refreshes the same `users` row with the new role, name and language, clears `access_expires_at` and `revoked_at`, and keeps `lid` (data-model.md `users.access_expires_at`, `users.revoked_at`, `users.lid`; FR-028); the last-seen batch writes every pending user in one statement.

### Implementation for User Story 4

- [X] T042 [P] [US4] Create `bot/lib/roleService.js` per research W16: list, create (name per data-model.md `roles.name`, uppercase, `group_grantable` off), update fields, make default, delete; the FR-037 checks inside the transaction with `FOR UPDATE`; one `role_changed` per changed field.
- [X] T043 [US4] Create `bot/lib/userService.js`: search, suspend, reactivate, revoke (sets `users.revoked_at`), change role (enabled roles only), set or clear expiry (data-model.md `users.access_expires_at`), each with its audit record in one transaction; `hasAccess(user, now)` per data-model.md "Has access"; `setLang(user, lang, ref)` writing `user_lang_changed` only when it changes (data-model.md `users.lang`); a last-seen buffer (cap 10,000) flushed every 60 s and on `stop()` (research W18; data-model.md `users.last_seen_at`).
- [X] T044 [US4] Add the user path to `bot/lib/wa/router.js`: an active user with access → `LANG EN|BM` via `userService.setLang`, anything else → the user reply limited by `userNotice`; a suspended user → the stranger reply even for `JOIN` (FR-021, FR-033); record last seen; save a newly seen LID on the user (FR-009).
- [X] T045 [US4] Add `registerUserRoutes` and `registerRoleRoutes` to `bot/lib/http.js` per contracts/admin-api.md "Users" (`writerRead` list) and "Roles" (`session` list, `writer` changes).
- [X] T046 [P] [US4] Add the Users tab (owners and admins only) and the Roles tab to `bot/admin/app.html`, and create `bot/admin/js/users.js` (search, filters, state actions with confirmation, role picker, expiry date input, idle, expired and disabled-role flags) and `bot/admin/js/roles.js` (list with user counts, create, rename, enable/disable, "can be granted from the group" toggle, make default, delete). Makes T040 and T041 pass.

**Checkpoint**: admins control who keeps access after approval.

---

## Phase 7: User Story 5 - Strangers and mistakes are handled safely (Priority: P2)

**Goal**: the stranger and edge rules hold under spam, spoofing, redelivery and unresolvable senders.

**Independent Test**: the stranger limits, spoofing, redelivery and ignored chats behave as the spec says, through the router (quickstart §1 "US5").

### Tests for User Story 5 ⚠️

- [X] T047 [US5] Write the functional test `bot/test/unit/us5-strangers.test.js` through `router.handle` with the fakes and a fake clock: 20 messages from one stranger in 24 h → exactly 1 reply; 10 `JOIN`s → 3 replies (SC-004); a redelivered message id and a message 11 minutes old → no reply, no registration, no decision (SC-008); `APPROVE RG-0001` in a private chat from an approver's own number → no decision; text claiming another number → ignored (SC-006); an `@lid` sender with no `senderPn` and no stored LID → treated as unknown, one `auth_denied` (`why: unresolved`, actor `-`) and no second one within 24 h; a message in another group → no reply, nothing written; across the whole test every incoming message got at most one reply, and every number the fake socket sent to had written first, apart from the admin group and outcome recipients (FR-014); captured stdout has no full number and no message text; at midnight UTC one `msg_summary` per kind with the right counts (FR-009 to FR-017, FR-043).

### Implementation for User Story 5

- [X] T048 [US5] In `bot/lib/wa/router.js`, write `auth_denied` once per 24 h per unresolvable sender (`deniedOnce`, actor `-`), and call `msgCounter.count(kind)` on every path that writes no record of its own (research W7). Wire `msgCounter.start()` in `waService.start()` and a final flush in `waService.stop()` so SIGTERM writes the summary. Makes T047 pass.

**Checkpoint**: the stranger and spoofing invariants are proven.

---

## Phase 8: User Story 6 - Admins configure registration (Priority: P3)

**Goal**: choose the admin group, pick approvers from its members, set the default role and the expiry period.

**Independent Test**: pick a group and an approver; approving from that approver in that group works; changing the group clears approvers; auditors see approver numbers masked (quickstart §1 "US6").

### Tests for User Story 6 ⚠️

- [X] T049 [US6] Write the functional test `bot/test/unit/us6-settings.test.js` through HTTP and the router with the fakes: `GET /api/wa/groups` lists the fake groups; members merge `groupMetadata` with numbers learned from that group's recent messages, and a LID-only member with no number shows `hidden: true`; picking a member stores phone, LID and name, and an `APPROVE` from them then works; changing the group clears approvers in the same change and writes `setting_changed` with `approvers_cleared`; `expiryHours` 23 and 721 → 400, 48 → saved and applied only to new registrations (FR-023); an auditor reads the settings with every approver number masked and gets 403 on changes (FR-045a).

### Implementation for User Story 6

- [X] T050 [P] [US6] Create `bot/lib/wa/groupMembers.js` (research W14): `learn(incoming)` for admin-group messages (number, LID and push name, `BoundedMap` cap 500, TTL 24 h); `members(jid, metadata)` merges and returns opaque keys for picking.
- [X] T051 [US6] Create `bot/lib/settingsService.js`: get (approver numbers masked for auditors, FR-045a); set the group (data-model.md `settings.admin_group_jid`: must be a group the bot is in; clears approvers in the same transaction; then runs `registrationService.postUnposted()`, FR-022); set the default role (data-model.md `settings.default_role_id`: an enabled role); set the expiry hours (data-model.md `settings.registration_expiry_hours`); add an approver by member key (data-model.md `approvers.phone`, `approvers.lid`, `approvers.display_name`); remove an approver; one `setting_changed` per change.
- [X] T052 [US6] Add `registerSettingsRoutes` to `bot/lib/http.js` and the groups and members routes to `registerWaRoutes`, per contracts/admin-api.md "Registration settings" and "WhatsApp link".
- [X] T053 [P] [US6] Add the Settings tab to `bot/admin/app.html` and create `bot/admin/js/settings.js`: group picker, member list with "number hidden: ask them to send any message in the group, then refresh", approver list with remove, default role picker, expiry hours. Makes T049 pass.

**Checkpoint**: group approvals can be set up from the dashboard.

---

## Phase 9: Polish & Cross-Cutting Concerns

- [X] T054 Extend `bot/lib/purgeScheduler.js` with the two retention jobs in research W19 (rejected and expired registrations after 30 days per data-model.md `registrations.decided_at`; revoked users' details after 365 days per data-model.md `users.purged_at`), each writing `registrations_purged` / `users_purged` only when it removed rows. Test in `bot/test/db/retention.test.js` with back-dated rows (FR-039, FR-039a, SC-011).
- [X] T055 [P] Extend `bot/test/unit/leak-scan.test.js` with every new log line (connection status changes, reconnect, link, unlink, send failure, sweep counts, purge counts): plant a full number, a name, a staff ID and a QR string, and assert none appears (constitution VII).
- [X] T056 [P] Extend `bot/test/unit/audit-content.test.js`: run the US2, US4 and US5 flows with planted personal details and assert no audit row contains a name, staff ID, department, reason or full number (SC-007).
- [X] T057 [P] Extend `bot/test/unit/contrast.test.js` and `bot/test/unit/static.test.js` to cover the five new tabs: no inline script or style, every class name a literal, the auditor view hides Registrations and Users (FR-046, SC-009).
- [X] T058 [P] Check `bot/test/unit/no-raw-query.test.js` covers every new file under `bot/lib/` and `bot/lib/wa/`.
- [X] T059 Update `docs/PLAN.md` (§1 identity and approvers as built, §5 the final event list, §7 the tabs, §8 the 512 MB limit, migration 004 and `git` in the build) and `CLAUDE.md` (Commands; status line for feature 002).
- [X] T060 Re-check the Constitution Check in `plan.md` against the code and add an "As built" note, as feature 001's T083 did.

---

## Phase 10: Verification and operator rollout (Min)

Prepared by the agent and run by Min. The agent never runs these (constitution I, auto-memory).

- [X] T061 (Min runs) the unit tests (Path conventions) → all pass, including feature 001's suites. Min 2026-12-08: 276/276.
- [X] T062 (Min runs) `bot/test/db/run.sh` → all pass, and its trap reports the container and network removed. Min 2026-12-08: 44/44, container and network removed.
- [X] T063 [OPERATOR] `sudo docker compose build alphabot`, then `sudo docker compose run --rm alphabot-migrate` → `applied 004_registration`, `ok` (contracts/operator.md). Done by Min 2026-12-08 (the deployed bot registers and approves, so 004 is applied).
- [X] T064 [OPERATOR] `sudo docker compose up -d alphabot`, then quickstart §4 steps 1–11: healthz, link, restart, settings, register, approve in the group, strangers, keyboard and auditor view, `verify-audit`, memory under 512 MB, logs clean. **Closed 2026-12-10 (Min): steps 1 to 6 and 9 to 11 passed on 2026-12-08; steps 7 and 8 skipped at Min's request.**
  - Progress (Min, 2026-12-08): **passed** healthz, link (2), settings (4), register (5; the first group summary arrived late, posted by the next sweep), approve in the group (6), keyboard (8), `verify-audit` → `intact (29 records)` (9), memory 83.5 MiB / 512 MiB while connected (10), logs with no full numbers (11), restart: still connected, no QR (3). **Not yet reported:** strangers: 3 messages → 1 reply (7), auditor view without Registrations and Users (8).

---

## Change during rollout: decisions by reply (Min, 2026-12-08)

- [X] T065 Migration `bot/migrations/005_group_msg_id.sql` (`registrations.group_msg_id` + index); `registrationStore` `markPosted(…, msgId)` and `getRegistrationByGroupMsgId`, the same in `fakeRegistrationStore`; `registrationService.postUnposted` stores the summary's message id. Test in `bot/test/db/registration-schema.test.js`.
- [X] T066 `bot/lib/wa/adapter.js` reads the replied-to id (`quotedId`); `bot/lib/wa/approvals.js` takes the ref from a replied-to summary, refuses a differing typed ref and hints on a reply to anything else; new texts and the summary's last line in `messages.js`. Functional test `bot/test/unit/us2-reply-approve.test.js`; `fakeBaileys.textMessage({ quoted })`.
- [X] T067 (Min runs) unit and DB tests, then [OPERATOR] `sudo docker compose build alphabot`, `sudo docker compose run --rm alphabot-migrate` (→ `applied 005_group_msg_id`), `sudo docker compose up -d alphabot`; in the group, reply `APPROVE` to a new summary. **Done (Min, confirmed 2026-12-10).**

---

## Dependencies & Execution Order

### Phase dependencies

- Setup (T001–T005), then Foundational (T006–T022). Foundational blocks every story. T001's lock must exist before any test run.
- US1 (Phase 3) needs Foundational.
- US2 (Phase 4) needs US1's `waService` (T026): T036 starts the sweeps from it and T030 tests resending after a reconnect. It does not need US1's dashboard tab.
- US3 (Phase 5) needs US2's `registrationService` (T034).
- US4 (Phase 6) needs US2 (users exist only after approval).
- US5 (Phase 7) needs US2 (stranger path) and US4 (suspended path, T044).
- US6 (Phase 8) needs US1 (`waService` groups) and US2 (approvals use the approvers it sets).
- Polish needs every story. Phase 10 needs T061 and T062 to pass before T063.

### Within each story

- Tests are written and fail first, then services, then routes, then UI.
- `bot/lib/http.js` is edited by T021, T027, T038, T045 and T052, and `bot/lib/wa/router.js` by T022, T036, T044 and T048: these are sequential, never [P] with each other.

### Parallel opportunities

- Setup: T002, T003, T004 and T005.
- Foundational tests T006–T009 together; then T012–T015 and T018–T020 together.
- US1: T024 and T028 alongside T025–T027.
- US2: T031 and T032 with T030; T033 alongside T034.
- US4: T041 with T040; T042 and T046 alongside T043.
- US6: T050 and T053 alongside T051.
- Polish: T055–T058 together.

---

## Parallel example: User Story 2

```bash
# Tests first, together:
Task: "T030 us2-register.test.js (functional)"
Task: "T031 registrationForm.test.js"
Task: "T032 test/db/registration.test.js"

# Then, together:
Task: "T033 lib/wa/registrationForm.js"
Task: "T034 lib/registrationService.js"
```

---

## Implementation Strategy

### MVP first (P1 = US1 + US2 + US3)

1. Setup and Foundational.
2. US1: the bot can be linked. Stop and have Min run the tests.
3. US2 and US3: staff can register and be approved in the group or on the dashboard. Stop and have Min run the tests.
4. That is enough for a first live trial ([OPERATOR] with one test phone), even before US4 to US6.

### Incremental delivery

- US4 adds control after approval, US5 hardens the stranger path, US6 moves group setup onto the dashboard (until then, approvers and the group can be seeded only by a test; the live trial uses the dashboard path).
- Each story ends with Min running the unit tests and pasting the summary.

### Notes

- Copy from parking-permit, never `require` it (constitution IX); name the source file in each copied module's header.
- No PII in logs, audit text or error replies; every new log line goes into the leak scan in the same task that adds it (T055 catches any left).
- Commit only when Min asks.
