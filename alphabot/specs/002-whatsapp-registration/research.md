# Research: WhatsApp Registration (feature 002)

Decisions behind [plan.md](plan.md). Feature 001's decisions (R1 to R17 in `specs/001-admin-foundation/research.md`) still hold; this file adds to them and numbers from W1 so the two sets don't collide.

## W1. WhatsApp library and version

- **Decision**: `@whiskeysockets/baileys` **6.7.24** and `pino` **8.21.0** (silent logger only), pinned exactly in `package-lock.json`.
- **Rationale**: it's the version parking-permit runs on this server today, so the copied `connection.js`, `sentCache.js` and adapter code are known to work with it, including the `senderPn`/`participantPn` fields used for `@lid` senders. `qrcode` is already a dependency.
- **Build impact**: Baileys pulls `libsignal` from GitHub (`git+ssh://…libsignal-node.git#bcea72d…`). `node:22-bookworm-slim` has no `git`, so the Dockerfile's `deps` stage installs `git` and `ca-certificates`, and rewrites GitHub SSH URLs to HTTPS (`git config --global url."https://github.com/".insteadOf ssh://git@github.com/`) for that stage only. The runtime stage stays slim. `--ignore-scripts` is kept: none of the needed packages require an install script.
- **Pinning `libsignal`** (found in implement, T001): Baileys 6.7.24 names `libsignal` by an unpinned GitHub URL, so a fresh lock takes the newest commit (`64345d0`, v6.0.1 on 2026-12-08). `bot/package.json` `overrides` pins it to `bcea72d` (v6.0.0), the commit parking-permit runs on this server.
- **Alternatives rejected**: Baileys 7.x (a different LID model, untested on this server); `whatsapp-web.js` (needs Chromium, about 300 MB more); borrowing whatsabot's `node_modules` like parking-permit's `deps.js` (constitution IX forbids `require` from other apps, and this server has internet).

## W2. Connection lifecycle

- **Decision**: copy `parking-permit/parkpermit/connection.js` and `sentCache.js` into `bot/lib/wa/`, then adapt:
  - statuses become `not_linked`, `waiting_for_scan`, `connected`, `reconnecting`, `logged_out`, `replaced` and `refused` (FR-002), plus `since` and the masked linked number. `refused` comes from a `forbidden` (403) close, which is what WhatsApp sends for a banned or restricted number: no automatic retry, a fixed explanation, never the raw error
  - `pair(admin)` writes `wa_link_started` before the first QR, so a link that is never scanned is still on record (FR-007)
  - logging goes through `log.js` (masked number, no `console`), and the QR text is never logged (FR-006)
  - the auth folder comes from config (`/data/auth`); `unlink()` and the `loggedOut` path delete only that folder, after checking it is an absolute path under `/data` (parking-permit lesson 5)
  - `onLinked` and `onUnlinked(reason)` hooks let the service write `wa_linked` and `wa_unlinked`; `onUnlinked` also fires, with actor `system`, when WhatsApp replaces (`replaced`) or refuses (`refused`) the login, so a stop the bot didn't choose is on record
- **Kept as is**: reconnect forever with back-off (5 s to 5 min) when linked; stop after 3 QR rounds when never scanned (FR-004); no reconnect on `connectionReplaced` (FR-005); the live WhatsApp Web version lookup with a built-in fallback; the resend cache for "waiting for this message".
- **Who linked**: `pair(adminUsername)` stores the requesting admin in memory until the link opens, so `wa_linked` names them. If the process restarts mid-pairing, the next link is attributed to `system`.

## W3. Incoming message shape and sender identity

- **Decision**: a trimmed copy of `baileysAdapter.js` turns each Baileys message into one plain object: message id, chat JID, `isGroup`, `fromMe`, sender JID, sender phone (from `remoteJid`, `senderPn` or `participantPn`), sender LID, text (unwrapped from ephemeral and view-once wrappers), server timestamp, and push name. Ack tracking, PDFs and delete-for-everyone are dropped (not needed).
- **Resolution order** (`identity.js`, FR-009):
  1. A direct chat with an `@s.whatsapp.net` JID gives the number.
  2. An `@lid` JID uses `senderPn`. If that is missing, look the LID up in `users.lid`.
  3. In a group, use the participant's phone JID or `participantPn`. If neither, match the LID against `approvers.lid`.
  4. Nothing found → unknown, with `auth_denied` once per sender per 24 h (FR-010).
- Numbers are stored as digits only (E.164 without `+`). A local `0…` number is never typed by anyone, because identity comes only from WhatsApp, so no local-format conversion is needed.
- When a known user's message carries both a number and a LID, the LID is saved on the user (FR-009).

## W4. Message pipeline: duplicates, stale messages, ignored chats

- **Decision**: only `messages.upsert` events of type `notify` are processed. In order:
  1. drop `fromMe`, status broadcasts (`status@broadcast`), broadcast lists, newsletters, and any group except the configured admin group (FR-011)
  2. drop a message whose server timestamp is more than 10 minutes old (FR-013)
  3. drop a message id seen in the last 24 h (`seenIds`, in memory, cap 20,000) (FR-012)
- **Restart**: `seenIds` is lost, but WhatsApp only redelivers offline messages on reconnect, and those older than 10 minutes are dropped by step 2. Durable rules back this up: one pending registration per number (unique key, W8) and first-decision-wins (W9) make a repeated `JOIN` or `APPROVE` harmless.

## W5. Outgoing messages and pacing

- **Decision**: one in-memory send queue (`outbox.js`): FIFO, at least 2 s between sends (FR-014), cap 500 entries, each dropped after 10 minutes unsent. Every send goes through the connection's wrapped `sendMessage`, so the resend cache sees it.
- **Durable exception**: registration outcome messages (FR-024). Each registration has a `notify_state` (`pending`, `sent`, `dropped`). A sweep (every minute, and when the connection opens) queues every `pending` outcome decided in the last 24 h and marks older ones `dropped`; a sweep that drops any writes one `system` `outcomes_dropped` record with the count, in the same transaction. The row is set to `sent` only after WhatsApp accepts the send, so a restart can't lose it or send it twice beyond one possible resend in the instant between send and update (accepted).
- **Alternatives rejected**: a durable outbox table for every reply (replies to strangers are disposable, and constitution IV keeps runtime state in memory).

## W6. Throttles and limits

All in memory (constitution IV), each a `BoundedMap` keyed by the sender key (number, or LID when there is no number):

| Store | Rule | Cap | TTL |
|---|---|---|---|
| `strangerReply` | one FR-016 reply per 24 h | 50,000 | 24 h |
| `joinAttempts` | 3 replies per day to `JOIN`/`DAFTAR` and template submissions (FR-017) | 50,000 | 24 h from the first attempt |
| `userNotice` | one fixed reply per 24 h to an active user (FR-034) | 10,000 | 24 h |
| `deniedOnce` | one `auth_denied` per unresolvable sender per 24 h (FR-010) | 50,000 | 24 h |

When a cap is hit the oldest entry is evicted. That can only give a sender one extra reply, never extra access (fails closed).

## W7. Message audit summary (constitution V, v1.1.0)

- **Decision**: `msgCounter.js` keeps counts by kind: `stranger`, `stranger_join`, `inactive_user`, `active_user_other`, `unresolved`, `group_ignored` (any admin-group message that isn't a command) and `lang_same` (a `LANG` that changes nothing). This list is the one `msgCounter.js` and T020 use. At 00:00 UTC each day, and on a graceful stop (SIGTERM), it writes one `msg_summary` record per kind with a non-zero count, with `detail = {kind, count, since}`, actor `system`, then resets. A crash loses the counts since the last write, as the amendment accepts.
- The counter holds at most one integer per kind, so it is bounded by construction.

## W8. Registration refs and one pending request per number

- **Decision**: `registrations.id` is `AUTO_INCREMENT`; the ref is `RG-` plus the id zero-padded to at least 4 digits, stored in a `ref` column with a unique key. MySQL 8 and later persist the auto-increment counter, so ids (and refs) are never reused after a purge or a restart (FR-019).
- **One pending per number** (FR-020) is enforced by the database: a stored generated column `pending_phone = IF(status = 'pending', phone, NULL)` with a unique key. Two `JOIN`s racing each other can't both create a row; the loser gets a duplicate-key error and is answered with the existing ref.
- **Alternatives rejected**: a counter row in `settings` (another lock and another write); a random ref (approvers type it, so short and sequential is better).

## W9. First decision wins, atomically

- **Decision**: every decision (group approve or reject, dashboard approve or reject, expiry sweep) runs one transaction:
  1. `UPDATE registrations SET status = ?, decided_* = ? WHERE id = ? AND status = 'pending'`
  2. if `affectedRows` is 0, roll back and report "already decided" with the stored outcome (FR-027)
  3. on approval, insert or refresh the user (W10)
  4. append the audit record (`user_approved`, `user_rejected`, `registration_expired`) in the same transaction (FR-044, as feature 001's R10)
- Expiry uses the same conditional update, so a decision and the sweep can't both win.
- **Refused attempts are audited too** (constitution V v1.1.0, FR-042a): after the rollback in step 2, and for a ref not found or a role refused before step 1, a second transaction writes `user_approved` or `user_rejected` with result `denied` and `detail.why` (`already_decided`, `not_found`, `role_refused`). The expiry sweep losing a race writes nothing, since it is not an attempt by a person. So a race between two people leaves one `ok` and one `denied` record.

## W10. Users: one per number, refreshed on re-registration

- **Decision**: `users.phone` is unique. Approval does `INSERT … ON DUPLICATE KEY UPDATE` guarded in code: it refreshes only a `revoked` user or one whose access has expired; an active or suspended user can't reach this path, because FR-021 stops them registering. On refresh: state `active`, the new role, name, staff ID, department and language from the registration, `access_expires_at` cleared, `revoked_at` cleared, LID kept (FR-028).
- A user's access is `state = 'active' AND (access_expires_at IS NULL OR access_expires_at > now)` (FR-031), computed at read time and never cached for longer than one message.

## W11. Audit identities and new events

- **Actor ids** (FR-042; `actor_id` is `NOT NULL` and the table is never altered):
  - user: `U-<users.id>`
  - registrant who is not yet a user: the registration ref, e.g. `RG-0042`
  - approver: `AP-<approvers.id>`
  - admin: the username (as feature 001)
  - system: `system`
  - no identity at all (an unresolvable sender, or a non-approver in the group with no ref): `-`, a fixed marker meaning "none". The spec's "left empty" means this marker, because the column can't be empty. The actor type is `user` for a direct message and `approver` for an admin-group message.
- **Role refusals by the dashboard**: the `writer` check writes the route's own event with result `denied` and `detail.why = 'not_allowed'` before answering 403 (FR-042a), as feature 001's owner checks do.
- **Targets**: `RG-<n>`, `U-<n>`, `R-<n>` (roles), `wa` (the link), or a settings key name. Never a number, name, staff ID or reason (FR-040).
- **New entries in `audit.js` `EVENTS`**: `join_requested`, `user_approved`, `user_rejected`, `registration_expired`, `user_suspended`, `user_reactivated`, `user_revoked`, `user_expiry_changed`, `role_changed`, `wa_link_started`, `wa_linked`, `wa_unlinked`, `setting_changed`, `auth_denied`, `msg_summary`, `user_lang_changed`, `registrations_purged`, `users_purged` and `outcomes_dropped`, each with allowed actors, results and detail keys (data-model.md). The audit-coverage test is extended so every spec FR-042 event has a test that writes it.

## W12. Request refs for WhatsApp work

- **Decision**: `W-` plus 6 Crockford characters (`requestRef.newRef('W')`) for every WhatsApp-triggered action and its log lines; dashboard actions keep `A-`. `log.js`'s ref pattern becomes `^[AQW]-…`. Replies to staff that report an error carry the `W-` ref (constitution II's "reply with a request ref").

## W13. Template parsing

- **Decision**: adapt parking-permit's `intake.js` label parser (`registrationForm.js`):
  - labels, case-insensitive, WhatsApp `*_~` markers ignored: `Name|Nama`, `Staff ID|Staff No|No. Staf|No Staf`, `Department|Dept|Jabatan`, `Reason|Sebab|Tujuan`
  - a message is a submission when it has at least one known label line (FR-016a); `JOIN`/`DAFTAR` on the first line followed by labels also counts
  - limits after trimming: name 2 to 80, staff ID 2 to 32 (`[A-Za-z0-9/-]`), department 2 to 80, reason 3 to 300; control and zero-width characters removed, runs of whitespace collapsed (FR-018)
  - the reply names the missing or invalid fields, in the keyword's language
- Lesson 3 applies: free text such as a reason that starts with "Name:" mid-line is not a label; labels count only at the start of a line.

## W14. Admin group and approvers

- **Group choice** (US6): `GET /api/wa/groups` calls Baileys `groupFetchAllParticipating()` and returns `{jid, subject, size}`; the admin picks one. The group JID is stored in `settings.admin_group_jid`.
- **Approver picking** (spec clarification 2026-12-08): `GET /api/wa/groups/:jid/members` merges two sources:
  - `groupMetadata(jid).participants`: phone JID and/or LID for each member
  - the numbers learned from that group's recent messages (`participantPn` and push name, kept in memory for 24 h, cap 500)
  
  Each member is shown by push name and masked number when known. A member WhatsApp shows only by LID, with no number seen yet, appears as "number hidden: ask them to send any message in the group, then refresh". Picking stores the number, the LID and the push name on an `approvers` row. Matching an `APPROVE` checks the sender's number first, then the LID (parking-permit lesson 6).
- **Changing the group** deletes all approvers in the same transaction as the setting change (`setting_changed` with `detail.approvers_cleared`).
- **Alternatives rejected**: typed numbers (fail for LID-only groups, as the spec review found); "every group member" or "group admins" (the spec says picked members).

## W15. Group command grammar

- **Decision**: copy the `COMMAND` pattern from `approvalListener.js`: `APPROVE <ref> [ROLE]` and `REJECT <ref> [reason]`, case-insensitive, WhatsApp bold allowed, the ref also accepted as just the number (`APPROVE 42`). Quote-reply approvals are **not** supported in this feature: the summary tells approvers to type the ref, which keeps one path and one set of tests.
- A message in the admin group that isn't a command is ignored silently (counted only). A command from a non-approver gets no reply and one `auth_denied` (FR-029).
- Replies to approvers are limited to: confirmation, ref not found, role not accepted (with "give it on the dashboard"), already decided (FR-030).
- **Amended 2026-12-08 (Min, during rollout): decisions by reply.** An approver may also reply to the bot's summary with `APPROVE [ROLE]` or `REJECT [reason]`. The ref comes from the summary's WhatsApp message id, stored when it was posted (`registrations.group_msg_id`, migration 005), never from the quoted text, so a look-alike summary posted by someone else can't redirect a decision. A typed ref that differs from the replied-to summary is refused ("You replied to … but typed …"); a reply to any other message without a typed ref gets "Reply to a request summary, or type the ref". Both refusals write a `denied` record. Typing the ref still works.

## W16. Role rules

- `roles.name` uses the case-insensitive collation and a unique key; names match `^[A-Za-z0-9-]{2,20}$` and are stored uppercase (FR-036).
- Migration 004 seeds `STAFF` (enabled, group-grantable) and sets `settings.default_role_id` to it.
- Delete: refused while any user holds the role (counted in the same transaction, `FOR UPDATE`). Disable and delete: refused for the default role and for the last enabled role (FR-037).

## W17. Dashboard additions

- New tabs on `app.html`: **WhatsApp**, **Registrations**, **Users**, **Roles**, **Settings**. They are added only for roles allowed to open them: auditors don't get Registrations or Users (FR-045a), and the server refuses those routes for auditors anyway.
- **QR**: `GET /api/wa/qr.svg` returns the current QR as an SVG (`qrcode.toString(…, {type: 'svg'})`) with `Cache-Control: no-store`, only for owners and admins, the same way feature 001 serves the enrolment QR (its R6). The status panel polls `GET /api/wa/status` every 3 s while the tab is open.
- **Plain text only**: every staff-supplied field is set with `textContent` (FR-048, constitution VI).
- Keyboard and contrast follow feature 001's R17; the new pages join the contrast test.

## W18. Last seen

- **Decision**: an in-memory map of `userId → last message time` (cap 10,000), written to `users.last_seen_at` in one batched statement every 60 s and at a graceful stop, so last seen is accurate to within about a minute (FR-035 allows 5). Losing up to a minute on a crash is harmless.

## W19. Retention jobs

- **Decision**: extend `purgeScheduler.js` (already daily) with two deletes in `registrationStore`:
  - registrations with status `rejected` or `expired` and `decided_at` more than 30 days ago (FR-039)
  - revoked users with `revoked_at` more than 365 days ago: name, staff ID, department, number and LID set to `NULL` and `purged_at` set; the row and its id stay so audit records still point somewhere (FR-039a)
- Constitution V audits every system action, so each job writes one `system` record (`registrations_purged`, `users_purged`, with `detail.count`) when it removed at least one row. Both events are in W11's list.

## W20. Container memory

- **Decision**: raise `mem_limit` for `alphabot` from 256 MB to 512 MB in `docker-compose.yml`. A Baileys socket with its signal store typically uses 100 to 200 MB on top of the feature 001 app. Applying it is part of the [OPERATOR] deploy.
- **Measured (Min, 2026-12-08)**: 83.5 MiB in total while connected, shortly after linking with a handful of registrations (`docker stats`). The 512 MB limit stays for headroom (group metadata, signal sessions growing with contacts, feature 003); revisit after a few weeks of real use.

## W21. Testing approach

- Unit tests use a fake Baileys module (an event emitter with `sendMessage`, `logout`, `groupFetchAllParticipating`, `groupMetadata`), as parking-permit's `connection.test.js` and `baileysAdapter.test.js` do, plus fake stores and an injectable clock. No test talks to WhatsApp.
- DB tests (throwaway `mysql:9.3`) cover migration 004, the `pending_phone` unique key under a race, first-decision-wins under a race, the user refresh on re-registration, and both retention jobs.
- Linking a real phone, group approval on real WhatsApp and the memory figure are [OPERATOR] checks in quickstart §4.
- Min prefers the task's functional tests over many small unit tests (auto-memory): each user story gets one end-to-end-style unit test through the router with fakes, and small unit tests are kept to the security invariants (constitution VIII).
