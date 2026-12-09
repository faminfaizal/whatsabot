# Feature Specification: WhatsApp Registration

**Feature Branch**: `main` (no feature branch created; spec directory `specs/002-whatsapp-registration`)

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "whatsapp-registration: WhatsApp link and unlink of the bot's own number from the admin dashboard, sender identity from WhatsApp (remoteJid, or senderPn for @lid), unknown-number handling (one reply per 24 h), JOIN/DAFTAR registration flow with refs like RG-0001 (PENDING to APPROVED, REJECTED or EXPIRED, 72 h expiry), approvals via the admin group (APPROVE RG-0001 [ROLE] / REJECT RG-0001 <reason>) and the dashboard, roles, users, and the Registrations, Users and Roles tabs. This is feature 2 of the MVP in docs/PLAN.md (build steps 2-3)."

## Actors

- **Staff member**: a person who messages the bot from their own WhatsApp number. Unknown until approved; then a **user**.
- **User**: a staff member with an approved registration. Has one role and one state (active, suspended or revoked).
- **Approver**: a member of the admin WhatsApp group whom an admin has picked as an approver on the dashboard.
- **Admin**: signs in to the dashboard (feature 001). Owners and admins can change things; auditors can only look.
- **Operator**: a person at the server, not the development agent. Runs deploys and migrations. Every operator step is labelled [OPERATOR].
- **System**: the bot itself acting without a person (expiring registrations, purging old ones, reconnecting WhatsApp).

## Clarifications

### Note 2026-12-09 (feature 005)

- Auditors now see staff names, never phone numbers, staff IDs or departments, through the Activity and Audit tabs of feature 005 (and the CSV export). This is a deliberate widening of what an auditor sees of staff, agreed with Min on 2026-12-09; the Users and Registrations tabs stay closed to auditors (FR-045a, FR-046).

### Session 2026-12-08 (spec review)

- Q: Should every inbound message write its own audit record, as constitution V required? → A: No. The constitution is amended (v1.1.0): messages that change nothing are counted in memory and written as one daily `msg_summary` record per kind; every registration, decision, change and refused approval attempt still writes its own record.
- Q: What does a suspended user get when they send `JOIN`? → A: The generic once-per-24-hours reply, never the template, so the bot does not reveal the suspension.
- Q: How is a sender who is not yet a user identified in the audit, given that their number must not appear there? → A: By their registration ref. With no ref (for example a sender whose number can't be resolved), the actor is left empty and the request ref identifies the event.
- Q: How are approvers chosen? → A: An admin picks them from the admin group's member list on the dashboard, which stores each member's number and WhatsApp private identifier, so approvals work even when WhatsApp shows only the private identifier in the group.
- Q: Who may link or unlink the bot's WhatsApp number? → A: Owners and admins; auditors can only see the status (FR-001, FR-003, FR-008).
- Q: Which roles can an approver give from the admin group? → A: Only enabled roles an admin has marked "can be granted from the group"; any other role is given on the dashboard (FR-026, FR-036).
- Q: Should auditors see staff members' personal details on the Registrations and Users pages? → A: No. Auditors cannot open the Registrations and Users pages at all (FR-045a).
- Q: Should the request summary in the admin group show the full phone number or a masked one? → A: Masked (`+60••••6789`); the full number is only on the dashboard for owners and admins (FR-022).
- Q: What language is the single reply to an unknown number in? → A: English only (FR-016).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An admin links the bot's WhatsApp number from the dashboard (Priority: P1)

A signed-in owner or admin opens the dashboard and sees the bot's WhatsApp status: not linked, waiting for a scan, connected, reconnecting, logged out, or replaced by another device. When the bot is not linked, they ask for a link code. A QR code appears, they scan it from the bot's own phone (WhatsApp, Linked devices), and the status becomes connected and shows which number is linked. Later they can unlink, which signs the bot out of WhatsApp and clears its login.

**Why this priority**: nothing else in this feature, and nothing in the later command features, can run until the bot has a WhatsApp login. The bot has its own number, so the link must be possible without anyone touching the server.

**Independent Test**: start the bot with no WhatsApp login, sign in as an admin, request a link code, scan it with a test phone, and watch the status change to connected. Restart the bot and confirm it reconnects by itself. Unlink and confirm the status returns to not linked.

**Acceptance Scenarios**:

1. **Given** no WhatsApp login exists, **When** an owner or admin requests a link code, **Then** a QR code is shown and refreshes before it expires, and the status reads "waiting for scan".
2. **Given** a QR code is showing, **When** the phone scans it, **Then** the status becomes "connected", the linked number is shown, and one `wa_linked` audit record exists.
3. **Given** the bot is connected, **When** the bot restarts, **Then** it reconnects without anyone opening the dashboard, and no QR is requested.
4. **Given** the bot is connected, **When** an owner or admin chooses unlink and confirms, **Then** the bot signs out of WhatsApp, its saved login is cleared, the status reads "not linked", and one `wa_unlinked` audit record exists.
5. **Given** the same WhatsApp login is opened on another server or device so that this one is replaced, **When** that happens, **Then** the status reads "replaced" and the bot does not fight to reconnect.
6. **Given** the number is logged out from the phone, **When** the bot is told so, **Then** the saved login is cleared and the status reads "logged out, scan again".
7. **Given** an auditor is signed in, **When** they open the WhatsApp page, **Then** they see the status but cannot request a code, unlink or change anything, and the server refuses the attempt even if the request is forged.
8. **Given** a QR code is showing, **When** anyone who is not a signed-in owner or admin asks for it, **Then** it is not returned, and it is never written to any log.

---

### User Story 2 - A staff member asks for access and an approver decides in the admin group (Priority: P1)

A staff member messages the bot `JOIN` (or `DAFTAR` in Bahasa Melayu). The bot replies with a short template: name, staff ID, department, reason. The staff member sends it back filled in. The bot creates a registration with a ref like `RG-0001` and tells the staff member it is pending. A summary appears in the admin group. A listed approver replies `APPROVE RG-0001 NOC` (the role is optional) or `REJECT RG-0001 <reason>`. The staff member is told the outcome and, if approved, can start using the bot.

**Why this priority**: this is how people get access at all. Without it the bot has no users.

**Independent Test**: with the bot linked and an admin group configured, send `JOIN` from a test number, return the filled template, approve it from an approver's number in the group, and confirm the registrant becomes an active user with the chosen role and gets a welcome message.

**Acceptance Scenarios**:

1. **Given** an unknown number, **When** it sends `JOIN`, **Then** it gets the template in English; **When** it sends `DAFTAR`, **Then** it gets the template in Bahasa Melayu.
2. **Given** the template was sent, **When** the number returns it with all four fields valid, **Then** one registration with the next ref is created as pending, the number is told its ref, and a summary with the ref and the approve/reject instructions is posted in the admin group.
3. **Given** a returned template with a missing or invalid field, **When** it arrives, **Then** no registration is created and the reply names the fields to fix.
4. **Given** a pending registration, **When** a listed approver in the admin group sends `APPROVE RG-0001 NOC`, **Then** the registration becomes approved, the number becomes an active user with role NOC, the group gets a one-line confirmation, and the registrant gets a welcome message.
5. **Given** a pending registration, **When** an approver sends `APPROVE RG-0001` with no role, **Then** the default role from the settings is used.
6. **Given** a pending registration, **When** an approver sends `REJECT RG-0001 not on our staff list`, **Then** the registration becomes rejected, the registrant is told only that the request was not approved and to contact their admin (the reason stays internal), and the group gets a one-line confirmation.
7. **Given** a number that already has a pending registration, **When** it sends `JOIN` again, **Then** no second registration is created and it is told its existing ref.
8. **Given** a pending registration, **When** nobody decides within the expiry period (72 hours by default), **Then** it becomes expired, the registrant is told, and the group is told once.
9. **Given** a message in the admin group from someone who is not a listed approver, **When** it contains `APPROVE` or `REJECT`, **Then** it has no effect, the group gets no reply, and one `auth_denied` audit record exists.
10. **Given** an approver sends `APPROVE RG-0001 NOSUCHROLE`, **When** the role does not exist, is disabled, or is not marked "can be granted from the group", **Then** the registration stays pending and the group is told the role was not accepted and can be given on the dashboard.

---

### User Story 3 - An admin decides registrations on the dashboard (Priority: P1)

An owner or admin opens the Registrations tab, sees pending requests (ref, name, staff ID, department, reason, language, number, age), and approves with a role or rejects. They can also see decided and expired ones. If the same registration is decided in the group at the same moment, exactly one decision takes effect and the other person is shown the outcome.

**Why this priority**: the group is optional convenience; the dashboard is the always-available way to decide, and the owner of the bot needs it before an admin group even exists.

**Independent Test**: create a pending registration, approve it from the dashboard with a role, and confirm the user, the welcome message and the audit record. Then decide another registration from the group and the dashboard at the same time and confirm only one wins.

**Acceptance Scenarios**:

1. **Given** pending registrations, **When** an owner or admin opens the Registrations tab, **Then** they are listed oldest first with all submitted details and how long until each expires.
2. **Given** a pending registration, **When** an admin approves it and picks a role, **Then** the outcome is the same as an approval in the group, and the audit record shows the admin as the actor.
3. **Given** a pending registration, **When** an approval from the group and a rejection from the dashboard arrive at the same moment, **Then** exactly one is applied, the loser is told "already decided" with the outcome, and the audit holds exactly one decision for that ref.
4. **Given** an auditor, **When** they try to open the Registrations tab, **Then** it is not offered to them, and the server refuses both reading and deciding, even for a forged request.
5. **Given** decided or expired registrations, **When** an admin filters by status, **Then** they can see them until they are purged (30 days for rejected and expired ones).

---

### User Story 4 - Admins manage users and roles (Priority: P2)

On the Users tab, an owner or admin searches for a user, changes their role, suspends or revokes them, reactivates a suspended user, and sets or clears an access expiry date (for contractors). Users idle for more than 90 days are flagged. On the Roles tab they create, rename, enable, disable and delete roles, and choose which role is the default for approvals. Users can switch their own reply language by messaging `LANG EN` or `LANG BM`.

**Why this priority**: it controls who may use the bot after approval, but a first approval already works without it.

**Independent Test**: approve a user, suspend them, confirm the bot treats their next message as it would a user without access, reactivate, set an expiry date in the past, and confirm access ends. Create a role and approve a registration with it.

**Acceptance Scenarios**:

1. **Given** users exist, **When** an admin searches by name, staff ID, department or number, **Then** matching users are listed with role, state, expiry, last seen and registration date; filters narrow by state and role.
2. **Given** an active user, **When** an admin suspends them, **Then** their next message gets the same single reply an unknown number gets and no access, and one `user_suspended` audit record exists.
3. **Given** a suspended user, **When** an admin reactivates them, **Then** they are active again and one `user_reactivated` audit record exists.
4. **Given** an active user, **When** an admin revokes them, **Then** their access ends, and one `user_revoked` audit record exists. They may later send `JOIN` to register again.
5. **Given** a user with an access expiry date, **When** that date has passed, **Then** the bot treats them as having no access, even though their state still reads active, and the dashboard shows them as expired.
6. **Given** a user not seen for more than 90 days, **When** an admin opens the Users tab, **Then** that user carries an "idle" flag.
7. **Given** a role that has users, **When** an admin tries to delete it, **Then** the deletion is refused and the admin is told how many users hold it; disabling is allowed and stops new approvals using it.
8. **Given** an admin changes a user's role or a role's name, **When** it is saved, **Then** exactly one `role_changed` audit record exists with the old and new values.
9. **Given** an active user, **When** they send `LANG BM`, **Then** their replies switch to Bahasa Melayu from the next message.

---

### User Story 5 - Strangers and mistakes are handled safely (Priority: P2)

The bot treats every sender according to what WhatsApp says about them, never what the message says. An unknown number that sends anything other than `JOIN`/`DAFTAR` gets one polite reply per 24 hours and then silence. Group messages are ignored, except the admin group. A sender whose number cannot be worked out is treated as unknown and the event is audited.

**Why this priority**: it protects access control and the bot's WhatsApp number from spam amplification and bans, but it is invisible when everything goes right.

**Independent Test**: from an unknown number send five unrelated messages and confirm one reply; send `JOIN` four times in a day and confirm replies stop after the third; post in a normal group and confirm nothing happens; simulate a sender with a hidden-number identifier and confirm the number is resolved from WhatsApp's own metadata.

**Acceptance Scenarios**:

1. **Given** an unknown number, **When** it sends five unrelated messages in 24 hours, **Then** it gets exactly one reply ("For registered staff. Send JOIN to request access."), and later ones get none.
2. **Given** an unknown number, **When** it sends `JOIN` or an incomplete template more than 3 times in a day, **Then** replies stop after the third.
3. **Given** a message that begins `APPROVE RG-0001` from a staff member's private chat, **When** it arrives, **Then** it is not an approval: approvals count only from listed approvers in the admin group or from the dashboard.
4. **Given** a message whose text claims to be from another number or says "I am an approver", **When** it arrives, **Then** the claim is ignored; identity comes only from WhatsApp.
5. **Given** a sender that WhatsApp reports with a hidden-number identifier and a phone number in its metadata, **When** the message arrives, **Then** the number is used, and the hidden identifier is remembered for that user.
6. **Given** a sender whose number cannot be resolved, **When** the message arrives, **Then** the sender is treated as unknown, and one `auth_denied` audit record exists.
7. **Given** a message in any group other than the admin group, **When** it arrives, **Then** nothing is done, nothing is replied, and nothing is written.
8. **Given** a suspended user, **When** they send anything, `JOIN` included, **Then** they get the same single 24-hour reply as an unknown number and never the template.
9. **Given** a revoked user, or one whose access has expired, **When** they send `JOIN`, **Then** they get the template and can register again; anything else gets the single 24-hour reply.
10. **Given** an active user, **When** they send anything other than `LANG`, **Then** they get one short fixed reply (name, role and that commands are not available yet) at most once per 24 hours.

---

### User Story 6 - Admins configure registration (Priority: P3)

An owner or admin chooses the admin group (from the groups the bot's number belongs to), picks the approvers from that group's member list, sets the default role, and sets how long a request stays pending. These settings are on a minimal Settings page; the full Settings tab (limits, upstreams, retention) comes with later features.

**Why this priority**: sensible defaults let the dashboard path work first, and the group path needs this only once.

**Independent Test**: pick a group and an approver, approve from that approver in that group, and confirm the same message from a non-approver or from another group does nothing.

**Acceptance Scenarios**:

1. **Given** the bot is connected, **When** an admin opens registration settings, **Then** they can choose the admin group from the groups the bot is in, and no group is chosen until they do.
2. **Given** no admin group is chosen, **When** a registration is created, **Then** it is still pending and decidable from the dashboard, and no group message is attempted.
3. **Given** an admin group is chosen, **When** an admin opens the approver list, **Then** they pick approvers from the group's current members; adding or removing one takes effect for the next group message and writes one `setting_changed` audit record.
4. **Given** an admin chooses a different admin group, **When** it is saved, **Then** the approver list is cleared and must be picked again from the new group's members.
5. **Given** an approver who WhatsApp shows in the group only by a private identifier, **When** they send `APPROVE`, **Then** the approval is accepted, because the identifier was stored when they were picked.
6. **Given** the expiry period setting, **When** an admin sets a value outside the allowed range, **Then** it is refused and the old value stays.
7. **Given** an auditor, **When** they open the settings, **Then** they can read them and cannot change them.

---

### Edge Cases

- **WhatsApp delivers the same message twice**: no second registration, no second reply, no second decision.
- **Messages that arrive late** (the bot was offline or reconnecting): messages sent more than 10 minutes before the bot saw them are not acted on, so an old `APPROVE` or a backlog of strangers cannot trigger a burst of actions or replies.
- **The bot restarts while a registration is pending**: it is still pending afterwards and can be decided by ref from the group or the dashboard. The 24-hour reply throttle and the `JOIN` attempt limits start again from zero (this is accepted; see Assumptions).
- **The admin group is deleted, the bot is removed from it, or the bot is unlinked**: registrations stay decidable on the dashboard; group notices are skipped, and the failure is shown in the dashboard status, not retried in a loop.
- **A registrant's number belongs to an existing user** who is active: the number is not treated as a new person; `JOIN` gets the active-user reply.
- **An approver replies to an already decided ref**: the group is told once that it is already decided, with the outcome, and nothing changes.
- **An approver mistypes the ref**: the group is told the ref was not found; no registration changes.
- **Two registrations with the same staff ID from different numbers**: both are allowed to be created; the approver sees both, and the dashboard flags the duplicate staff ID.
- **Template fields contain very long text, control characters, links or markup**: fields are length-limited and cleaned; markup is shown as plain text on the dashboard and in the group.
- **A user with a role that is later disabled**: they keep the role but their commands stop working until the role is enabled or changed (feature 003 defines commands); the dashboard flags the role as disabled.
- **The last enabled role**: cannot be disabled or deleted while it is the default role.
- **The audit record for a decision cannot be written**: the decision does not take effect and the person deciding is told with a request ref (constitution V).
- **A registration is decided while the bot is not connected** (for example on the dashboard during an unlink): the registrant is told once the bot is connected again, if that is within 24 hours of the decision; after that the message is dropped and the dashboard shows "not notified".
- **A staff member sends `JOIN` while the bot is offline for more than 10 minutes**: the message is ignored (FR-013) and they get no answer; they send it again. This is accepted.
- **A revoked user registers again**: on approval their user record is refreshed from the new registration (see FR-028), not duplicated.
- **A phone number is reused by a different person** later: an admin revokes the old user; the new person registers again as a new registration.
- **The database is unreachable while a message arrives**: the bot sends no reply that depends on stored data, and logs only a request ref.
- **The linked number's WhatsApp account is banned or restricted**: the status reads "refused" with a fixed explanation (never WhatsApp's raw error), and the bot stops retrying until an admin links again, so it does not deepen the restriction.

## Requirements *(mandatory)*

### Functional Requirements

**Link and unlink**

- **FR-001**: An owner or admin MUST be able to link the bot to a WhatsApp number from the dashboard by scanning a QR code that refreshes before it expires, with no operator action on the server.
- **FR-002**: The dashboard MUST show one of these statuses: not linked, waiting for scan, connected, reconnecting, logged out, replaced, refused (WhatsApp refused the number, for example a ban; no automatic retry). When connected it MUST show the linked number and since when.
- **FR-003**: An owner or admin MUST be able to unlink, after an explicit confirmation. Unlinking MUST sign out of WhatsApp and clear the saved login.
- **FR-004**: After a restart, a linked bot MUST reconnect without anyone opening the dashboard. A never-completed link MUST NOT retry forever.
- **FR-005**: Only one WhatsApp login MUST be held at a time. If WhatsApp reports that the login was replaced, the bot MUST NOT reconnect automatically, and the status MUST say so.
- **FR-006**: The QR code MUST only be returned to a signed-in owner or admin, MUST NOT be written to any log, and MUST NOT be stored beyond its short life.
- **FR-007**: Starting a link, linking, unlinking and logged-out events MUST each write one audit record (`wa_link_started`, `wa_linked`, `wa_unlinked`; a logout reported by WhatsApp writes `wa_unlinked` with the actor `system`, and so does WhatsApp replacing or refusing the login, with the reason `replaced` or `refused`). A link that is started but never scanned is therefore still on record.
- **FR-008**: Auditors MUST be able to see the status and MUST NOT be able to link, unlink or change anything; the check MUST happen on the server for every such request.

**Sender identity and message handling**

- **FR-009**: The sender's number MUST come only from WhatsApp's own sender metadata, and MUST NOT come from message text. When WhatsApp hides the number behind a private identifier, the number MUST be taken from the metadata WhatsApp supplies with the message, and that identifier MUST be remembered for the user.
- **FR-010**: A sender whose number cannot be resolved MUST be treated as unknown. The first such message from a sender in 24 hours MUST write one `auth_denied` audit record; later ones MUST only be counted (FR-043).
- **FR-011**: The bot MUST ignore every group message except messages in the configured admin group, and MUST ignore messages it sent itself, status updates and broadcasts.
- **FR-012**: The bot MUST NOT act on a message more than once, even if WhatsApp delivers it again.
- **FR-013**: The bot MUST NOT act on a message that was sent more than 10 minutes before the bot saw it.
- **FR-014**: The bot MUST send at most one reply per incoming message, MUST leave at least 2 seconds between any two outgoing messages, and MUST never send to a number that has not written to it first, except the outcome messages for a registration that number submitted (FR-024) and notices in the admin group.

**Unknown numbers and registration**

- **FR-015**: An unknown number sending `JOIN` MUST get the registration template in English; sending `DAFTAR` MUST get it in Bahasa Melayu. The language of that keyword is the user's starting language.
- **FR-016**: Any other message from an unknown number MUST get one fixed reply per number per 24 hours, then no reply until that period passes. The reply MUST be in English only: "For registered staff. Send JOIN to request access." The same reply goes to suspended, revoked and expired users (FR-033).
- **FR-016a**: A message from an unknown number MUST be treated as a template submission when it contains at least one of the field labels (Name/Nama, Staff ID/No. Staf, Department/Jabatan, Reason/Sebab), whether or not it starts with `JOIN` or `DAFTAR`. `JOIN` or `DAFTAR` followed by the filled fields in the same message MUST count as a submission. Any other message counts under FR-016.
- **FR-017**: A number MUST NOT get more than 3 replies per day to `JOIN`/`DAFTAR` and template submissions combined. Further ones MUST be ignored.
- **FR-018**: A returned template MUST contain a name, a staff ID, a department and a reason. Each MUST be non-empty and length-limited, with control characters removed. If any is missing or invalid, no registration is created and the reply MUST name the fields to fix.
- **FR-019**: A valid template MUST create exactly one pending registration with the next ref in the form `RG-` plus at least 4 digits (`RG-0001`, …, `RG-9999`, `RG-10000`), numbered in sequence and never reused, even after purging.
- **FR-020**: A number MUST have at most one pending registration. A second `JOIN` while one is pending MUST be answered with the existing ref and MUST NOT create another.
- **FR-021**: A number whose user is suspended, or is active and not expired, MUST NOT be able to create a registration. A suspended user's `JOIN` MUST get the FR-016 reply, never the template. A revoked user, or one whose access has expired, MAY register again.
- **FR-022**: A new registration MUST be posted to the admin group as a summary; if no group is chosen yet, or the bot is offline, every still-pending registration MUST be posted once a group is chosen and the bot is connected. The summary has with the ref, name, staff ID, department, reason, a masked number, and the exact `APPROVE`/`REJECT` instructions.
- **FR-023**: A registration MUST end as approved, rejected or expired, and MUST become expired when it has been pending longer than the configured period (default 72 hours; the period is a setting with an allowed range of 1 to 30 days). A registration's expiry time MUST be fixed when it is created; changing the setting MUST affect new registrations only.
- **FR-024**: When a registration is decided or expires, the registrant MUST be told the outcome in their language. A rejection message MUST NOT include the approver's reason. If the bot is not connected at that moment, the message MUST be sent once it is connected again, if that is within 24 hours of the decision or expiry; otherwise it MUST be dropped, and the dashboard MUST show the registration as "not notified". A registrant MUST NOT be told the same outcome twice.

**Approval**

- **FR-025**: An approval or rejection MUST be accepted only (a) from an approver in the configured admin group, where an approver is a group member picked on the dashboard and matched by the number or the WhatsApp private identifier stored when they were picked, or (b) from a signed-in owner or admin on the dashboard. Nothing else counts, including text in a private chat.
- **FR-026**: The group commands MUST be `APPROVE <ref> [ROLE]` and `REJECT <ref> [reason]`. The ref and role MUST be matched case-insensitively. If no role is given, the default role MUST be used. A role that does not exist, is disabled, or is not marked "can be granted from the group" MUST be refused in the group (this applies to the default role too), the registration MUST stay pending, and the reply MUST say the role was not accepted and that it can be given on the dashboard. The dashboard MAY give any enabled role.
- **FR-027**: The first decision on a registration MUST win, atomically. Automatic expiry counts as a decision. A later or simultaneous decision, from any source, MUST NOT change anything and MUST be told the registration is already decided and how.
- **FR-028**: An approval MUST create the user, or refresh an existing revoked or expired user for that number, and tell the registrant they have access. The user becomes active with the chosen role; name, staff ID, department and language come from the new registration; any old access-expiry date is cleared; a stored WhatsApp private identifier for that number is kept. There MUST never be two users for one number.
- **FR-029**: Messages in the admin group from someone who is not a listed approver MUST get no reply. An attempt to `APPROVE` or `REJECT` by such a person MUST write one `auth_denied` audit record.
- **FR-030**: The bot MUST confirm each decision in the admin group with one line. Besides that, it MUST post there only new registration summaries, expiry notices, and one-line replies to an approver's own `APPROVE`/`REJECT` (ref not found, role not accepted, already decided).

**Users, roles and state**

- **FR-031**: A user MUST have exactly one role and one state: active, suspended or revoked, with an optional access-expiry date. Only an active user whose expiry has not passed MUST be treated as having access.
- **FR-032**: An owner or admin MUST be able to change a user's role, suspend, reactivate, revoke, and set or clear the expiry date. Each MUST write one audit record (`user_suspended`, `user_reactivated`, `user_revoked`, `role_changed`, `user_expiry_changed`).
- **FR-033**: A suspended, revoked or expired user MUST get the FR-016 reply, with no information about why. Their `JOIN`/`DAFTAR` and template submissions follow FR-021.
- **FR-034**: An active user MUST be able to set their reply language with `LANG EN` or `LANG BM`. Until commands exist (feature 003), any other message from an active user MUST get one short fixed reply at most once per 24 hours.
- **FR-035**: The dashboard MUST flag users not seen for more than 90 days, and MUST show last seen accurate to within 5 minutes.
- **FR-036**: Role names MUST be unique, case-insensitively, 2 to 20 letters, digits or hyphens, and are the words used after `APPROVE <ref>`. An owner or admin MUST be able to create, rename, enable, disable and delete roles, mark or unmark a role as "can be granted from the group", and choose the default role. A new role MUST NOT be grantable from the group until an admin marks it.
- **FR-037**: A role that has users MUST NOT be deletable. The default role MUST NOT be disabled or deleted. There MUST always be at least one enabled role.
- **FR-038**: This feature MUST NOT grant or deny any command to a role; mapping roles to commands belongs to feature 003.

**Retention and privacy**

- **FR-039**: Rejected and expired registrations MUST be purged 30 days after they were decided or expired, automatically, once a day.
- **FR-039a**: A revoked user's personal details (name, staff ID, department, number) MUST be purged 365 days after revocation, unless they registered again in the meantime. The user's id and the audit records that point to it stay.
- **FR-040**: Registration details (name, staff ID, department, reason, number) MUST NOT appear in audit text, in stdout logs or in error messages. Logs MUST carry request refs and masked numbers (`+60••••6789`).
- **FR-041**: Every new log line MUST be covered by the log-scanning test.

**Audit**

- **FR-042**: Each of these MUST write exactly one audit record with the actor, the target, the result and a request ref. The actor is the user for a user, the approver's entry for an approver, the admin for an admin, and `system` for the bot. A sender who is not yet a user is identified by their registration ref; with no ref, the actor is left empty and the request ref identifies the event. The events are: `join_requested`, `user_approved`, `user_rejected`, `registration_expired`, `user_suspended`, `user_reactivated`, `user_revoked`, `user_expiry_changed`, `role_changed` (a user's role or a role's definition), `wa_link_started`, `wa_linked`, `wa_unlinked`, `setting_changed`, `auth_denied`, `msg_summary`, `user_lang_changed` (a user's `LANG` that changes their language), `registrations_purged` and `users_purged` (the daily retention jobs, when they remove anything), and `outcomes_dropped` (an outcome message given up after 24 h, FR-024).
- **FR-042a**: A refused attempt MUST also write one record, with result `denied` (constitution V): an approval or rejection refused because the ref was not found, the role was not accepted, the registration was already decided, or it lost a simultaneous decision writes `user_approved` or `user_rejected` with the reason; a change refused because of the admin's role writes that change's event.
- **FR-043**: Messages that change nothing (from unknown, suspended, revoked or expired senders, and non-command messages from active users) MUST NOT each write an audit record. They MUST be counted in memory by kind and written as one `system` `msg_summary` record per kind per day (constitution V, v1.1.0). Counts not yet written when the process stops are lost.
- **FR-044**: If the audit record for a decision, a user change or a role change cannot be written, the change MUST NOT take effect, and the person making it MUST be told with a request ref.

**Dashboard**

- **FR-045**: The dashboard MUST gain these pages: WhatsApp (status, link, unlink), Registrations, Users, Roles and a minimal registration settings page (admin group, approvers, default role, expiry period).
- **FR-045a**: Auditors MUST NOT be able to open the Registrations and Users pages or read their data; the server MUST refuse those requests from an auditor. Auditors MAY read the WhatsApp status, Roles and registration settings; in the settings, approvers' numbers MUST be masked for auditors (`+60••••6789`).
- **FR-046**: Every page MUST be fully usable with the keyboard alone, show visible focus, and meet WCAG 2.1 AA contrast (as in feature 001).
- **FR-047**: Every change made on these pages MUST require the dashboard's own request header and origin, and every role check MUST happen on the server (as in feature 001).
- **FR-048**: Names, reasons and any other submitted text MUST be shown as plain text, never as markup.
- **FR-049**: Errors shown to admins MUST carry a request ref that maps to the audit record and MUST NOT echo internal error details.
- **FR-050**: The dashboard MUST flag a registration whose staff ID matches another pending registration or an existing user, and MUST flag a user whose role is disabled.

### Key Entities *(include if feature involves data)*

- **WhatsApp link**: the bot's own login. Has a status, the linked number and a since-time. At most one exists. The login itself is kept as files on the server's volume, not in the database.
- **Registration**: a request for access. Has a ref (`RG-0001`), the submitted name, staff ID, department, reason, language and number, a status (pending, approved, rejected, expired), who decided and how (group or dashboard) and when, the role given on approval, its fixed expiry time, and whether the registrant has been told the outcome.
- **User**: an approved staff member. Has the number, name, staff ID, department, language, one role, a state (active, suspended, revoked), an optional access-expiry date, last seen, and any private identifier WhatsApp used for them.
- **Role**: a named group of users. Has a unique name, a description, an enabled flag, whether it can be granted from the admin group, and whether it is the default. Holds no command rights in this feature.
- **Approver**: a member of the admin group picked on the dashboard as allowed to decide. Stored with their number and the WhatsApp private identifier seen in that group, either of which identifies them. Cleared when the admin group changes.
- **Registration settings**: the chosen admin group, the approver list, the default role and the expiry period.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Once the phone has scanned the code, the dashboard shows "connected" within 30 seconds, and a link code is shown within 10 seconds of asking for one, in 100% of test runs.
- **SC-002**: With the bot connected, a valid template submission is answered with its ref, and its summary appears in the admin group, within 30 seconds in 100% of test runs; an approver's `APPROVE` or `REJECT` is confirmed in the group and the registrant is told within 30 seconds.
- **SC-003**: After a restart, a linked bot is back online without human action within 5 minutes in 100% of test runs.
- **SC-004**: In 100% of test runs, an unknown number sending 20 messages in 24 hours receives exactly one reply, and a number sending `JOIN` 10 times receives at most 3 replies.
- **SC-005**: In 100% of test runs, a registration decided at the same moment from the group and the dashboard ends with exactly one decision: one successful decision record, plus one `denied` record for the losing attempt.
- **SC-006**: In 100% of test runs, an approval or rejection from a non-approver, from a private chat, or from a message whose text claims another identity has no effect.
- **SC-007**: Every action in FR-042 produces exactly one audit record in 100% of test runs, and none of those records contains a name, staff ID, department, reason or full number.
- **SC-008**: In 100% of test runs, a redelivered message and a message older than 10 minutes cause no second registration, no second reply and no decision.
- **SC-009**: Every new dashboard page can be used from start to finish with the keyboard alone, with focus always visible.
- **SC-010**: After a suspension, revocation or expiry takes effect, the user's very next message gets no access in 100% of test runs.
- **SC-011**: Rejected and expired registrations older than 30 days are gone after the next daily run in 100% of test runs.

## Assumptions

- **Feature 001 is in place**: named admins with two-factor sign-in, roles owner/admin/auditor, sessions, the audit log with its hash chain, and the dashboard shell. This feature adds pages and audit events to them and changes none of their rules.
- **Who may do what**: owners and admins may link, unlink, decide registrations, manage users and roles, and change registration settings. Auditors may only read, and cannot open the Registrations and Users pages at all (clarified 2026-12-08, FR-045a), so they never see staff members' personal details.
- **Link method**: a QR code scanned from the bot's phone. A pairing code typed on the phone is out of scope.
- **The bot has its own number** and never shares a login with whatsabot or parking-permit (two processes on one login kick each other off). Making sure of that is the operator's job; the bot only reports "replaced".
- **A default role exists**: the first start of this feature creates one enabled role, `STAFF`, as the default and marked "can be granted from the group", so approvals work at once from both places. Admins can rename it, add roles, or change the default.
- **Registration language** is the language of the keyword used (`JOIN` = English, `DAFTAR` = Bahasa Melayu). `LANG` changes it afterwards. Messages are never auto-translated.
- **The summary posted in the admin group shows a masked number** (clarified 2026-12-08), not the full one. Name, staff ID and department are enough for approvers to decide, and the full number is on the dashboard for owners and admins.
- **A rejection reason is internal**: stored with the decision, shown to admins, never sent to the registrant.
- **A user who sends something else gets a fixed reply** in this feature because there are no commands yet. Feature 003 replaces it with `MENU` and the command router.
- **Revoked users may register again**; suspended users may not, because suspension is meant to be undone by an admin.
- **Approvers are picked members of the admin group** (clarified 2026-12-08), not "everyone in the group" and not "group admins". Picking from the member list stores the private identifier WhatsApp uses in the group, so approvers need not have messaged the bot first.
- **Outgoing pacing**: at least 2 seconds between any two outgoing messages (FR-014) is a starting value to lower the ban risk, not a measured limit.
- **Revoked users' details are kept 365 days** (FR-039a), matching the audit log's default retention, so audit records that name a user id can still be explained while they exist.
- **Admin group choice**: chosen from the groups the bot's number belongs to, not typed. If no group is chosen, group posting and group approvals are off and the dashboard path still works.
- **Messages sent more than 10 minutes before the bot sees them are ignored**: an approver whose `APPROVE` was lost must send it again.
- **Accepted loss on restart**: the 24-hour reply throttle and the daily `JOIN` limit are kept in memory and start again from zero after a restart (constitution IV). A stranger could get one extra reply after a restart. Pending registrations, users, roles and settings are durable.
- **Audit events** follow constitution v1.1.0 (amended 2026-12-08) and the updated `PLAN.md` §5: no per-message `msg_in`; `join_requested` per registration; one daily `msg_summary` per kind. New event names are `registration_expired`, `user_reactivated`, `user_expiry_changed` and `msg_summary`. The audit table already holds every column, so no table change is needed. The daily summary counts held in memory are lost on a stop, which the amendment accepts.
- **Out of scope**: command catalog, command access per role, `MENU`, rate limits per user, upstream APIs (feature 003); Overview, Activity and Audit tabs and the full Settings tab (feature 004); editing a user's name, staff ID or department; bulk import of users; notifying staff of expiry in advance; the AI path (phase 2).
