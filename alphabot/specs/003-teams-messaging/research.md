# Research: Teams and Team Messages (feature 003)

Decisions for [spec.md](spec.md), building on feature 002 (`specs/002-whatsapp-registration/research.md`, W1 to W21). Refs here are T1 to T14.

## T1. Storage

- **Decision**: migration `006_teams.sql` adds five tables in `alphabot`: `teams`, `user_teams` (the membership, with the per-team opt-out), `team_sends`, `team_send_teams` (the chosen teams and their names at send time) and `team_deliveries` (one row per recipient). `user_teams` has foreign keys to `users` and `teams` with `ON DELETE CASCADE`, so deleting a team removes its memberships in the same statement (FR-002). `team_send_teams` keeps `team_id` and `team_name` with **no** foreign key, so the history survives renames and deletes (spec edge cases).
- **Rationale**: every piece is either access-adjacent (who is in which team, who opted out) or needed to resume a send after a restart without duplicates (FR-017), so it must be durable (constitution IV). Five narrow tables keep each query simple.
- **Alternatives rejected**: a JSON list of team ids on `users` (no unique key, no per-team opt-out, hard to filter); keeping deliveries in memory (lost on restart, breaks FR-017).

## T2. Delivering a send: at most once per person

- **Decision**: a single in-process **team sender** works through one send at a time, oldest first, and one delivery at a time:
  1. claim the next `waiting` delivery by setting it to `sending` (a conditional `UPDATE … WHERE status = 'waiting'`)
  2. re-check the user's access and opt-out from MySQL (FR-013); if either fails, set `skipped` with the reason
  3. hand the message to the outbox and wait for WhatsApp to accept or reject it
  4. set `sent` or `failed`, with its audit record (T7), in one transaction
- **Restart**: on start, any delivery still `sending` (the process died between steps 1 and 4) becomes `failed` with reason `interrupted`, never resent. So a person can miss a message in that one instant, but never gets it twice (FR-017, SC-005).
- **Rationale**: WhatsApp can't tell us whether a message sent just before a crash arrived; at-most-once is the only way to guarantee "never twice". Feature 002's outcomes accepted one possible resend; here the spec forbids it.
- **Alternatives rejected**: resending `sending` rows (possible duplicates); a per-message idempotency key (WhatsApp has none for a sender).

## T3. Sharing the pacing with replies (FR-016, SC-004)

- **Decision**: the outbox gets two lanes. Replies, registration outcomes and admin-group posts use the normal lane; team deliveries use a **low** lane that is taken only when the normal lane is empty. The pacing (at least 2 s between any two sends) is shared. The team sender submits one delivery and waits for its result before the next, so at most one team message is ever queued.
- **Rationale**: a reply then waits for at most the one team message already on the wire, plus the 2 s gap (FR-016). Without lanes, 300 queued deliveries would hold replies for 10 minutes.
- **Alternatives rejected**: a second outbox (two queues could send closer than 2 s apart, breaking the ban-risk pacing); pausing sends while anyone is chatting (unbounded delay for team messages).

## T4. Limits (FR-021)

- **Decision**: fixed in code, not settings: 1,000 characters, 300 recipients per send, 10 sends per day across all admins. The day starts at 00:00 Malaysia time (UTC+8, no daylight saving). The count is `SELECT COUNT(*) FROM team_sends WHERE created_at >= <today 00:00 MYT>`, taken inside the confirming transaction after locking one guard row (`settings.team_send_guard`, `SELECT … FOR UPDATE`), so two admins confirming the 10th send at the same moment can't both pass. Cancelled sends count (spec).
- **Rationale**: the limits are ban-risk policy agreed with Min, not something to tune from the dashboard. The guard row serialises only send confirmations.
- **Alternatives rejected**: counting in memory (a restart would reset the count and allow 10 more sends that day; a restart must never widen a limit); counting audit records (works, but the `team_sends` table is the same durable fact and simpler to query).

## T5. Recipients and the header (FR-011, FR-012, FR-014)

- **Decision**: at confirmation, one query collects the members of the chosen teams with their membership's opt-out; the service groups them by user. For each user:
  - no access (state not active, or expired) → a `skipped` delivery, reason `no_access`
  - opted out of every chosen team they are in → `skipped`, reason `opted_out`
  - else a `waiting` delivery whose `team_names` are the chosen teams they are in and have not opted out of
  The 300 limit counts the `waiting` ones. The header is `[AlphaBot · <team names joined by ", ">]` then a newline and the text; names are cut so the header stays under 120 characters.
- **Rationale**: the preview (FR-011) runs the same grouping without writing, so the numbers shown are the numbers sent.

## T6. Opt-out commands (FR-024)

- **Decision**: in feature 002's active-user path (router), before `LANG`: `^(STOP|BERHENTI|START|MULA)(\s+(.+))?$`, case-insensitive, WhatsApp markers ignored. The team name is matched against **the user's own** teams, ignoring case and runs of spaces. Outcomes:
  - a change → update `user_teams.opted_out_at`, one audit record (T7), reply "You will no longer get messages for NOC North" / "…get them again" in the user's language
  - no change (already stopped or already receiving) → no reply, counted as `team_cmd_same` in `msg_summary` (new kind)
  - bare `STOP`/`BERHENTI` → reply listing the user's teams (and which are stopped) and the command; counted as `team_cmd_help`
  - a name that isn't one of the user's teams → reply "You're not in a team called …"; counted as `team_cmd_unknown`; the reply never lists teams the user isn't in
  The bare, unknown and no-team replies have their own throttle, `teamHelp`: at most 3 per user per 24 h (a `BoundedMap`, cap 10,000, TTL 24 h from the first), separate from feature 002's once-a-day user reply so FR-024's MUST holds, and still bounded so a user can't make the bot answer without limit. Beyond 3, the message is only counted. *(Changed after /speckit-analyze I1, 2026-12-08.)*
- **Rationale**: matches how `LANG` already behaves; reveals nothing about other teams.

## T7. Audit events (constitution V; spec FR-026, FR-027)

- **Decision**: new `EVENTS` rules in `audit.js`. Targets use ids: `T-<id>` (team), `U-<id>` (user), `TS-<id>` (send). No team names, message text or personal data in any detail.

| Event | Actor | Results | Target | Detail keys |
|---|---|---|---|---|
| `team_changed` | admin | ok, denied | `T-…` or none | `change` (`created`, `renamed`, `deleted`), `members` (count removed on delete); `why` on denied (`not_allowed`) |
| `user_teams_changed` | admin | ok, denied | `U-…` | `added`, `removed` (comma-separated `T-…` ids); `why` (`not_allowed`) |
| `team_message_sent` | admin | ok, denied | `TS-…` or none | `teams` (`T-…` ids), `recipients`, `skipped`; `why` on denied (`not_allowed`, `too_long`, `too_many`, `daily_limit`, `no_recipients`) |
| `team_message_cancelled` | admin | ok, denied | `TS-…` | `sent`, `waiting`; `why` (`not_allowed`, `not_running`) |
| `team_message_ended` | system | ok | `TS-…` | `status` (`finished`, `incomplete`), `sent`, `failed`, `skipped` |
| `team_message_delivered` | system | ok, error, denied | `U-…` | `send` (`TS-…`); `why` on error (`send_failed`, `interrupted`, `expired`) and denied (`no_access`, `opted_out`) |
| `team_opt_changed` | user | ok | `T-…` | `change` (`stop`, `start`) |
| `team_sends_purged` | system | ok | none | `count` |

- **Per-delivery records**: constitution V requires a record for every system action, and its v1.1.0 exception covers only inbound messages that change nothing. A delivery is an outbound system action, so each final delivery state writes `team_message_delivered` in the same transaction as the status change. Volume is bounded by FR-021 (at most 3,000 a day), unlike the stranger traffic the exception was made for. Skips decided **at confirmation** are folded into the send's own record (`skipped` count) because nothing is attempted for them. *This replaces the spec's original "deliveries are not audited one by one" (FR-026 updated).*

## T8. Message text

- **Decision**: stored as written in `team_sends.text` (`VARCHAR(1000)`, utf8mb4), with control characters other than newline and tab removed. It never goes into audit records or logs (FR-025, FR-027, FR-029). Shown on the dashboard with `textContent`. Constitution II's `redact()` (feature 004) will run on every outbound message once it exists; this feature adds the call site so it applies to team messages then: the team sender passes every outgoing team message through an injected `redact` function, the identity function until feature 004 replaces it (T022).

## T9. Cancelling and the 24-hour stop (FR-018, FR-019)

- **Decision**: cancel = a conditional update of the send from `waiting`/`running` to `cancelled` plus every `waiting` delivery to `skipped` reason `cancelled` (counted, not individually audited: nothing was attempted), with `team_message_cancelled`. The team sender re-reads the send's status before each claim, so at most the one delivery already on the wire still goes out. A sweep (every minute, with feature 002's sweeps) ends sends older than 24 h: waiting deliveries → `failed` reason `expired` (each audited, T7), send → `incomplete`, `team_message_ended`.

## T10. Retention (FR-030)

- **Decision**: two more jobs in the daily purge (feature 002's `retention.js`): deliveries of sends that ended more than 90 days ago are deleted; sends (and their `team_send_teams`) that ended more than 365 days ago are deleted. One `team_sends_purged` record when anything was removed. Feature 002's revoked-user purge also deletes the user's `user_teams` rows (FR-009).

## T11. Dashboard

- **Decision**: a **Teams** tab (everyone reads names and counts; owners and admins get create, rename, delete, and the **Send to teams** form with its preview, progress and history). The Users tab gains a Teams column with stopped teams marked, a team filter, and a "Teams" action with checkboxes. Progress polls the send every 3 s while the tab is visible and the send is running. Auditors see the history without recipients (FR-020) and no controls.

## T12. Request refs and logs

- **Decision**: dashboard actions keep `A-` refs; the team sender's work uses `W-` refs. Log lines carry the send id (`TS-12`), counts and refs only (FR-029); each new line extends `leak-scan.test.js` with a planted message text.

## T13. Testing

- **Decision**: as feature 002: one functional test per story through HTTP and the fake WhatsApp module (`waHarness`), plus invariant tests: no duplicate delivery across a simulated restart (`sending` → `failed`), replies overtaking a long send (lane priority), the daily limit under two simultaneous confirmations (DB test), recipients deduplicated across teams, opt-out per team, audit and log content scans.

## T14. Numbering

- **Decision**: this is feature 003, migration 006 (005 is feature 002's decisions-by-reply change). `docs/PLAN.md` lists teams as feature 3, the command gateway as 4 and monitoring as 5 (updated 2026-12-08).
