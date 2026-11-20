# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-11-20* · repo: `/home/amin/whatapps/whatsabot` · branch: `alphabot-constitution` (0 AlphaBot files uncommitted; 7 commits ahead of `main`, no upstream)
*Spec Kit:* `specs/001-admin-foundation/` · phase: implement (not started) · tasks: 0/89, next `T001`

**Start with:** `/speckit-implement` on `specs/001-admin-foundation/tasks.md`, starting at T001 (folder skeleton). T002 needs Min's OK before running `npm install` in a `node:22-bookworm-slim` container to create `bot/package-lock.json` (only `npm ci` is pre-authorised).

**Verify first** (`$G` is the git prefix from the handoff skill):
- `$G log --oneline -1` → expect `eb4f3c7 docs: amend constitution to v1.0.3 ...` or newer
- `$G -c core.fileMode=false status --short` → expect only the 4 non-AlphaBot files under Gotchas
- `grep -c '^- \[ \]' alphabot/specs/001-admin-foundation/tasks.md` → expect `89`
- `grep -n '^\*\*Version' alphabot/.specify/memory/constitution.md` → expect `1.0.3`

- **State:**
  - Feature 1 (admin-foundation) is fully planned and committed: spec (clarified, 5 Q&As), plan, research R1-R17, data model, contracts (admin API, operator), quickstart, 89 tasks.
  - `/speckit-analyze` re-run: 0 critical, 0 high; every medium and low finding fixed afterwards (`eb4f3c7`).
  - Constitution amended twice today (PATCH, approved by Min): v1.0.2 (TOTP enrolment secret exception in VI; test-resource lifecycle commands in I), v1.0.3 (migration tool may use `query()` in VII). `docs/constitution-prompt.md` and `alphabot/CLAUDE.md` are in sync.
  - No code exists yet. `/handoff resume` worked on its first real run.
- **Not verified:** nothing built, so nothing to verify. The DB test runner design (T022: `run.sh` without sudo, only the commands constitution I lists) has not been run yet.
- **In progress:** none.
- **Waiting on:**
  - Min: OK for T002 (`npm install` for the lockfile) and later T081 (`sudo docker build`); merge `alphabot-constitution` into `main` (ff-only) and decide on pushing.
  - MySQL admin: Step 0 inspection account (T084) before `mysql-setup.sql` can run; not needed until the operator rollout.
- **Next:**
  1. Phases 1-2 (T001-T027), then US1 (T028-T045) and US2 (T046-T052) = MVP; test-first, commit per phase when Min says
  2. US3-US6, polish (T077-T083), then Min's operator rollout (T084-T089)
  3. Then feature 2, whatsapp-registration (`/speckit-specify`)
- **Read only if needed:**
  - `specs/001-admin-foundation/research.md` R7 (session revalidation via `session_version`), R10 (audit hash format, append, purge order)
  - `specs/001-admin-foundation/contracts/admin-api.md`: every route, status and audit event
  - `specs/001-admin-foundation/tasks.md` T022: the exact docker commands `run.sh` may use
- **Facts:**
  - Admin page `10.49.39.144:8061` (container 5200). Databases `alphabot`, `alphabot_audit`; accounts `alphabot_app`, `alphabot_migrate`; env files `.env.alphabot`, `.env.alphabot-migrate` (names only); new env `ADMIN_ORIGIN`.
  - Migrations: `001_init`, `002_audit`, `003_purge`; then `deploy/mysql-grant-purge.sql` (EXECUTE needs the procedure to exist).
  - Decisions agreed with Min on 2026-11-20 (all in `docs/PLAN.md` §6, Build order, §5): 4 MVP features; Step 0 doesn't block (setup script has guarded placeholders); one-time passwords set by the owner, expire in 72 h, forced change at first sign-in; owner resets forgotten passwords; re-enable clears TOTP; one session per admin; bounded lockout auditing (5 + `admin_lockout` + `admin_lockout_ended`); operator `recover-owner` CLI; last TOTP step stored on `admins`; purge writes an anchor every run.
- **Gotchas:**
  - Git: the repo is root-owned, so use the `-c safe.directory` prefix. No git identity is set: pass `-c user.name/-c user.email` per commit, using the author of the initial commit `8d48f56`.
  - 76 files show only a permission change (`100644 → 100755`); compare with `-c core.fileMode=false`.
  - 4 files outside AlphaBot have real changes that predate this work: `Dockerfile`, `server/whatsapp.js`, `parking-permit/parkpermit/CLAUDE.md`, `parking-permit/parkpermit/Dockerfile`. Keep them out of AlphaBot commits; `parking-permit/` is off-limits.
  - `.specify/feature.json` is gitignored by Spec Kit on purpose (local pointer to the active feature).
  - Parking-permit's `wrap()` echoes `e.message`; don't copy that line (FR-029).
