# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-09* · repo: `/home/amin/whatapps/whatsabot` · branch: `feat/alphabot-monitoring-retention` (7 uncommitted, 0 unpushed, no upstream; HEAD `b0661da`)
*Spec Kit:* `specs/005-monitoring-retention/` · phase: implement, deployed · tasks: 56/57, next `T057`. Feature 004 (`specs/004-command-gateway/`) is closed: 68/68.

**Start with:** ask Min for the T057 results (checklist below, contracts/operator.md §6). Fix what fails, then tick T057 in `specs/005-monitoring-retention/tasks.md`. Also ask whether to commit the 7 uncommitted files (split suggestion below).

**Verify first:**
- `grep -n '^- \[ \]' specs/005-monitoring-retention/tasks.md` → only T057
- `git -c safe.directory=/home/amin/whatapps/whatsabot -C /home/amin/whatapps/whatsabot status --short` → the 7 files listed under In progress (fewer if Min committed)
- unit test in the node:22 container (CLAUDE.md quick rerun) on `test/unit/gw-params-injection.test.js` → passes, including the new `25GE` cases

- **State:** feature 005 built, tested (494 unit, 74 DB) and deployed; T054 to T056 done. Feature 004 T066 (AGG-HOSTS filled), T067 (all 10 steps) and T068 are ticked by Min 2026-12-09. `allow_iface` is 1; `verify-audit` was intact (103 records). The iface fix below is deployed and a Test run of `AGG HW IPINT agghw21.lab 25GE2/0/12` returned data (checked by Min).
- **Not verified:** all of T057, and the opt-in size run (`AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh`). Feature 004 T068 was closed by Min without testing 7 of the 8 interface commands or the redaction of `AGG HW CONFIG` and `METRO HUAWEI CONFIG`: they stay disabled and untested. Whether the unit test passed after the iface fix is unknown.
- **In progress:** nothing mid-edit. Uncommitted: `bot/lib/gateway/params.js` + `bot/test/unit/gw-params-injection.test.js` (iface pattern now accepts 1 to 3 leading digits, so `25GE2/0/12`, `100GE1/0/1` work); task ticks in `specs/004-command-gateway/{tasks,server-checks}.md` and `specs/005-monitoring-retention/tasks.md`; status lines in `CLAUDE.md` and `README.md`. Suggested commits: `fix(alphabot): accept speed-prefixed Huawei interface names (25GE, 100GE)` for the two code files, then `docs(alphabot): close feature 004 server checks (T066 to T068)`.
- **Waiting on:** Min: run T057; approve the iface pattern widening (constitution v1.2.0 says "strict pattern", the shape is unchanged but Min has not said yes; then note it in `docs/PLAN.md` line 48). MySQL admin: optionally the read-only query below, for the repeating `outbox: a WhatsApp send failed` (about 2 per minute; likeliest a decided registration with `notify_state = 'pending'` whose number WhatsApp rejects, `notifySweep` retries 24 h; not caused by 004 or 005).
- **Next:** after T057 feature 005 is closed. Open elsewhere: feature 003 T038. Optional: change the seeded examples for the Huawei interface commands to a `25GE` name (new installs only; the live catalog is in the database); test and enable the other interface commands one by one. Merging the branch is Min's call.
- **Read only if needed:** `specs/005-monitoring-retention/contracts/operator.md` §4 (rollback), `bot/lib/registrationService.js:169` (`notifySweep`), `bot/lib/gateway/params.js:43` (iface pattern), `bot/seed/commands.json` (the 8 disabled interface commands).
- **Facts:** admin page `http://10.49.39.144:8061`; container `alphabot`; volume `whatsabot_alphabot_data`; bot number `+60••••2684`. Dashboard Test run takes values only (no keyword), split on spaces; its hint line includes the keyword, which misleads. "a value is not known" means a list value (host) is missing from its list, matched ignoring case. `AGG HW IPINT` on `agghw21.lab` returns the interface config plus every sub-interface of its Eth-Trunk, so the reply is long. Rollback image `alphabot:pre-iface25ge` may exist. git needs `-c safe.directory=...`, no identity set (past commits by `faminfaizal`, `-c user.name/user.email` for one commit); no Co-Authored-By in commits (Min's preference).
- **Gotchas:** `alphabot:latest` is retagged by `build`, so tag the old image first (`sudo docker tag alphabot:latest alphabot:pre-<name>`). `ts` is part of each audit row's hash: never edit it in a test. The agent can't run docker: Min runs deploys, tests and log views.

### T057 checklist (contracts/operator.md §6)

Tick T057 only when all pass. Start step 7 first (31 min), work in a second browser window meanwhile.

| # | Check | Needs | Result |
|---|---|---|---|
| 1 | Activity: send a command from the test phone; it appears within 10 s with its ref. Filter by user, command, result | phone | |
| 2 | Ref lookup: make a command fail (wrong value); search the Audit tab for the `Q-` ref from the reply; the reason shows | phone | |
| 3 | Export one day; open in a spreadsheet; row count matches the screen; the export shows in the Audit tab | admin page | |
| 4 | Overview: totals and top commands match Activity for today; WhatsApp, database and 3 upstreams healthy | admin page | |
| 5 | Health change: only if an upstream is down on its own (never stop one). Shows "Not reachable" within 2 min, one `upstream_health_changed` record | optional | |
| 6 | Retention: 60 days is refused; a shorter value shows the count and asks to confirm. Cancel, or put 365 back before the next purge time on the Audit tab | admin page | |
| 7 | Idle sign-out: leave Activity untouched 31 min; the page returns to sign-in | admin page | |
| 8 | Auditor: the three tabs, export and the check work; changing retention is refused | auditor account | |

Read-only query for the send failures (MySQL admin or `alphabot_app`; mask phones in anything pasted back):
`SELECT id, ref, status, notify_state, decided_at, group_posted_at FROM alphabot.registrations WHERE notify_state = 'pending' OR (status = 'pending' AND group_posted_at IS NULL);`
