# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-08* · repo: `/home/amin/whatapps/whatsabot` · branch: `main` (98 uncommitted paths, 29 unpushed)
*Spec Kit:* `specs/003-teams-messaging/` · phase: implement, built and deployed · tasks: 37/38, next `T038`. Feature 002: 65/67 on hold (open T064 steps 7-8, T067).

**Start with:** ask Min to rebuild and redeploy `alphabot` (the retention fix below is not on the server yet), then for the rest of T038: step 2 recipient results, step 5 (auditor view), step 6 (`verify-audit`, clean logs). Tick T038 when all pass.

**Verify first:**
- `grep -c '^- \[ \]' specs/003-teams-messaging/tasks.md` -> `1` (T038)
- Min runs unit tests (command in CLAUDE.md, with `git`) -> `# tests 300`, `# fail 0`; `bot/test/db/run.sh` (no sudo) -> `# tests 53`, `# fail 0`

- **State:** feature 003 built (T001-T034). Verified by Min 2026-12-08: unit 300/300, DB 53/53 after the retention fix. Deployed: build, migrate `006_teams`, up, healthz OK; server checks 1, 3, 4 passed (teams and members, STOP/START, reply during a send).
- **Not verified:** T038 step 2 (two `outbox: a WhatsApp send failed` warnings exactly 60 s apart, probably a feature 002 outcome message retried by the sweep, not a team delivery; check Recipients on the send and `docker logs` lines `team send|team delivery|outbox|outcome`), step 5 (skipped), step 6 (not reported). Tailwind build of the new Teams classes looked fine on the server (page renders).
- **In progress:** nothing mid-edit. Uncommitted: all of features 002 and 003.
- **Waiting on:** Min: redeploy `sudo docker compose build alphabot && sudo docker compose up -d alphabot` (no migration); T038 results above; feature 002's T064/T067 checks (on hold by Min); commit and push (98 paths; push needs Min's credentials). MySQL admin: nothing.
- **Next:** after T038, feature 004 (command gateway, `/speckit-specify`), then 005 monitoring. Optional: commit message `feat(alphabot): teams and team messages (feature 003)`.
- **Read only if needed:** `specs/003-teams-messaging/plan.md` "As built" (deviations); `bot/lib/wa/teamSender.js` (delivery loop); `bot/test/helpers/teamsApp.js` and `teamsFlow.js` (test setup).
- **Facts:**
  - Migration `006_teams`: tables `teams`, `user_teams`, `team_sends`, `team_send_teams`, `team_deliveries`, settings row `team_send_guard`. Applied migrations 001-006. Next: 007.
  - Limits fixed in code: 1,000 chars, 300 recipients, 10 sends per Malaysia day (00:00 UTC+8). Retention: deliveries 90 days, sends 365 days after they end.
  - Decisions: preview is a read (writer-read, not audited); team header is English for all; a send's stuck `sending` delivery is settled by the 24 h expiry or a restart (`interrupted`, never resent).
  - Server `10.49.39.144`, admin page `:8061`, container `alphabot`. Env files `.env.alphabot`, `.env.alphabot-migrate`.
- **Gotchas:**
  - Agent can't run docker or sudo; host Node is v12. Syntax-check only; Min runs tests. Host-Node checks of files with `?.`/`??` need a rewriting copy.
  - The app MySQL connection has no default database: never use `DELETE alias FROM ... JOIN` (caused `ER_NO_DB_ERROR`); qualify names and use subqueries.
  - `sender.stop()` does not wait; call `flows.idle()` after `wa.stop()`, or a parked delivery hangs shutdown and tests.
  - A container restart signs every admin out; TOTP codes are single-use.
  - Root `docker-compose.yml` (alphabot `mem_limit` 512m) is uncommitted, outside `alphabot/`. Non-AlphaBot commits on local `main`: `0e6f4b6`, `5e62570`; pushing publishes them.
