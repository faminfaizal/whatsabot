# Feature Specification: Command Gateway

**Feature Branch**: `main` (no feature branch created; spec directory `specs/004-command-gateway`)

**Created**: 2026-12-09

**Status**: Draft

**Input**: User description: "Feature 004 command-gateway (MVP step 4, docs/PLAN.md): approved staff query the network APIs (AMCC OLT/ONT on 5505, AGG on 5507, METRO ALPHALAB on 5514) from WhatsApp with text commands such as MENU and OLT VERSION <olt>. Includes the command catalog and upstreams (stored in MySQL), the read-only GET-only executor with a hard path denylist and strict param validation, per-role authorization, per-user rate limits, per-device locks and cooldowns, the formatter (redact all replies, never echo upstream errors, reply with a request ref mapped to the audit row), seed commands, MENU, and the dashboard Commands tab with OpenAPI import and test-run. Follow the security invariants in alphabot/CLAUDE.md and the constitution. Phase 2 natural-language/LLM is out of scope."

## Actors

- **Staff user**: an approved user with access (feature 002: `ACTIVE`, access not expired). Has one role. Sends text commands from WhatsApp.
- **Admin**: signs in to the dashboard (feature 001). Owners and admins manage the command catalog, upstreams and which roles may run which command; auditors can only look.
- **Gateway**: the bot itself. Reads a command from a message, checks the sender's role, validates every value, makes one read-only call to an allowlisted upstream and turns the answer into a reply.
- **Upstream**: one of the internal network APIs (OLT/ONT, aggregation, metro). Unauthenticated, and some of its calls change devices or return secrets, which is why the gateway sits in front of it.

## Clarifications

### Session 2026-12-09 (clarify, answers taken as the recommended option by the agent, to be confirmed by Min at review)

- Q: Is a `MENU` request audited one by one, or only counted in the daily summary? → A: Audited one by one as a command (`command_ok`, command `MENU`), because the constitution's summary exception covers only messages that are not commands; it also counts towards the user's limits (FR-010, FR-021, FR-032).
- Q: Which roles may run the seeded commands on the first deployment? → A: None. Seeded commands start enabled but granted to no role, so access is deny-by-default; an admin grants them from the Commands tab, with a one-step "grant all commands of one upstream to a role" (FR-027, FR-027a, Assumption A2).
- Q: Where are rate-limit overrides edited, and can they raise a limit? → A: Defaults live on the Settings tab. A role's limits are edited on the Roles tab and a command's on the Commands tab. An override replaces the default for its scope and may be higher or lower. A command with its own limit is counted only against that limit; a role's limit replaces the default for every other command; when a role and a command both set one for the same command, the lower applies (FR-021).
- Q: How are the allowed values of a parameter kept when the upstream has no list endpoint (the AGG hosts)? → A: As a named value list on the Commands tab that any number of commands can use, edited by owners and admins and audited (FR-023, FR-023a, Assumption A4).
- Q: What happens to a second request for a device that is busy or cooling down? → A: It is refused at once with a "device busy, try again in N seconds" reply; there is no waiting queue per device. Only the global limit of 4 calls lets a request wait briefly (FR-019, FR-019a).

### Session 2026-12-09 (second clarify pass, same basis)

- Q: Which audit result does a command refused before it reaches the upstream (wrong value, missing value, role, denylist, disabled, device busy) get? → A: `denied`, with the reason in the detail. `command_error` is only for a call that started and failed (timeout, upstream error, too large, attachment failure), so the two are never mixed (FR-032).
- Q: How can an interface name such as `GigabitEthernet0/0/1` be accepted when any value containing `/` must be rejected? → A: Only through the typed interface-name value: its strict shape is parsed into parts and rebuilt by the gateway as an encoded query value, never in a path. Frame, slot and port are typed as separate whole numbers, so they never contain `/`. Every other type still rejects `/`. Min approved this exception on 2026-12-09 (constitution v1.2.0); the commands that take an interface name start disabled until the operator turns the `allow_iface` setting on (FR-015).
- Q: How is the command keyword told apart from its values (`OLT VERSION OLT-KL-01`)? → A: The longest matching keyword or alias at the start of the message wins; the remaining words are the values, in the order of the command's parameters (FR-001).

## Scope

In: the command catalog and upstreams, the gateway that runs a command and formats the reply, `MENU`, the seeded read-only commands for the three MVP upstreams, per-role access to commands, rate limits and device protection, the dashboard Commands tab (catalog editing, OpenAPI import, test run), and the audit records for all of it.

Out: natural-language questions and any LLM (phase 2); the Overview, Activity and Audit tabs (feature 005); any command that changes a device or returns a secret (never, in any phase); upstreams on ports 5501, 5502, 5503, 5504, 5506 and 5515.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Staff run a lookup from WhatsApp (Priority: P1)

A staff member with access sends a command such as `OLT VERSION OLT-KL-01` and gets the answer in the same chat: a short, readable reply (key-value lines or a table in a monospace block). Commands are not case-sensitive and extra spaces are ignored. A command can have aliases and is described in English and Bahasa Melayu; the reply is in the user's language setting (feature 002 `LANG`).

**Why this priority**: this is the reason AlphaBot exists. Without it the bot only registers people.

**Independent Test**: with one seeded command granted to a role, send it from a number holding that role and check the reply text, the audit record and the request ref; send it from a number without the role and check nothing reaches the upstream.

**Acceptance Scenarios**:

1. **Given** an active user whose role may run `OLT VERSION`, **When** they send `olt version OLT-KL-01`, **Then** the bot replies with the version details and writes one `command_ok` audit record that carries the request ref, the command and the result size, not the response body.
2. **Given** the same user, **When** they send `OLT VERSION` with no device, **Then** the reply shows the correct form with an example, nothing reaches the upstream, and one `denied` record with the reason is written.
3. **Given** the upstream is down or slow, **When** the user sends a valid command, **Then** they get a friendly "could not fetch this now" reply with a request ref (like `Q-8F2K1`), never the upstream's error text, and the audit record under that ref holds the technical cause.
4. **Given** a command's role does not include the user's role, **When** they send it, **Then** the reply says they are not allowed (without revealing parameters), nothing reaches the upstream, and a `denied` audit record is written.
5. **Given** an active user sends a message that is not a known command, **When** the router sees it, **Then** it is handled as before (feature 002: a fixed notice, at most once per 24 h, counted in the daily summary) with the notice now pointing at `MENU`.

---

### User Story 2 - `MENU` lists only what the user may run (Priority: P1)

A staff member sends `MENU` (or `BANTUAN`) and gets the commands their role allows, grouped by system, each with a one-line description in their language and an example. Commands they cannot run, or that an admin has switched off, never appear.

**Why this priority**: staff cannot use commands they cannot discover, and the menu is the one place that shows each person their own access.

**Independent Test**: with two roles that have different commands, `MENU` from each lists exactly its own set, in the user's language, and a disabled command disappears at once.

**Acceptance Scenarios**:

1. **Given** a role allowed three commands, **When** the user sends `MENU`, **Then** the reply lists those three, with examples, and nothing else.
2. **Given** a user who set `LANG BM`, **When** they send `BANTUAN`, **Then** the descriptions are in Bahasa Melayu.
3. **Given** a long menu (over about 3,500 characters), **When** it is sent, **Then** it goes as a text attachment, as every long reply does.
4. **Given** a role with no commands (the state of every role after the first deployment, until an admin grants some), **When** the user sends `MENU`, **Then** the reply says no commands are available to their role yet and how to ask an admin.
5. **Given** an admin disables a command on the dashboard, **When** a user sends `MENU` or that command a moment later, **Then** it is no longer listed and no longer runs.

---

### User Story 3 - The gateway can only read, and never leaks (Priority: P1)

Whatever an admin configures and whatever a user types, the gateway sends only read-only requests to the allowlisted upstreams, only to paths built from a command's template, only with validated values, and never shows a secret. Destructive and secret-returning paths (delete, refresh, password, credential, mac-delete, flush-sn, release-sn, cut, shutdown, no-shutdown and similar) are refused even when an admin has configured them. Some calls that look like plain reads change devices (`7-mac-delete`, `flush-sn`), so the method alone is never the safety check.

**Why this priority**: the upstreams have no authentication of their own; this is the only protection the network has.

**Independent Test**: for every destructive or secret path in the committed copies of the upstream API descriptions, configure a command for it and confirm the gateway refuses to save it and, if forced into the catalog, refuses to run it; for each injection value, confirm the request never leaves the bot.

**Acceptance Scenarios**:

1. **Given** an admin tries to save a command whose path matches the denylist, **When** they save, **Then** it is refused with the reason, and a `denied` record is written.
2. **Given** a catalog row that matches the denylist somehow exists (for example loaded from an old backup), **When** a user runs it, **Then** the gateway refuses at run time and nothing reaches the upstream.
3. **Given** a device name such as `../x`, `a/b`, `a%2Fb`, `a?b`, `a#b`, one with a space or control character, or one over its maximum length, **When** it is sent as a value, **Then** it is rejected before any request is made.
4. **Given** an upstream reply that contains a password, community string, key, token or similar, **When** the reply is built, **Then** the value is replaced by `••••`, in every reply the bot sends, including test runs.
5. **Given** a command whose configured method or host differs from "GET to the upstream's own base address", **When** it is saved or run, **Then** it is refused; no text from a user chooses a host, a path or a method.
6. **Given** a reply or an attachment, **When** it is stored in the audit, **Then** only its size and a SHA-256 of it are stored, never its content.

---

### User Story 4 - Admins manage the catalog and who may run what (Priority: P2)

On a new Commands tab, an owner or admin sees the upstreams and commands. They can add, edit, enable and disable a command, choose which roles may run it, and add, edit or disable an upstream from the allowlist. Auditors can read the tab but not change it. A command has a keyword and aliases, English and Bahasa Melayu descriptions, an upstream and path template, parameters (name, where it goes, type, where its allowed values come from, whether it names the device), an output format, a timeout and cache time, optional rate-limit overrides, and a "live device" flag.

**Why this priority**: the seed commands cover the start, but staff needs will change, and admins must be able to adjust without a code release.

**Independent Test**: create a command from scratch on the dashboard, grant it to one role, and run it from WhatsApp; then disable it and check it stops at once. Check an auditor cannot save.

**Acceptance Scenarios**:

1. **Given** an owner or admin, **When** they create a command with a valid upstream, safe path, and parameters, **Then** it is saved, `MENU` shows it to the roles granted, and one `command_changed` record names what changed (not the full text of the command).
2. **Given** two commands, **When** an admin gives them the same keyword or alias (regardless of case), **Then** the second is refused.
3. **Given** an auditor, **When** they open the tab, **Then** they see the catalog without save, enable or delete controls, and the server refuses their writes and audits the refusal.
4. **Given** an upstream address on a forbidden port (5501, 5502, 5503, 5504, 5506, 5515) or one that is not an internal address, **When** an admin adds it, **Then** it is refused.
5. **Given** an admin changes a command, **When** a user runs it a moment later, **Then** the new version is used, without a restart.
6. **Given** an admin deletes or disables an upstream, **When** a user runs one of its commands, **Then** the command fails with the friendly reply and the audit reason says the upstream is off.
7. **Given** a role with no commands, **When** an owner or admin grants it all the enabled commands of one upstream in one action, **Then** `MENU` for that role lists them on the next message and one `role_changed` record is written.

---

### User Story 5 - Admins import from an API description and test a command (Priority: P2)

An admin picks an upstream and the dashboard reads its API description, lists the endpoints (unsafe ones hidden, with the reason on request) and pre-fills a command from the one chosen: path template, parameters and their types. Before enabling a command, the admin can run a **test run** from the dashboard with sample values and see the formatted result, with the same redaction and limits as a real run. Every test run is audited.

**Why this priority**: it turns a day of typing templates into a minute and lets an admin check a command before staff see it.

**Independent Test**: import one safe endpoint and confirm the pre-filled command; import a denylisted one and confirm it is hidden; test-run a seeded command and check the output matches what WhatsApp shows and an audit record exists.

**Acceptance Scenarios**:

1. **Given** an upstream with an API description, **When** an admin opens Import, **Then** safe read endpoints are listed with their path and summary, and destructive or secret ones are not offered.
2. **Given** a chosen endpoint, **When** the admin accepts it, **Then** the command form is pre-filled but not saved until the admin saves it, and it starts disabled.
3. **Given** a command, **When** an admin runs a test with values, **Then** the same validation, denylist, limits and redaction apply as for staff, the result shows how it would look in WhatsApp, and one `command_test_run` record is written.
4. **Given** the upstream's description cannot be read, **When** the admin opens Import, **Then** the page says so without revealing the upstream's raw error, and the admin can still create commands by hand.

---

### User Story 6 - Limits protect staff, devices and the bot (Priority: P2)

A user who sends commands too fast is told to wait, with how long. Two people asking about the same live device at once do not both hit it: the second waits or is told the device is busy. The bot never has more than a few calls to the upstreams in flight at a time, and large replies are sent as attachments.

**Why this priority**: the upstreams reach into live equipment; a loop or a crowd must not turn the bot into a load generator.

**Independent Test**: send commands past the minute limit and see the wait reply and the audit record; fire two live-device commands for one device together and see one runs and the other is held back; send a command with a very long answer and receive it as a file.

**Acceptance Scenarios**:

1. **Given** the default limits (10 commands a minute and 150 a day per user), **When** a user goes over, **Then** the bot replies with how long to wait and writes a `rate_limited` record; a limit set on a role replaces the default for the user's other commands, a limit set on a command applies to that command alone, and the lower applies when both are set for it.
2. **Given** the daily limit is counted from the audit, **When** the bot restarts, **Then** the user's day count is unchanged, while the minute window starts from zero.
3. **Given** a live-device command is running against a device, **When** another request for the same device arrives, **Then** it is refused at once with a "device busy, try again in N seconds" reply (no waiting queue), nothing is sent to the upstream, and after a live-device call ends the same device refuses new requests for 10 seconds with the same kind of reply.
4. **Given** the global limit of 4 calls in flight is reached, **When** more commands arrive, **Then** they wait in order for up to 5 seconds, and if they cannot start in time the user gets the friendly "busy" reply with a ref.
5. **Given** an answer over 1 MB, **When** the gateway reads it, **Then** it stops reading, treats it as too large and replies with the friendly error and a ref; nothing is stored.
6. **Given** a formatted reply over about 3,500 characters, **When** it is sent, **Then** it goes as a `.txt` (or `.csv` for tables) attachment with a one-line summary in the chat.

---

### User Story 7 - Staff can look up values and get help when they type a command wrong (Priority: P3)

When a value must come from a list (for example an OLT name), the bot checks it against the list and, if it is not in it, replies with the closest names (up to five) rather than only "not found". Lists come from a list endpoint or a value list an admin keeps, and endpoint lists are cached for a short time. A command with the wrong number of values replies with its usage line.

**Why this priority**: a typo is the most common error; a good reply saves a round trip, but the command works without it.

**Independent Test**: send a misspelled OLT name and see suggestions; send a command with too few values and see its usage.

**Acceptance Scenarios**:

1. **Given** the OLT list contains `OLT-KL-01`, **When** a user sends `OLT VERSION olt-kl-1`, **Then** the reply says the name is not known and suggests close names.
2. **Given** the list cannot be fetched, **When** a user sends a command that needs it, **Then** the command fails with the friendly reply and a ref, and no unvalidated value is sent upstream.
3. **Given** the list was fetched within its cache time, **When** the next user asks, **Then** no new list call is made.

---

### Edge Cases

- A message that starts like a command but with an unknown keyword (`OLT FOO x`): handled like any other non-command message: the feature 002 notice (now pointing at `MENU`) at most once per 24 h, otherwise counted as `unknown_command` and not audited one by one (feature 002 summary rules apply to messages that change nothing and reach no upstream).
- A command from a suspended, revoked or expired user, or from an unknown number: handled by feature 002 as before; the gateway never runs for them, and a role change or suspension takes effect on the very next message.
- The same message delivered twice by WhatsApp: runs once.
- A user changes language mid-use: descriptions and replies follow the setting; command keywords work in both languages.
- A command is edited while a run is in flight: the run finishes with the version it started with.
- The upstream returns something that is not valid data, or an empty answer: friendly reply with a ref; empty answers get a clear "no data" reply, not an error.
- The upstream answer contains text that looks like a command or instructions: shown as plain text only.
- A device name valid for one command but with a character the template cannot carry safely: rejected, never partially encoded.
- A command reply is large and the attachment send fails: the user gets the friendly error and a ref; the audit record says the attachment failed.
- The bot restarts during a run: the user is not re-answered; locks and cooldowns are gone and limits start from zero for the minute window, never "unlimited", and the day count comes back from the audit.
- A role is deleted or loses its commands: its users see an empty `MENU` and every command is refused.
- The audit database is unavailable: no data is delivered. The user gets the friendly reply with a ref, nothing from the upstream is shown, and the failure is logged by ref (fail closed, as features 001 and 002).
- A group message that is a command: ignored (only the admin group is read, and only for approvals).

## Requirements *(mandatory)*

### Functional Requirements

**Running a command**

- **FR-001**: A message from a user with access that starts with a known command keyword or alias MUST run that command. Matching MUST ignore case and surrounding or repeated whitespace, and MUST accept keywords and aliases in both English and Bahasa Melayu. The longest keyword or alias at the start of the message MUST be taken as the command, and the words after it as its values, in the order of the command's parameters.
- **FR-002**: Commands MUST be run only for a user who is `ACTIVE` with unexpired access, checked at the moment of the message. A role or state change MUST apply to the next message.
- **FR-003**: Before running, the gateway MUST check, in code, that the user's role is allowed the command, that the command and its upstream are enabled, and that each value is valid. An LLM, the message text or the upstream MUST NOT make any of these decisions.
- **FR-004**: A command MUST make exactly one read-only call (or, for a value list, one list call) to its upstream, using only the allowlisted upstream's base address plus the command's path template with validated values filled in.
- **FR-005**: Each reply MUST be in the user's language, formatted for WhatsApp (key-value lines or a table in a monospace block, or raw text, as the command says), and MUST pass through secret redaction before it is sent.
- **FR-006**: A valid command whose upstream call fails, times out, returns too much or returns unusable data MUST get a friendly reply with a request ref (`Q-` followed by five characters). The upstream's own error text, status or address MUST NOT be shown.
- **FR-007**: The request ref in a reply MUST map to exactly one audit record, which holds the command, the result, the status and the failure cause.
- **FR-008**: A command with a missing or wrong number of values MUST get a reply with its usage line and an example, MUST NOT reach the upstream, and MUST write one `denied` record.
- **FR-009**: A message that is not a command MUST keep the feature 002 behaviour (fixed notice at most once per 24 h, otherwise counted), and the notice MUST mention `MENU`.

**`MENU`**

- **FR-010**: `MENU` and `BANTUAN` MUST list only the enabled commands the user's role may run, grouped by upstream, each with a one-line description in the user's language and an example. Each `MENU` request MUST write its own audit record like any other command (it reaches no upstream, but it is a command, not a message that changes nothing), MUST count towards the user's limits, and MUST be answered even when the user has no commands.
- **FR-011**: Seeded and admin-created commands MUST appear in `MENU` only after they are enabled and granted to the role.

**Safety of the gateway**

- **FR-012**: The gateway MUST refuse every method other than GET in code, for every command and every test run.
- **FR-013**: A hard path denylist in code MUST refuse any path containing a destructive or secret term, whatever an admin configured: `delete`, `refresh`, `password`, `credential`, `mac-delete`, `flush-sn`, `release-sn`, `cut`, `shutdown`, `no-shutdown` and similar. A path with a segment named or ending in `raw` (for example `raw/…` or `…-raw`) or containing `current-config` MUST be off by default and need an explicit admin choice that is audited. The denylist MUST be checked when a command is saved, when it is imported and again when it runs.
- **FR-014**: The request address MUST be built only from an allowlisted upstream's base address and the command's path template. A user's text MUST NOT choose the host, the scheme, the port, the path or the method.
- **FR-015**: Every value MUST be checked against its declared type (an allowed list, a whole number in a range, an interface name, or a name made of letters, digits, dots, hyphens and underscores) and its maximum length, then encoded for the path or query. An interface name (for example `GigabitEthernet0/0/1` or `1/1/1`, which always contain `/`) MUST be accepted only in its strict shape, MUST be parsed into parts, MUST be rebuilt by the gateway from those parts and MUST appear only as an encoded query value, never in a path; the raw text MUST NOT be used. Frame, slot, port and ONT id are separate whole numbers.
- **FR-015a**: A command that takes an interface name MUST NOT be enabled or run until the operator has turned the `allow_iface` setting on. The setting MUST be changeable only through the operator command line, which writes an audit record; the dashboard has no switch. Any other value that contains `..`, `/`, `\`, `%`, `?`, `#`, whitespace or a control character MUST be rejected before any request is made.
- **FR-016**: Upstream base addresses MUST be limited to the internal network and MUST NOT use ports 5501, 5502, 5503, 5504, 5506 or 5515. The three MVP upstreams are on 5505, 5507 and 5514; other allowed upstreams are added by an admin.
- **FR-017**: Redaction MUST replace the value of any field or text whose name or label suggests a password, pwd, community, cipher, key, secret, token or similar with `••••`, in replies, attachments, test runs and anything shown on the dashboard.
- **FR-018**: Each call MUST stop after 15 seconds (60 seconds for a command marked live-device) and MUST stop reading an answer larger than 1 MB.
- **FR-019**: No more than 4 upstream calls MUST be in flight at once across the bot. At most one call per device MUST be in flight at a time, and a live-device command MUST leave a 10 second cooldown on that device after it ends.
- **FR-019a**: A request for a device that has a call in flight or is cooling down MUST be refused at once with a reply that says how many seconds to wait. It MUST NOT queue, and the refusal MUST write a `denied` record. A device is the upstream plus the value of the one parameter the command marks as the device; a command with no device parameter (for example a list) takes no device lock. Only the global limit of 4 calls MAY make a request wait, for at most 5 seconds, before the friendly "busy" reply with a ref.
- **FR-020**: A reply or attachment from a command MUST NOT be kept anywhere after sending, except a short-lived cache of the data (FR-028) held in memory.

**Limits**

- **FR-021**: Each user MUST be limited to 10 commands a minute (in memory) and 150 a day (counted from the audit, Malaysia day starting at 00:00 UTC+8), by default, editable by owners and admins on the Settings tab. A role MAY set its own limits (on the Roles tab) and a command MAY set its own (on the Commands tab). An override replaces the default for its scope and may be higher or lower. A command with its own limit MUST be counted only against that limit (per user), and every other command against the user's limit (the role's if set, else the default); when a role and a command both set a limit for the same command, the lower applies to that command. `MENU` and every recognised command, including one refused for a bad value, count. Going over MUST reply with the wait time and write one `rate_limited` record per user and limit for the rest of that window (a minute, or the day), with further messages counted.
- **FR-022**: A reply that would be over about 3,500 characters MUST be sent as a `.txt` attachment (`.csv` for tables) with a one-line summary in the chat.

**Catalog and roles**

- **FR-023**: The catalog MUST be kept durably, with upstreams (name, base address, enabled) and commands (keyword, aliases, English and Bahasa Melayu descriptions, upstream, path template, parameters, output format, timeout, cache time, limits, live-device flag, enabled), and each role's allowed commands.
- **FR-023a**: A parameter's allowed values MUST come from one of: a fixed list typed into the command, a named value list kept on the Commands tab and shared by any commands, or a list endpoint of the command's own upstream (US7). Value lists MUST hold at most 500 entries of at most 64 characters each, entries MUST pass the same character rules as any value (FR-015), and each change to a list MUST write one `command_changed` record naming the list and the counts added and removed, not the entries.
- **FR-024**: Owners and admins MUST be able to create, edit, enable, disable and delete commands and upstreams, and to choose which roles may run each command, on a Commands tab. Auditors MUST be able to read the tab and MUST NOT see save, enable or delete controls. Every write MUST need the dashboard's own request header and origin, and every role check MUST happen on the server.
- **FR-025**: Keywords and aliases MUST be unique across the catalog regardless of case, 2 to 30 characters, letters, digits, spaces and hyphens, and MUST NOT equal a reserved word (`MENU`, `BANTUAN`, `JOIN`, `DAFTAR`, `LANG`, `STOP`, `START`, `BERHENTI`, `MULA`, `APPROVE`, `REJECT`).
- **FR-026**: A command change MUST apply to the next message without a restart. A run already started MUST finish with the version it began with.
- **FR-027**: Seeded commands MUST start enabled and granted to no role (Assumption A2), except the commands in FR-027b. Owners and admins MUST be able to change both. Paths the denylist covers (FR-013) MUST NOT appear in the seed.
- **FR-027b**: The first deployment MUST seed the three MVP upstreams and 26 read-only commands for them (OLT and ONT lookups on AMCC, HW and ZTE aggregation lookups, Nokia and Huawei metro lookups), once only: an admin-deleted seed command MUST NOT return. The 8 commands that take an interface name, which include the two configuration commands, MUST start disabled.
- **FR-027a**: The Commands tab MUST let an owner or admin grant every enabled command of one upstream to one role (or take them away) in one action, writing one `role_changed` record that names the role, the upstream and the number of commands changed.
- **FR-028**: The gateway MUST cache allowed-value lists for 10 minutes, and a command's answer for its own cache time (none by default), in memory, within a maximum size, and drop them when the command or upstream changes. A cached answer MUST be used only after the role, state and value checks have passed, and MUST be keyed by the command and its validated values, never by the user.

**Import and test run**

- **FR-029**: On the Commands tab, an admin MUST be able to read an upstream's API description and see its endpoints, with denylisted ones hidden. Choosing one MUST pre-fill a new command (path, parameters and types) that is disabled until saved and enabled by the admin.
- **FR-030**: An admin MUST be able to test-run a command with sample values and see the result as it would look in WhatsApp. A test run MUST use the same validation, denylist, limits and redaction as a real run, and MUST write one audit record.
- **FR-031**: Reading an API description is a read of the upstream's own description only; it MUST NOT call any other upstream endpoint. Failures MUST be shown without the upstream's raw error text.

**Audit and privacy**

- **FR-032**: Each of these MUST write exactly one audit record: a command that ran, `MENU` included (`command_ok`, with the request ref, command, upstream, status, latency, bytes and a SHA-256 of the result); a command that was started and failed (`command_error`: timeout, upstream error, too large, unusable data, attachment failure); a command refused before any call, for a missing or wrong value, role, denylist, disabled state or busy device (`denied`, with the reason in the detail); a rate-limit stop (`rate_limited`); a catalog change (`command_changed`); a role's command access change (`role_changed`); an upstream change; a read of an upstream's API description (`upstream_spec_read`); and a test run (`command_test_run`).
- **FR-033**: Audit records MUST NOT contain a reply, an upstream response, any redacted value or the message text beyond the command keyword and its validated values. They MUST NOT contain the user's name, number or staff ID beyond the user id feature 002 already uses.
- **FR-034**: Stdout logs MUST carry request refs and counts, MUST mask phones, and MUST NOT contain message text, values, replies or upstream addresses.
- **FR-035**: Dashboard text from the catalog and from upstreams (descriptions, names, API descriptions, test-run output) MUST be shown as plain text.

### Key Entities

- **Upstream**: one allowlisted internal API. Name, base address, enabled, and the parts of its API description last imported. Only the base address and its path templates can reach the network.
- **Command**: one thing staff can ask. Keyword, aliases, descriptions (English, Bahasa Melayu), upstream, path template, parameters, output format, timeout, cache time, limit overrides, live-device flag, enabled.
- **Parameter**: a value a command takes. Name, position (path or query), type (allowed list, whole number, interface name or plain name), maximum length, where its allowed values come from (a fixed list, a value list or a list endpoint), and whether it names the device (at most one per command).
- **Value list**: a named list of allowed values kept by an admin, such as the aggregation hosts, shared by any number of commands.
- **Role access**: which roles may run which commands. Held with the role (feature 002) so one role page shows what it can do.
- **Command run**: one request from a user or admin test: request ref, who, command, result, status, latency, size. Recorded as an audit record, never with the content.
- **Device guard**: a short-lived lock and cooldown per device name, held in memory.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A staff member gets the answer to a typical lookup in under 20 seconds from sending it (60 seconds for a live-device command), and `MENU` in under 3 seconds.
- **SC-002**: For every destructive or secret path in the committed upstream API descriptions, 100% are refused when configured, imported or run, and none ever reaches an upstream.
- **SC-003**: 100% of injection values (`..`, `/`, `%`, `?`, `#`, whitespace, control characters, overlong values) are rejected before a request is made.
- **SC-004**: No reply, attachment, dashboard view, audit record or log line contains a value the redaction rules cover, or an upstream's own error text.
- **SC-005**: Every command that ran, was refused or was rate-limited has exactly one audit record, and the request ref in a failure reply finds it.
- **SC-006**: Two users asking about the same device at the same moment never produce two calls in parallel; after any call to a live device ends, no new call to it starts for 10 seconds.
- **SC-007**: After a restart, no user has more commands than before, the day limit is unchanged and no one gains access.
- **SC-008**: An admin can create and test a command from an imported endpoint and make it available to one role in under 5 minutes.
- **SC-009**: An auditor can read the Commands tab and cannot change, enable, import or test anything.
- **SC-010**: Disabling a command or role access on the dashboard stops it for staff on their next message, with no restart.

## Assumptions

- Features 001, 002 and 003 are deployed: admin sign-in, users and roles, the WhatsApp link, the paced outbox and the audit chain exist. Roles already exist; this feature adds which commands each may run.
- **A1**: The upstream APIs' own descriptions are the source of truth for paths and parameters. Committed copies are used for tests because test containers cannot reach the upstreams.
- **A2**: The seeded commands start enabled but granted to no role, so nobody can run one until an owner or admin grants it on the dashboard. Until then every role's `MENU` is empty and says so (US2 scenario 4).
- **A3**: Commands are read-only lookups of one device or one list at a time. No command chains calls, and no command takes free text.
- **A4**: The aggregation upstream has no list endpoint, so its allowed hosts are a named value list an owner or admin keeps on the Commands tab and shares across its commands (FR-023a).
- **A5**: Replies are plain text with monospace blocks; no images, buttons or formatted cards.
- **A6**: Commands are written in English or Bahasa Melayu; device names are used exactly as the network names them.
- **A7**: The 1 MB cap, the 15 and 60 second timeouts, the limit of 4 calls in flight and the 10 second cooldown are fixed by the constitution; the user limits (10 a minute, 150 a day) are defaults that roles and commands may tighten.
- **A8**: Phase 2 (natural language, an LLM, an MCP server) reuses the catalog, denylist and executor later; none of it is built here.
- **A9**: Only one bot instance runs, so in-memory limits, locks and caches need no sharing.
