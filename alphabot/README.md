# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-09* · repo: `/home/amin/whatapps/whatsabot` · branch: `main` (57 uncommitted entries, 0 unpushed)
*Spec Kit:* `specs/004-command-gateway/` · phase: implement, built, tested and deployed · tasks: 65/68, next `T066`. Feature 003: 37/38 (`T038`). Feature 002: 65/67, on hold by Min.

**Start with:** ask Min for the results of `specs/004-command-gateway/server-checks.md` (T066: fill `AGG-HOSTS`; T067: steps 1 to 10; T068: interface commands, when ready). Fix what fails, then tick the tasks that pass.

**Verify first:**
- `grep -c '^- \[ \]' specs/004-command-gateway/tasks.md` -> `3` (T066, T067, T068)
- `git -c safe.directory=/home/amin/whatapps/whatsabot -c core.fileMode=false status --short | wc -l` -> `57` (0 if Min committed)

- **State:** feature 004 (command gateway) built. Verified by Min 2026-12-09: unit 396/396, DB 60/60; built, migrated `007_commands`, deployed; an approved test number gets the command list from `MENU`. That deploy also carries feature 003's retention fix (`299b3d4`).
- **Not verified:** no real upstream answer has been reported yet. All of T067; whether each endpoint list yields device names (the `field` setting, see server-checks.md); how upstreams report errors; redaction on real config output (T068). T038 steps 2, 5 and 6 (feature 003) still open.
- **In progress:** nothing mid-edit. All feature 004 work is uncommitted, including root `.env.alphabot.example` and `DEPLOY.md`.
- **Waiting on:** Min: the server checks above; whether to commit (suggested: `feat(alphabot): command gateway (feature 004)`, on a branch, no `Co-Authored-By`, Min pushes). MySQL admin: nothing.
- **Next:** after T067 and T038, feature 005 monitoring (`/speckit-specify`).
- **Read only if needed:** `specs/004-command-gateway/plan.md` "As built" (deviations); `bot/lib/gateway/commandService.js` (order of checks); `bot/test/helpers/gatewayApp.js` (test setup); `specs/004-command-gateway/contracts/operator.md` (rollback).
- **Facts:**
  - Migrations 001-007 applied. Seed: 26 commands, upstreams AMCC `:5505`, AGG `:5507`, METRO `:5514`; 8 interface commands disabled until `cli.js set-flag allow_iface 1`. Nothing is granted by the seed.
  - Limits: 10 per minute and 150 per Malaysia day per user (Settings and Roles tabs); one call per device with 10 s live cooldown; 4 calls in flight.
  - Decisions: constitution v1.2.0 allows typed interface names behind `allow_iface` (Min approved 2026-12-09).
  - Server `10.49.39.144`, admin page `:8061`, container `alphabot`. Env files `.env.alphabot`, `.env.alphabot-migrate`. Test modules volume `alphabot_test_modules`.
  - Local branches `backup-before-strip` (old history, delete when Min is happy) and `alphabot-constitution`.
- **Gotchas:**
  - Agent can't run docker or sudo; host Node is v12. Syntax-check only; Min runs tests (quick command in CLAUDE.md).
  - Tests on fake timers hang if they await a send or `gateway.idle()` before advancing the clock: use `h.finishCommands()`. A hang with an open HTTP server stalls the whole run.
  - The app MySQL connection has no default database: never use `DELETE alias FROM ... JOIN`; qualify names and use subqueries.
  - A container restart signs every admin out; TOTP codes are single-use.
  - Git: repo is root-owned, so use the `-c safe.directory=...` prefix; the agent has no GitHub credentials. GitHub's `main` also gets parking-permit commits from another machine: fetch and merge before pushing. Other clones predating 2026-12-08 must reset to `origin/main` (history was rewritten).
