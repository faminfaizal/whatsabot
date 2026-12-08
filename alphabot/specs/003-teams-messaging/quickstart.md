# Quickstart: validating feature 003 (Teams and Team Messages)

How to prove the feature works. Contracts: [admin-api.md](contracts/admin-api.md), [whatsapp.md](contracts/whatsapp.md), [operator.md](contracts/operator.md). Data: [data-model.md](data-model.md).

## 1. Unit tests (Min runs, node:22)

From `/home/amin/whatapps/whatsabot/alphabot`, the usual command (feature 002 quickstart). One functional test per story, through HTTP and the fake WhatsApp module:

- **US1 teams**: create, rename, delete with members (counts and `team_changed`), a duplicate name in another case refused, an auditor sees names and counts only and is refused on changes.
- **US2 membership**: set two teams, remove one, filter Users by team, `user_teams_changed` with `T-` ids only; a suspended user can still be assigned.
- **US3 send**: two overlapping teams with one shared member, one suspended and one opted-out member → each eligible person gets exactly one message with the right header; the preview's counts equal the send's; progress counts move; cancel stops the rest; `sending` rows become `failed` (`interrupted`) on restart and are never resent; a message from a staff member during a long send is answered within one message's pacing; an auditor sees the history without recipients.
- **US4 limits**: 1,001 characters, 301 recipients and an 11th send in a day are each refused with their reason and audited; `STOP NOC North` / `START NOC North`, a bare `STOP`, an unknown team name, and a repeated command (counted, no reply).
- **Invariants**: no audit record or log line contains the message text, a member's number, name or staff ID (planted values); every new log line in `leak-scan.test.js`.

## 2. DB tests (Min runs, `bot/test/db/run.sh`)

- Migration 006 applies on top of 005, and a second run skips it; team names unique ignoring case; one delivery per person per send.
- Two confirmations of the 10th send at the same moment: exactly one succeeds (the guard row).
- Deleting a team removes its memberships; the send history keeps the team's name.
- Retention: deliveries 90 days after a send ends, sends after 365 days; a purged revoked user's memberships are removed.

## 3. On the server [OPERATOR]

After deploying (operator.md):

1. **Teams**: create two teams on the Teams tab; put two test users in them on the Users tab, one in both.
2. **Preview and send**: choose both teams, write a short message; the preview says 2 recipients; send. Each test phone gets one message with the header, about 2 s apart; the history shows `finished` with 2 sent.
3. **Opt-out**: from one test phone send `STOP <team>`; the reply confirms; a new preview for that team counts them as skipped. `START <team>` restores it.
4. **During a send**: while a send is running, message the bot from another number; the reply arrives within about 5 s.
5. **Auditor**: signed in as the auditor, the Teams tab shows names and counts, the history shows sends without recipients, and there is no send form.
6. **Audit and logs**: `sudo docker compose exec alphabot node cli.js verify-audit` → `intact`; `sudo docker logs --tail 300 alphabot` contains no message text and no full numbers.
