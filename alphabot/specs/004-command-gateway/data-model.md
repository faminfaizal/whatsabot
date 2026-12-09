# Data Model: Command Gateway

Migration `007_commands.sql` (the next number after `006_teams`). Same conventions as 004 to 006: `utf8mb4_0900_ai_ci`, `DATETIME(3)` in UTC, every table qualified `alphabot.`, `--;;` between statements, `IF NOT EXISTS`. The audit table is not changed.

## Tables

### `alphabot.upstreams`

| Column | Type | Notes |
|---|---|---|
| `id` | INT UNSIGNED PK AUTO_INCREMENT | audit target `UP-<id>` |
| `name` | VARCHAR(30) NOT NULL | unique regardless of case (`uq_upstreams_name`); shown in `MENU` groups |
| `base_url` | VARCHAR(100) NOT NULL | `http(s)://<private IPv4>:<port>`, no path (research G3) |
| `enabled` | TINYINT(1) NOT NULL DEFAULT 1 | |
| `created_at`, `updated_at` | DATETIME(3) NOT NULL | |

The description file is always `<base_url>/openapi.json` (not stored).

### `alphabot.commands`

| Column | Type | Notes |
|---|---|---|
| `id` | INT UNSIGNED PK AUTO_INCREMENT | audit target `C-<id>` |
| `upstream_id` | INT UNSIGNED NOT NULL | FK `upstreams(id)`, `ON DELETE RESTRICT` (delete a command first) |
| `path_template` | VARCHAR(300) NOT NULL | starts with `/`, placeholders are whole segments |
| `description_en`, `description_ms` | VARCHAR(200) NOT NULL | shown in `MENU` |
| `example` | VARCHAR(120) NOT NULL DEFAULT '' | shown in `MENU` and in the usage reply |
| `params` | JSON NOT NULL | ordered list, see below |
| `output` | JSON NOT NULL | `{ format: kv|table|raw, columns?, listField?, title? }` |
| `timeout_s` | TINYINT UNSIGNED NOT NULL DEFAULT 15 | 15, or 60 when `live_device` (code forces it) |
| `live_device` | TINYINT(1) NOT NULL DEFAULT 0 | 60 s timeout and a 10 s cooldown after a call |
| `cache_ttl_s` | INT UNSIGNED NOT NULL DEFAULT 0 | 0 = no answer cache; at most 3,600 |
| `rate_per_min`, `rate_per_day` | INT UNSIGNED NULL | per-command overrides (FR-021) |
| `allow_sensitive_path` | TINYINT(1) NOT NULL DEFAULT 0 | permits the *soft* denylist class only (research G2); never the hard class |
| `enabled` | TINYINT(1) NOT NULL DEFAULT 1 | |
| `version` | INT UNSIGNED NOT NULL DEFAULT 1 | bumped on every edit; part of the answer-cache key |
| `created_at`, `updated_at` | DATETIME(3) NOT NULL | |

**`params` entries** (validated in `catalogService` on save): `{ name, in: 'path'|'query', type: 'list'|'int'|'name'|'iface', maxLength?, min?, max?, preset?, source?: { kind: 'fixed', values }|{ kind: 'list', listId }|{ kind: 'endpoint', commandId?, path, field? }, device?: true, label_en, label_ms }`. At most 6 parameters, at most one with `device: true`, every path placeholder has exactly one parameter, names unique. The order of this array is the order of the values in the message.

### `alphabot.command_keywords`

| Column | Type | Notes |
|---|---|---|
| `keyword` | VARCHAR(30) NOT NULL PK | stored upper-case, words separated by one space; unique across keywords **and** aliases (FR-025) |
| `command_id` | INT UNSIGNED NOT NULL | FK `commands(id)` `ON DELETE CASCADE` |
| `is_primary` | TINYINT(1) NOT NULL DEFAULT 0 | exactly one per command (checked in the service, in the transaction); the primary is what `MENU` shows and what the audit's `command` holds |

Words are `[A-Z0-9-]`, 2 to 30 characters in all, at most 4 words; the reserved words are refused in the service.

### `alphabot.role_commands`

| Column | Type | Notes |
|---|---|---|
| `role_id` | INT UNSIGNED NOT NULL | FK `roles(id)` `ON DELETE CASCADE` |
| `command_id` | INT UNSIGNED NOT NULL | FK `commands(id)` `ON DELETE CASCADE` |
| PK `(role_id, command_id)` | | |

### `alphabot.value_lists`, `alphabot.value_list_items`

`value_lists(id, name VARCHAR(30) unique regardless of case, created_at, updated_at)`; audit target `VL-<id>`. `value_list_items(list_id FK CASCADE, value VARCHAR(64), PK (list_id, value))`. A list holds at most 500 items (checked in the transaction with the list row locked). A list a command uses cannot be deleted (`in_use`).

### Changes to existing tables

- `alphabot.roles`: `ADD COLUMN rate_per_min INT UNSIGNED NULL, ADD COLUMN rate_per_day INT UNSIGNED NULL` (a role-wide override, FR-021).
- `alphabot.settings` rows (`INSERT IGNORE`): `rate_per_min` = `10`, `rate_per_day` = `150`, `catalog_seed_version` = `0`, `allow_iface` = `0`.

Limits are whole numbers from 1 to 10,000 per minute and 1 to 100,000 per day; empty means "use the default".

## States and rules

- **Command**: `enabled` toggles it (a disabled command is hidden from `MENU` and refused with `why: disabled`). An upstream's `enabled = 0` makes its commands refuse with `why: upstream_off`. Deleting a command cascades its keywords and grants.
- **Grant**: a role's access to a command; absence means no access. A disabled role (feature 002) has no users who can run commands.
- **Denylist**: checked in `catalogService` on save and on import, and in `commandService` on the built path (research G2). A saved row that fails the check is refused; a row that fails at run time (for example after a denylist term was added) is refused with `why: blocked_path`.
- **`iface` gate**: while `settings.allow_iface = 0`, a command with an `iface` parameter cannot be enabled and, if one is, refuses with `why: blocked_path`.
- **Seed marker**: `settings.catalog_seed_version` is compared with the `version` field of `seed/commands.json` at start.

## Audit events added by this feature

Added to `audit.js` `EVENTS` (actors, results and detail keys are the whole policy; anything else is dropped and a test asserts nothing is).

| Event | Actor | Results | Target | Detail keys | `why` values |
|---|---|---|---|---|---|
| `command_ok` | user | ok | `C-<id>` | `bytes`, `ms`, `status`, `sha256`, `cached` | none |
| `command_error` | user | error | `C-<id>` | `ms`, `status` | `timeout`, `upstream`, `too_large`, `bad_data`, `attachment`, `audit` |
| `command_denied` | user | denied | `C-<id>` or none (`MENU` has none) | none | `not_allowed`, `disabled`, `upstream_off`, `usage`, `bad_value`, `unknown_value`, `blocked_path`, `device_busy`, `busy` (the global limit of 4) |
| `rate_limited` (new as an event; `rate_limited` was only a result before) | user | rate_limited | none | `scope` | none |
| `command_changed` | admin, system | ok, denied | `C-<id>` or `VL-<id>` or none | `change`, `from`, `to`, `added`, `removed`, `count` | `not_allowed`, `blocked_path`, `taken`, `invalid`, `iface_off` |
| `upstream_changed` | admin | ok, denied | `UP-<id>` | `change`, `from`, `to` | `not_allowed`, `invalid`, `forbidden_port` |
| `upstream_spec_read` | admin | ok, error, denied | `UP-<id>` | `endpoints`, `hidden` | `not_allowed` (on `denied`, the auditor's refused attempt) |
| `command_test_run` | admin | ok, error, denied | `C-<id>` | `bytes`, `ms`, `status`, `sha256` | `not_allowed`, `usage`, `bad_value`, `unknown_value`, `blocked_path`, `device_busy`, `busy`, `timeout`, `upstream`, `too_large`, `bad_data` |
| `role_changed` (exists) | admin | ok, denied | `R-<id>` | adds `commands` (count), `upstream` (id) | as feature 002 |
| `setting_changed` (exists) | admin, **system** (new: the operator CLI's `set-flag`) | ok, denied | setting name | `from`, `to` | `not_allowed` |

- `command_ok`, `command_error` and `command_denied` carry the audit columns `request_id` (`Q-XXXXXX`), `command` (primary keyword, or `MENU`), `params` (the validated values as written, a JSON string; never the message text), `upstream` (id), `http_status`, `latency_ms` and `bytes`. Actor ids are `U-<id>`.
- A **rate-limit** stop writes one record per user per window and scope; later messages in the window go to the `unknown_command`-style count `rate_limited_more` in `msg_summary`. Add both kinds to `msgCounter.KINDS`.
- `change` values are a fixed set: `created`, `edited`, `enabled`, `disabled`, `deleted`, `keywords`, `seeded`, `list_created`, `list_renamed`, `list_deleted`, `list_items`. `from` and `to` hold only a flag or a count. No command text, path or value is placed in an audit record by an admin change (ids and counts only; the catalog itself is the record of content).
- **What is never stored**: replies, upstream bodies, redacted values, message text, names, phone numbers, staff IDs.

## State classification

See [plan.md](plan.md) "State classification". Summary: the catalog, grants, value lists, role limits and four settings rows are durable; windows, device guard, semaphore, caches, the catalog snapshot and two new message-count kinds are memory, each bounded.

## In-memory structures (all `BoundedMap` unless noted)

| Structure | Key | Value | Max | TTL |
|---|---|---|---|---|
| user minute window | user id | `{ start, n }` (a window from its first request) | 5,000 | 120 s |
| user-command minute window | `userId:commandId` | `{ start, n }` | 10,000 | 120 s |
| rate-limit notice | `userId:scope` | window end | 5,000 | until the window ends (a minute, or the rest of the day, at most 24 h) |
| device guard | `upstreamId:device` | `{ inflight, cooldownUntil }` | 5,000 | 90 s while in flight (longer than the longest call), 10 s in cooldown |
| semaphore waiters (array) | n/a | resolvers | 50 | 5 s each |
| answer cache | `commandId:version:values` | `{ text, kind, at }` | 200 (256 KB each) | per command, at most 3,600 s |
| endpoint list cache | `upstreamId:path` | array of strings (≤ 500) | 100 | 600 s |
| catalog snapshot | n/a | immutable view | 1 | 60 s, dropped on every write |
