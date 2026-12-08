# Data Model: Teams and Team Messages (feature 003)

Same conventions as features 001 and 002: `DATETIME(3)` in UTC, InnoDB `utf8mb4` with `utf8mb4_0900_ai_ci` (case-insensitive), prepared statements only. One migration, `006_teams.sql`. Research refs: [research.md](research.md) T1 to T14.

## State classification (constitution IV)

| State | Where | Why |
|---|---|---|
| Teams (`teams`) | **durable** | Admins define them; losing them would lose every membership |
| Memberships and opt-outs (`user_teams`) | **durable** | Decides who receives team messages; a user's opt-out must survive restarts (FR-024) |
| Sends (`team_sends`, `team_send_teams`) | **durable** | History (FR-020), the daily limit (FR-021, T4), and resuming after a restart (FR-017) |
| Deliveries (`team_deliveries`) | **durable** | Per-recipient progress so a restart resumes without duplicates (FR-017, T2) |
| Guard row `settings.team_send_guard` | **durable** (one row, no data) | Serialises send confirmations for the daily limit (T4) |
| The team sender's current send and loop state | ephemeral (memory) | Rebuilt from `team_sends`/`team_deliveries` on start; one integer and a timer |
| Outbox low lane | ephemeral (memory) | At most one team message at a time (T3); counted in the existing cap of 500 |
| New `msg_summary` kinds (`team_cmd_same`, `team_cmd_help`, `team_cmd_unknown`) | ephemeral (memory) | One integer each, as feature 002's counter (W7) |
| `teamHelp` throttle (help and not-member replies, 3 per user per 24 h) | ephemeral (memory) | `BoundedMap`, cap 10,000, TTL 24 h; a restart resets it to zero, which can only allow up to 3 more replies (fails closed for access) |

Every durable addition is justified above.

## `alphabot.teams`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | Audit target `T-<id>` |
| `name` | `VARCHAR(40)` UNIQUE | 2 to 40 characters: letters, digits, spaces, hyphens; trimmed, inner spaces collapsed; unique ignoring case (FR-001) |
| `created_at` / `updated_at` | `DATETIME(3)` | |

## `alphabot.user_teams`

| Column | Type | Rules |
|---|---|---|
| `user_id` | `INT UNSIGNED` FK → `users.id` ON DELETE CASCADE | |
| `team_id` | `INT UNSIGNED` FK → `teams.id` ON DELETE CASCADE | Deleting a team removes its memberships (FR-002) |
| `opted_out_at` | `DATETIME(3)` NULL | Set by `STOP <team>`, cleared by `START <team>` (FR-024). Removing the row clears it |
| `created_at` | `DATETIME(3)` | |

Primary key `(user_id, team_id)`; index `(team_id)`. Membership doesn't depend on the user's state (FR-007). Feature 002's revoked-user purge deletes the user's rows (FR-009).

## `alphabot.team_sends`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | Shown and audited as `TS-<id>` |
| `sent_by` | `VARCHAR(32)` NOT NULL | Admin username |
| `text` | `VARCHAR(1000)` NOT NULL | As written, control characters other than newline and tab removed (T8). Never in audit or logs |
| `status` | `ENUM('waiting','running','finished','cancelled','incomplete')` | See states below |
| `recipients` | `INT UNSIGNED` NOT NULL | Deliveries created `waiting` at confirmation (≤ 300) |
| `skipped_at_start` | `INT UNSIGNED` NOT NULL | Members skipped at confirmation (no access, opted out) |
| `created_at` | `DATETIME(3)` | When confirmed; counts towards the daily limit (T4) |
| `started_at` / `ended_at` | `DATETIME(3)` NULL | |
| `expires_at` | `DATETIME(3)` NOT NULL | `created_at` + 24 h (FR-018) |

Indexes: `(status, created_at)` for the sender and the sweep, `(created_at)` for the daily count, `(ended_at)` for retention.

### Send states

```text
  confirm ──► WAITING ──(bot connected, sender picks it)──► RUNNING ──(no waiting deliveries)──► FINISHED
                 │                                             │
                 ├──────────── cancel (owner/admin) ───────────┼──► CANCELLED
                 └──────────── 24 h after confirm ─────────────┴──► INCOMPLETE
```

## `alphabot.team_send_teams`

| Column | Type | Rules |
|---|---|---|
| `send_id` | `INT UNSIGNED` FK → `team_sends.id` ON DELETE CASCADE | |
| `team_id` | `INT UNSIGNED` | No FK: the team may be deleted later |
| `team_name` | `VARCHAR(40)` | The name when the send was confirmed (history) |

Primary key `(send_id, team_id)`.

## `alphabot.team_deliveries`

| Column | Type | Rules |
|---|---|---|
| `send_id` | `INT UNSIGNED` FK → `team_sends.id` ON DELETE CASCADE | |
| `user_id` | `INT UNSIGNED` | No FK (the user row stays even when purged; deliveries are deleted after 90 days anyway) |
| `team_names` | `VARCHAR(255)` NOT NULL | The header's team names for this recipient (T5) |
| `status` | `ENUM('waiting','sending','sent','failed','skipped')` | |
| `reason` | `ENUM('no_access','opted_out','cancelled','send_failed','interrupted','expired')` NULL | Set for `failed` and `skipped` |
| `updated_at` | `DATETIME(3)` | |

Primary key `(send_id, user_id)`: one delivery per person per send (FR-012). Index `(send_id, status)`.

### Delivery states

```text
  WAITING ──claim──► SENDING ──WhatsApp accepted──► SENT
     │                  ├──── WhatsApp refused ────► FAILED (send_failed)
     │                  └──── process restarted ───► FAILED (interrupted)     never resent (T2)
     ├── access or opt-out re-check fails ─────────► SKIPPED (no_access | opted_out)
     ├── send cancelled ───────────────────────────► SKIPPED (cancelled)
     └── 24 h passed ──────────────────────────────► FAILED (expired)
```

Members skipped at confirmation are written directly as `SKIPPED` (`no_access` or `opted_out`) so owners and admins can see them (FR-020).

## `alphabot.settings` (new row)

| `name` | Value | Rules |
|---|---|---|
| `team_send_guard` | `''` | Locked with `SELECT … FOR UPDATE` while confirming a send (T4); never read for its value |

## Audit events added by this feature

As research T7. Targets `T-…`, `U-…`, `TS-…`; no names, numbers, staff IDs or message text in any detail.

| Event | Actor types | Results | Target | Detail keys |
|---|---|---|---|---|
| `team_changed` | admin | ok, denied | `T-…` or none | `change`, `members`; `why` on denied |
| `user_teams_changed` | admin | ok, denied | `U-…` | `added`, `removed`; `why` on denied |
| `team_message_sent` | admin | ok, denied | `TS-…` or none | `teams`, `recipients`, `skipped`; `why` on denied |
| `team_message_cancelled` | admin | ok, denied | `TS-…` | `sent`, `waiting`; `why` on denied |
| `team_message_ended` | system | ok | `TS-…` | `status`, `sent`, `failed`, `skipped` |
| `team_message_delivered` | system | ok, error, denied | `U-…` | `send`; `why` on error and denied |
| `team_opt_changed` | user | ok | `T-…` | `change` |
| `team_sends_purged` | system | ok | none | `count` |

`why` values: `team_changed`/`user_teams_changed` `not_allowed`; `team_message_sent` `not_allowed`, `too_long`, `too_many`, `daily_limit`, `no_recipients`; `team_message_cancelled` `not_allowed`, `not_running`; `team_message_delivered` error `send_failed`, `interrupted`, `expired`, denied `no_access`, `opted_out`.

## Retention

| What | When removed | Job |
|---|---|---|
| `team_deliveries` of a send | 90 days after the send's `ended_at` | daily purge (T10) |
| `team_sends` and `team_send_teams` | 365 days after `ended_at` | daily purge (T10) |
| `user_teams` of a purged revoked user | with feature 002's revoked-user purge | daily purge (FR-009) |
