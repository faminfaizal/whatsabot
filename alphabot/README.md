# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-09* · repo: `/home/amin/whatapps/whatsabot` · branch: `feat/alphabot-monitoring-retention` (1 uncommitted: this README; 0 unpushed, no upstream; HEAD `26917b2`)
*Spec Kit:* `specs/005-monitoring-retention/` · phase: implement, deployed · tasks: 56/57, next `T057`. Also open: feature 003 `T038` (37/38). Features 001, 002 (checks on hold), 004 are closed or parked.

**Start with:** ask Min for two result sets: T057 steps 7 (31 min idle sign-out) and optionally 5, and T038 steps 3 to 6 (below). Fix what fails, then tick T057 in `specs/005-monitoring-retention/tasks.md` and T038 in `specs/003-teams-messaging/tasks.md`.

**Verify first:**
- `grep -n '^- \[ \]' specs/005-monitoring-retention/tasks.md specs/003-teams-messaging/tasks.md` → only T057 and T038
- `git -c safe.directory=/home/amin/whatapps/whatsabot -C /home/amin/whatapps/whatsabot status --short` → clean; `log --oneline -3` starts at `26917b2`
- the node:22 test container (CLAUDE.md quick rerun) on `test/unit/registration-retry-limit.test.js` and `send-to-person.test.js` → pass

- **State:** deployed by Min with `alphabot/deploy/rebuild.sh` (it runs the suite first), checked 2026-12-09: team send cap as a Settings tab setting (1 to 50, default 10, audited as `setting_changed` `team_sends_per_day`); Overview "Team sends: N of LIMIT" and a caption with the per-person command limits under Requests per hour; the iface pattern accepting `25GE2/0/12` (Min approved, noted in `docs/PLAN.md`); failure logging (type, code, status, lane); LID fallback (proved on the server: log line plus TS-8 `sent=2`); a refused outcome message or group summary is given up after 5 failed sends (RG-0001 and RG-0002 stopped retrying, Min). T057 steps 1 to 4, 6 and 8 passed (Min).
- **Not verified:** T057 step 7 (result never reported) and step 5 (optional); T038 steps 3 to 6 (opt-out, a reply during a send, auditor view, `verify-audit` plus clean logs; steps 1 and 2 are covered by TS-8); how the Settings "Team messages" form and the Overview additions look in the browser (Min didn't report); the give-up line itself (`given up after 5 failed attempts`) has only been seen in tests; the opt-in size run `AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh`; 7 of 8 interface commands and the `AGG HW CONFIG` and `METRO HUAWEI CONFIG` redaction (Min closed T068 without them).
- **In progress:** nothing.
- **Waiting on:** Min: the two result sets above; whether he still wants a limit line on the Requests per hour chart (built as a caption, because the bars count all staff per hour while limits are per person; needs a value to mark); merging the branch. MySQL admin: nothing (the registrations query is no longer needed).
- **Next:** after the ticks, feature 005 and 003 are closed. Optional: change the seeded Huawei interface examples to a `25GE` name (new installs only); test and enable the other interface commands one by one.
- **Read only if needed:** `bot/lib/wa/sendToPerson.js` (LID fallback); `bot/lib/registrationService.js` `MAX_FAILURES` (the 5-failure rule); `bot/lib/settingsService.js` (`SENDS_PER_DAY_MIN/MAX`); `bot/lib/monitor/index.js` `limitReader` (Overview limits); `deploy/rebuild.sh`.
- **Facts:** admin page `http://10.49.39.144:8061`; container `alphabot`; `rebuild.sh [--skip-tests] [--name x] [--rollback pre-x]` tags the old image `alphabot:pre-<name>` (used so far: `pre-sendlimit`, `pre-iface25ge`). Root cause of the failed team messages: WhatsApp answered 500 to `<number>@s.whatsapp.net` for LID accounts; replies worked because they use the chat's own address. Team deliveries are never retried; the daily team cap counts failed and cancelled sends too and resets 00:00 Malaysia time. Failure counts for retries are in memory (5 more tries after a restart). git needs `-c safe.directory=...`; commits use `-c user.name=faminfaizal -c user.email=...` and no Co-Authored-By (Min's preference).
- **Gotchas:** `rebuild.sh` stops at a failing test and builds nothing, so "deployed" may be false: check `sudo docker images alphabot --format '{{.Tag}} {{.CreatedSince}}'` or grep a new symbol in the container. The outbox unrefs its timers: a test on real timers needs timers that keep the loop alive, and a test awaiting a paced send must drain the fake clock first. Commits `ddaf6d0` and `67de07f` were assembled by hand from overlapping files, so only the final state is tested. Host Node 12 can only syntax-check (`?.` and `node:` need a temporary rewrite in the scratchpad).

### Open checks

T057 (`specs/005-monitoring-retention/contracts/operator.md` §6): steps 1 to 4, 6, 8 passed; step 7 idle sign-out (leave Activity untouched 31 min, the page returns to sign-in) and optional step 5 (health change, only if an upstream is down on its own).
T038 (`specs/003-teams-messaging/quickstart.md` §3): step 3 `STOP <team>` then a preview counts that user as skipped, `START <team>` restores; step 4 message the bot from another number during a send, reply within about 5 s; step 5 auditor sees names and counts, no send form; step 6 `sudo docker compose exec alphabot node cli.js verify-audit` prints `intact` and `sudo docker logs --tail 300 alphabot` has no message text or full numbers.
