---

description: "Task list for feature 004 command-gateway"
---

# Tasks: Command Gateway

**Input**: Design documents from `specs/004-command-gateway/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: required. Constitution VIII makes the security invariants test-first: write each test task before its implementation. Following Min's preference, each story has **one functional test** through the fake WhatsApp module (and HTTP for the dashboard stories); the extra suites are the ones the constitution requires (denylist against fixtures, parameter injection, redaction, bounds, seed contract).

**Organization**: grouped by user story (spec.md US1 to US7). [OPERATOR] tasks in the last phase are run by Min and never by the agent (constitution I).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US7 from spec.md
- **(Min runs)**: a docker command the agent can't run; the agent writes the files and gives Min the command
- Field citations like data-model.md `commands.params` point at the canonical constraint; tasks do not restate it.

## Path conventions

- Paths are relative to `alphabot/` unless they start with `../`.
- Unit and DB test commands: [quickstart.md](quickstart.md) §1 and §2 (node:22 with `git`; `bot/test/db/run.sh` without sudo).
- New test files are prefixed `gw-` so they don't collide with features 002 and 003.
- The tests use an injected fake `fetch`; no test opens a socket to an upstream (constitution I).
- Only constitution v1.2.0's `iface` exception allows `/` in a value; every other type rejects it.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: the committed copies of the upstream API descriptions that the denylist and seed tests need. No new dependency (plan.md Technical Context).

- [x] T001 Fetch the 13 API descriptions with one GET each of `http://10.49.39.144:<port>/openapi.json` for ports 5501, 5502, 5503, 5504, 5505, 5506, 5507, 5510, 5511, 5512, 5513, 5514 and 5515 into `bot/test/fixtures/openapi/<port>.json` (pretty-printed, sorted keys), and write `bot/test/fixtures/openapi/README.md` with the date and the rule that only `/openapi.json` is ever fetched (constitution I). Use `curl -sS -m 10`; if a fetch fails, stop and report, do not try another URL. Do not call any other upstream endpoint.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: schema, the safety modules, audit rules, store, executor, document sends and test plumbing that every story uses.

**⚠️ CRITICAL**: no user story work can begin until this phase is complete.

### Tests first ⚠️

- [x] T002 [P] Write `bot/test/unit/gw-denylist-fixtures.test.js` (research G2, SC-002): for every operation of every method in the 13 fixtures, run `denylist.check` on its path; assert the hard terms (`delete`, `refresh`, `password`, `passwd`, `credential(s)`, `cut`, `shutdown`, `mac-delete`, `flush-sn`, `release-sn`, `no-shutdown`) are refused as hard and `raw` and `current-config` as soft; assert a reviewed list of paths from 5505, 5507 and 5514 (named in the test, for example `delete-ont/huawei/{hostname}/preview`, `ont-password`, `summary-with-password`, `by-password`, `display-ont-version-raw`, `refresh/{status_type}`) is refused, and `/api/olt/huawei/{hostname}/version`, `cc-interface`, `execute` and `cutover` are not. An independent substring scan of all fixtures must find no term-bearing path that `check` allows. Placeholders never match.
- [x] T003 [P] Write `bot/test/unit/gw-params-injection.test.js` (research G3, SC-003): for each type `list`, `int`, `name`, `iface`, reject `..`, `/`, `\`, `%2F`, `%`, `?`, `#`, a space, tab, newline, NUL, a 65-character value and an empty value; `iface` accepts `GigabitEthernet0/0/1`, `Eth-Trunk1`, `1/1/1`, `Eth-Trunk1.100` and rejects `Gig0/0/1/`, `../1/1`, `1//1`, an 81-character name, and everything while the setting `allow_iface` is 0; a list value is replaced by the listed spelling; no built URL contains a raw `/` from a value outside a template or an `iface` query. `upstreamUrl.parse` accepts `http://10.49.39.144:5505`, `http://192.168.1.5:8000`, rejects names, `127.0.0.1`, a public IP, credentials, a path, a query, and ports 5501 to 5504, 5506, 5515.
- [x] T004 [P] Write `bot/test/unit/gw-redact.test.js` (research G8): `redactValue` replaces values under keys matching password, pwd, community, cipher, secret, token, private key, api key and credential (nested and in arrays) with `••••`; `redactText` replaces `label: value` and `label=value` pairs for the same labels, leaves ordinary text and numbers alone, is idempotent.
- [x] T005 [P] Extend `bot/test/unit/audit-coverage.test.js` with the audit events of data-model.md "Audit events added by this feature": exact actor types, results, target rule, detail keys and `why` values; `setting_changed` accepts the `system` actor; nothing is dropped for a record built from each event's allowed detail.
- [x] T006 [P] Extend `bot/test/unit/outbox.test.js` for documents (research G11): `send(jid, text, { doc: { buffer, name, mime } })` hands the document to the sender, keeps the 2 s pacing and the 500 cap, and a document waiting more than 10 minutes is dropped like text.
- [x] T007 [P] Write `bot/test/db/commands.test.js` (throwaway `mysql:9.3`): migration 007 applies on top of 006 and a second run reports `skip 007_commands`; data-model.md `upstreams.name` unique ignoring case; data-model.md `command_keywords.keyword` is unique across keywords and aliases of different commands; the `command_keywords.command_id` and `role_commands` cascades remove their rows with a command; `commands.upstream_id` refuses deleting an upstream that has commands; `value_list_items` primary key refuses a duplicate; 500 concurrent adds to one list stop at the limit; the day-count query from research G7 returns the right rows and uses `ix_audit_event_ts`; the four `settings` rows exist with their defaults; `roles.rate_per_min` and `roles.rate_per_day` default to NULL.
- [x] T008 [P] Create `bot/test/helpers/fakeFetch.js`: a `fetch` stand-in recording each request (method, URL, headers) and answering from a table (status, body, delay, redirect, oversize) so tests assert exactly what would have reached an upstream.
- [x] T009 Write `bot/test/unit/gw-executor.test.js` (research G1, G6; constitution II and VIII) with `fakeFetch` and a fake clock: `executor.get` has no method parameter and every request is a GET carrying only `Accept: application/json`; a redirect answer is an error (`redirect: 'error'`); a call stops at 15 s, or 60 s for a `live_device` command; a body over 1,048,576 bytes is cut off and reported `too_large`; `acquireDevice` refuses a second call for the same key at once with the seconds to wait, a `live_device` call leaves a 10 s cooldown, a different device is not blocked; `withSlot` runs at most 4 calls at once, a fifth waits at most 5 s, a 51st waiter is refused at once; the guard and the slot are released when a call throws or times out; the guard map stays within its cap and TTL from data-model.md "In-memory structures".

### Implementation

- [x] T010 Create `bot/migrations/007_commands.sql` exactly as data-model.md: `upstreams` (data-model.md `upstreams.name`, `upstreams.base_url`, `upstreams.enabled`), `commands` (data-model.md `commands.upstream_id`, `commands.path_template`, `commands.description_en`, `commands.description_ms`, `commands.example`, `commands.params`, `commands.output`, `commands.timeout_s`, `commands.live_device`, `commands.cache_ttl_s`, `commands.rate_per_min`, `commands.rate_per_day`, `commands.allow_sensitive_path`, `commands.enabled`, `commands.version`), `command_keywords` (data-model.md `command_keywords.keyword`, `command_keywords.command_id`, `command_keywords.is_primary`), `role_commands`, `value_lists` (data-model.md `value_lists.name`), `value_list_items` (data-model.md `value_list_items.value`), `role_commands` (data-model.md `role_commands.role_id`, `role_commands.command_id`), the two `roles` columns (data-model.md `roles.rate_per_min`, `roles.rate_per_day`) and the four `settings` rows. Same conventions as `006_teams.sql`; `--;;` between statements, `IF NOT EXISTS`, qualified names. Makes T007 pass (Min runs it).
- [x] T011 [P] Create `bot/lib/gateway/denylist.js` (research G2): `check(path)` → `{ ok: true }` or `{ ok: false, term, soft }`; token and compound matching on lower-cased segments with placeholders removed; exports the term lists. Makes T002 pass.
- [x] T012 [P] Create `bot/lib/gateway/params.js` (research G3): the types `list`, `int`, `name`, `iface` with the global pre-check, canonical output, the `iface` parse and rebuild, `parseSpec` validating a command's `params` array as data-model.md `commands.params` says (at most one device parameter, every placeholder covered, names unique), and the `allow_iface` gate passed in as a function. Makes T003 pass.
- [x] T013 [P] Create `bot/lib/gateway/template.js` (research G3): parse a path template (placeholders are whole segments), `build(base, template, values, query)` using `encodeURIComponent`, and `placeholders(template)`; refuses a template whose static segments contain `..`, `?`, `#`, `%` or whitespace.
- [x] T014 [P] Create `bot/lib/gateway/upstreamUrl.js` (research G3): `parse(url)` per the rules in research G3 for data-model.md `upstreams.base_url`, returning the normalised base or a reason (`invalid`, `forbidden_port`). Makes the upstream part of T003 pass.
- [x] T015 [P] Create `bot/lib/gateway/redact.js` (research G8): `redactValue(json)` and `redactText(text)`. Makes T004 pass.
- [x] T016 [P] Add the events of data-model.md "Audit events added by this feature" to `EVENTS` in `bot/lib/audit.js` with their `why` lists (`command_ok`, `command_error`, `command_denied`, `rate_limited` extended with `scope`, `command_changed`, `upstream_changed`, `upstream_spec_read`, `command_test_run`, new detail keys on `role_changed`, the `system` actor on `setting_changed`). Makes T005 pass.
- [x] T017 [P] Add document sends (research G11): `outbox.send(jid, text, { doc })` passes `doc` to the sender; `bot/lib/wa/connection.js` sends `{ document, fileName, mimetype, caption }`; `bot/lib/waService.js` exposes it through `send(jid, text, opts)`. Extend `bot/test/fixtures/fakeBaileys.js` to record documents. Makes T006 pass.
- [x] T018 [P] Add the kinds `unknown_command` and `rate_limited_more` to `bot/lib/wa/msgCounter.js` and its kinds test in `bot/test/unit/msgCounter.test.js`.
- [x] T019 Create `bot/lib/gateway/catalogStore.js` (the only SQL for the catalog tables, `execute` only, `x` per call like `teamStore.js`; includes the day-count query of research G7 against `alphabot_audit.audit_log`) and `bot/test/helpers/fakeCatalogStore.js` (same interface in memory, same unique keys, cascades and `RESTRICT`, `snapshot()`/`restore()`). Fake and real behave the same on the cases T007 lists.
- [x] T020 Create `bot/lib/gateway/executor.js` (research G1): `get(url, { timeoutMs, maxBytes, fetchImpl })` with no method parameter, `redirect: 'error'`, `AbortSignal.timeout`, a streamed body cancelled at 1,048,576 bytes, headers `Accept: application/json` only; results `{ ok, status, text }` or `{ ok: false, why: 'timeout' | 'upstream' | 'too_large' | 'bad_data' }`. It also holds the device guard and the global semaphore (research G6) in `BoundedMap`s with the caps in data-model.md "In-memory structures": `acquireDevice(key, live)` refuses at once with the seconds to wait, a `live_device` call leaves a 10 s cooldown, `withSlot(fn)` allows 4 calls in flight and waits at most 5 s with at most 50 waiting; every release is in a `finally`. Constitution II requires these on every run, so they ship with the first run path. Makes T009 pass.
- [x] T021 [P] Add `UPSTREAM_HOST` to `bot/lib/config.js` (optional, a private IPv4 literal, default `10.49.39.144`, invalid → startup error naming the variable only) and to `../.env.alphabot.example` (placeholder value) with a test in `bot/test/unit/config.test.js`.

**Checkpoint**: schema, safety modules, audit rules, store, executor, document sends and fakes are in place and tested.

---

## Phase 3: User Story 1 - Staff run a lookup from WhatsApp (Priority: P1) 🎯 MVP

**Goal**: a granted command runs against its upstream and replies; refusals and failures are friendly, audited and bounded.

**Independent Test**: with one catalog command granted to a role, send it from a number of that role and check reply text, audit record, ref and the one request the fake `fetch` saw; send it from a role without the grant and check nothing was fetched.

### Tests for User Story 1 ⚠️

- [x] T022 [US1] Write `bot/test/helpers/gatewayApp.js` (a linked service on `waHarness` with `fakeCatalogStore`, `fakeFetch`, a fake clock, one upstream, a handful of commands and two roles) and the functional test `bot/test/unit/gw-us1-run.test.js` for spec US1: success reply for `olt version olt-kl-01` with the listed spelling used upstream and one `command_ok` record (request ref `Q-`, command, params string, bytes, sha256, no body); missing value → usage reply and one `command_denied` `usage`; upstream 500, timeout and invalid data → the friendly reply with a `Q-` ref, no upstream text, one `command_error`; a role without the grant → not-allowed reply, nothing fetched, `command_denied`; a non-command message → the feature 002 notice (now mentioning `MENU`) and no audit record; a user suspended or expired after the catalog was read gets feature 002's reply and the gateway is not reached; the same incoming id twice runs once; an audit insert failure → the friendly reply with no data; captured log lines and audit records contain no device name, number, staff ID, secret, upstream text or message text.

### Implementation for User Story 1

- [x] T023 [P] [US1] Create `bot/lib/gateway/formatter.js` (research G11): `format(json|text, output)` for `kv`, `table` (monospace block, columns from data-model.md `commands.output`, 200 rows) and `raw`; `empty` answers become `No data found.`; returns `{ text, kind: 'text'|'csv' }`. The attachment decision is added in T030.
- [x] T024 [US1] Create `bot/lib/gateway/catalogService.js` read side (research G9): `snapshot()` (immutable view: keywords map sorted longest first, commands, upstreams, grants by role; dropped by writes and after 60 s), `matchKeyword(text)` per research G4, `grantedFor(roleId)`, `getCommand(id)`; uses the store from T019.
- [x] T025 [US1] Create `bot/lib/gateway/commandService.js` (research G5, steps 1, 5 to 7 and 9 to 11; step 8, the answer cache, is T051): `handle(user, text, ref)` returns `null` for a non-command; otherwise checks enabled and granted state, parses and validates values with `params.js` (canonical forms), builds the URL with `template.js` from the upstream base, re-checks the denylist on the built path, takes the device guard and a call slot from `executor.js`, calls `executor.get` with the command's timeout, parses JSON, redacts with `redactValue`, formats, redacts text, writes the one audit record (data-model.md "Audit events", `Q-` ref via `newRef('Q')`) **before** the reply is returned, and maps every failure to the friendly reply. Honour data-model.md `commands.timeout_s` and `commands.live_device`.
- [x] T026 [P] [US1] Add to `bot/lib/wa/messages.js` the command texts in `en` and `ms`: usage with example, bad value, not allowed, friendly error with ref, no data, the device-busy reply and the notice's `Send MENU` ending (contracts/whatsapp.md "Replies").
- [x] T027 [US1] Wire it: `createDirectHandler` in `bot/lib/wa/router.js` calls `gateway.handle` in the active-user path after STOP/START and LANG and before the notice (contracts/whatsapp.md "Precedence"), counting `unknown_command`; `bot/lib/wa/flows.js` builds the gateway and passes it; `bot/server.js` creates the catalog store and passes it. Makes T022 pass (Min runs it).

**Checkpoint**: a granted command works end to end against the fakes.

---

## Phase 4: User Story 2 - `MENU` lists only what the user may run (Priority: P1)

**Goal**: `MENU` and `BANTUAN` show exactly the role's enabled commands, in the user's language.

**Independent Test**: two roles with different grants send `MENU`; each gets its own set; disabling a command removes it at once.

### Tests for User Story 2 ⚠️

- [x] T028 [US2] Write `bot/test/unit/gw-us2-menu.test.js` for spec US2: `MENU` per role grouped by upstream with examples; `BANTUAN` with `LANG BM` descriptions; a disabled command or disabled upstream is absent on the next message; an empty role gets the "ask an admin" reply; a menu over 3,500 characters arrives as `menu.txt` with a one-line summary; each `MENU` writes one `command_ok` (command `MENU`) and counts towards the limits' windows once T050 exists.

### Implementation for User Story 2

- [x] T029 [US2] Add `MENU`/`BANTUAN` to `bot/lib/gateway/commandService.js` (research G4: built in, reserved) and the menu texts to `bot/lib/wa/messages.js`.
- [x] T030 [US2] Add the attachment decision to `bot/lib/gateway/formatter.js` (over 3,500 characters → `{ attachment: { name, mime, text } }`, `.csv` for tables, redacted before it becomes bytes) and make `commandService` send replies and attachments through `wa.send(jid, caption, { doc })`. Makes T028 pass.

**Checkpoint**: staff can discover and run commands.

---

## Phase 5: User Story 3 - The gateway can only read, and never leaks (Priority: P1)

**Goal**: the safety invariants hold for every path a command can take.

**Independent Test**: `gw-us3-safety` plus the suites from phase 2 pass; nothing a user or admin types can change the method, host, path or leak a secret.

### Tests for User Story 3 ⚠️

- [x] T031 [US3] Write `bot/test/unit/gw-us3-safety.test.js` for spec US3: every request the fake `fetch` sees is a GET to the upstream's base address plus the template; a catalog row with a hard-denylisted path (inserted directly into the fake store) is refused at run time with `blocked_path` and nothing fetched; a soft path (`raw`, `current-config`) is refused unless `commands.allow_sensitive_path` is set; a command with an `iface` parameter is refused while `allow_iface` is 0; a redirect answer is an error; planted secrets in the upstream JSON and text come back as `••••` in the reply, the attachment and the audit never holds the body; user text can't choose a host (`http://evil`, `@`, `\\`); one call per device (a second request for the same device is refused at once with `device_busy` and a `denied` record, nothing fetched), the 10 s cooldown after a `live_device` call, no lock for a command without a device parameter, and the global limit of 4 with a 5 s wait then the friendly busy reply (constitution II).
- [x] T032 [US3] Extend `bot/test/unit/gw-redact.test.js` with the all-paths part: through the harness, a planted secret in a registration reply, a LANG reply, a team message, a MENU, a command reply, a table and an attachment never leaves the bot unredacted (the admin test run is covered in T044).

### Implementation for User Story 3

- [x] T033 [US3] In `bot/lib/wa/flows.js` wrap the `send` given to every handler and to the team sender so all outbound text passes `redactText` (research G8); keep the sender's own call.
- [x] T034 [US3] In `bot/lib/gateway/commandService.js` enforce the soft class and the `allow_iface` gate at run time (data-model.md `commands.allow_sensitive_path`; `settings.allow_iface` read from the store, cached 60 s in the snapshot). Makes T031 and T032 pass.

**Checkpoint**: the P1 stories are complete; the gateway is safe and usable with a catalog from code or the fake store.

---

## Phase 6: User Story 4 - Admins manage the catalog and who may run what (Priority: P2)

**Goal**: owners and admins manage upstreams, commands, keywords, value lists and role grants on the dashboard; the seed gives a starting catalog; nothing is granted until an admin does it.

**Independent Test**: create a command on the dashboard, grant it to a role, run it from WhatsApp; disable it and it stops at once; an auditor can't save.

### Tests for User Story 4 ⚠️

- [x] T035 [US4] Write `bot/test/unit/gw-us4-catalog.test.js` for spec US4 through HTTP (`teamsApp`-style helper extended in `gatewayApp.js`): create, edit, enable, delete a command; keyword and alias uniqueness regardless of case and the reserved words (data-model.md `command_keywords.keyword`); the denylist and `forbidden_port` refusals on save; creating or enabling a command with an `iface` parameter is refused with `iface_off` while `allow_iface` is 0; an auditor sees the list and every write is refused with 403 and a `denied` record; a change applies to the next WhatsApp message with no restart; an edit during a run does not affect that run; deleting an upstream with commands is `in_use`; value lists (500 items, `in_use`); grant-all-of-an-upstream writes one `role_changed` with the count; every success writes exactly one record in the change's transaction.
- [x] T036 [P] [US4] Write `bot/test/unit/gw-seed-contract.test.js` (constitution VIII): every seed command in `bot/seed/commands.json` has a path and parameters that exist in the 5505, 5507 or 5514 fixture as a `GET`; none matches the hard denylist; the soft ones and the 8 `iface` commands are disabled; `AGG HW CONFIG` and `METRO HUAWEI CONFIG` are disabled; the file has 26 commands and 3 upstream names; seeding twice adds nothing; a deleted seed command does not return; nothing is granted.

### Implementation for User Story 4

- [x] T037 [US4] Add the write side to `bot/lib/gateway/catalogService.js`: create, edit, enable, delete commands (data-model.md `commands.path_template`, `commands.description_en`, `commands.description_ms`, `commands.example`, `commands.params`, `commands.output`, `commands.cache_ttl_s`, `commands.version` bumped on every edit; an `iface` parameter is refused with `iface_off` while `allow_iface` is 0, FR-015a; `command_keywords.keyword` and `command_keywords.is_primary` checked in the transaction), upstreams (data-model.md `upstreams.name`, `upstreams.base_url` through `upstreamUrl.parse`), value lists (data-model.md `value_lists.name`, `value_list_items.value`, 500 items with the row locked), `grantRole`/`setRoleCommands`/`grantUpstream`; each change commits with its audit record and drops the snapshot. Makes T035 pass.
- [x] T038 [P] [US4] Create `bot/seed/commands.json` (research G10): `version: 1`, the 3 upstream names with ports, the empty value list `AGG-HOSTS`, and the 26 commands with EN and BM descriptions, examples, templates, parameters, output settings and the enabled flags the research lists.
- [x] T039 [US4] Add `seed()` to `catalogService` and call it at start in `bot/server.js` (research G10): one transaction, one system `command_changed` (`change: seeded`, counts), the `catalog_seed_version` marker; no grants. Makes T036 pass.
- [x] T040 [US4] Add the routes of contracts/admin-api.md for commands, upstreams, value lists and role grants to `bot/lib/http.js` with the auth levels listed there (`writer` events as the contract names them).
- [x] T041 [P] [US4] Add the Commands tab to `bot/admin/app.html` and create `bot/admin/js/commands.js`: command list and editor (keywords, upstream, template, parameters, output, flags), upstreams, value lists; `textContent` only, literal Tailwind classes, auditors read-only; add the tab to `bot/admin/js/app.js`.
- [x] T042 [P] [US4] Extend `bot/admin/js/roles.js` and the Roles panel in `bot/admin/app.html`: a commands column with counts, a checklist editor, and the "grant all of an upstream" action.
- [x] T043 [P] [US4] Add `set-flag allow_iface 0|1` to `bot/cli.js` (operator, writes a system `setting_changed`, refuses any other setting name) with tests in `bot/test/unit/cli.test.js`.

**Checkpoint**: P1 + P2 catalog stories complete; this is the deployable MVP (US1 to US4).

---

## Phase 7: User Story 5 - Import from an API description and test a command (Priority: P2)

**Goal**: admins pre-fill commands from an upstream's description and test them with the same safeguards.

**Independent Test**: import a safe endpoint (pre-filled, disabled), see a denylisted one hidden, test-run a seed command and compare with WhatsApp.

### Tests for User Story 5 ⚠️

- [x] T044 [US5] Write `bot/test/unit/gw-us5-import.test.js` for spec US5 through HTTP with `fakeFetch` serving a fixture: the spec read is one GET of `<base>/openapi.json`, lists only GET operations that pass the hard denylist and reports the hidden count; the page gets only path, method, summary and parameter names and types; an unreadable description gives the friendly message and `upstream_spec_read` with `error`; a test run uses the same validation, denylist, device guard, limits and redaction as WhatsApp (a planted secret in the answer comes back as `••••`), ignores the answer cache, returns the WhatsApp text, writes one `command_test_run`; an auditor is refused and audited.

### Implementation for User Story 5

- [x] T045 [US5] Add `readSpec(actor, upstreamId)` and `testRun(actor, commandId, values)` to `bot/lib/gateway/catalogService.js`/`commandService.js` (the test run shares the run path of T025, with no answer cache and no user limits).
- [x] T046 [US5] Add `POST /api/upstreams/:id/spec` and `POST /api/commands/:id/test` to `bot/lib/http.js` per contracts/admin-api.md. Makes T044 pass.
- [x] T047 [P] [US5] Add the Import and Test run panels to `bot/admin/js/commands.js` and `bot/admin/app.html`: endpoint picker pre-filling the editor (saved disabled), a values form and the result as plain text.

**Checkpoint**: admins can build and check commands without a release.

---

## Phase 8: User Story 6 - Limits protect staff, devices and the bot (Priority: P2)

**Goal**: minute and day limits, the answer cache, and attachments over the size limit. The device guard, 4 calls in flight and the caps (spec US6 scenarios 3 to 5) are built in T020 and T025 and tested in T009 and T031, because constitution II needs them on every run.

**Independent Test**: go over a limit and see the wait reply and record; two requests for one device in parallel; a long answer arrives as a file; restart keeps the day count.

### Tests for User Story 6 ⚠️

- [x] T048 [US6] Write `bot/test/unit/gw-us6-limits.test.js` for spec US6: 10 a minute and 150 a day defaults; a role's override replaces the default for the user's other commands; a command with its own limit (higher or lower than the default) is counted only against that limit and does not use up the user-wide count; the lower applies when role and command both set one for it; the answer cache (FR-028): a second identical request within `commands.cache_ttl_s` makes no call and the audit says `cached`, an edit or role change takes effect at once, never served to a user who lacks the grant; one `rate_limited` record per user and scope until the window ends (the day stop lasts to 00:00 UTC+8, not 2 minutes) with later messages in `rate_limited_more`; the day count read from the audit and unchanged after a simulated restart while the minute window starts empty; a 1 MB cap reply; attachment at 3,500 characters; `.csv` for tables.
- [x] T049 [P] [US6] Write `bot/test/unit/gw-bounds.test.js` (constitution VIII, SC-007): each structure of data-model.md "In-memory structures" stays within its cap and evicts on TTL; after a simulated restart no window, lock, cache or snapshot survives and nobody gains access.

### Implementation for User Story 6

- [x] T050 [US6] Create `bot/lib/gateway/ratelimit.js` (research G7): minute windows in `BoundedMap`, the day count through `catalogStore`, `limitsFor(role, command, defaults)` using data-model.md `roles.rate_per_min`, `roles.rate_per_day`, `commands.rate_per_min` and `commands.rate_per_day` and the rule in research G7 (a command with an override has its own counter; the user-wide day query excludes those keywords), and the notice kept until the window ends. Whole-number ranges are those in data-model.md "Changes to existing tables".
- [x] T051 [US6] Add the answer cache (FR-028, research G7) to `bot/lib/gateway/commandService.js`: a `BoundedMap` of 200 entries keyed `commandId:version:values` (data-model.md `commands.cache_ttl_s`, `commands.version`), filled by successful runs and used only after the role, state, value and denylist checks, bypassed by the admin test run, dropped when the command or upstream changes; the audit record gets `cached: true` on a hit.
- [x] T052 [US6] Integrate T050 and T051 into `bot/lib/gateway/commandService.js` in the order of research G5 (steps 3, 4 and 8), count `rate_limited_more`, add the `rate_limited` replies to `bot/lib/wa/messages.js`.
- [x] T053 [P] [US6] Add the limit fields: `roleService` accepts `ratePerMin` and `ratePerDay` (data-model.md `roles.rate_per_min`, `roles.rate_per_day`), `settingsService` and `GET/POST /api/settings/limits` in `bot/lib/http.js` for the two defaults, and the fields on the Roles and Settings tabs (`bot/admin/js/roles.js`, `bot/admin/js/settings.js`, `bot/admin/app.html`); the command form gets its two fields (data-model.md `commands.rate_per_min`, `commands.rate_per_day`); the accepted ranges are those in data-model.md "Changes to existing tables". Makes T048 and T049 pass.

**Checkpoint**: the gateway is protected against floods and device pile-ups.

---

## Phase 9: User Story 7 - Lookups and help for typos (Priority: P3)

**Goal**: values from lists get suggestions; endpoint lists are cached.

**Independent Test**: a misspelled OLT name gets close names; a failing list endpoint fails closed; the cache avoids a second call.

### Tests for User Story 7 ⚠️

- [x] T054 [US7] Write `bot/test/unit/gw-us7-lists.test.js` for spec US7: a near-miss name replies with up to 5 closest names and writes `command_denied` `unknown_value`; a list endpoint failure gives the friendly reply and nothing unvalidated is sent; a second request within 10 minutes makes no list call; a value list and a fixed list behave the same; usage line on a wrong count.

### Implementation for User Story 7

- [x] T055 [US7] Add the endpoint source to `bot/lib/gateway/params.js`/`commandService.js` (list fetched through `executor.get` from the same upstream, string extraction by `field`, cached 10 minutes in a `BoundedMap` of 100 lists) and closest-name suggestion (edit distance, 5 results, case-insensitive); add the `unknown_value` text to `bot/lib/wa/messages.js`. Makes T054 pass.

**Checkpoint**: all seven stories complete.

---

## Phase 10: Polish & Cross-Cutting Concerns

- [x] T056 [P] Extend `bot/test/unit/leak-scan.test.js` (each story's functional test already asserts no leak for its own flow; this adds the whole set) with every new log line (`command Q-… ok|denied|error`, catalog changed, seeded, list failures, spec read failures) and planted device name, number, staff ID, secret, upstream text and message text; nothing appears.
- [x] T057 [P] Extend `bot/test/unit/audit-content.test.js` with every flow in `bot/test/helpers/gatewayApp.js`: no reply text, response body, redacted value, name, number or staff ID in any record; `params` holds only validated values.
- [x] T058 [P] Confirm `bot/test/unit/no-raw-query.test.js` still covers the new files (no `query()` in `lib/gateway/`, `cli.js`, tests of app code) and add the gateway folder to its list if it names folders.
- [x] T059 [P] Update docs: `CLAUDE.md` (Status line, Commands section, feature 004 test list, the `iface` exception already in the URL rule), `docs/PLAN.md` ("As built after feature 004": migration 007, events, seed list, the starting-grants and limit-editing decisions agreed by Min's review), `../.env.alphabot.example` and the root `../DEPLOY.md` (`UPSTREAM_HOST`, first grants).
- [x] T060 Syntax-check every new or changed file on the host Node with the rewriting helper used for feature 003 (the host is Node v12; the agent cannot run the tests); report any file the helper can't read.
- [x] T061 (Min runs) Unit tests in the `node:22` container: command in quickstart.md §1. Expect `# fail 0`; paste the summary. Fix any failure the agent can reproduce from the output. Passed 2026-12-09: 396/396.
- [x] T062 (Min runs) DB tests: `bot/test/db/run.sh` (no sudo), quickstart.md §2. Expect `# fail 0`. Passed 2026-12-09: 60/60.
- [x] T063 Re-check every row of plan.md's Constitution Check against the code ("As built" block in plan.md), list the deviations, and run `/speckit-analyze` once more before the operator tasks.

---

## Phase 11: [OPERATOR] (Min runs these; the agent prepares and never runs them)

- [x] T064 [OPERATOR] Build and migrate: contracts/operator.md §1 (`sudo docker compose build alphabot`, `sudo docker compose run --rm alphabot-migrate`; expect `applied 007_commands`).
- [x] T065 [OPERATOR] Environment and deploy: contracts/operator.md §2 and §3 (`UPSTREAM_HOST` in `.env.alphabot` if different from the default; `sudo docker compose up -d alphabot`); `docker logs` shows the catalog seeded once (26 commands, 3 upstreams); `/healthz` OK.
- [x] T066 [OPERATOR] First grants: contracts/operator.md §4 (check the Commands tab, grant an upstream to `STAFF`, fill `AGG-HOSTS`, send `MENU`).
- [x] T067 [OPERATOR] Quickstart §3 steps 1 to 10 on the server; tick this task only when all pass.
- [x] T068 [OPERATOR] When ready for the interface commands: contracts/operator.md §5 (`node cli.js set-flag allow_iface 1`, then enable each of the 8 interface commands after a test run), and confirm `AGG HW CONFIG` and `METRO HUAWEI CONFIG` output is redacted before staff get them. Closed by Min 2026-12-09 without the other tests: `allow_iface` is 1 and only AGG HW IPINT was test-run (25GE2/0/12 works after the iface pattern fix). The other 7 interface commands and the redaction check of AGG HW CONFIG and METRO HUAWEI CONFIG were not tested; keep those disabled until they are.

---

## Dependencies and order

- Phase 1 → Phase 2 → stories. Inside phase 2, the tests T002 to T007 and the helper T008 first (all parallel), then T009 (needs T008), then the implementation T010 to T021 (T019 needs T010; T020 makes T009 pass; the rest are parallel).
- US1 needs Phase 2. US2 needs US1 (shares `commandService`). US3 needs US1. **US4 needs US1** (grants and the catalog read path) and is the last step before the first deploy. US5 needs US4. US6 needs US1 (and US4 for the limit fields on the Roles and Settings tabs). US7 needs US1.
- Within a story: test first, then modules, then wiring.
- Phase 10 after the stories; Phase 11 after Min's test runs (T061, T062) pass and T063 reports no violation.

## Parallel opportunities

- Phase 2 tests T002 to T008 together (then T009); modules T011 to T018 and T021 together (different files).
- US4 UI tasks T041, T042 and T043 together once T040 exists; T038 any time after T001.
- After US1, US3 and US7 can proceed in parallel with US2; US5 and US6 can proceed in parallel once US4's catalog service exists.

## Implementation strategy

1. **MVP**: Phases 1 to 6 (US1 to US4). That is the first deployable cut: staff can run commands, the catalog is manageable, nothing is granted until an admin does it, and every run already passes the constitution II limits (the device guard, 4 calls in flight, the caps), because they are in T020 and T025.
2. Then US5 (import and test run), US6 (per-user limits and the answer cache; the minute and day limits should be in place before real staff load, so ship US6 in the same release unless Min says otherwise), then US7.
3. Deploy once after T063; run quickstart §3 on the server before telling staff.

## Notes on citations

Constrained fields from [data-model.md](data-model.md) are cited where they are implemented: the migration (T010), the services (T037, T050, T053), the validators (T012, T014) and the formatter (T023). Constraints are not restated here; the data model is canonical.
