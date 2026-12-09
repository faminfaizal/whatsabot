# Contract: admin API additions (feature 004)

Same rules as features 001 to 003: JSON, session cookie, `X-Requested-With` and same-origin `Origin` on every write, errors as `{ error, ref? }` with the dashboard's own wording. Auth levels: **session** (any signed-in admin), **writer** (owner or admin; an auditor's attempt is refused with 403 and audited as `denied`, `why: not_allowed`), **writer-read** (owner or admin only; an auditor gets 403, not audited).

Responses never contain the upstream's raw errors, secrets or file paths. Text from the catalog and upstreams is data: the page shows it with `textContent`.

## Commands

| Route | Level | Purpose |
|---|---|---|
| `GET /api/commands` | session | List: id, primary keyword, aliases, upstream id and name, description (EN, BM), example, enabled, live_device, limits, `granted` (role ids; auditors see counts only), `blocked` (a reason when the denylist or `allow_iface` blocks enabling). |
| `GET /api/commands/:id` | session | One command with params, output, template, cache and limits. |
| `POST /api/commands` | writer (`command_changed`) | Create. Body: keywords (first is primary), upstreamId, pathTemplate, descriptions, example, params, output, timeoutS, liveDevice, cacheTtlS, ratePerMin, ratePerDay, allowSensitivePath, enabled. Refused: `invalid`, `taken` (keyword or alias in use, or reserved), `blocked_path` (hard denylist, or soft without the flag), `upstream_missing`, `iface_off`. |
| `POST /api/commands/:id` | writer | Edit (same body, partial). Bumps `version`; the next message uses it. |
| `POST /api/commands/:id/enabled` | writer | `{ enabled }`. Enabling re-runs the checks. |
| `DELETE /api/commands/:id` | writer | Removes the command, its keywords and grants. |

## Upstreams

| Route | Level | Purpose |
|---|---|---|
| `GET /api/upstreams` | session | id, name, base URL, enabled, command count. |
| `POST /api/upstreams` | writer (`upstream_changed`) | `{ name, baseUrl }`. Refused: `invalid` (not an IPv4 literal in a private range, has a path or credentials), `forbidden_port` (5501 to 5504, 5506, 5515), `taken`. |
| `POST /api/upstreams/:id` | writer | Rename, change the base URL, enable or disable. |
| `DELETE /api/upstreams/:id` | writer | Refused with `in_use` while commands use it. |
| `POST /api/upstreams/:id/spec` | writer (`upstream_spec_read`) | Server reads `<base>/openapi.json` once (GET) and returns only `{ endpoints: [{ method, path, summary, params: [{ name, in, type }] }], hidden }`. Only `GET` operations whose path passes the hard denylist are listed; `hidden` is the count of the others. Failure: `{ error: 'Could not read the API description.', ref }`. |

## Value lists

| Route | Level | Purpose |
|---|---|---|
| `GET /api/value-lists` | session | id, name, item count, commands using it. |
| `GET /api/value-lists/:id` | writer-read | the items. |
| `POST /api/value-lists` | writer (`command_changed`) | `{ name, items }`, 500 items at most, each 1 to 64 characters of `[A-Za-z0-9._-]`. |
| `POST /api/value-lists/:id` | writer | Rename; `{ add: [], remove: [] }` for items (one record with the counts). |
| `DELETE /api/value-lists/:id` | writer | Refused with `in_use`. |

## Test run

| Route | Level | Purpose |
|---|---|---|
| `POST /api/commands/:id/test` | writer (`command_test_run`) | `{ values: [] }` in the command's parameter order. Same validation, denylist, device guard, limits and redaction as a staff run; the answer cache is not used. Returns `{ ok, text, attachment: 'txt'|'csv'|null, bytes, ms }` where `text` is exactly what WhatsApp would show (an attachment is returned as its text, not sent). A failure returns the friendly reason and a `Q-` ref, never the upstream's text. |

## Role access and limits

As built: the existing role routes of feature 002 are unchanged; this feature adds its own.

| Route | Level | Purpose |
|---|---|---|
| `GET /api/roles/access` | session | Per role: `roleId`, `ratePerMin`, `ratePerDay`, `commandCount`, and (owners and admins) `commandIds`. |
| `GET /api/roles/:id/commands` | session | The ids granted (auditors: `commandCount` only). |
| `PUT /api/roles/:id/commands` | writer (`role_changed`) | `{ commandIds }` replaces the role's grants; one record with the number changed. |
| `POST /api/roles/:id/grant-upstream` | writer (`role_changed`) | `{ upstreamId, grant }` for every enabled command of that upstream (every command when removing). Returns `{ changed }`. |
| `POST /api/roles/:id/limits` | writer (`role_changed`) | `{ ratePerMin, ratePerDay }`, whole numbers or `null`. |

## Settings

`GET /api/settings/limits` (session) → `{ ratePerMin, ratePerDay }`; `POST /api/settings/limits` (writer, `setting_changed`) with both as whole numbers in the ranges in data-model.md. `allow_iface` is not on the dashboard: only `node cli.js set-flag allow_iface 0|1` changes it (contracts/operator.md §5).

`POST /api/commands/:id/test` answers 200 with `{ ok: false, why, ref }` when the run was refused or failed, and a 502 with a fixed message when an API description can't be read.

## Refusals and audit

- Every refused write records its event as `denied` with the `why` in data-model.md; a refusal for an auditor is `not_allowed`.
- Every success writes exactly one record, in the same transaction as the change.
- No route accepts a URL, host or path from the page except `pathTemplate` and `baseUrl` on save, both validated as above, and `:id` parameters.
