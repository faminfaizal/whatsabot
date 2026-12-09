# Research: Command Gateway

Decisions for feature 004. Each: Decision, Rationale, Alternatives. Facts about the upstreams come from their own `/openapi.json` (read 2026-12-09 for 5505, 5507 and 5514; the other ten are fetched at T001).

## G1. HTTP client and request rules

**Decision**: the built-in Node 22 `fetch`, wrapped in `executor.js`, which exposes only `get(url, { timeoutMs, maxBytes })`. The method is not a parameter, so no other method can be sent. Options: `redirect: 'error'`, `AbortSignal.timeout`, headers `Accept: application/json` only, no cookies, no body. The body is read as a stream and cancelled once 1 MB (1,048,576 bytes) has arrived; the call then counts as "too large". Tests inject a fake `fetch`.

**Rationale**: no dependency (IX). A redirect is the one way a validated URL could end up somewhere else, so it is an error. A method-less API makes the "GET only" rule hold by construction, and a test asserts the executor has no code path that passes a method.

**Alternatives**: `axios` (new dependency, follows redirects by default); `undici` directly (no gain over built-in `fetch`).

## G2. Path denylist

**Decision**: `denylist.js` exports `check(path)` → `{ ok } | { ok: false, term, soft }`. It lower-cases the path, splits on `/`, and for each segment compares tokens (split on `-`, `_`, `.`) and compound terms:
- **Hard** (never allowed): tokens `delete`, `refresh`, `password`, `passwd`, `credential`, `credentials`, `cut`, `shutdown`; compounds `mac-delete`, `flush-sn`, `release-sn`, `no-shutdown`.
- **Soft** (off unless the command has `allow_sensitive_path` set by an owner or admin, audited): token `raw` (so `raw/…` and `display-ont-version-raw` both match) and compound `current-config`.
- The check runs on the template when a command is saved or imported, and on the built path at run time. Placeholders are removed before checking (`{hostname}` never matches).
- Token matching, not substring, so `execute` or `cutover` are not mistaken for `cut`.

**Facts checked against the three specs**: matched as expected are `delete-ont/*` (including its `GET …/preview` and `GET …/raw`), `…/refresh/{status_type}`, `…/release-sn/…`, `…/ont-password/…`, `…/summary-with-password/…`, `…/by-password/…`, `…/find-by-password/…`, `…/raw/lineprofile/…`, `…/display-ont-version-raw/…` and `…/current-config/…`. Not matched, and so needing the admin's judgement: `agghw/cc-interface` (its summary says "Display Current Configuration Interface"). Seeds `AGG HW CONFIG` and `METRO HUAWEI CONFIG` therefore start **disabled** (off by default, as II asks for current-config).

**Rationale**: the constitution lists terms, not a regex, and a token rule is testable per term. The fixtures test (G13) takes every operation in all 13 specs, runs the check on its path, and compares with an expected list kept next to the fixture, so a new upstream endpoint with a dangerous name is caught when a spec is refreshed.

**Alternatives**: one big regex (matches inside words, hard to read); an allowlist of known-safe paths only (safer but it makes the Import feature useless and every new endpoint a code change; the upstream base plus the admin's own review plays that role).

## G3. Parameter types, URL building, and the `/` question

**Decision**:
- `template.js` parses a path template such as `/api/ont/huawei/{hostname}/ont-info/{frame}/{slot}/{port}/{ont_id}` plus a list of query parameter names. Placeholders must be whole segments. The built path is `base_url` (no trailing slash) + the template with each placeholder replaced by `encodeURIComponent(value)`, then `?name=value` pairs encoded the same way.
- `params.js` types, all checked after one global pre-check (reject `..`, `/`, `\`, `%`, `?`, `#`, whitespace, control characters, NUL, anything over `maxLength` default 64):
  - `list`: the value must equal an entry of a fixed list, a named value list, or an endpoint list, compared case-insensitively; the **canonical entry** is what is sent, never the typed text.
  - `int`: `^\d{1,9}$` within `min` and `max` (default 0 to 1,000,000).
  - `name`: preset patterns only, no free regex from an admin: `word` (`^[A-Za-z0-9_-]{1,40}$`), `host` (`^[A-Za-z0-9.-]{1,64}$`, no leading dot or `..`).
  - `iface`: an interface name. Accepted only by `^[A-Za-z][A-Za-z0-9-]*\d+(?:/\d+)*(?:\.\d+)?$` (the pattern the Metro Huawei upstream itself publishes, 80 characters at most) or the Nokia form `^\d+(?:/\d+){2,3}$`. It is parsed into `{ name, numbers, sub }` and rebuilt from those parts; the raw text is never used.
- Frame, slot, port and ONT id are four `int` parameters (`ONT INFO <olt> <frame> <slot> <port> <ont>`), so the AMCC commands contain no `/` at all.
- `upstreamUrl.js` accepts a base URL only if: scheme `http` or `https`; host an IPv4 literal in 10/8, 172.16/12 or 192.168/16 (no names, so no DNS rebinding); no credentials, path, query or fragment; port 1 to 65535 and not one of 5501 to 5504, 5506 and 5515.

**The constitution question (resolved 2026-12-09)**: principle II said a value containing `/` MUST be rejected. The `iface` type is the only one that accepts one, and only after the strict parse above. Interface names such as `GigabitEthernet0/0/1` (Huawei metro and AGG) and `1/1/1` (Nokia) always contain `/`, and the upstreams take them as one query value, so refusing them would make 8 of the 26 seed commands impossible (`AGG HW CONFIG`, `AGG HW IPINT`, `AGG ZTE IPINT`, `METRO NOKIA PORT`, `METRO NOKIA SERVICES`, `METRO HUAWEI SERVICES`, `METRO HUAWEI MAC-INTERFACE`, `METRO HUAWEI CONFIG`). The `/` here is data inside one encoded query value (`%2F`), never a path separator. Min approved the exception as **constitution v1.2.0** (MINOR, because it adds a permitted case to a MUST); the wording is in principle II and in the PLAN.md amendment. The code ships with the `iface` type gated by the setting `allow_iface` (default 0, set only by the operator), and a test asserts the type is refused while it is 0.

**Rationale**: one narrow, tested exception beats loosening the global rule. Typed `int`s remove the need for `0/1/2` sugar for the AMCC commands.

**Alternatives**: accept `0/1/2` typed as one value for AMCC (needs the same exception); let admins write regexes (ReDoS and weak validation); reject `/` and ask users to type `0-0-1` (the upstream wants the real name and the gateway would have to map back, which is guessing).

## G4. Reading a message: keyword and values

**Decision**: `commandService.match(text)` normalises (NFKC, strip WhatsApp `*_~` wrappers as `LANG` does, trim, collapse whitespace, upper-case for matching), then takes the longest keyword at the start whose words all match whole words. The rest of the words, in order, are the values; their number must equal the command's parameter count (no optional parameters in this feature). Keywords come from the `command_keywords` table, held in the catalog snapshot sorted by word count then length. `MENU` and `BANTUAN` are built in, not in the table, and are reserved (FR-025). Text over 200 characters, or with a control character, is not a command (counted as `unknown_command`).

**Rationale**: multi-word keywords (`OLT VERSION`, `METRO HUAWEI LLDP`) need longest-match, and whole-word matching stops `OLTX` matching `OLT`.

**Alternatives**: first word only as keyword (cannot express `OLT VERSION` versus `OLT BOARD` without more parsing); fuzzy matching (a wrong command would run).

## G5. Order of checks for one message

**Decision**: in `commandService.handle(user, text, ref)`:
1. match; no match → return `null` so the router keeps the feature 002 behaviour (the notice now mentions `MENU`, at most once per 24 h; a message that starts with a known first word but matches no command is counted as `unknown_command` and handled the same way);
2. `MENU`/`BANTUAN` built from the role's grants;
3. minute limits (memory); over → `rate_limited` once per window, else counted;
4. day limit (audit count);
5. command enabled, upstream enabled, role granted, else `command_denied` (`why`: `not_allowed`, `disabled`, `upstream_off`);
6. values validated (count, type, canonical form), else `command_denied` with the usage line (`why`: `usage`, `bad_value`, `unknown_value`);
7. denylist re-check on the built path (`why`: `blocked_path`);
8. answer cache; hit → format and reply;
9. device guard (`why`: `device_busy`), then the global semaphore (waits up to 5 s);
10. one GET; format; redact; reply (text or attachment);
11. one audit record in all cases, written before the reply is sent (`command_ok`, `command_error` or `command_denied`). If the audit insert fails, no data is delivered: the user gets the friendly error with the ref. (The one read-only call may already have been made; nothing from it is kept or shown.)

The user, role and state come from the row feature 002's router already loaded for this message, so a change applies on the next message. Steps 3 and 4 come before 5 so a denied loop cannot write unlimited records.

**Rationale**: the cheap in-memory checks run first, the DB-backed day count only for requests that pass the minute window, and every refusal is cheap and bounded.

**Alternatives**: audit after the reply (a failed audit would leave data delivered without a record, which violates V).

## G6. Device guard and global concurrency

**Decision**: the device key is `<upstream id>:<lower-cased canonical value of the parameter marked as device>`. `deviceGuard.acquire(key, live)` → `{ ok }` or `{ ok: false, waitS }`; it never queues. In flight is held until the call ends; for a `live_device` command a cooldown of 10 s is set at the end. A command with no device parameter takes no device lock. A global semaphore of 4 sits after the guard; a request waits at most 5 s and at most 50 requests wait. Both live in `executor.js`, in `BoundedMap`s (cap 5,000 devices, TTL 60 s). The release is in a `finally`, and an entry that outlives its TTL (a crash path) frees itself.

**Rationale**: the constitution's "one in-flight call per device" covers all commands, not only live ones; refusing at once (clarified) keeps the design queue-free.

**Alternatives**: a per-device FIFO (user waits minutes, unbounded memory); a cooldown for every command (needless for cached DB reads such as `OLT STATUS`).

## G7. Rate limits and bounds

**Decision**: `ratelimit.js`:
- minute: per user and per user+command arrays of timestamps in `BoundedMap` (caps in the plan's table);
- day: `SELECT COUNT(*) FROM alphabot_audit.audit_log WHERE event IN ('command_ok','command_error','command_denied') AND actor_id = ? AND ts >= ?`, where the day starts at 00:00 UTC+8, and `AND command = ?` for a per-command limit. It uses `ix_audit_event_ts`; a user's day is at most 150 rows so the scan is small. A restart changes nothing, because the count is in the audit (V);
- effective limits: a command with its own override is counted only against its own per-user counter, with limit = the lower of its override and the role's override if the role sets one; every other command (including `MENU`) is counted against the user-wide counter, with limit = the role's override if set, else the Settings default. The day query for the user-wide count excludes the keywords of commands that have an override (`AND command NOT IN (…)`, at most about 40 keywords bound as parameters). `MENU` and every recognised command, including refused ones, count; `rate_limited` records do not;
- the `rate_limited` notice and its audit record are written once per user and scope until the window ends (the notice map's TTL is the window; a day stop lasts to 00:00 UTC+8); later messages go to `rate_limited_more`;
- a request that passes the day check while others are in flight can overshoot by at most the minute limit; accepted.
- **Answer cache** (FR-028): per command `cache_ttl_s`, `BoundedMap` of 200 entries (256 KB each), key `commandId:version:values`, filled only by a successful run, read only after the role, state, value and denylist checks, dropped when the command or its upstream changes; the audit record's `cached` detail says when a reply came from it.

**Rationale**: matches the clarified spec and constitution V without a new table or an audit ALTER.

**Alternatives**: a `usage_counters` table (durable duplicate of the audit, drifts from it).

## G8. Redaction

**Decision**: `redact.js` exports `redactValue(json)` and `redactText(text)`. The first walks parsed JSON and replaces the value of any key matching `/pass(word|wd)?|pwd|community|cipher|secret|token|private[-_]?key|api[-_]?key|credential/i` with `••••`. The second runs on every outbound string, replacing `<label> [:=] <value>` pairs for the same labels (to the end of the token or line), and long base64/hex runs that follow such a label. `flows.js` wraps the `send` it gives every handler so **all** outbound text, not only command replies, passes `redactText` (the teams sender's own call stays; it is idempotent). The attachment text is redacted before it is turned into a file.

**Rationale**: a central wrapper makes "on every outbound reply" true by construction, and a test sends a planted secret through every reply path. Key-based redaction on the parsed data catches what text patterns would miss in tables.

**Alternatives**: redact only in `commandService` (the next feature that sends text would forget).

## G9. Catalog storage and the read path

**Decision**: tables in [data-model.md](data-model.md). `catalogService.snapshot()` returns an immutable in-memory view (keywords map, commands by id, upstreams by id, grants by role) built from one read; it is dropped by every catalog write in the same process and rebuilt lazily, with a 60 s TTL as a safety net. A run holds the command object it read, so an edit during a run does not affect it (FR-026). The command row carries a `version` incremented on every edit, used in cache keys.

**Rationale**: one process, so invalidate-on-write is exact and a command change applies on the next message.

**Alternatives**: query MySQL per message (3 to 4 queries on every message from every user, including non-commands).

## G10. Seeding and the starting grants

**Decision**: `seed/commands.json` lists the 3 upstream names with their ports and 26 commands (keywords, EN and BM descriptions, path templates, parameters, output format, flags). At start, if `settings.catalog_seed_version` is below the file's version, `catalogService.seed()` inserts the missing upstreams (base URL = `http://${UPSTREAM_HOST}:<port>`, `UPSTREAM_HOST` from the env file, default `10.49.39.144`) and commands (`INSERT … WHERE NOT EXISTS` by primary keyword), then sets the version, in one transaction with one system `command_changed` record (`change: seeded`, counts). It grants nothing (clarified). A command an admin deleted does not return unless the file's version rises. The 8 commands that use `iface` (which include both config commands) start `enabled = 0`.

**Rationale**: seeding at start needs no operator SQL beyond the migration, is testable against the fixtures, and is deny-by-default.

**Alternatives**: seed rows in the SQL migration (the contract test would have to parse SQL, and path edits become new migrations).

**For Min's review**: PLAN.md lists seed commands but not their starting grants; this feature starts them ungranted. Granting is then one click per upstream and role (FR-027a).

**Seed list** (keyword → path on the upstream, parameters):
- AMCC 5505: `OLT LIST` `/api/olt/huawei/list`; `OLT VERSION|BOARD|LLDP|MAC <olt>` → `/api/olt/huawei/{hostname}/version|board|lldp|mac-address`; `ONT INFO|MAC <olt> <frame> <slot> <port> <ont>` → `/api/ont/huawei/{hostname}/ont-info|mac-address/{frame}/{slot}/{port}/{ont_id}`; `PON SUMMARY <olt> <frame> <slot> <port>` → `/api/interface/huawei/{hostname}/summary/{frame}/{slot}/{port}`. `OLT STATUS` is not seeded: the `status_type` values are not in the API description and listing them would be a guess; an admin can add it with the right list.
- AGG 5507: `AGG HW LLDP|SOFTWARE <host>`, `AGG HW IPINT <host> <if>`, `AGG HW CONFIG <host> <if>` (disabled), `AGG ZTE LLDP|SOFTWARE <host>`, `AGG ZTE IPINT <host> <if>`; hosts from a value list `AGG-HOSTS` that starts empty (clarified: no list endpoint exists).
- Metro 5514: `METRO NOKIA HOSTS|LLDP <host>|PORT <host> <if>|SERVICES <host> <if>|FDB <host> <service>`, `METRO HUAWEI HOSTS|LLDP <host>|SERVICES <host> <if>|MAC-VSI <host> <vsi>|MAC-INTERFACE <host> <if>|CONFIG <host> <if>` (disabled). Host lists come from the upstream's own `hosts` endpoints.

## G11. Output, attachments and the outbox

**Decision**: `formatter.js` takes the redacted JSON (or text) and the command's `output` setting `{ format: 'kv' | 'table' | 'raw', columns?, listField?, title? }`. `kv`: one `key: value` line per top-level field, nested objects flattened as `a.b`, arrays joined with commas. `table`: an array of objects (or `listField` of an object) shown in a monospace block with up to 8 chosen columns (default the first 6 keys) and at most 200 rows. `raw`: the response text. Anything that is not JSON is `raw`. Over 3,500 characters it is a `.txt` (`.csv` for `table`) attachment with a one-line summary. `outbox.send` gains an optional `doc: { buffer, name, mime }`; `adapter` and the Baileys call `sock.sendMessage(jid, { document: buffer, fileName, mimetype, caption })`. The pacing, lanes and the 500-entry cap are unchanged; the buffer is at most about 1 MB and is held only while queued (10 min maximum).

**Rationale**: reuses the paced outbox (a document counts as one send). The response shapes are not in the API descriptions; the formatter is generic and the dashboard's test run lets an admin tune `columns` before enabling a command.

**Alternatives**: a per-command template language (more to build, and a place for injection); sending images (out of scope).

## G12. Audit, logs and refs

**Decision**: new events in `audit.js`:
- `command_ok` (result `ok`; detail `bytes`, `ms`, `status`, `sha256`, `cached`)
- `command_error` (`error`; `why`: `timeout`, `upstream`, `too_large`, `bad_data`, `attachment`, `audit`)
- `command_denied` (`denied`; `why`: `not_allowed`, `disabled`, `upstream_off`, `usage`, `bad_value`, `unknown_value`, `blocked_path`, `device_busy`)
- `rate_limited` (`rate_limited`; `scope`: `minute`, `day`, `command_minute`, `command_day`)
- `command_changed`, `upstream_changed` (admin; `change` text from a fixed set, counts)
- `upstream_spec_read` (admin; `ok` or `error`)
- `command_test_run` (admin; `ok`, `error`, `denied`)
- existing `role_changed` gains detail keys `commands`, `upstream` for grants.

User events use actor `U-<id>`, the request ref `Q-XXXXXX`, `command` (the primary keyword), `params` (the validated values as the JSON string written) and `upstream` (the upstream id). Admin events use the admin's `A-` ref. No reply text, response body or redacted value is stored; `sha256` is of the final reply text. Logs: `command Q-… ok|denied|error 123ms 4096B` and `catalog changed A-…` only; phones are never logged here. The new `unknown_command` count joins the daily `msg_summary`.

**Rationale**: matches PLAN §5 and the clarified spec; `ix_audit_event_ts` serves the day count.

## G13. Tests (VIII)

**Decision**: functional tests per story on `waHarness` with a `gatewayApp` helper (a linked service, the catalog fake store, the fake `fetch`, a fake clock), plus the required suites:
- `gw-denylist-fixtures`: every operation in all 13 fixtures is checked; each destructive or secret path is refused when saved, imported and run;
- `gw-params-injection`: every injection value for every type, plus `iface` shapes;
- `gw-redact`: a planted secret through every outbound path, attachments and the admin test run;
- `gw-bounds`: each in-memory structure's cap and TTL, and the state after a simulated restart;
- `gw-seed-contract`: every seed path and parameter exists in the 5505, 5507 and 5514 fixtures, and none matches the hard denylist;
- extensions of `leak-scan`, `audit-content` and `no-raw-query`;
- DB: `commands.test.js` (uniqueness across keywords and aliases, the grant FK, the day-count query under the real index).
Per Min's preference these are functional tests of each story, not many small unit tests. Min runs them (the agent cannot run Docker).

## G14. Dashboard

**Decision**: one Commands tab (visible to all roles; auditors read-only) with four panels: Commands (list, edit, enable, grants), Upstreams, Value lists, and Import and test run. The Roles tab gains a commands column, the bulk "grant all of an upstream" action and the two limit fields; the Settings tab gains the two default limits. Strings from the catalog and upstreams are shown with `textContent`; the API description is parsed on the server and only a fixed set of fields (path, method, summary, parameter names and types) is sent to the page.

**Rationale**: mirrors the Teams tab's structure and the auditor rules of features 002 and 003.
