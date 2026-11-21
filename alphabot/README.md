# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-11-21* · repo: `/home/amin/whatapps/whatsabot` · branch: `alphabot-constitution` (5 uncommitted modified files, 17 commits ahead of `main`, no upstream; head `a7b57f3`)
*Spec Kit:* `specs/001-admin-foundation/` · phase: implement, all code written (US1-US6 + polish) · tasks: 83/89, next `T084` (all agent tasks done; only the [OPERATOR] rollout is left)

**Start with:** nothing for the agent. Ask Min where the rollout stands (T084 Step 0 inspection, T085 `mysql-setup.sql`, T086 env files + `ca.pem`, T087 migrate, T088 purge grant, T089 up + quickstart §4) and help with any failure from the pasted output. If Min wants more code first: commit the uncommitted files, then `/speckit-specify` feature 002 `whatsapp-registration`.

**Verify first:**
- `grep -c '^- \[[xX]\]' alphabot/specs/001-admin-foundation/tasks.md` -> expect `83`
- `git -c safe.directory=/home/amin/whatapps/whatsabot -C /home/amin/whatapps/whatsabot log --oneline -1` -> expect `a7b57f3` or newer
- Unit (Min runs): `cd /home/amin/whatapps/whatsabot/alphabot && sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm test'`
- DB (Min runs, no sudo): `cd /home/amin/whatapps/whatsabot/alphabot && bot/test/db/run.sh`

- **State:** every story's code and tests exist. Last green runs (Min, 2026-11-21): unit 218/218, DB 30/30 (`run.sh` cleanup lines printed). Image built by Min: runs as `node`, healthcheck set, `app.css` present, no Tailwind package or binary (an empty `node_modules/@tailwindcss` folder is harmless); `docker compose config` OK with stand-in env files. Features working: password + TOTP sign-in, audit with per-event allow-list and hash chain, owner admin management, lockout, sign-out, purge procedure + daily scheduler, `/healthz`, `cli.js verify-audit` and `recover-owner`.
- **Not verified:**
  - pages in a real browser, including the Admins tab and Sign out (the keyboard walkthrough SC-009 is part of T089)
  - `readHidden` in `cli.js` (TTY echo-off prompt): only the injected-prompt path is tested
  - everything against the real shared MySQL (TLS with the pinned CA, `Ssl_cipher`, the client IP in audit records behind Docker): T089
- **In progress:** nothing mid-edit. Uncommitted: this README, `bot/test/unit/leak-scan.test.js`, `specs/.../plan.md` ("As built" note), `research.md` (R10 step 4), `tasks.md` (T083 ticked).
- **Waiting on:**
  - Min: commit the uncommitted files; the merge to `main` and push decision; still-undecided docker access for the agent (keep pasting results / narrow sudoers wrapper / docker group = root-equivalent)
  - Min at the server, in order: T084 Step 0 MySQL inspection, T085 `mysql-setup.sql` (filled copy, never committed), T086 env files + `ca.pem` into `alphabot_data`, T087 `docker compose run --rm alphabot-migrate`, T088 `mysql-grant-purge.sql`, T089 `docker compose up -d --build alphabot` + quickstart §4 checks
  - MySQL admin: T084/T085/T088 above
- **Next:** the rollout T084-T089 (Min) (steps are in `DEPLOY.md` §4, `specs/001-admin-foundation/quickstart.md`, `docs/runbook-recovery.md`). After rollout: feature 002 `whatsapp-registration` via `/speckit-specify` (see `docs/PLAN.md` "MVP features for Spec Kit").
- **Read only if needed:**
  - `specs/001-admin-foundation/plan.md` "As built": the deviations from design (purge deletes a contiguous prefix by id; owner check lives in `adminService`; no `safeEqual`; `prepare.js`)
  - `bot/test/helpers/fullFlow.js`: drives every audited action over HTTP; used by `audit-coverage` and the full-flow leak scan
  - `bot/migrations/003_purge.sql`: the SQL canonical hash must match `lib/auditChain.js` (proven by `test/db/purge.test.js`)
- **Facts:**
  - Port 8061 -> container 5200, container `alphabot`, volume `alphabot_data` (MySQL CA at `DB_CA_FILE`), databases `alphabot` and `alphabot_audit`, accounts `alphabot_app` / `alphabot_migrate`. Env files `.env.alphabot` and `.env.alphabot-migrate` at the repo root (names only; examples committed). `ADMIN_ORIGIN` comes from compose.
  - Base image pinned by digest in `bot/Dockerfile` (`node:22-bookworm-slim`, looked up 2026-11-21 from the public registry).
  - Refs are `A-` plus 6 chars from `0-9A-HJKMNP-TV-Z` (no I, L, O, U): test data like `A-BOOT01` is invalid.
  - Commits use `-c user.name=faminfaizal -c user.email=faminfaizal@gmail.com` and the attribution line from the session reminder.
- **Gotchas:**
  - The agent can't run docker: all test runs go through Min. A paste identical to the previous one (same `duration_ms`) is a re-paste, not a new run.
  - A purge anchor's `request_id` is `PURGE`, not a ref; `audit-coverage` only checks refs on records written by Node.
  - After rotating `BOT_SECRET`, an enrolled admin's sign-in fails with 503 until their 2FA is reset (`recover-owner` for the owner).
  - `parking-permit/` and the whatsabot app were changed earlier on this branch (Dockerfiles, `server/whatsapp.js`, docs, mode changes) and go to `main` with the merge.
  - Parking-permit's `wrap()` echoes `e.message`; never copy that (FR-029).
