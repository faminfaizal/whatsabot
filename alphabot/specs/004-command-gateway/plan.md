# Implementation Plan: Command Gateway

**Branch**: `main` (no feature branch) | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/004-command-gateway/spec.md`

## Summary

On top of features 001 to 003:
- **Gateway**: an active user's message that starts with a catalog keyword runs one read-only GET against an allowlisted upstream and is answered in WhatsApp (G1, G4, G5). `MENU` and `BANTUAN` list what the user's role may run (G5).
- **Safety core**: GET only, a path denylist checked on save, import and run, strict value types, URLs built from the upstream base plus the template, no redirects, redaction on every outbound text (G1 to G3, G8).
- **Limits**: per-user minute and day limits, a per-device lock with cooldown, 4 calls in flight, 1 MB and 15/60 s caps, attachments over 3,500 characters (G6, G7, G11).
- **Catalog**: upstreams, commands, keywords, role grants and value lists in MySQL, edited on a new Commands tab with OpenAPI import and test run; limits on the Roles and Settings tabs; 26 seed commands for the three MVP upstreams, granted to nobody (G9, G10, G13).
- **Audit**: 9 new events; one record per request, no response bodies (G12).

## Technical Context

**Language/Version**: Node.js 22, CommonJS server; browser ES modules for the dashboard (as features 001 to 003).

**Primary Dependencies**: none new. The Node 22 built-in `fetch` makes the upstream calls. Existing `express`, `mysql2`, `qrcode`, `@whiskeysockets/baileys` 6.7.24, `pino`.

**Storage**: MySQL 9.3, database `alphabot`: migration `007_commands.sql` adds `upstreams`, `commands`, `command_keywords`, `role_commands`, `value_lists`, `value_list_items`, two nullable limit columns on `roles` and four `settings` rows. Audit in `alphabot_audit.audit_log`, schema unchanged.

**Testing**: `node --test` in `node:22-bookworm-slim` (with `git`), the fake WhatsApp module, `waHarness` and an injected fake `fetch` (no sockets, so tests never reach an upstream); DB tests in the throwaway `mysql:9.3` (`run.sh`). Min runs both. Fixtures: the 13 upstreams' `/openapi.json`, fetched once by the agent with GET (constitution I) and committed.

**Target Platform**: the existing `alphabot` container (512 MB, measured 83.5 MiB connected). Added memory is bounded in G7 (about 2 MB worst case).

**Project Type**: web service plus WhatsApp client in one process (unchanged).

**Performance Goals**: `MENU` in under 3 s; a typical lookup under 20 s, a live-device one under 60 s (SC-001). The bot adds under 50 ms of its own work per command.

**Constraints**:
- GET only, denylist on every path, no host or path from user text (constitution II)
- 15 s / 60 s timeout, 1 MB cap, 4 calls in flight, one call per device, 10 s cooldown on live devices
- every in-memory structure bounded with a TTL (constitution IV)
- no reply text, upstream text or message text in audit or logs (FR-033, FR-034)
- the existing 2 s outbox pacing is unchanged and shared

**Scale/Scope**: about 1,000 users; at most 10 commands a minute each; 3 upstreams now, up to about 10 later; about 40 commands. 1 migration, 9 audit events, about 20 routes, 1 new tab plus Roles and Settings additions, about 12 new server modules.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design. Constitution v1.2.0 (amended 2026-12-09 for the `iface` exception).*

| Principle | Check | Pre-design | Post-design |
|---|---|---|---|
| I. Remote infrastructure is read-only for the agent | The agent writes code, SQL, docs and fixtures. Its only upstream calls are `GET /openapi.json` (done for 5505, 5507, 5514 while planning; the other ten at T001). Tests use a fake `fetch`, never a socket. Build, migrate 007, deploy, grants and the on-server checks are [OPERATOR] ([operator.md](contracts/operator.md)). Min runs the tests. | PASS | PASS |
| II. Narrow read-only gateway | `executor.js` has no method argument (GET is the only call it can make); `denylist.js` runs on save, import and run (G2); the URL is `upstream.base_url + template` with typed, encoded values (G3); `redirect: 'error'`; limits as the constitution fixes them (G6, G7). **The `iface` type** (an interface name such as `GigabitEthernet0/0/1`) must contain `/`. Min approved the exception on 2026-12-09 (constitution v1.2.0, PLAN.md amendment): the value is accepted only by a strict regex, parsed into parts and rebuilt, appears only as an encoded query value, and no other type may contain `/` (G3). The code ships with the type gated by `allow_iface`, which only the operator turns on, so the 8 seed commands that need it start disabled. Frame, slot and port are typed as three separate integers (`0 1 2`), so the AMCC commands need no exception. | PASS | PASS |
| III. Identity from WhatsApp, authorisation in code | The sender is the identity feature 002 resolved. Role, command and upstream state are checked in code from MySQL-backed data on every message (G5); a role or suspension change applies next message. | PASS | PASS |
| IV. In-memory state with a durability boundary | Classification below. Catalog, grants, value lists and settings are durable; windows, device guard, semaphore, caches and the catalog read-through are memory, each with a cap and TTL. Restart: limits restart from zero (minute) or are re-counted from the audit (day), locks are free, nobody gains access. | PASS | PASS |
| V. Every action audited, append-only | One record per request, `MENU` included (clarified); refusals before a call are `command_denied`; over-limit stops are `rate_limited` once per window, the rest counted in `msg_summary`; every catalog, grant, upstream, spec-read and test-run action writes its own record, in the change's transaction. Daily quota is counted from the audit (G8). No `audit_log` schema change; the existing `ix_audit_event_ts` serves the count. | PASS | PASS |
| VI. JAMStack dashboard with Tailwind | One new tab as static HTML and ES modules; literal classes; `textContent` for every catalog, upstream and test-run string; keyboard reachable; palette tokens only; no inline script or style. | PASS | PASS |
| VII. Privacy and secret hygiene | Log lines carry `Q-` refs and counts only (G12). Each new line is added to `leak-scan.test.js` with planted values. `execute` only; no `query()` outside `migrate.js` (`no-raw-query.test.js` still enforces). Seed upstream host comes from the env file, never code. | PASS | PASS |
| VIII. Security invariants are test-first | Executor limits (`gw-executor`, written before the executor); denylist against all 13 fixtures; parameter injection; redaction; rate limits; memory bounds and eviction; fail-closed after restart; seed paths exist in fixtures; no PII in logs; audit privilege and hash chain unchanged (quickstart §1). | PASS | PASS |
| IX. Simplicity and reuse | No new dependency. Reuses `BoundedMap`, the outbox, `waHarness`, `writer` middleware, audit rules, roles and settings services. Rejected for YAGNI: free regex parameters (presets instead), a per-device queue, optional parameters, role-level overrides beyond two numbers. | PASS | PASS |
| Workflow gates | Agent and [OPERATOR] steps separated; done = tests pass in node:22, leak scan passes, `CLAUDE.md` and `PLAN.md` updated. | PASS | PASS |

**Gate result**: PASS. The `iface` exception to principle II was approved by Min on 2026-12-09 and is now constitution v1.2.0. Nothing else needs an amendment. The two PLAN.md points this feature settles (no seed grants; limits edited on Settings, Roles and Commands) are listed in research G10 and G8 for Min's review, because PLAN.md says commands are "granted per role" but is silent on the starting state.

### State classification (constitution IV)

| State | Class | Bound and TTL | Why |
|---|---|---|---|
| `upstreams`, `commands`, `command_keywords` | durable | n/a | The catalog; must survive restarts and be audited |
| `role_commands` | durable | n/a | Access control (principle III) |
| `value_lists`, `value_list_items` | durable | 500 items per list | Allowed values for validation |
| `roles.rate_per_min`, `roles.rate_per_day` | durable | n/a | Per-role overrides |
| `settings`: `rate_per_min`, `rate_per_day`, `catalog_seed_version`, `allow_iface` | durable | n/a | Defaults; the seed marker stops a deleted seed command coming back; `allow_iface` is the switch for the constitution question (G3) |
| Per-user minute window | memory | 5,000 users, 120 s TTL, 20 stamps each | Resets to zero on restart (fails closed) |
| Per-user-per-command minute window | memory | 10,000 keys, 120 s TTL | Same |
| Day count | not stored | counted from the audit on each command | Survives restart (principle V) |
| Device guard (in-flight and cooldown) | memory | 5,000 devices, 60 s TTL | A restart frees locks |
| Global call semaphore and waiters | memory | 4 running, 50 waiting, 5 s wait | Rebuilt empty |
| Catalog read-through | memory | 1 snapshot, 60 s TTL, dropped on every catalog write | One process, so a write invalidates it at once (SC-010) |
| Answer cache | memory | 200 entries, 256 KB each, per-command TTL | Optional speed-up; keyed by command and values, never by user |
| Endpoint value-list cache | memory | 100 lists, 10 min TTL | FR-028 |
| New `msg_summary` kinds (`unknown_command`, `rate_limited_more`) | memory | one integer each | As feature 002 |

## As built (2026-12-09)

Built by the agent; **not yet run in node:22 or on MySQL** (the agent can't run Docker; Min runs T061 and T062). Every JS file parses on the host after rewriting `?.`/`??` (T060). The seed was checked against the 5505, 5507 and 5514 fixtures with no missing path or parameter, and the denylist against all 13 fixtures (29 hard and 19 soft operations refused, none with a term allowed).

Differences from the design (none breaks a principle):

- **Catalog read side** is `lib/gateway/catalogView.js` (the immutable view, message parsing, matching); `catalogService.js` holds the write side, import and seed.
- **Role limits and grants** have their own routes (`/api/roles/access`, `/api/roles/:id/limits`, …); `roleService` and feature 002's role routes are unchanged. The dashboard side is `admin/js/roleaccess.js` (Roles and Settings tabs).
- **Document sends**: `outbox.js` passes the document to `waService.js`'s send; `connection.js` and the adapter are unchanged.
- **Commands run without holding up other messages**: the router asks `classify()` and then `dispatch()`es; `flows.idle()` waits for the running ones.
- **Built-path denylist** (G5 step 7): a placeholder filled from a *list* (a device the admin or the upstream named) is not checked, so a device called e.g. `CUT-01` isn't refused; a freely typed value is.
- **Global limit refusals** are `command_denied` with `why: busy` (added to the audit rules and data-model.md).
- **Attachment failure**: the `command_ok` record is written before the send, so a failed file send adds a `command_error` (`attachment`) under the same `Q-` ref: two records in that one case.
- **Minute window** is a counter per window (`{ start, n }`) instead of a list of timestamps. A list capped at 20 entries would never have enforced a limit above 20.
- **Device guard TTL** is 90 s while a call is in flight (longer than the 60 s call), 10 s in cooldown.
- **`upstream_spec_read`** also allows `denied` (an auditor's attempt), and **`rate_limited`** is a new audit event (it was only a result before).
- **All outbound text** passes `redactText` through one `send` wrapper in `flows.js`; the team sender's own call stays (idempotent).
- **Seed**: loaded when the server starts listening, before WhatsApp connects. The Dockerfile now copies `seed/`.

Constitution re-check against the code: I (tests use a fake `fetch`; the agent only fetched `/openapi.json`), II (`executor.get` has no method parameter; denylist on save, import and run; the `iface` exception behind `allow_iface`; limits in `executor.js`), III (role checks in `commandService` from the user row feature 002 loaded), IV (every new structure is a `BoundedMap` or a capped array; the table above holds), V (one record per request, written before the reply; day count from the audit), VI (static tests extended; `textContent` only), VII (`Q-` refs in logs; leak scan extended; `execute` only), VIII (tests written with or before the code, first run pending), IX (no new dependency). All PASS, pending Min's test runs.

## Project Structure

### Documentation (this feature)

```text
specs/004-command-gateway/
├── plan.md              # this file
├── research.md          # Phase 0: G1 to G14
├── data-model.md        # Phase 1: tables, audit events, seed commands, classification
├── quickstart.md        # Phase 1: validation guide
├── contracts/
│   ├── admin-api.md     # Commands tab routes, Roles and Settings additions
│   ├── whatsapp.md      # grammar, MENU, replies, attachments
│   └── operator.md      # migrate 007, env, deploy, first grants, rollback
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks (not yet)
```

### Source Code

```text
alphabot/bot/
├── migrations/007_commands.sql          catalog tables, roles limit columns, settings rows
├── seed/commands.json                   upstream names and the 26 seed commands (no host: from env)
├── lib/
│   ├── gateway/
│   │   ├── denylist.js                  path terms, hard and soft classes (G2)
│   │   ├── params.js                    types list, int, name, iface; validate and encode (G3)
│   │   ├── template.js                  parse and build the path and query from the template (G3)
│   │   ├── upstreamUrl.js               base URL rules: private IP, allowed ports (G3)
│   │   ├── executor.js                  fetch, GET only, caps, device guard, semaphore (G1, G6); the guard and semaphore ship with the first run path
│   │   ├── redact.js                    key and text redaction (G8)
│   │   ├── formatter.js                 kv, table, raw; attachment decision (G11)
│   │   ├── ratelimit.js                 minute windows, day count from the audit (G7)
│   │   ├── catalogStore.js              SQL for the catalog tables (fake in tests)
│   │   ├── catalogService.js            admin CRUD, grants, value lists, import, test run, seed (G9, G10)
│   │   └── commandService.js            the request path: match, authorise, validate, run, audit (G5)
│   ├── audit.js                         + 9 event rules (G12)
│   ├── roleService.js, settingsService.js   + limit fields; role grants
│   ├── http.js                          + Commands routes; Roles and Settings additions
│   ├── retention.js                     unchanged (the catalog has no retention)
│   └── wa/
│       ├── router.js                    active-user path: command match before the notice
│       ├── outbox.js, connection.js     + document sends (G11); waService.js exposes them
│       ├── flows.js                     wires the gateway; wraps send with redact
│       ├── messages.js                  + command replies EN/BM
│       └── msgCounter.js                + unknown_command, rate_limited_more
├── admin/
│   ├── app.html                         + Commands tab; Roles: commands and limits; Settings: limits
│   └── js/commands.js, roles.js, settings.js
├── cli.js                               + `set-flag allow_iface 0|1` (operator; system `setting_changed`)
├── server.js, ../../.env.alphabot.example   + UPSTREAM_HOST
└── test/
    ├── unit/gw-us1-run … gw-us7-lists   functional tests (quickstart §1)
    ├── unit/gw-executor, gw-denylist-fixtures, gw-params-injection, gw-redact, gw-bounds, gw-seed-contract
    ├── helpers/fakeCatalogStore.js, gatewayApp.js, fakeFetch.js
    ├── fixtures/openapi/<port>.json     13 files
    └── db/commands.test.js              migration 007, uniqueness, day-count query, FK behaviour
```

**Structure decision**: the same single service. The gateway is a folder of small modules under `lib/gateway/` (the executor, denylist and parameter code stay free of WhatsApp and Express so phase 2's `core/` can lift them unchanged); `commandService.js` is the only module that touches WhatsApp-facing concepts.

## Complexity Tracking

| Added complexity | Why needed | Simpler alternative rejected because |
|---|---|---|
| `command_keywords` table | Keywords and aliases must be unique together (FR-025) | A column on `commands` plus a JSON alias list cannot enforce uniqueness across both |
| Soft denylist class (`raw`, `current-config`) with a flag | Constitution II: off by default, not forbidden | A single hard list would make the constitution's "off by default" untestable |
| Global semaphore with a short wait | The constitution fixes 4 calls in flight (FR-019) | Refusing at the limit would fail ordinary bursts |
| Device guard separate from the semaphore | One in-flight call per device and the live cooldown | The semaphore alone lets two users hit one OLT at once |
| `iface` type with a `/` | Metro and AGG interface names contain `/` | Rejecting `/` everywhere would make `METRO PORT` and the AGG interface commands unusable |
