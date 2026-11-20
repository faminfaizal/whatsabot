# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-11-20* · repo: `/home/amin/whatapps/whatsabot` · branch: `alphabot-constitution` (uncommitted: `alphabot/bot/`, `alphabot/deploy/` untracked + 5 modified AlphaBot docs; 12 commits ahead of `main`, no upstream)
*Spec Kit:* `specs/001-admin-foundation/` · phase: implement · tasks: 27/89, next `T028` (written, not yet run)

**Start with:** ask Min to run the unit tests (command below) and paste the summary. Expect 101 + about 41 new = ~142, all passing (new: `totp`, `sessions`, `authService`, plus 1 leak-scan test). If green, tick T028, T029, T030, T034, T035, T036, then continue US1 with T031 (auth-routes test), T037-T038 (middleware and routes in `lib/http.js`), T033 (DB test, then Min runs `bot/test/db/run.sh`), T039 (bootstrap in `server.js`), then the pages T032, T040-T045.

**Verify first** (`$G` is the git prefix from the handoff skill):
- `$G log --oneline -1` → expect `cfc3457 chore: record filesystem mode changes ...` or newer
- `grep -c '^- \[[xX]\]' alphabot/specs/001-admin-foundation/tasks.md` → expect `27`
- `ls alphabot/bot/lib` → expect 14 files, including `authService.js`, `sessions.js`, `totp.js`
- Unit tests (Min runs; the agent can't, see Gotchas): `cd /home/amin/whatapps/whatsabot/alphabot && sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm test'`

- **State:**
  - Phases 1-2 done and verified on 2026-11-20 by Min's runs: unit 101/101 passing, DB 15/15 passing (`bot/test/db/run.sh`, cleanup removed container and network).
  - Proven against real MySQL 9.3: setup script and its placeholder guard, exact grants, `REQUIRE SSL`, migrations 001-002 (idempotent), `READ COMMITTED` via prepared statement, 50 concurrent audit appends from two pools with the hash chain recomputing after the round trip.
  - Lockfile pinned (`--before=2026-11-06`): express 4.22.3, mysql2 3.24.6, qrcode 1.5.4, dev @tailwindcss/cli 4.3.4; 173 entries, all from registry.npmjs.org with integrity.
- **Not verified:** `lib/totp.js`, `lib/sessions.js`, `lib/authService.js` and their tests (T028-T030, T034-T036), plus `test/helpers/fakeEnv.js` and the new leak-scan test: written 2026-11-20, never run.
- **In progress:** none mid-edit. US1 backend core written; routes, bootstrap call and pages not started.
- **Waiting on:**
  - Min: run the unit tests above; decide how the agent gets docker access (keep pasting results / narrow sudoers wrapper for the test commands / docker group = root-equivalent); commit when happy (suggested below); merge to `main` and push decision.
  - MySQL admin: Step 0 inspection account (T084), only needed for the operator rollout.
- **Next:** T031 → T037 → T038 → T033 → T039 → T032, T040-T045 (US1 checkpoint = MVP sign-in), then US2 T046-T052.
- **Read only if needed:**
  - `specs/001-admin-foundation/contracts/admin-api.md`: route shapes for T038
  - `bot/lib/authService.js`: result shapes `{ok, next, sessionToken|pendingToken}` / `{ok:false, code}` that the routes map to 200/401/400/503
  - `specs/001-admin-foundation/research.md` R7 (per-request revalidation), R10 (audit append; READ COMMITTED note)
- **Facts:**
  - Test commands and the docker limitation are in `alphabot/CLAUDE.md` Commands. `npm test` = `test/unit/*.test.js`; `npm run test:db` = `test/db/*.test.js`, one file at a time.
  - `lib/http.js` exports `createApp(deps, registerRoutes)` and `wrap()`; routes are registered between the CSRF/body middleware and the 404/error handlers.
  - Services take `transaction` (prod: `fn => withTransaction(pool, fn)`) and `reader` (prod: the pool); unit tests use `test/helpers/fakeEnv.js` (rolling-back fake transactions and audit).
  - Constitution v1.0.3. Decisions from earlier today are in `docs/PLAN.md` (§5, §6, Build order).
- **Gotchas:**
  - The agent session can't run docker: `amin`'s sudo needs a password and `amin` isn't in the `docker` group. Every test run goes through Min.
  - Run `bot/test/db/run.sh` without sudo; it refuses to run as root.
  - Git: root-owned repo, use the `-c safe.directory` prefix; no git identity, so commit with `-c user.name/-c user.email` from the initial commit `8d48f56`.
  - The last 4 commits on this branch touch whatsabot and parking-permit (Dockerfiles, `server/whatsapp.js`, parking-permit docs, 80 mode changes); they will go to `main` with the merge.
  - Parking-permit's `wrap()` echoes `e.message`; never copy that (FR-029).
