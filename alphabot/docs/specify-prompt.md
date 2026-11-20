/speckit-specify Admin console foundation for AlphaBot: named admin accounts with mandatory two-factor sign-in, admin management, and a tamper-evident, append-only audit log. This is feature 1 of the Phase 1 MVP (build steps 0–1 in docs/PLAN.md). Short name: admin-foundation.

Context: AlphaBot will let approved staff query read-only network data from WhatsApp. Before any WhatsApp or staff feature exists, the project needs (a) a way for a few named admins to sign in securely and manage each other, and (b) an audit trail that every later feature writes to, and that even the bot's own database account cannot rewrite. Read .specify/memory/constitution.md and docs/PLAN.md: "MySQL design", §5 Audit, §6 Admin auth, §7 Dashboard, §8 Deployment and "Open questions". The constitution and PLAN.md fix the technology, so keep this spec about behaviour and leave the stack to /speckit-plan.

Actors:
- Owner: manages admin accounts, and can do everything an admin can.
- Admin: uses the dashboard (later features add tabs).
- Auditor: read-only, and can never change anything.
- Operator: a person at the server, not the agent. Deploys, runs the MySQL setup script and the migrations.

User stories, in priority order:

P1: The first owner signs in with a password and an authenticator code.
- On the first start with no admins, one owner account is created from the bootstrap settings. Later starts never recreate or overwrite it.
- At first sign-in the owner must enrol an authenticator app (QR code plus a manual key) and confirm one code before getting any access.
- From then on, sign-in always needs the password and a current 6-digit code. A code is accepted for the current 30-second step or one step either side. A code that has been accepted once is never accepted again, including after a restart.
- A wrong username, password or code gets the same generic failure message, so the page never reveals which part was wrong or whether a username exists.

P1: Every admin and system action lands in an append-only audit log that proves it hasn't been altered.
- Each of these writes one record with who, what, when, the result and a request ref: sign-ins (success and failure), authenticator enrolment and resets, admin changes, sign-outs, session revocations, and system events (owner bootstrap, retention purge).
- The bot's own database account cannot change or delete audit records; every attempt fails with a permission error.
- A verification check walks the chain and reports either "intact" or the exact first record that doesn't match. Hand-editing any single record as a database superuser is detected at that record.
- Records never contain passwords, codes, authenticator secrets, session tokens or response bodies.
- If an audit record can't be written, the action it records doesn't happen: no unaudited admin changes.

P2: The owner manages admins.
- The owner can add an admin with a role (owner, admin or auditor), change an admin's role, disable an admin, and reset an admin's authenticator, which forces re-enrolment at their next sign-in.
- Disabling an admin or resetting their authenticator ends that admin's open sessions immediately.
- The last active owner can't be disabled or demoted.
- Admins and auditors can see the admin list but not change it. The list never shows password hashes, authenticator secrets or session tokens.

P2: Sessions expire and fail closed.
- A session ends after 30 minutes without activity or 8 hours after sign-in, whichever comes first. Admins can sign out, and the owner can revoke any admin's sessions.
- Restarting the bot ends every session, so everyone signs in again.
- After 5 failed sign-ins in 15 minutes, further attempts from that IP address, and for that username, are refused until the window passes. A restart resets these counters to zero.
- A request that changes anything must come from the dashboard's own page (same origin, with the dashboard's request header). Anything else is refused.

P3: Old audit records can be purged without breaking verification.
- Retention removes records older than a configured number of days (default 365). A value below 90 is refused.
- A purge writes an anchor record, and verification still reports "intact" afterwards.
- The purge is the only way records are ever removed. Retention is a stored setting with that default; the screen to change it comes in a later feature.

P3: The operator can deploy the bot and check its health.
- A health check reports whether the process is up and the database is reachable, without revealing versions, paths or secrets.
- The agent prepares the database setup script (the two databases, the two least-privilege accounts and their grants, and the purge routine's permissions) and the migrations. The operator runs them; tasks must label those steps [OPERATOR].
- The setup script depends on the read-only MySQL inspection in PLAN.md "Step 0": TLS support, and the client host to pin the accounts to. If those results aren't available yet, mark them NEEDS CLARIFICATION.

Dashboard in this feature: the sign-in page, the authenticator enrolment page, an app shell with tab navigation, and the Admins tab. The other tabs from PLAN.md §7 come in later features and are not shown yet. Every page works with the keyboard alone, shows visible focus, and meets WCAG 2.1 AA contrast.

Edge cases:
- The only owner loses their authenticator: there is a documented [OPERATOR] recovery path, and no back door in the dashboard.
- Bootstrap settings are missing or weak on first start: the bot refuses to start instead of creating a weak owner.
- The same valid code is submitted twice at the same moment: only one sign-in succeeds.
- The database is unreachable: sign-in fails with a generic error, and the health check reports unhealthy.
- The admin's clock is more than one 30-second step off: the code is refused.
- A flood of sign-in attempts from many IP addresses: lockout counters and session storage stay within fixed size limits.

Out of scope (later features): WhatsApp linking, staff registration and approvals, staff users and roles, the command catalog and network queries, staff rate limits, the Overview, Activity, Audit and Settings tabs (including search, CSV export and a verify button), and all of phase 2.

New audit events: PLAN.md §5 lists admin_login / admin_login_failed and 2fa_enrolled. This feature also needs events for admin added, role changed and disabled, 2FA reset, sign-out, session revoked, owner bootstrap and audit purge. Name them in the spec; PLAN.md §5 gets updated when the feature is done.

Success criteria:
- No one reaches any dashboard data without both the correct password and a fresh code.
- Every action listed above produces exactly one audit record, and a hand-edited record is reported at its exact position every time.
- After a restart, no earlier session is accepted.
- Admin API responses and stdout logs contain no passwords, hashes, secrets, tokens, server file paths or unmasked phone numbers, checked by automated scans.
- The bot's database account is refused on every attempt to change or delete an audit record.
