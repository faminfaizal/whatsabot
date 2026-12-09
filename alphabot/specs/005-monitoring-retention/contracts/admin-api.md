# Contract: admin API additions (feature 005)

Same rules as features 001 to 004: JSON, session cookie, `Cache-Control: no-store`, writes need `X-Requested-With: alphabot` and the dashboard's own `Origin`. Errors are `{ error, ref }` with a generic message; server details never appear. Times in responses are ISO 8601 UTC.

## Auth levels

| Level | Who |
|---|---|
| `session` | owners, admins, auditors |
| `writer` | owners and admins; an auditor gets 403 and the refusal is recorded as the route's event, `denied`, why `not_allowed` |
| `writerRead` | owners and admins, for requests that change nothing (the retention preview); an auditor gets 403, not recorded |

## Automatic refreshes (FR-031, research M9)

Any request may carry `X-Alphabot-Background: 1`. The session is checked as usual but its idle timer is **not** renewed. Sent by every timer-driven call (Overview, Activity, verify-status, WhatsApp status, Teams send polling). Never needed for correctness; leaving it off only keeps a session alive longer.

## Filters (shared by Activity, Audit and export)

| Param | Rule | Else |
|---|---|---|
| `from`, `to` | `YYYY-MM-DD`, Malaysia dates, `from ≤ to`, both inclusive | 400 |
| `actor` | `U-\d{1,9}`, `RG-\d{4,9}`, `AP-\d{1,9}`, `system`, `-`, or an admin username (`USERNAME_RE` in `lib/passwords.js`, after lower-casing) | 400 |
| `event` | one of `GET /api/audit/events` | 400 |
| `result` | `ok`, `denied`, `error`, `rate_limited` | 400 |
| `target` | `[A-Za-z0-9._:@-]{1,64}` (the export's audit record keeps it only when it is a ref or a setting key, else `other`; data-model.md `audit_exported`) | 400 |
| `ref` | `isAnyRef` in `lib/requestRef.js` (`A-`, `Q-` or `W-` plus 6 characters, after upper-casing), or `PURGE` (the purge anchor) | 400 |
| `command` (Activity) | `[A-Z0-9 _-]{1,64}`, matched exactly, upper-cased | 400 |
| `before` | a record id (`[1-9][0-9]{0,18}`) for the next page | 400 |

A query that hits its time limit → 422 `{ error: "This search is too broad. Add a filter or a shorter period." }`.

## Activity

`GET /api/activity?user=&command=&result=&ref=` (`session`; `user` uses the `actor` rule)
→ `200 { items: [ActivityEntry ×≤100], more: bool }` (data-model.md "Activity entry"), newest first.

## Audit

`GET /api/audit/events` (`session`) → `200 { items: ["admin_login", …] }`

`GET /api/audit?from=&to=&actor=&event=&result=&target=&ref=&before=` (`session`)
→ `200 { items: [Record ×≤50], next: <id> | null }`, newest first. `Record` = data-model.md "Audit record view".

`GET /api/audit/:id` (`session`) → `200 Record` | `404`

`POST /api/audit/export` body `{ from?, to?, actor?, event?, result?, target?, ref? }` (`session`, all three roles)
- `200 text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="alphabot-audit-YYYYMMDD-HHmm.csv"`. Format in research M6. Rows are oldest first (the search pages are newest first); the file name's time is Malaysia time.
- `409` another export is running (recorded `denied`, why `busy`)
- `422` more than 50,000 matches (recorded `denied`, why `too_many`)
- `503` the export could not be recorded; no file
- A failure after the first byte destroys the connection; the client saves nothing.

`POST /api/audit/verify` (`session`, all three roles) → `202 { state: "running", startedAt }` | `409 { error: "A check is already running." }`

`GET /api/audit/verify` (`session`) → `200` data-model.md "Integrity check result"

`GET /api/audit/retention` (`session`) → `200` data-model.md "Retention view"

## Overview

`GET /api/overview` (`session`) → `200` data-model.md "Overview". Calling it also starts any due upstream health checks (research M10); the response never waits for them, and marks an upstream whose check is still running with `checking: true`. The page calls it every 30 s while visible, and once more 6 s after a response with any `checking: true`.

## Settings: audit retention (owners and admins)

`POST /api/settings/retention/preview` body `{ days }` (owners and admins through `writerRead`: an auditor gets `403`, not recorded, because a preview changes nothing) → `200 { days, wouldRemove, nextPurgeAt }` | `400` (not 90 to 3650) | `403`. Writes nothing; not audited.

`POST /api/settings/retention` body `{ days, confirm? }` (`writer`)
- `200 { ok: true }`: saved; `setting_changed` target `audit_retention_days`, `from`, `to`.
- `400` not a whole number from 90 to 3650.
- `409 { error: "This removes records. Confirm to save.", wouldRemove, nextPurgeAt }`: shorter than the current period and `confirm` is not `true`. Nothing saved.
- `403` auditor (recorded `setting_changed` `denied`, `not_allowed`).

## What does not change

`/api/wa/*` (link and unlink stay on the WhatsApp tab), `/healthz`, every feature 001 to 004 route except that the session middleware now honours `X-Alphabot-Background`.
