# Data Model: WhatsApp Registration (feature 002)

Same conventions as feature 001: every timestamp is `DATETIME(3)` in UTC, every table is InnoDB `utf8mb4` with `utf8mb4_0900_ai_ci` (case-insensitive), statements are prepared (`execute`) everywhere except `migrate.js`. One new migration, `004_registration.sql`; applied migrations are never edited. Research refs (W1 to W21) are in [research.md](research.md).

## State classification (constitution IV)

| State | Where | Why |
|---|---|---|
| Roles (`alphabot.roles`) | **durable** | Already durable in the constitution ("users, roles and role_commands") |
| Users (`alphabot.users`) | **durable** | Already durable; losing them breaks access control |
| Registrations (`alphabot.registrations`) | **durable** | Already durable; a pending request must survive a restart |
| `registrations.notify_state` | **durable** (new) | FR-024: the outcome message must reach the registrant after a restart or an unlink; in memory it would be lost or sent twice |
| Approvers (`alphabot.approvers`) | **durable** (new table, part of "settings") | Losing them silently disables group approvals; they are settings in all but shape (a list) |
| Settings rows `admin_group_jid`, `registration_expiry_hours`, `default_role_id` | **durable** | Settings are already durable |
| `registrations.group_msg_id` | **durable** (new, migration 005) | Decisions by reply must work for the whole life of a request (up to 30 days) across restarts; in memory it would be lost on the first restart |
| `users.last_seen_at` | **durable** (new) | FR-035 needs it across restarts for the 90-day idle flag; written in batches (W18) |
| WhatsApp login (`/data/auth`) | files in the `alphabot_data` volume | Constitution IV: the login stays as files, not in MySQL |
| Connection status, current QR, pairing admin | ephemeral (memory) | Rebuilt on connect; a QR lives about a minute |
| `seenIds` (message de-duplication) | ephemeral (memory) | Cap 20,000, TTL 24 h; restart covered by the 10-minute stale rule and durable uniqueness (W4) |
| `strangerReply`, `joinAttempts`, `userNotice`, `deniedOnce` throttles | ephemeral (memory) | Constitution IV names these; a restart resets them to zero, as the spec accepts (W6) |
| Outbox (pending sends) | ephemeral (memory) | Cap 500, 10 min per entry; outcomes are re-queued from `notify_state` (W5) |
| Resend cache (`sentCache`) | ephemeral (memory) | Cap 500, TTL 1 h (message text holds PII) |
| Recent group members (number and push name learned from group messages) | ephemeral (memory) | Cap 500, TTL 24 h; only helps the approver picker (W14) |
| Pending last-seen updates | ephemeral (memory) | Cap 10,000; flushed every 60 s (W18) |
| Daily message counts | ephemeral (memory) | One integer per kind; lost on a crash, as constitution V v1.1.0 accepts (W7) |
| Summary-posting in-flight guard (refs being posted to the admin group) | ephemeral (memory) | A `Set` bounded by the number of pending registrations, each entry removed when its post ends; stops the create hook and the sweep posting twice (parking-permit lesson 4) |

Every durable addition not already named in the constitution (`notify_state`, `approvers`, `last_seen_at`) is justified above.

## `alphabot.roles`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | |
| `name` | `VARCHAR(20)` UNIQUE | `^[A-Za-z0-9-]{2,20}$`, stored uppercase; unique ignoring case (FR-036) |
| `description` | `VARCHAR(200)` NOT NULL DEFAULT `''` | Plain text |
| `enabled` | `TINYINT(1)` NOT NULL DEFAULT 1 | |
| `group_grantable` | `TINYINT(1)` NOT NULL DEFAULT 0 | New roles start unmarked (FR-036) |
| `created_at` / `updated_at` | `DATETIME(3)` | |

Rules (FR-037, W16): the default role (`settings.default_role_id`) can't be disabled or deleted; the last enabled role can't be disabled; a role held by any user can't be deleted. Seed: `STAFF`, enabled, group-grantable, and the default.

## `alphabot.users`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | Audit actor and target `U-<id>` |
| `phone` | `VARCHAR(20)` NULL UNIQUE | Digits only, E.164 without `+`; NULL only after the revoked-user purge |
| `lid` | `VARCHAR(40)` NULL UNIQUE | WhatsApp private identifier (digits of `…@lid`), saved when first seen (FR-009) |
| `name` | `VARCHAR(80)` NULL | NULL only after purge |
| `staff_id` | `VARCHAR(32)` NULL | Indexed, not unique (duplicates are flagged, FR-050) |
| `department` | `VARCHAR(80)` NULL | |
| `lang` | `ENUM('en','ms')` NOT NULL | From the registration keyword; `LANG EN/BM` changes it. Staff-facing text says `BM`; the stored value is the ISO code `ms` |
| `role_id` | `INT UNSIGNED` NOT NULL, FK → `roles.id` | |
| `state` | `ENUM('active','suspended','revoked')` NOT NULL | |
| `access_expires_at` | `DATETIME(3)` NULL | Access ends at this moment (FR-031) |
| `last_seen_at` | `DATETIME(3)` NULL | Batched (W18) |
| `registration_id` | `INT UNSIGNED` NULL | The registration that last approved this user |
| `revoked_at` | `DATETIME(3)` NULL | Set on revoke, cleared on re-approval |
| `purged_at` | `DATETIME(3)` NULL | Set when personal details are removed (FR-039a) |
| `created_at` / `updated_at` | `DATETIME(3)` | |

**Has access** = `state = 'active' AND (access_expires_at IS NULL OR access_expires_at > now)`.

### User states

```text
  approve (new number) ─────────────► ACTIVE ◄──── reactivate ──── SUSPENDED
                                       │  ▲                            ▲
                                       │  └──────── suspend ───────────┘
                     revoke (from ACTIVE or SUSPENDED)
                                       ▼
  approve again (new registration) ◄── REVOKED ── 365 days ──► personal details purged
```

Expiry is not a state: an `ACTIVE` user whose `access_expires_at` has passed has no access and may register again (FR-021), and the dashboard shows them as expired.

## `alphabot.registrations`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | Never reused (W8) |
| `ref` | `VARCHAR(16)` UNIQUE | `RG-` + id padded to at least 4 digits |
| `phone` | `VARCHAR(20)` NOT NULL | Digits only |
| `lid` | `VARCHAR(40)` NULL | |
| `name`, `staff_id`, `department` | `VARCHAR(80)`, `VARCHAR(32)`, `VARCHAR(80)` NOT NULL | Validated (W13) |
| `reason` | `VARCHAR(300)` NOT NULL | |
| `lang` | `ENUM('en','ms')` NOT NULL | |
| `status` | `ENUM('pending','approved','rejected','expired')` NOT NULL | |
| `pending_phone` | `VARCHAR(20)` generated `IF(status='pending', phone, NULL)` STORED, UNIQUE | One pending request per number (FR-020, W8) |
| `created_at` | `DATETIME(3)` | |
| `expires_at` | `DATETIME(3)` NOT NULL | Fixed at creation (FR-023); indexed with `status` |
| `decided_at` | `DATETIME(3)` NULL | Also set on expiry |
| `decided_via` | `ENUM('group','dashboard','system')` NULL | |
| `decided_by` | `VARCHAR(64)` NULL | `AP-<id>`, the admin username, or `system`; never a number |
| `role_id` | `INT UNSIGNED` NULL | Set on approval |
| `reject_reason` | `VARCHAR(300)` NULL | Internal only (FR-024) |
| `user_id` | `INT UNSIGNED` NULL | Set on approval |
| `notify_state` | `ENUM('pending','sent','dropped')` NULL | NULL while pending; `pending` once decided or expired (W5) |
| `group_posted_at` | `DATETIME(3)` NULL | When the summary reached the admin group; NULL means not yet posted |
| `group_msg_id` | `VARCHAR(64)` NULL, indexed | The summary's WhatsApp message id (migration 005, Min 2026-12-08), so an approver can decide by replying to it |

Indexes: `(status, expires_at)` for the sweep, `(notify_state, decided_at)`, `(status, decided_at)` for the purge, `staff_id`.

### Registration states

```text
  valid template ──► PENDING ──┬── APPROVE (group or dashboard) ──► APPROVED  (user created or refreshed)
                               ├── REJECT  (group or dashboard) ──► REJECTED ── 30 days ──► deleted
                               └── expires_at passed (sweep)    ──► EXPIRED  ── 30 days ──► deleted
```

Each arrow is one conditional update `WHERE status = 'pending'` plus its audit record in one transaction; only the first one succeeds (W9).

## `alphabot.approvers`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | Audit actor `AP-<id>` |
| `group_jid` | `VARCHAR(64)` NOT NULL | Must equal `settings.admin_group_jid` |
| `phone` | `VARCHAR(20)` NULL | At least one of `phone` and `lid` is set |
| `lid` | `VARCHAR(40)` NULL | |
| `display_name` | `VARCHAR(80)` NOT NULL | Push name when picked, shown on the dashboard only |
| `added_by` | `VARCHAR(32)` NOT NULL | Admin username |
| `created_at` | `DATETIME(3)` | |

Unique keys: `(group_jid, phone)`, `(group_jid, lid)`. Changing the admin group deletes every row in the same transaction (W14). Auditors see `phone` masked (FR-045a).

## `alphabot.settings` (new rows)

| `name` | Default | Rules |
|---|---|---|
| `admin_group_jid` | `''` | Empty = no group; else ends in `@g.us` and is a group the bot is in when saved |
| `registration_expiry_hours` | `72` | Integer 24 to 720 (1 to 30 days, FR-023) |
| `default_role_id` | id of `STAFF` | An enabled role |

## Audit events added by this feature

Rules added to `audit.js` `EVENTS` (W11). Actor and target formats: `U-<id>`, `AP-<id>`, `RG-<n>`, `R-<id>`, admin username, `system`, `-`. No detail value is ever a number, name, staff ID, department or reason.

| Event | Actor types | Results | Target | Detail keys |
|---|---|---|---|---|
| `join_requested` | user (`RG-…`) | ok | `RG-…` | `lang` |
| `user_approved` | approver, admin | ok, denied, error | `RG-…` | `via`, `role`, `user`, `why` (on `denied`: `not_found`, `role_refused`, `already_decided`, `not_allowed`) |
| `user_rejected` | approver, admin | ok, denied, error | `RG-…` | `via`, `why` (as above, without `role_refused`) |
| `registration_expired` | system | ok | `RG-…` | |
| `user_suspended` / `user_reactivated` / `user_revoked` | admin | ok, denied | `U-…` | |
| `user_expiry_changed` | admin | ok, denied | `U-…` | `from`, `to` (ISO dates) |
| `role_changed` | admin | ok, denied | `U-…` or `R-…` | `change` (`created`, `renamed`, `enabled`, `disabled`, `deleted`, `grantable`, `default`, `user_role`), `from`, `to` (role names) |
| `user_lang_changed` | user | ok | `U-…` | `from`, `to` (`en`, `ms`) |
| `wa_link_started` | admin | ok, denied | `wa` | |
| `wa_linked` | admin, system | ok | `wa` | |
| `wa_unlinked` | admin, system | ok, denied | `wa` | `reason` (`admin`, `logged_out`, `replaced`, `refused`) |
| `setting_changed` | admin | ok, denied | setting name, or `approvers` | `from`, `to` (non-PII values only), `approvers_cleared` |
| `auth_denied` | user (direct messages), approver (admin-group messages) | denied | `RG-…` or none | `why` (`unresolved`, `not_approver`); actor id is `-` when the sender has no user, approver or registration ref |
| `msg_summary` | system | ok | none | `kind`, `count`, `since` |
| `registrations_purged` / `users_purged` | system | ok | none | `count` |
| `outcomes_dropped` | system | ok | none | `count` (one record per notify sweep that marked at least one registration `dropped`) |

`why` on `denied` records (decided in implement, T012): `detail.why` is kept only when the result is `denied` and only with the values the event allows. `user_approved`, `user_rejected` and `auth_denied` use the values above; every other event with a `denied` result accepts `why: not_allowed`, which the dashboard's `writer` check writes when it refuses an auditor (FR-042a, T021).

Role and user refusals (decided in implement, T042/T043): a role change refused by the FR-037 rules writes `role_changed` `denied` with the `change` it tried (`disabled`, `deleted`, `default`); a user state change the current state doesn't allow (e.g. suspending a suspended user) writes that event `denied` with no detail. A description edit writes `role_changed` with `change: described`; `grantable` carries `to: on|off`.

`LANG EN/BM` changes the user's record, so constitution V v1.1.0's message exception does not cover it: it writes `user_lang_changed`. A `LANG` that names the language already set changes nothing and is only counted.
