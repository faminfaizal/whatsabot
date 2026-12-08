# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-08* · repo: `/home/amin/whatapps/whatsabot` · branch: `main` (2 uncommitted: this README and `docs/PLAN.md`, plus untracked `.claude/`; 27 unpushed)
*Spec Kit:* `specs/002-whatsapp-registration/` · phase: implement (not started) · tasks: 0/64, next `T001`

**Start with:** `/speckit-implement` on `specs/002-whatsapp-registration/`, beginning with T001: add `@whiskeysockets/baileys` 6.7.24 and `pino` 8.21.0 (exact) to `bot/package.json`, then give Min the lock-regeneration docker command in T001 (it installs `git` for the GitHub `libsignal` dependency) and wait for his paste before any test run.

**Verify first:**
- `$G log --oneline -1` -> expect `431577c docs(alphabot): 002 second analyze fixes ...` or later
- `grep -c '^- \[ \]' specs/002-whatsapp-registration/tasks.md` -> expect `64`
- `cat .specify/feature.json` -> expect `specs/002-whatsapp-registration`

- **State:** feature 001 complete and live (Min verified T089 on 2026-12-08). Feature 002 has spec, clarify (9 Q&A), plan, research W1 to W21, data model, 3 contracts, quickstart and 64 tasks; `/speckit-analyze` run twice, last result 0 critical and 0 high, the remaining findings fixed in `431577c`. Volume `/data` ownership fixed (1000:1000, Min 2026-12-08).
- **Not verified:** no 002 code exists yet. The new test command (with `git`) has never run; T001 is its first use.
- **In progress:** nothing mid-edit.
- **Waiting on:** Min: back up `BOT_SECRET` (not confirmed yet); push `main` (27 commits, needs his go-ahead); agent docker-access decision (still undecided). MySQL admin: nothing (`amin_ro` dropped, `BOT_ADMIN_PASSWORD` blanked, Min 2026-12-08).
- **Next:** T002 to T005 (Dockerfile `git` stage, test commands, compose 512m, `fakeBaileys`), then Foundational T006 to T022 test-first, then US1 (T023 to T029). MVP = US1 + US2 + US3; Min runs the tests after each story.
- **Read only if needed:** `specs/002-whatsapp-registration/research.md` (W1 build, W2 connection, W9 decisions, W11 audit ids); `data-model.md` "Audit events added by this feature" (19 events); `../parking-permit/parkpermit/{connection,sentCache,baileysAdapter,approvalListener,intake}.js` to copy from (never `require`).
- **Facts:**
  - Constitution amended to **v1.1.0** (Min approved 2026-12-08): messages that change nothing are counted in memory and written as one daily `msg_summary` per kind; everything that changes state, and every refused attempt, still writes its own record.
  - 002 decisions: approvers picked from the admin group's member list (number + LID stored); suspended `JOIN` gets the stranger reply; strangers audited by registration ref, or actor `-`; owners and admins link/unlink; group grants only "group-grantable" roles; auditors can't open Registrations/Users; group summary masks the number; stranger reply English only.
  - New audit events include `wa_link_started`, `outcomes_dropped`; WhatsApp status `refused` on a `forbidden` close. Request refs `W-` for WhatsApp work.
  - Git has no identity on this server: commit with `-c user.name=faminfaizal -c user.email=<Min's email>` per command; never edit the global config.
  - Server `10.49.39.144`, admin page `:8061`, container `alphabot`, volume `whatsabot_alphabot_data` (`/data/mysql-ca.pem`, `/data/auth` for the WhatsApp login). Env files `.env.alphabot`, `.env.alphabot-migrate` (repo root, gitignored).
- **Gotchas:**
  - The agent can't run docker or sudo; host Node is v12, so `npm install` for the lock must run in Min's `node:22` container.
  - `npm ci` now needs `git` and the GitHub SSH-to-HTTPS rewrite (Baileys pulls `libsignal` from GitHub).
  - `audit_log.actor_id` is `NOT NULL` and the table is never altered: "no actor" is the marker `-`.
  - A failed migrate login counts against `alphabot_migrate`: don't loop.
  - `parking-permit/` and whatsabot app changes (`0e6f4b6`) are on local `main` too; pushing publishes them.
