# Feature Specification: Teams and Team Messages

**Feature Branch**: `main` (no feature branch created; spec directory `specs/003-teams-messaging`)

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "Teams and team messages for AlphaBot (follows feature 002 whatsapp-registration). Owners and admins manage teams on a new Teams tab in the admin dashboard: create, rename, delete, with member counts; auditors can read the team list (names and counts, no members). On the Users tab, owners and admins assign each approved user to zero or more teams (a user can be in more than one team). Teams are not assigned at approval time: group APPROVE and dashboard Approve stay unchanged. Teams grant no access and no commands (roles do that). Second part: an owner or admin can send a WhatsApp message from the dashboard to one or more teams; the bot delivers it to each active member with access (suspended, revoked and expired users are skipped), once per person even if they are in several of the chosen teams. Constraints from the constitution and feature 002: every change and every send is audited with no personal data in audit text; sends go through the paced outbox (at least 2 s between messages) because of WhatsApp ban risk, so a large send takes time and must show progress; FR-014 today only allows replies and registration outcomes, so team messages are a new, deliberate exception that the spec must define (limits on size and frequency, who may send, what the recipient sees, whether recipients can opt out). Decided with Min 2026-12-08: Teams tab for management, assignment on Users tab only, both parts in one Spec Kit feature."

## Actors

- **User**: a staff member with an approved registration (feature 002). May belong to any number of teams.
- **Admin**: signs in to the dashboard (feature 001). Owners and admins manage teams, assign members and send team messages; auditors can only look.
- **System**: the bot itself, delivering a team message one recipient at a time and recording the outcome.

## Clarifications

### Session 2026-12-08 (before specify)

- Q: Should teams and team messages be built as a quick change to feature 002 or as their own feature? → A: Their own Spec Kit feature, covering both team assignment and team messages.
- Q: Where are teams created, renamed and deleted? → A: On a new Teams tab, like the Roles tab. The Users tab only assigns users to teams.
- Q: Can a new user be put into teams when their registration is approved? → A: No. Approval stays as it is; teams are assigned afterwards on the Users tab.

### Session 2026-12-08 (specify)

- Q: What are the send limits? → A: At most 300 recipients per send and at most 10 sends per day across all admins (FR-021).
- Q: May recipients stop team messages? → A: Yes, per team: `STOP <team>` / `BERHENTI <team>` stops that team's messages, `START <team>` / `MULA <team>` resumes them (FR-024).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An admin creates teams (Priority: P1)

An owner or admin opens the Teams tab, creates teams such as "NOC North" and "Field Ops", renames one, and deletes one that is no longer needed. Each team shows how many users are in it. An auditor can open the same tab and see the team names and member counts, but not who is in them and not the controls.

**Why this priority**: nothing else in the feature works without teams.

**Independent Test**: on a dashboard with no teams, create two, rename one, delete one; the list and the audit records match each step, and an auditor sees the list without controls.

**Acceptance Scenarios**:

1. **Given** no teams, **When** an admin creates "NOC North", **Then** it appears in the list with 0 members and one audit record names the admin and the team.
2. **Given** a team "NOC North" exists, **When** an admin tries to create "noc north", **Then** it is refused because team names are unique regardless of case.
3. **Given** a team with 12 members, **When** an admin deletes it after confirming, **Then** the team and its 12 memberships are gone, the users themselves are untouched, and one audit record names the admin, the team and the number of memberships removed.
4. **Given** an auditor is signed in, **When** they open the Teams tab, **Then** they see names and member counts only, and any attempt to change a team is refused and audited.

---

### User Story 2 - An admin assigns users to teams (Priority: P1)

On the Users tab, an owner or admin picks a user and ticks the teams they belong to, including several at once, or none. The Users list shows each user's teams and can be filtered by team.

**Why this priority**: team messages need members; this is the only way to add them.

**Independent Test**: assign one user to two teams and another to one; filter the Users list by each team; remove a user from a team; the counts on the Teams tab and the audit records follow every change.

**Acceptance Scenarios**:

1. **Given** a user in no team, **When** an admin puts them in "NOC North" and "Field Ops", **Then** the user shows both teams, both teams' counts go up by one, and one audit record names the admin, the user and the teams added.
2. **Given** a user in two teams, **When** an admin removes one, **Then** only that membership goes, and one audit record names the team removed.
3. **Given** the Users list, **When** an admin filters by "Field Ops", **Then** only that team's members are listed.
4. **Given** a suspended, revoked or expired user, **When** an admin changes their teams, **Then** the change is allowed (membership does not depend on access), but team messages still skip them (User Story 3).

---

### User Story 3 - An admin sends a message to one or more teams (Priority: P2)

An owner or admin opens a "Send to teams" form, chooses one or more teams, writes a message and sees, before sending, how many people will get it and how long it will take. After confirming, the bot delivers it on WhatsApp to every member of the chosen teams who currently has access, once per person even if they are in several of the chosen teams. The dashboard shows the send's progress (sent, waiting, failed, skipped) until it finishes, and keeps a history of past sends.

**Why this priority**: it is the reason teams exist, but it depends on Stories 1 and 2 and carries the WhatsApp ban risk, so it comes second.

**Independent Test**: with two overlapping teams (one person in both, one suspended member), send one message; each eligible person gets it exactly once, the suspended member is listed as skipped, the progress counts add up, and the history shows the send.

**Acceptance Scenarios**:

1. **Given** "NOC North" has 5 members with access and "Field Ops" has 3, one of whom is also in "NOC North", **When** an admin sends a message to both, **Then** 7 people receive it, each once, and the preview before sending said 7.
2. **Given** a chosen team includes a suspended, a revoked and an expired user, **When** the message is sent, **Then** those three are counted as skipped and receive nothing.
3. **Given** a send to 50 people is in progress, **When** the admin watches the dashboard, **Then** the counts move as messages go out, at no more than one message every 2 seconds.
4. **Given** a send is in progress, **When** the bot restarts or WhatsApp disconnects, **Then** delivery resumes after it is connected again and no one receives the message twice.
5. **Given** a send is in progress, **When** the admin cancels it, **Then** nobody still waiting receives it, and the history shows how many were sent before the cancel.
6. **Given** a recipient receives the message, **When** they read it, **Then** it starts with a short header naming the team or teams it was sent to, followed by the admin's text.
7. **Given** an auditor is signed in, **When** they open the send history, **Then** they can see each send's teams, sender, time, text and counts, but cannot send or cancel, and cannot see who the recipients were.

---

### User Story 4 - Team messages stay within safe limits (Priority: P2)

The bot's number must not be banned by WhatsApp and staff must not be flooded, so team messages have limits on length, recipients per send and sends per day, and recipients have the agreed way to stop them.

**Why this priority**: a ban would cut every staff member off the bot, including registration and, later, commands.

**Independent Test**: try a message over the length limit, a send over the recipient limit and one send more than the daily limit; each is refused before anything is sent, with a clear reason, and the refusal is audited.

**Acceptance Scenarios**:

1. **Given** a message longer than the length limit, **When** the admin tries to send it, **Then** it is refused before sending and the form says how long it may be.
2. **Given** the chosen teams have more than 300 eligible members, **When** the admin tries to send, **Then** it is refused before sending, with the limit and the count.
3. **Given** 10 sends have been made today, **When** an admin tries another, **Then** it is refused, and the form says when sending is possible again.
4. **Given** a user in "NOC North" and "Field Ops", **When** they send `STOP NOC North`, **Then** they are told they will no longer get "NOC North" messages, later sends to "NOC North" alone skip them, and a send to both teams still reaches them once with a header naming only "Field Ops".
5. **Given** that user opted out of "NOC North", **When** they send `START NOC North`, **Then** they get its messages again and are told so.
6. **Given** a user sends `STOP` with no team, **When** the bot replies, **Then** the reply lists their teams and shows how to stop one.

### Edge Cases

- **A team member has no access when the send reaches them** (suspended or expired during a long send): checked again just before each delivery; they are skipped, not sent to.
- **A user is in several chosen teams**: one delivery; the header names every chosen team they are in and have not opted out of.
- **A user opted out of every chosen team they are in**: they are skipped as opted out.
- **`STOP <team>` for a team the user is not in, or a name that doesn't exist**: a short reply saying they are not in that team; nothing changes. The reply never lists teams they are not in.
- **`STOP <team>` when already stopped (or `START` when already receiving)**: nothing changes, no reply beyond the first; counted, not audited (like a repeated `LANG`, feature 002).
- **A user is removed from a team they had opted out of, then added again**: they start receiving that team's messages again (the opt-out belonged to the old membership).
- **A user is added to a team after a send started**: they are not added to that send; the recipient list is fixed when the send is confirmed.
- **A team is renamed or deleted while a send to it is running**: the send continues to the recipients fixed at confirmation; the history keeps the team name as it was when sent.
- **The bot is not linked or not connected when a send is confirmed**: the send is accepted and waits; it starts when the bot connects. If it can't start or finish within 24 hours, the remaining recipients are marked failed (not sent) and the history says so.
- **WhatsApp refuses one delivery**: that recipient is marked failed and the send continues with the rest; failures are not retried automatically.
- **Two admins send at the same moment**: both sends are accepted (within the daily limit) and run one after the other, never interleaving faster than the pacing allows.
- **A recipient replies to a team message**: their reply is handled like any other message from a user (feature 002 FR-034); it does not go back to the admin.
- **The user's personal details are purged** (revoked for 365 days, feature 002 FR-039a): their memberships are removed with them.
- **A team message is sent while registration outcomes and other replies are waiting**: every outbound message shares the same pacing; replies to people who just wrote must not wait behind a long team send.

## Requirements *(mandatory)*

### Functional Requirements

**Teams**

- **FR-001**: Owners and admins MUST be able to create, rename and delete teams on a Teams tab. Team names MUST be unique regardless of case, 2 to 40 characters, letters, digits, spaces and hyphens, trimmed.
- **FR-002**: Deleting a team MUST remove its memberships, MUST NOT change the users themselves, and MUST require a confirmation that shows how many members the team has.
- **FR-003**: The Teams tab MUST show each team's member count. Auditors MAY see the team names and counts, and MUST NOT see members or the controls.
- **FR-004**: Teams MUST NOT grant or deny any access or command. Access stays with roles and user state.

**Team membership**

- **FR-005**: On the Users tab, owners and admins MUST be able to set the teams a user belongs to: zero, one or several.
- **FR-006**: The Users list MUST show each user's teams and MUST be filterable by team.
- **FR-007**: Membership MUST NOT depend on the user's state; a suspended, revoked or expired user may stay in teams.
- **FR-008**: Team assignment at approval time is out of scope: group `APPROVE` and the dashboard's Approve MUST stay as feature 002 defines them.
- **FR-009**: When a revoked user's personal details are purged (feature 002 FR-039a), their memberships MUST be removed too.

**Team messages**

- **FR-010**: Only owners and admins MAY send a team message. An auditor's attempt MUST be refused and audited.
- **FR-011**: A send MUST name one or more teams and a message text. Before it is confirmed, the dashboard MUST show how many people will receive it, how many members will be skipped (and why: suspended, revoked, expired, opted out), and roughly how long delivery will take at the pacing in FR-016.
- **FR-012**: The recipients MUST be every member of the chosen teams who has access (feature 002: active and not expired) at the moment the send is confirmed, each counted once even if they are in several of the chosen teams. The list is fixed at that moment.
- **FR-013**: Each recipient's access MUST be checked again just before their message goes out; a recipient who no longer has access MUST be skipped.
- **FR-014**: The delivered message MUST start with a short header naming the team or teams the recipient belongs to among those chosen, followed by the admin's text exactly as written. It MUST NOT include the sending admin's username or any other recipient's details.
- **FR-015**: Team messages are a deliberate exception to feature 002 FR-014 ("never send to a number that has not written first"): they go only to approved users, who have written to the bot before, and only through FR-010 to FR-025.
- **FR-016**: Every outbound message, team or otherwise, MUST keep at least 2 seconds between any two sends. Replies to people who just wrote and registration outcomes MUST go out before waiting team deliveries, so a long send never delays them by more than the pacing of one message.
- **FR-017**: Delivery progress MUST survive a restart or a WhatsApp disconnect: after reconnecting, delivery continues with the recipients still waiting, and no one receives the same team message twice. A delivery that was being sent at the moment the process stopped MUST be marked failed (reason "interrupted") and not resent, because the bot can't know whether it arrived; it shows in the send's failed count.
- **FR-018**: A send that cannot finish within 24 hours of being confirmed MUST stop, with the recipients still waiting marked failed and the send marked incomplete.
- **FR-019**: An owner or admin MUST be able to cancel a send in progress; nobody still waiting receives it after the cancel.
- **FR-020**: The dashboard MUST show each send's progress while it runs (sent, waiting, failed, skipped) and keep a history of sends with their teams (as named when sent), sender, time, text, outcome counts and status (waiting, running, finished, cancelled, incomplete). Owners and admins MAY see which recipients failed or were skipped; auditors MUST NOT see recipients.
- **FR-021**: A team message MUST be at most 1,000 characters. A send MUST be refused before anything is sent when it has more than 300 recipients, or when the daily cap of sends has already been confirmed that day (10 until an admin changes it on the Settings tab, 1 to 50; changed 2026-12-09; a day starting at 00:00 Malaysia time, counted across all admins; cancelled sends count).
- **FR-022**: Each refusal (too long, too many recipients, daily limit, not allowed) MUST say why on the form and MUST be audited.
- **FR-023**: A recipient's reply to a team message MUST be handled like any other message from that user (feature 002 FR-034). Replies are not forwarded to admins in this feature.
- **FR-024**: A user with access MUST be able to stop and resume one team's messages from WhatsApp: `STOP <team>` or `BERHENTI <team>` stops it, `START <team>` or `MULA <team>` resumes it, the team name matched regardless of case. The bot confirms each change in the user's language. `STOP` or `BERHENTI` with no team MUST get a reply listing the user's own teams and the command to use. That reply and the "not in that team" reply are limited to 3 per user per 24 hours, separately from every other reply, so a user can't make the bot answer without limit; further ones are only counted. The opt-out belongs to the membership: removing the user from the team clears it. Each change MUST write one audit record (actor the user, target the team id); a command that changes nothing is only counted (feature 002 `msg_summary`).
- **FR-024a**: The Users tab MUST show, for each user, which of their teams they have stopped. The send preview (FR-011) MUST count opted-out members as skipped. Admins cannot override an opt-out; they can remove and re-add the membership, which the user then sees as a new membership.
- **FR-025**: The text of a team message MUST NOT be checked or changed by the bot apart from removing control characters, and MUST NOT be echoed into logs.

**Audit and privacy**

- **FR-026**: Each of these MUST write exactly one audit record with the actor, the target and the result: team created, renamed, deleted (with the number of memberships removed), a user's teams changed (teams added and removed, by team id), a team message sent (with the team ids and the number of recipients), a send cancelled, a send finished or stopped (with its outcome counts), each delivery's outcome (sent, failed, or skipped when access or opt-out is re-checked just before sending; target the user's id), each opt-out change, and every refused attempt. Members skipped when the send is confirmed are counted in the send's own record. *Changed in planning (constitution V: every system action is audited; research T7).*
- **FR-027**: Audit records MUST NOT contain the message text, team members' names, numbers or staff IDs. Team names MAY appear only as team ids.
- **FR-028**: Every change on these pages MUST require the dashboard's own request header and origin, every role check MUST happen on the server, and staff-supplied and admin-supplied text MUST be shown as plain text (as in features 001 and 002).
- **FR-029**: Logs MUST NOT contain the message text or any recipient's number or name; they MAY contain the send's id and counts.

**Retention**

- **FR-030**: The record of who a send went to (per-recipient status) MUST be removed 90 days after the send ends. The send's summary (teams, sender, time, text, counts) MUST be kept for 365 days, then removed.

### Key Entities

- **Team**: a named group of users. Name (unique regardless of case), when created, member count. Grants nothing.
- **Team membership**: a user in a team. A user may have many; a team may have many.
- **Team message (send)**: one message to one or more teams. Who sent it, when, the text, the chosen teams (and their names at the time), status (waiting, running, finished, cancelled, incomplete), and outcome counts.
- **Delivery**: one recipient of a send. Which user, which of the chosen teams they belong to, and status (waiting, sent, failed, skipped with a reason). Fixed when the send is confirmed.
- **Opt-out**: per membership (a user in a team), whether that user has stopped that team's messages.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An admin can create a team and put 10 users in it in under 3 minutes on the dashboard.
- **SC-002**: In a send to overlapping teams, every eligible person receives the message exactly once, and no suspended, revoked or expired user, and no one opted out of every chosen team they are in, receives it.
- **SC-003**: A send to 100 people finishes in under 5 minutes while the bot stays connected, and never sends two messages less than 2 seconds apart.
- **SC-004**: While a team send is running, a message from a staff member still gets its reply within 30 seconds (as feature 002 SC-002).
- **SC-005**: After a restart in the middle of a send, the send finishes with no duplicate deliveries.
- **SC-006**: No audit record and no log line contains a team message's text or any recipient's number, name or staff ID.
- **SC-007**: An auditor can see the team list and the send history, and cannot see members or recipients, or change or send anything.
- **SC-008**: A user's `STOP <team>` takes effect for every send confirmed after it, and the user gets a confirmation within 30 seconds.

## Assumptions

- Feature 002 is deployed: users, roles, the WhatsApp link, the paced outbox and the Users tab exist.
- Owners and admins may send; there is no second-person approval for a send.
- The 1,000-character limit fits a short notice; longer documents are out of scope (no attachments, images or files in this feature).
- The header is in English for everyone, for example `[AlphaBot · NOC North]`, so it doesn't depend on each user's language setting; the admin's text is sent as written.
- Team messages are plain text. Scheduled sends, templates, read receipts and replies routed back to admins are out of scope.
- 24 hours is long enough to finish any send allowed by FR-021 even with interruptions.
- Retention (FR-030) follows the pattern of feature 002's registration and user purges, in the existing daily job.
- This feature is numbered 003, ahead of the command gateway that `docs/PLAN.md` listed as feature 3; the plan's feature list is renumbered when this spec is accepted.
