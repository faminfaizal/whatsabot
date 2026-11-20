# Data Model: Admin Foundation

Every timestamp is `DATETIME(3)` in UTC. Every table is InnoDB, `utf8mb4`, `utf8mb4_0900_ai_ci` (the `utf8mb4_bin` exceptions are noted). Statements are prepared (`execute`) except in `migrate.js` (research R14).

## State classification (constitution IV)

| State | Where | Why |
|---|---|---|
| Admin accounts (`alphabot.admins`) | **durable** | Losing them breaks access control. Already listed as durable in the constitution |
| TOTP last accepted step (`admins.totp_last_step`) | **durable** | Spec FR-006: a used code must stay rejected after a restart. Losing it would let a captured code be replayed |
| `admins.session_version` | **durable** | Lets the operator CLI (another process) end sessions (R7). Losing it would fail open for the CLI path |
| One-time password expiry (`admins.otp_expires_at`) | **durable** | Must survive a restart, or an expired password would come back to life |
| Settings (`alphabot.settings`, `audit_retention_days`) | **durable** | Already durable in the constitution |
| Audit log (`alphabot_audit.audit_log`) | **durable**, append-only | Constitution V |
| Migration bookkeeping (`alphabot.schema_migrations`) | **durable** | Already durable in the constitution |
| Admin sessions | ephemeral (memory) | Constitution IV; a restart signs everyone out |
| Pending sign-in flows (change password, enrol, including the unconfirmed TOTP secret) | ephemeral (memory) | Short-lived (10 min); losing one means signing in again |
| Lockout counters by IP and by username, with refused counts | ephemeral (memory) | Constitution IV; a restart resets them to zero, as the spec accepts |
| Audit append mutex | ephemeral (memory) | Paired with MySQL `GET_LOCK` for cross-process ordering |

Every durable addition beyond what the constitution already lists (`totp_last_step`, `session_version`, `otp_expires_at`) is justified above.

## `alphabot.admins`

| Column | Type | Rules |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` PK | |
| `username` | `VARCHAR(32)` UNIQUE, collation `utf8mb4_bin` | Stored lowercased; `^[a-z0-9][a-z0-9._-]{2,31}$`. Never reused (accounts are disabled, not deleted) |
| `role` | `ENUM('owner','admin','auditor')` | |
| `status` | `ENUM('active','disabled')` | |
| `password_hash` | `VARCHAR(160)` | `scrypt$15$8$1$<salt>$<key>` (R3) |
| `must_change_password` | `TINYINT(1)` | 1 after bootstrap, add, enable, password reset or CLI password recovery |
| `otp_expires_at` | `DATETIME(3)` NULL | Set to now + 72 h with each one-time password; NULL for the bootstrap password and once the admin chooses their own |
| `totp_secret_enc` | `VARCHAR(160)` NULL | `v1.<iv>.<tag>.<ct>`, AES-256-GCM with AAD = `id` (R5); NULL means not enrolled |
| `totp_last_step` | `BIGINT` NULL | Last accepted 30 s step (R4) |
| `session_version` | `INT UNSIGNED` default 0 | Bumped by disable, enable, 2FA reset, password reset, session revoke and CLI recovery |
| `last_login_at` | `DATETIME(3)` NULL | |
| `created_at` / `updated_at` | `DATETIME(3)` | |
| `created_by` | `VARCHAR(32)` NULL | The owner's username; NULL for the bootstrapped owner |

**Last-active-owner rule** (FR-019): disable and demote run in a transaction that first does `SELECT id FROM admins WHERE role='owner' AND status='active' FOR UPDATE` and refuses if the target is the only row.

### Account states

```text
            add / bootstrap
                  │
                  ▼
     ┌── PENDING_PASSWORD (must_change_password=1, otp_expires_at set; bootstrap: no expiry)
     │            │ chooses own password (password_changed)
     │            ▼
     │   ┌── NEEDS_ENROLMENT (totp_secret_enc NULL) ◄──────── 2fa_reset
     │   │        │ confirms code (2fa_enrolled)
     │   │        ▼
     │   │     ACTIVE (enrolled) ── password_reset ──► PENDING_PASSWORD (TOTP kept)
     │   │        │
     │   │        │ admin_disabled (any state)
     ▼   ▼        ▼
          DISABLED ── admin_enabled ──► PENDING_PASSWORD (TOTP cleared, new one-time password)
```

- These are derived states. Only `status`, `must_change_password`, `otp_expires_at` and `totp_secret_enc` are stored.
- An expired one-time password (`otp_expires_at < now`) refuses sign-in with the generic failure. The Admins list shows it as `one-time password expired`.

## `alphabot.settings`

| Column | Type | Rules |
|---|---|---|
| `name` | `VARCHAR(64)` PK | |
| `value` | `VARCHAR(1024)` | |
| `updated_at` | `DATETIME(3)` | |

Seed: `audit_retention_days = '365'`. Validated in code: an integer from 90 to 3650. The purge procedure also refuses values under 90.

## `alphabot.schema_migrations`

`version VARCHAR(64) PK`, `checksum CHAR(64)`, `applied_at DATETIME(3)`.

## `alphabot_audit.audit_log`

| Column | Type | This feature uses |
|---|---|---|
| `id` | `BIGINT UNSIGNED AUTO_INCREMENT` PK | order of the chain |
| `ts` | `DATETIME(3)` | set by the app, or by the procedure for anchors |
| `request_id` | `VARCHAR(16)` | `A-XXXXXX` (R12); indexed |
| `actor_type` | `ENUM('user','approver','admin','system')` | `admin`, `system` |
| `actor_id` | `VARCHAR(64)` | username, `unknown`, or `system` |
| `event` | `VARCHAR(48)` | FR-022 list |
| `target` | `VARCHAR(64)` NULL | affected admin's username |
| `client_ip` | `VARCHAR(45)` NULL | sign-in events only |
| `command` | `VARCHAR(64)` NULL | later features (staff command keyword) |
| `params` | `TEXT` NULL | later features; the exact JSON string written, never the `JSON` type (R10) |
| `upstream` | `VARCHAR(32)` NULL | later features (upstream id) |
| `http_status` | `SMALLINT UNSIGNED` NULL | later features |
| `latency_ms` | `INT UNSIGNED` NULL | later features |
| `bytes` | `INT UNSIGNED` NULL | later features (response size; the body is never stored) |
| `result` | `ENUM('ok','denied','error','rate_limited')` | |
| `detail` | `VARCHAR(1024)` NULL | small JSON: e.g. `{"replaced_session":true}`, `{"from":"admin","to":"owner"}`, `{"scope":"ip","refused":1000}` |
| `prev_hash` | `CHAR(64)` | |
| `hash` | `CHAR(64)` | R10 canonical v1 |

- Indexes: `(ts)`, `(request_id)`, `(event, ts)`.
- **Never stored**: passwords, codes, secrets, tokens, response bodies (FR-024). `detail` is built from an allow-list of keys per event, never from request bodies.
- **Grants**: `alphabot_app` has `SELECT, INSERT` on this database, plus `EXECUTE` on `purge_older_than`, and nothing else.

### Events written by this feature

| Event | actor_type / actor_id | target | result | detail keys |
|---|---|---|---|---|
| `owner_bootstrapped` | system / `system` | new owner | ok | — |
| `admin_login` | admin / username | — | ok | `replaced_session` |
| `admin_login_failed` | admin / username or `unknown` | — | denied, or error if the DB failed mid-way | `reason` (one of `credentials`, `code_reused`, `otp_expired`, `disabled`; never shown to the client) |
| `admin_lockout` | admin / username or `unknown` | — | rate_limited | `scope` |
| `admin_lockout_ended` | system / `system` | — | rate_limited | `scope`, `refused` |
| `password_changed` | admin / username | self | ok | `first_sign_in` |
| `password_reset` | admin / owner, or system | admin | ok, or denied | `via` (`dashboard` or `cli`) |
| `2fa_enrolled` | admin / username | self | ok | — |
| `2fa_reset` | admin / owner, or system | admin | ok, or denied | `via` |
| `admin_added` | admin / owner | new admin | ok, or denied | `role` |
| `admin_role_changed` | admin / owner | admin | ok, or denied | `from`, `to` |
| `admin_disabled` | admin / owner | admin | ok, or denied | — |
| `admin_enabled` | admin / owner | admin | ok, or denied | — |
| `admin_logout` | admin / username | — | ok | — |
| `admin_session_revoked` | admin / owner | admin | ok, or denied | — |
| `audit_purged` | system / `system` | — | ok | `deleted`, `cutoff`, `boundary_prev_hash` |

- `admin_login_failed.detail.reason` stays inside the audit. The client always gets the generic message. For lockout rows, `actor_id` is the submitted username only if it exists; otherwise `unknown`.

## In-memory stores (research R11)

### Session (`sessions`: key = SHA-256 of the token)

`{ adminId, username, sessionVersion, createdAt, lastSeenAt }`, plus a secondary index `adminId → tokenHash` that enforces one session per admin. The index is bounded by the session map: every removal from the map (expiry, cap eviction, sign-out, revoke) also removes the index entry, so it never holds more than the map's 1,000.

- Valid while `now - lastSeenAt ≤ 30 min`, `now - createdAt ≤ 8 h`, and the DB row has `status = 'active'` with the same `session_version`.
- Cap 1,000.

### Pending flow (`pending`: key = SHA-256 of the token)

`{ adminId, step: 'change_password' | 'enrol', totpSecret?: Buffer, codeVerified: boolean, createdAt }`

- TTL 10 min, cap 200.
- `totpSecret` lives only here until it is confirmed, then it is encrypted to the DB and the flow is deleted.

### Lockout (`lockByIp`, `lockByUser`)

`{ failures: number[] (≤5 timestamps), lockedUntil: number, refused: number, auditedActor: string }`

- Cap 10,000 each.
- On eviction or expiry of a locked entry, `onEvict` writes `admin_lockout_ended` (R9).

## Env (bootstrap and runtime)

`.env.alphabot` (names only):
- `BOT_ADMIN_USER`, `BOT_ADMIN_PASSWORD`: read only while `admins` is empty
- `BOT_SECRET`: at least 32 bytes, always required
- `ADMIN_ORIGIN`
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_CA_FILE`

`.env.alphabot-migrate`: `DB_HOST`, `DB_PORT`, `MIGRATE_USER`, `MIGRATE_PASSWORD`, `DB_CA_FILE`.
