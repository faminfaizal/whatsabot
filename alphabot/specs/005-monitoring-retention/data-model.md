# Data Model: Monitoring and retention

No new table. One migration adds indexes; one existing setting becomes editable; four audit events are added (research M10; `health_checks` under constitution v1.3.0).

## Schema change

### `alphabot_audit.audit_log`: migration `008_audit_indexes.sql` (research M2)

| Index | Columns | Serves |
|---|---|---|
| `ix_audit_actor` | `actor_id, id` | Activity and Audit "user / actor" filter, newest first |
| `ix_audit_command` | `command, id` | Activity "command" filter |
| `ix_audit_target` | `target, id` | Audit "target" filter |
| `ix_audit_result` | `result, id` | Activity and Audit "result" filter (rare results: `error`, `denied`, `rate_limited`) |

Existing and kept: `PRIMARY (id)`, `ix_audit_ts (ts)`, `ix_audit_request (request_id)`, `ix_audit_event_ts (event, ts)`.

- Indexes only: no column, row or hash changes, so the chain and the privilege split are untouched (constitution V).
- Applied by `alphabot_migrate` through `migrate.js` like every migration; recorded in `schema_migrations`, so a second run skips it.
- Each `ALTER TABLE … ADD INDEX … , ALGORITHM=INPLACE, LOCK=NONE`: appends continue while it builds.
- Size: about 30 to 60 MB of index at 1,000,000 records.

### `alphabot.settings`: no change

`audit_retention_days` already exists (migration 001, value `365`). This feature lets owners and admins change it (research M11). Valid: a whole number from 90 to 3650.

## Read models (not stored)

### Activity entry (research M1, M4)

An audit record whose `event` is a staff event (`command_ok`, `command_error`, `command_denied`, `rate_limited`, `auth_denied`) and whose `actor_type` is `user` (so an approver's `auth_denied` `not_approver` is left out; research M1), shown as:

| Field | From |
|---|---|
| `id` | `audit_log.id` |
| `time` | `ts` (UTC; the page shows Malaysia time) |
| `ref` | `request_id` |
| `user` | `actor_id` (`U-12`, or `-` for an unidentified sender) |
| `userName` | `alphabot.users.name` for a `U-` ref whose details aren't purged, else null (research M3) |
| `command`, `values` | `command`, `params` (parsed) |
| `upstream`, `upstreamName` | `upstream` (the upstream id as stored) and the catalog name, if it still exists |
| `result` | `result` |
| `reason` | `detail.why` or `detail.scope`, shown in words |
| `ms` | `latency_ms`, or `detail.ms` |

### Audit record view (research M5)

Every column of `audit_log` (`id, ts, request_id, actor_type, actor_id, event, target, client_ip, command, params, upstream, http_status, latency_ms, bytes, result, detail, prev_hash, hash`), plus `actorName` and `targetName` for `U-` refs. Nothing else is joined. `prev_hash`, `hash` and the digests in `detail` are integrity values, allowed by constitution VI as clarified in v1.3.1.

### Overview (research M8)

| Part | Content |
|---|---|
| `wa` | `status`, `since`, masked `number` (as `/api/wa/status`) |
| `db` | `healthy`, `ms` |
| `upstreams[]` | `id`, `name`, `state` (`healthy`, `unreachable`, `unknown`, `off`), `checking` (true while a check is in flight; the page refreshes once more 6 s later, research M10), `checkedAt`, `ms` |
| `today` | `total`, `byResult {ok, error, denied, rate_limited}`, `refused`, `rateLimited`, `errorRate` (null when no call ran), `top[]` (≤ 5 `{command, count}`), `users[]` (≤ 50 `{user, userName, total, ok, error, refused, rateLimited, lastAt}`, known users only, busiest first; added 2026-12-10), `usersMore` |
| `hourly[]` | 24 `{ hourStart, count }`, oldest first |
| `generatedAt` | when the figures were computed (≤ 30 s old) |

### Retention view (research M11)

| Field | From |
|---|---|
| `days` | setting `audit_retention_days` (365 when absent) |
| `lastPurge` | newest `audit_purged`: `at`, `deleted`, `daysUsed` (`ts − cutoff`) |
| `lastFailedAt` | purge scheduler, memory (null after a restart) |
| `nextPurgeAt` | purge scheduler, memory |
| `pending` | `{ days, at: nextPurgeAt }` when `days < lastPurge.daysUsed`; when no purge has run yet (`lastPurge` null), when the next purge would remove at least one record (the preview count for `days` is above 0) |
| `stale` | true when no `audit_purged` in 48 h, or the last run failed |

### Integrity check result (research M7)

`state` (`idle`, `running`, `done`), `startedAt`, `startedBy`, and when done: `status` (`intact`, `broken`, `changed`, `unavailable`), `rows`, `from`, `to`, `firstBadId`, `reason` (`hash`, `link`).

## Audit events added by this feature

All go in `lib/audit.js` `EVENTS`. No personal data or file content in any detail. `audit_exported` records the export's filters only in the safe forms below (research M6), never a free-text value as typed.

| Event | Actor | Results | Target | Detail keys | `why` |
|---|---|---|---|---|---|
| `audit_exported` | admin | `ok`, `denied`, `error` | none | `rows`, plus the filters used: `from`, `to`, `actor`, `event`, `result`, `ref` as checked; `target` only when it is a ref (`U-`, `RG-`, `AP-`, `T-`, `C-`, `UP-` plus digits) or a setting key (`[a-z_]{1,40}`), else the word `other` | `too_many`, `busy` (on `denied`); `unavailable` (on `error`) |
| `audit_verified` | admin | `ok` (`status: intact`); `error` (`status: broken`, `changed` or `unavailable`) | none | `rows`, `status`, `first_bad_id` and `reason` (broken only) | `unavailable` (on `error` with `status: unavailable`) |
| `upstream_health_changed` | system | `ok` | `UP-<id>` | `from`, `to` (`unknown`, `healthy`, `unreachable`) | none |
| `health_checks` (constitution v1.3.0) | system | `ok` | `UP-<id>` | `count`, `failed`, `since` | none |

Existing events reused: `setting_changed` (target `audit_retention_days`, `from`, `to`; `denied` with why `not_allowed` for an auditor), `audit_purged` (read for the retention view).

`audit_exported` and `audit_verified` were already named in PLAN.md §5; they are now built.

## State classification (constitution IV)

| State | Class | Bound and TTL | Why |
|---|---|---|---|
| Indexes on `audit_log` | durable (schema) | n/a | Search speed (SC-003) |
| `audit_retention_days` | durable (exists) | n/a | Must survive restarts; the purge reads it |
| Overview figures cache | memory | 1 entry, 30 s | Shared by viewers; rebuilt from the audit |
| Upstream health map | memory | 1 per upstream, max 50; entry dropped when its upstream goes | Recomputed by the next check; starts `unknown` after a restart |
| Health check counts (v1.3.0) | memory | 3 integers per upstream, max 50 | Written daily; lost on a stop, as the amendment accepts |
| Integrity check job | memory | 1 job, result kept until the next run | A restart loses a running check; it is run again |
| Export in progress | memory | 1 flag | One export at a time |
| Purge scheduler status | memory | 1 object (`lastRunAt`, `lastFailedAt`, `nextRunAt`) | The durable part (last purge) is read from the audit |

Losing any of these fails closed: nothing grants access, figures are recomputed from the audit, a lost check or export is simply run again.
