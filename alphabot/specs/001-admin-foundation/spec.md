# Feature Specification: Admin Foundation

**Feature Branch**: `alphabot-constitution` (no feature branch created; spec directory `specs/001-admin-foundation`)

**Created**: 2026-11-20

**Status**: Draft

**Input**: User description: "Admin console foundation for AlphaBot: named admin accounts with mandatory two-factor sign-in, admin management, and a tamper-evident, append-only audit log. This is feature 1 of the Phase 1 MVP (build steps 0–1 in docs/PLAN.md). Short name: admin-foundation." Full text: `docs/specify-prompt.md`.

## Actors

- **Owner**: manages admin accounts and can do everything an admin can.
- **Admin**: uses the dashboard. Later features add tabs; in this feature an admin can view the Admins tab only.
- **Auditor**: read-only. Can never change anything.
- **Operator**: a person at the server, not the development agent. Deploys the bot, runs the database setup script and the migrations, and performs recovery steps. Every operator step is labelled [OPERATOR].
- **System**: the bot itself, acting without a signed-in admin (owner bootstrap, retention purge).

## Clarifications

### Session 2026-11-20

- Q: When an admin forgets their password, how do they get back in? → A: The owner sets a new one-time password for that admin; the admin must choose their own at next sign-in, their open sessions end, a `password_reset` record is written, and their authenticator stays enrolled.
- Q: Can the owner turn a disabled admin back on, or is disabling permanent? → A: The owner can re-enable a disabled admin; re-enabling sets a new one-time password and clears the authenticator, so the admin chooses a password and enrols again. An `admin_enabled` record is written.
- Q: While an IP address or username is locked out, should every refused sign-in attempt write its own audit record? → A: No. Attempts before the lockout write `admin_login_failed` (5 at most); the lockout start writes one `admin_lockout` record; further refusals are only counted in memory, and one `admin_lockout_ended` summary with the count is written when the lockout ends.
- Q: How many sessions can one admin have open at the same time? → A: One. A new sign-in ends that admin's previous session.
- Q: How long should a one-time password stay valid if the admin never uses it? → A: 72 hours. An expired one-time password gets the generic sign-in failure, and the owner sets a new one.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - First owner signs in with password and authenticator code (Priority: P1)

On first start, with no admin accounts yet, the bot creates one owner account from the bootstrap settings. The owner signs in with that username and password and must first choose a new password, which retires the bootstrap one. Before they can see anything else, they must enrol an authenticator app by scanning a QR code (or typing a manual key) and confirming one code. From then on every sign-in needs the password and a current 6-digit code.

**Why this priority**: nothing else in AlphaBot can be managed, and no later feature can be used safely, until at least one person can sign in securely.

**Independent Test**: start the bot against an empty database with valid bootstrap settings, sign in as the owner, enrol an authenticator, sign out, and sign in again with password and code. Delivers a working, two-factor-protected dashboard shell.

**Acceptance Scenarios**:

1. **Given** no admin accounts exist and the bootstrap settings are valid, **When** the bot starts, **Then** exactly one owner account is created and an `owner_bootstrapped` audit record is written.
2. **Given** an owner account already exists, **When** the bot starts again (with the same or changed bootstrap settings), **Then** no account is created, changed or overwritten.
3. **Given** the bootstrap owner signs in for the first time with the bootstrap password, **When** the password is accepted, **Then** they see only the choose-a-new-password page; once they set a valid new password a `password_changed` record is written and the bootstrap password no longer works.
4. **Given** the owner has set their own password but not yet enrolled an authenticator, **When** they sign in with the correct password, **Then** they see only the enrolment page (QR code plus manual key) and no dashboard data until they confirm a valid code.
5. **Given** the owner is on the enrolment page, **When** they submit a valid code from the newly enrolled authenticator, **Then** enrolment completes, a `2fa_enrolled` record is written, and they are signed in.
6. **Given** an enrolled admin, **When** they submit the correct username, password and a code valid for the current 30-second step or one step either side, **Then** they are signed in and an `admin_login` record is written.
7. **Given** an enrolled admin has already been signed in with a code, **When** that same code (same time step) is submitted again, at any later time and including after a restart, **Then** the sign-in is refused.
8. **Given** a signed-in admin, **When** they change their password by giving the current one, **Then** the new password works, the old one doesn't, the session they made the change from stays open, and a `password_changed` record is written.
9. **Given** any wrong username, wrong password or wrong code, **When** a sign-in is attempted, **Then** the page shows the same generic failure message in every case and an `admin_login_failed` record is written.

---

### User Story 2 - Every admin and system action is audited in a tamper-evident, append-only log (Priority: P1)

Every admin and system action in this feature writes exactly one audit record. The records form a chain in which each record depends on the one before it, so a verification check can prove nothing was altered, or point to the first record that was. The bot's own database account can add and read records but can never change or delete them.

**Why this priority**: every later feature writes to this log. Accountability has to exist before any access to network data does.

**Independent Test**: perform each audited action once, confirm exactly one matching record per action, then attempt to change and delete a record using the bot's database account (refused), hand-edit one record as a database superuser, and run verification (reports that exact record).

**Acceptance Scenarios**:

1. **Given** any action listed in FR-022, **When** it completes or fails, **Then** exactly one audit record exists for it with the actor, event, time (UTC), result and request ref.
2. **Given** the bot's own database account, **When** it attempts to change or delete any audit record, **Then** the attempt fails with a permission error and the record is unchanged.
3. **Given** an untouched audit log, **When** verification runs, **Then** it reports "intact".
4. **Given** a database superuser has hand-edited one record, **When** verification runs, **Then** it reports that exact record as the first that doesn't match.
5. **Given** the audit log cannot be written (for example, the database is unreachable), **When** an admin attempts a change such as adding an admin, **Then** the change does not happen and the admin sees a generic error with a request ref.
6. **Given** any audit record, **When** it is inspected, **Then** it contains no password, authenticator code, authenticator secret, session token or response body.

---

### User Story 3 - The owner manages admins (Priority: P2)

The owner adds admins with a role (owner, admin or auditor), changes roles, disables and re-enables admins, resets an admin's authenticator, and resets a forgotten password with a new one-time password. Disabling an admin or resetting their authenticator or password ends their open sessions at once. The bot never lets the last active owner be disabled or demoted. Admins and auditors can see the admin list but cannot change it.

**Why this priority**: a single owner account is a single point of failure. The team needs named accounts, but the first owner can operate alone until this exists.

**Independent Test**: as the owner, add an admin and an auditor, change a role, reset an authenticator (the target must re-enrol at next sign-in), disable an admin who is signed in elsewhere (their next request is refused), and try to demote the last owner (refused). Sign in as the admin and the auditor and confirm both see the list and neither can change it.

**Acceptance Scenarios**:

1. **Given** a signed-in owner, **When** they add an admin with a username, role and one-time password, **Then** the account exists, has no authenticator yet, must choose a new password at first sign-in, and an `admin_added` record is written.
2. **Given** a signed-in owner, **When** they change another admin's role, **Then** the new role applies from that admin's next request and an `admin_role_changed` record is written.
3. **Given** an admin with open sessions, **When** the owner disables them, **Then** every open session of that admin ends immediately, they cannot sign in, and an `admin_disabled` record is written.
4. **Given** an admin with open sessions, **When** the owner resets their authenticator, **Then** every open session of that admin ends immediately, their next sign-in requires a new enrolment, and a `2fa_reset` record is written.
5. **Given** an admin who forgot their password and has open sessions, **When** the owner sets a new one-time password for them, **Then** their open sessions end, the old password stops working, at next sign-in they must choose their own password and then give a code from their existing authenticator, and a `password_reset` record is written.
6. **Given** a disabled admin, **When** the owner re-enables them with a new one-time password, **Then** the admin can sign in with it, must choose their own password and enrol a new authenticator before any access, their old password and authenticator no longer work, and an `admin_enabled` record is written.
7. **Given** exactly one active owner, **When** anyone tries to disable or demote that owner, **Then** the request is refused and nothing changes.
8. **Given** a signed-in admin or auditor, **When** they view the Admins tab, **Then** they see the list with no controls that change it, and any attempt to change it directly is refused.
9. **Given** any viewer of the admin list, **When** the list is shown, **Then** it contains no password hashes, authenticator secrets or session tokens.

---

### User Story 4 - Sessions expire and fail closed (Priority: P2)

A session ends after 30 minutes without activity or 8 hours after sign-in, whichever comes first. Admins can sign out; the owner can revoke any admin's sessions. A restart ends every session. Repeated failed sign-ins lock out the IP address and the username for a while. Requests that change anything are only accepted from the dashboard's own page.

**Why this priority**: limits how long a stolen or forgotten session stays useful, and slows password guessing.

**Independent Test**: sign in, stay idle past 30 minutes (refused), sign in and stay active past 8 hours (refused), sign out (refused afterwards), restart the bot (every earlier session refused), fail 5 sign-ins in 15 minutes (the 6th is refused even with correct credentials), and send a change request without the dashboard's header or from another origin (refused).

**Acceptance Scenarios**:

1. **Given** a session idle for more than 30 minutes, **When** it is used, **Then** it is refused and the admin must sign in again.
2. **Given** a session older than 8 hours, **When** it is used, even while active, **Then** it is refused.
3. **Given** a signed-in admin, **When** they sign out, **Then** that session is refused from then on and an `admin_logout` record is written.
4. **Given** a signed-in owner, **When** they revoke another admin's sessions, **Then** every open session of that admin is refused from then on and an `admin_session_revoked` record is written.
5. **Given** any open sessions, **When** the bot restarts, **Then** none of them is accepted afterwards.
6. **Given** 5 failed sign-ins within 15 minutes from one IP address, or for one username, **When** a further sign-in is attempted from that address or for that username, **Then** it is refused, even with correct credentials, until the window passes.
7. **Given** a restart, **When** sign-ins are attempted, **Then** the lockout counters start again from zero.
8. **Given** a lockout triggered by 5 failures, **When** 1,000 more attempts arrive during the window and the window then passes, **Then** the audit log holds exactly 5 `admin_login_failed` records, 1 `admin_lockout` record and 1 `admin_lockout_ended` record carrying the count 1,000.
9. **Given** an admin signed in on one browser, **When** they sign in on a second browser, **Then** the first session is refused from then on, and the `admin_login` record notes that a previous session was replaced.
10. **Given** a request that changes anything, **When** it lacks the dashboard's request header or comes from another origin, **Then** it is refused and nothing changes.

---

### User Story 5 - Old audit records are purged without breaking verification (Priority: P3)

Audit records older than the retention period (a stored setting, default 365 days) are removed by the purge, which is the only way records are ever removed. A retention value below 90 days is refused. The purge leaves an anchor record so verification still reports "intact".

**Why this priority**: the log grows without bound otherwise, but this only matters after months of use.

**Independent Test**: seed records with old timestamps, run a purge with 365 days (old records gone, anchor present, verification "intact"), then attempt a purge with 30 days (refused).

**Acceptance Scenarios**:

1. **Given** records older and newer than the retention period, **When** the purge runs, **Then** only the older records are removed, one anchor record (`audit_purged`) is written, and verification reports "intact".
2. **Given** a retention value below 90 days, **When** a purge is requested with it, **Then** it is refused and no record is removed.
3. **Given** no retention value has been set, **When** the bot reads it, **Then** it uses 365 days.

---

### User Story 6 - Operator deploys the bot and checks its health (Priority: P3)

The development agent prepares the database setup script (the two databases, the two least-privilege accounts and their grants, and the purge routine's permissions) and the migrations. The operator runs them and deploys. A health check tells the operator whether the process is up and the database is reachable.

**Why this priority**: required to run in production, but every behaviour above can be built and tested against throwaway local databases first.

**Independent Test**: in a throwaway database server, run the setup script and migrations, start the bot, and call the health check while the database is up (healthy) and down (unhealthy). Confirm the response reveals no versions, paths or secrets.

**Acceptance Scenarios**:

1. **Given** the process is running and the database is reachable, **When** the health check is called, **Then** it reports healthy.
2. **Given** the database is unreachable, **When** the health check is called, **Then** it reports unhealthy, and sign-in fails with a generic error.
3. **Given** any health check response, **When** it is inspected, **Then** it contains no software versions, file paths, hostnames or secrets.
4. **Given** the setup script and migrations, **When** the operator runs them against a fresh database server, **Then** both databases and both accounts exist with exactly the grants in FR-033, and running the migrations again changes nothing.

---

### Edge Cases

- **The only owner loses their authenticator**: no dashboard back door exists. The operator runs a one-off recovery command from the bot's image that clears one named owner's authenticator and ends their sessions; the owner re-enrols at next sign-in (FR-040) [OPERATOR].
- **Bootstrap settings missing or weak on first start** (no username, a password shorter than 12 characters or on the known-default list, or a bot secret shorter than 32 bytes): the bot refuses to start, logs why without echoing the value, and creates nothing.
- **The same valid code submitted twice at the same moment**: exactly one sign-in succeeds; the other is refused as a reused code.
- **Database unreachable**: sign-in fails with a generic error and request ref; the health check reports unhealthy; no change is applied without its audit record.
- **Admin's clock more than one 30-second step off**: the code is refused (generic failure).
- **Flood of sign-in attempts from many IP addresses**: lockout counters, pending enrolments and sessions each stay within a fixed maximum size; the oldest entries are evicted first, and memory use stays bounded.
- **Sign-in attempt for a username that doesn't exist**: same generic failure and same response timing as a wrong password; the username counter applies to it as well, so lockout doesn't reveal whether the account exists.
- **Disabled admin signs in with correct credentials**: generic failure.
- **One-time password used after 72 hours**: generic failure; the Admins list shows the account as awaiting first sign-in with an expired one-time password, so the owner knows to set a new one.
- **The owner tries to disable or demote themselves while they are the last active owner**: refused.
- **The audit write fails during sign-out**: the session still ends (ending access fails closed); the failure is logged to stdout with the request ref. See Assumptions.
- **The audit write fails during owner bootstrap**: the owner account is not created and the bot refuses to start.

## Requirements *(mandatory)*

### Functional Requirements

**Bootstrap and sign-in**

- **FR-001**: On start, if no admin accounts exist, the system MUST create exactly one owner account from the bootstrap settings, and MUST NOT create, change or overwrite any account on later starts.
- **FR-002**: If the bootstrap settings are missing or weak (see Edge Cases) and no admin exists, the system MUST refuse to start and create nothing.
- **FR-003**: An admin with no enrolled authenticator who signs in with the correct password (and has set their own password, FR-009a) MUST be shown only the enrolment page (QR code plus manual key) and MUST NOT reach any other page or data until they confirm a valid code.
- **FR-004**: The authenticator secret MUST be shown only during enrolment and never again, through any page or response.
- **FR-005**: An enrolled admin's sign-in MUST require the correct username, password and a 6-digit code valid for the current 30-second time step or one step either side. A code off by more than one step MUST be refused.
- **FR-006**: Once a code's time step has been accepted for an admin (at sign-in or enrolment), that step and every earlier one MUST be refused for that admin from then on, including after a restart.
- **FR-007**: When the same valid code is submitted more than once at the same moment, exactly one submission MUST succeed.
- **FR-008**: Every sign-in failure (unknown username, wrong password, wrong or reused code, disabled account, lockout, database unavailable) MUST show the same generic message, so the response never reveals which part was wrong or whether a username exists.
  - *Amended 2026-12-08 (Min, during feature 002 rollout):* a lockout shows "Too many attempts. Wait 15 minutes, then try again." (429) and a database outage "The service is unavailable. Try again shortly." (503); neither reveals anything about the account (the username lockout applies to unknown usernames too). Every other failure keeps the generic message. Each refused sign-in also writes one stdout line with its reason and the request ref (`sign-in refused: wrong password ref=A-…`), never the username, so the operator can find the cause from the ref on screen.
- **FR-009**: Every password (bootstrap, one-time and chosen) MUST be at least 12 characters and MUST NOT be on a list of known defaults. A new admin's first password is a one-time password set by the owner; the bootstrap owner's first password is the one from the bootstrap settings. A one-time password (set by the owner when adding, re-enabling or resetting an admin, or by the operator recovery command) MUST stop working 72 hours after it was set; using it after that gets the generic sign-in failure (FR-008), and the owner sets a new one.
- **FR-009a**: At first sign-in, every admin, the bootstrap owner included, MUST choose a new password before doing anything else (then enrol an authenticator, FR-003). The one-time or bootstrap password MUST stop working once the new one is set, and the new password MUST differ from it.
- **FR-009b**: A signed-in admin MUST be able to change their own password by giving their current password. A change MUST keep the session it was made from and end any other (with one session per admin, FR-013a, there is normally none).

**Sessions and request protection**

- **FR-010**: A session MUST end after 30 minutes without activity or 8 hours after sign-in, whichever comes first.
- **FR-011**: An admin MUST be able to sign out, after which that session is refused.
- **FR-012**: The owner MUST be able to revoke all open sessions of any admin.
- **FR-013**: A restart MUST end every session.
- **FR-013a**: An admin MUST have at most one open session. A successful sign-in MUST end that admin's previous session, and its `admin_login` record MUST note that a session was replaced; no separate record is written.
- **FR-014**: After 5 failed sign-ins within 15 minutes from one IP address, or for one username, further sign-ins from that address or for that username MUST be refused until the window passes. A restart MUST reset these counters to zero.
- **FR-015**: The session credential MUST NOT be readable by page scripts and MUST NOT be sent with requests that start on other sites.
- **FR-016**: Every request that changes anything MUST carry the dashboard's own request header and come from the dashboard's own origin; any other change request MUST be refused with no effect.
- **FR-017**: Sessions, lockout counters and pending enrolments MUST each have a fixed maximum size and time-based expiry.
- **FR-017a**: Sign-in auditing under lockout MUST be bounded: each failed attempt before a lockout writes one `admin_login_failed` record; the attempt that starts a lockout writes one `admin_lockout` record naming whether the IP address or the username was locked; attempts refused during the lockout write no record and are only counted in memory; when the lockout ends (its window passes or its counter is evicted) one `admin_lockout_ended` record with the refused-attempt count is written. A restart during a lockout loses the count, and no summary is written for it.

**Admin management**

- **FR-018**: The owner MUST be able to add an admin with a unique username (case-insensitive) and a role of owner, admin or auditor; change an admin's role; disable an admin; re-enable a disabled admin, which sets a new one-time password and clears their authenticator so they choose a password and enrol again; reset an admin's authenticator, which forces re-enrolment at their next sign-in; and reset an admin's forgotten password by setting a new one-time password, which forces them to choose their own at next sign-in (FR-009a) and leaves their authenticator enrolled.
- **FR-019**: Disabling an admin, resetting their authenticator or resetting their password MUST end all of that admin's open sessions immediately. The system MUST refuse to disable or demote the last active owner.
- **FR-020**: Admins and auditors MUST be able to view the admin list and MUST NOT be able to change it; the check MUST happen on every change request, not only by hiding controls.
- **FR-021**: The admin list MUST show username, role, status (active or disabled), whether an authenticator is enrolled, whether a one-time password is pending (and whether it has expired), and last sign-in time, and MUST NOT include password hashes, authenticator secrets or session tokens.

**Audit**

- **FR-022**: Each of these MUST write exactly one audit record:

  | Event | When |
  |---|---|
  | `admin_login` | successful sign-in |
  | `admin_login_failed` | failed sign-in before any lockout (refusals during a lockout are counted, not recorded; FR-017a) |
  | `admin_lockout` | an IP address or username becomes locked out |
  | `admin_lockout_ended` | a lockout ends; carries the number of attempts refused during it |
  | `2fa_enrolled` | authenticator enrolment confirmed |
  | `2fa_reset` | owner resets an admin's authenticator, or the operator recovery command clears an owner's (actor: system) |
  | `password_changed` | an admin sets a new password, at first sign-in or later |
  | `password_reset` | owner sets a new one-time password for an admin, or the operator recovery command does so for an owner (actor: system) |
  | `admin_added` | owner adds an admin |
  | `admin_role_changed` | owner changes an admin's role |
  | `admin_disabled` | owner disables an admin |
  | `admin_enabled` | owner re-enables a disabled admin |
  | `admin_logout` | admin signs out |
  | `admin_session_revoked` | owner revokes an admin's sessions |
  | `owner_bootstrapped` | system creates the first owner |
  | `audit_purged` | each system purge run, even when nothing was removed (this is the anchor record) |

- **FR-023**: Each record MUST hold the actor type (admin or system), the actor, the event, the affected admin where there is one, the UTC time with milliseconds, the result, a request ref, and for sign-in events the client IP address. For a failed sign-in with an unknown username, the actor MUST be recorded as unknown rather than the submitted text.
- **FR-024**: Records MUST NOT contain passwords, authenticator codes, authenticator secrets, session tokens or response bodies.
- **FR-025**: If the audit record for an admin change or a sign-in cannot be written, the action MUST NOT take effect, and the admin MUST see a generic error with a request ref. (Sign-out is the exception; see Assumptions.)
- **FR-026**: The bot's own database account MUST be able only to add and read audit records; every attempt by it to change or delete a record MUST fail with a permission error.
- **FR-027**: Records MUST be chained so that each depends on the previous one, and records MUST be appended one at a time in a single order.
- **FR-028**: A verification check MUST report either "intact" or the exact first record that doesn't match. Hand-editing any single record as a database superuser MUST be detected at that record.
- **FR-029**: Error messages shown to admins MUST carry a request ref that maps to the audit record, and MUST NOT echo internal error details.

**Retention**

- **FR-030**: Retention MUST be a stored setting, default 365 days. A value below 90 or above 3650 MUST be refused.
- **FR-031**: The purge MUST be the only way audit records are removed. It MUST remove only records older than the retention period, write one anchor record, and leave verification reporting "intact".
- **FR-032**: The purge MUST run automatically once a day using the stored retention setting.

**Deployment and health**

- **FR-033**: The development agent MUST prepare a database setup script that creates the two databases, the app account (full read and write on app data; only add and read on the audit log, plus permission to run the purge) and the migration account (schema changes on both databases, no ability to grant), and MUST prepare numbered migrations that can be re-run without effect. The operator runs both [OPERATOR].
- **FR-034**: The setup script MUST require encrypted database connections and pin each account to the client host the database server sees. Until the Step 0 inspection (PLAN.md "MySQL design") has run, the script MUST hold clearly marked placeholders for the client host and TLS settings, and an [OPERATOR] step MUST fill them from the Step 0 results before the script is run. The script MUST refuse to run while a placeholder remains.
- **FR-035**: A health check MUST report whether the process is up and the database is reachable, MUST be callable without signing in, and MUST NOT reveal versions, paths, hostnames or secrets.
- **FR-036**: The operator MUST be able to run the audit verification check on demand without the dashboard [OPERATOR].

**Dashboard**

- **FR-037**: The dashboard in this feature MUST consist of the sign-in page, the choose-a-new-password page (first sign-in and later changes), the enrolment page, an app shell with tab navigation, and the Admins tab only. Tabs from later features MUST NOT be shown.
- **FR-038**: Every page MUST be fully usable with the keyboard alone, show visible focus, and meet WCAG 2.1 AA contrast.
- **FR-039**: Admin responses and stdout logs MUST NOT contain passwords, hashes, secrets, tokens, server file paths or unmasked phone numbers.

**Operator recovery**

- **FR-040**: The operator MUST be able to run a one-off recovery command from the bot's image that, for one named owner, either clears their authenticator (they re-enrol at next sign-in) or sets a new one-time password (they choose their own at next sign-in), and ends that owner's sessions [OPERATOR]. It MUST write a `2fa_reset` or `password_reset` record with actor type system, MUST use the bot's own database account (never the migration credentials), MUST NOT print any secret, and MUST be documented. The dashboard MUST offer no equivalent back door.

### Key Entities *(include if feature involves data)*

- **Admin account** (durable): username, role (owner, admin, auditor), status (active, disabled), password hash, encrypted authenticator secret or none, last accepted code time step, must-change-password flag, one-time password expiry time, last sign-in time, created time.
- **Setting** (durable): named value; this feature adds audit retention days (default 365).
- **Audit record** (durable, append-only): time, request ref, actor type, actor, event, affected admin, result, detail, link to the previous record, its own fingerprint.
- **Admin session** (in memory): a fingerprint of the session token, the admin, sign-in time, last activity time. At most one per admin.
- **Pending enrolment** (in memory): the admin, the new authenticator secret awaiting confirmation, expiry.
- **Lockout counter** (in memory): an IP address or username, recent failure times, lockout start, number of attempts refused during the lockout.
- **Bootstrap settings** (env file `.env.alphabot`): owner username, owner password, bot secret. Read only when no admin exists.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In automated tests, 100% of attempts to reach any dashboard data without both the correct password and a fresh code are refused.
- **SC-002**: A new owner goes from first start to a signed-in, two-factor-protected session in under 5 minutes.
- **SC-003**: Every action in FR-022 produces exactly one audit record in 100% of test runs.
- **SC-004**: A hand-edited record is reported at its exact position in 100% of test runs, for edits at the first, a middle and the last record, and before and after a purge.
- **SC-005**: After a restart, 0 earlier sessions are accepted.
- **SC-006**: 100% of attempts by the bot's database account to change or delete an audit record are refused.
- **SC-007**: Automated scans of admin responses and stdout logs find 0 passwords, hashes, secrets, tokens, server file paths or unmasked phone numbers.
- **SC-008**: Under a flood of 100,000 sign-in attempts from distinct IP addresses, the in-memory structures never exceed their configured maximum sizes.
- **SC-009**: Every dashboard page in this feature passes a keyboard-only walkthrough and an AA contrast check with no failures.
- **SC-010**: The 6th failed sign-in within 15 minutes from one IP address or for one username is refused in 100% of test runs.

## Assumptions

- **TOTP replay across restarts**: the last accepted time step is stored durably on the admin account. This settles the PLAN.md open question in favour of storage (`docs/specify-prompt.md` choice 1).
- **Audit failure blocks the action** (choice 2) applies to sign-ins and admin changes. Sign-out is the exception: the session ends even when its audit record fails, because keeping a session open would fail open. The stdout log records the request ref. Session expiry by timeout is not audited, since no one acts.
- **Weak bootstrap settings stop startup** (choice 3). "Weak" means a missing username, a password under 12 characters or on the known-default list, or a bot secret under 32 bytes.
- **Decisions from Min, 2026-11-20**:
  - Q1: the setup script ships with marked placeholders for the Step 0 facts (TLS, client host); an [OPERATOR] step fills them, and the script refuses to run until it is filled. Planning and building don't wait for Step 0.
  - Q2: owner recovery is a one-off operator command from the bot's image, audited as a system `2fa_reset` (FR-040).
  - Q3: owner-set one-time passwords; every admin, the bootstrap owner included, chooses a new password at first sign-in and can change it later (FR-009 to FR-009b).
- **Forgotten password** (clarified 2026-11-20): the owner resets it with a new one-time password (FR-018, FR-019). If the only owner forgets theirs, the operator recovery command covers it (FR-040).
- **The bootstrap password does not expire** under the 72-hour rule: it is used once, right after deploy, and stops working when the owner chooses their own password. If the owner never signs in, the operator recovery command (FR-040) issues a one-time password instead.
- **Lockout by username can be triggered by anyone** who knows or guesses a username, temporarily blocking that admin. This is accepted for a small, LAN-only admin team.
- **Purge schedule**: once a day, automatically.
- **Verification in this feature** runs in automated tests and on demand by the operator; the dashboard "verify" button belongs to the later Audit tab.
- **Request refs** are short, random and non-sequential; the exact format is decided in the plan.
- **The `admin` role** has no extra rights over `auditor` in this feature; the difference appears when later tabs arrive.
- **Dependencies**: running the database setup script depends on the Step 0 inspection (PLAN.md "MySQL design"), which needs a temporary inspection account from a MySQL admin. All behaviour can be built and tested against a throwaway local database before then.
- **Out of scope**: WhatsApp linking, staff registration and approvals, staff users and roles, the command catalog and network queries, staff rate limits, the Overview, Activity, Audit and Settings tabs (including search, CSV export and a verify button), and all of phase 2.
- PLAN.md §5 gets the new event names when this feature is done.
