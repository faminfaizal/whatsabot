# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-09* · repo: `/home/amin/whatapps/whatsabot` · branch: `feat/alphabot-monitoring-retention` (0 uncommitted, 0 unpushed: no upstream set; HEAD `f6e58f3`)
*Spec Kit:* `specs/005-monitoring-retention/` · phase: implement, agent tasks done · tasks: 51/57, open `T051`, `T052` (Min runs tests), `T054` to `T057` ([OPERATOR])

**Start with:** ask Min for the results of the two test runs (T051 unit, T052 DB), fix what fails, then tick T051/T052 in `specs/005-monitoring-retention/tasks.md`.

**Verify first:**
- `git -c safe.directory=/home/amin/whatapps/whatsabot -c core.fileMode=false status --short | wc -l` -> `0`
- `grep -c '^- \[ \]' specs/005-monitoring-retention/tasks.md` -> `6`

- **State:** feature 005 (Overview, Activity, Audit tabs, search, CSV export, chain check, upstream health, retention setting, migration `008_audit_indexes`, `cli.js db-tls`) is written and committed. Verified only by a Node 12 syntax pass over 51 files. Docs updated: `CLAUDE.md`, `docs/PLAN.md`, root `DEPLOY.md`, spec 002 note, plan "As built" (constitution recheck: no violation).
- **Not verified:** everything at runtime. New unit tests: `mon-us1-activity` to `mon-us5-retention`, `mon-health`, `mon-bounds`, `mon-session-idle`, plus extensions of `leak-scan`, `audit-content`, `static`, `no-raw-query`, `purge-scheduler`, `cli`, `gw-executor`, `audit-coverage`. DB tests: `monitor`, `monitor-verify` (T052), opt-in `monitor-perf` (`AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh`). Riskiest guesses: EXPLAIN picking the intended indexes, fake-timer health tests, export abort detection in `monitorApp.download`, ESM page scripts (never run in a browser).
- **In progress:** nothing mid-edit.
- **Waiting on:** Min: test runs T051 and T052 (command in `CLAUDE.md`; DB tests `bot/test/db/run.sh` without sudo); then [OPERATOR] T054 to T057 per `specs/005-monitoring-retention/contracts/operator.md`; whether to push or open a PR for the branch. Feature 004's server checks T066 to T068 (`specs/004-command-gateway/server-checks.md`) and feature 003's T038 are also still open. MySQL admin: nothing.
- **Next:** after T051/T052 pass, run `/speckit-analyze` before the operator tasks (T053 asks for it), deploy once, then run operator.md §5 and §6 (completes the MVP, PLAN.md build order step 5). Later: phase 2 (MCP and local LLM).
- **Read only if needed:** `specs/005-monitoring-retention/plan.md` "As built" (deviations); `bot/test/helpers/monitorApp.js` (test setup: `plant`, `download`, `get`/`post` as `owner`, `siti`, `carol`); `bot/lib/monitor/auditQuery.js` (all feature SQL); `bot/test/helpers/fakeAuditReader.js` (switches `slow`, `timeout`, `down`, `duringVerify`, `tamper`).
- **Facts:**
  - Server `10.49.39.144`, admin page `:8061`, container `alphabot`; env files `.env.alphabot`, `.env.alphabot-migrate`; test modules volume `alphabot_test_modules`.
  - Constitution is v1.3.1 (v1.3.0: health-check summary exception to V; v1.3.1: "hashes" in VI means credential hashes, so audit `prev_hash`/`hash`/`sha256` may be shown and exported). Both approved by Min 2026-12-09.
  - Decisions with Min: staff names (never phone, staff ID, department) visible to all three roles in Activity, Audit and export; retention 90 to 3650 days, a shorter value needs a confirmation and takes effect at the next purge; background refreshes send `X-Alphabot-Background: 1` and never renew the 30 min idle timer; health checks only while an Overview is open, once a minute per upstream.
  - Commits on this branch: `1522849` spec, `493b5a3` analysis fixes, `f6e58f3` implementation. No Co-Authored-By lines (Min's rule).
- **Gotchas:**
  - Agent can't run docker or sudo; host Node is v12. Syntax-check by rewriting `node:`, `?.`, `??`, `1_000` in a temp copy (admin scripts as `.mjs`) then `node --check`; the helper lives in the session scratchpad, not the repo.
  - Fake-timer tests hang if they await a send or `gateway.idle()` before advancing the clock: use `h.finishCommands()`.
  - App MySQL connection has no default database: qualify every table; never `DELETE alias FROM ... JOIN`.
  - Git: repo is root-owned, so use the `-c safe.directory=...` prefix; commits here also need `-c user.name=faminfaizal -c user.email=faminfaizal@gmail.com` (no author configured). The agent has no GitHub credentials. GitHub's `main` also gets parking-permit commits from another machine: fetch and merge before any push.
  - Local branches `backup-before-strip` and `alphabot-constitution` still exist; delete when Min is happy.
