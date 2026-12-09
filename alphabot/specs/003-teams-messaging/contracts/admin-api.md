# Contract: Admin HTTP API additions (feature 003)

Every rule from feature 001's "Rules for every route" and feature 002's "Auth levels" applies: `X-Requested-With` and `Origin` on writes, generic errors with an `A-` ref, `Cache-Control: no-store`, a 16 KB body limit. `session`, `writer` (owner or admin; an auditor's attempt is audited as `denied`, `why: not_allowed`) and `writer-read` (owner or admin GET; refused reads not audited) are as in feature 002.

## Teams

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/teams` | session | `{"items":[{"id","name","members"}]}` sorted by name. Auditors get the same (names and counts only, FR-003) |
| `POST /api/teams` | writer | Body `{"name"}`. `201 {"id"}`; `400 Invalid name.`; `409 Name already used.` `team_changed` (`created`) |
| `POST /api/teams/:id` | writer | Body `{"name"}`. `200`; `404`; `409 Name already used.` `team_changed` (`renamed`) |
| `DELETE /api/teams/:id` | writer | `200 {"membersRemoved": n}`; `404`. `team_changed` (`deleted`, `members`) |
| `GET /api/teams/:id/members` | writer-read | `{"items":[{"userId","name","number","state","optedOut"}]}` (FR-003: owners and admins only) |

## Users (additions to feature 002)

| Route | Auth | Response / effect |
|---|---|---|
| `GET /api/users?…&teamId=` | writer-read | Feature 002's list, filtered by team when `teamId` is set; each item gains `"teams":[{"id","name","optedOut"}]` (FR-006, FR-024a) |
| `PUT /api/users/:id/teams` | writer | Body `{"teamIds":[int,…]}` (0 to 50 ids): the user's complete set. `200 {"added":[ids],"removed":[ids]}`; `400` for an unknown team id; `404` for an unknown user. One `user_teams_changed` when anything changed. Removing a membership clears its opt-out (FR-024) |

## Team messages

| Route | Auth | Response / effect |
|---|---|---|
| `POST /api/team-sends/preview` | writer | Body `{"teamIds":[…],"text"}`. Writes nothing. `200 {"recipients","skipped":{"noAccess","optedOut"},"estimateSeconds","limits":{"maxRecipients":300,"sendsLeftToday","maxLength":1000}}` (FR-011). Not audited (a read) |
| `POST /api/team-sends` | writer | Same body. `201 {"id","recipients","skipped"}`. Refusals, each audited as `team_message_sent` `denied`: `400 Message is empty or longer than 1,000 characters.` (`too_long`), `400 No one in these teams can receive messages.` (`no_recipients`), `409 {"error":"Too many recipients.","recipients":n,"max":300,"ref"}` (`too_many`), `429 {"error":"Daily limit reached.","nextAt":ISO,"limit":n,"ref"}` (`daily_limit`) |
| `GET /api/team-sends?page=` | session | History, newest first: `{"items":[{"id","teams":[names],"sentBy","createdAt","endedAt","status","text","counts":{"sent","waiting","failed","skipped"}}],"page","more"}`. Auditors get the same (no recipients, FR-020) |
| `GET /api/team-sends/:id` | session | One send as above, for progress polling |
| `GET /api/team-sends/:id/recipients` | writer-read | `{"items":[{"userId","name","number","teamNames","status","reason"}]}` (owners and admins only, FR-020) |
| `POST /api/team-sends/:id/cancel` | writer | `200 {"status":"cancelled","sent","skipped"}`; `409 Not running.` (`team_message_cancelled` `denied`, `not_running`) |
