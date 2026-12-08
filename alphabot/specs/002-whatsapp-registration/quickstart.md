# Quickstart: validate WhatsApp Registration

How to prove feature 002 works. The agent can't run docker or sudo on this server (auto-memory "AlphaBot docker access"), so Min runs the commands in §1 to §3 and pastes the summary. §4 is [OPERATOR] on the live bot.

Contracts: [admin-api.md](contracts/admin-api.md), [whatsapp.md](contracts/whatsapp.md), [operator.md](contracts/operator.md). Model: [data-model.md](data-model.md). Decisions: [research.md](research.md).

## 1. Unit and HTTP tests (no database, no WhatsApp)

```sh
cd /home/amin/whatapps/whatsabot/alphabot
sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && \
  git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && \
  npm ci --no-audit --no-fund --ignore-scripts && npm test'
```

`git` is needed once per `npm ci` because Baileys pulls `libsignal` from GitHub (research W1). Expect every feature 001 suite to still pass, plus one functional test per user story, run through the router with a fake Baileys socket, fake stores and an injectable clock:

- **US1 link**: link → `wa_link_started` → QR → open → `connected` with a masked number and one `wa_linked`; restart with saved login reconnects with no QR; 3 unscanned QR rounds stop; `replaced` doesn't reconnect; `loggedOut` and unlink clear only `/data/auth` and write `wa_unlinked`; an auditor's link, unlink and QR requests get 403 (FR-001 to FR-008)
- **US2 group approval**: `JOIN` → EN template, `DAFTAR` → BM template; a valid submission → `RG-0001`, a pending reply, a group summary with a masked number; `APPROVE 1 NOC` from a picked approver → active user, a group confirmation, a welcome; a LID-only approver is matched by the stored LID; `REJECT` → a reply without the reason; a role not marked for the group is refused and stays pending
- **US3 dashboard**: approve with any enabled role; a group approval and a dashboard rejection at the same moment → exactly one decision: one `ok` record and one `denied` record (SC-005); auditors get 403 on Registrations
- **US4 users and roles**: suspend, reactivate, revoke, expiry in the past → no access on the next message (SC-010); deleting a role in use is refused; `LANG BM` switches replies and writes `user_lang_changed`
- **US5 strangers**: 20 messages → 1 reply; 10 `JOIN`s → 3 replies (SC-004); a redelivered message and one 11 minutes old do nothing (SC-008); a private-chat `APPROVE` and text claiming another identity have no effect (SC-006); a suspended user's `JOIN` gets the stranger reply; other groups are ignored
- **US6 settings**: picking a group and approvers; changing the group clears approvers; expiry outside 24 to 720 h is refused; auditors see approver numbers masked

And the invariant suites (constitution VIII):
- every FR-042 event is written exactly once by the test that triggers it, and no audit record contains a planted name, staff ID, department, reason or full number (SC-007)
- the leak scan covers every new log line: no number unless masked, no QR text, no message text
- bounds: 100,000 distinct strangers never push any throttle past its cap
- outbox pacing: 10 queued sends are at least 2 s apart on the fake clock
- `msg_summary`: counts by kind are written at midnight UTC and on SIGTERM, then reset

## 2. DB tests (throwaway `mysql:9.3`)

```sh
cd /home/amin/whatapps/whatsabot/alphabot
bot/test/db/run.sh   # no sudo for the script itself
```

Expect, in addition to feature 001's DB suite:
- migration 004 applies on top of 001 to 003, a second run reports `skip`, and `STAFF` is the default role
- two `JOIN` submissions from one number at the same moment → one pending row; the second gets the existing ref (`pending_phone` unique key, FR-020)
- 3 concurrent decisions on one registration (approve, reject, expiry sweep) → exactly one wins; each losing attempt by a person writes one `denied` record (FR-027, FR-042a)
- a decision with the audit insert forced to fail leaves the registration pending and no user created (FR-044)
- re-approving a revoked user refreshes the same `users` row (FR-028)
- refs keep counting after rejected rows are purged (FR-019)
- the daily jobs delete rejected and expired registrations older than 30 days and blank revoked users older than 365 days, and each writes one `system` record (FR-039, FR-039a)

## 3. Image build

```sh
sudo docker compose -f /home/amin/whatapps/whatsabot/docker-compose.yml build alphabot
```

Expect the `deps` stage to fetch `libsignal` over HTTPS and the runtime image to contain no `git`.

## 4. On the server [OPERATOR]

Prerequisites and deploy order: [operator.md](contracts/operator.md). Then:

1. `curl -s http://10.49.39.144:8061/healthz` → `{"status":"ok"}`.
2. **Link** (SC-001): WhatsApp tab → Link. The QR appears within 10 s; after scanning, "connected" within 30 s with a masked number.
3. **Restart** (SC-003): `sudo docker compose restart alphabot` → "connected" again within 5 minutes with no QR.
4. **Settings**: choose the admin group, pick one approver (ideally one shown "number hidden" first, to prove the LID path after they post once in the group).
5. **Register** (SC-002): from a test phone send `JOIN`, return the form → a ref within 30 s; the summary in the group shows a masked number.
6. **Approve in the group**: `APPROVE <n>` → confirmation in the group and a welcome on the test phone within 30 s.
7. **Strangers**: from a second number send 3 messages → exactly one reply.
8. **Dashboard**: Registrations, Users and Roles with the keyboard only, focus always visible (SC-009); signed in as an auditor, Registrations and Users are not offered.
9. **Audit**: `sudo docker compose exec alphabot node cli.js verify-audit` → `intact`.
10. **Memory**: `sudo docker stats --no-stream alphabot` → under the 512 MB limit while connected.
11. **Logs**: `sudo docker logs --tail 100 alphabot` → no full phone numbers, names or QR text.
