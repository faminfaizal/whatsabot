# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-11-20* · repo: `/home/amin/whatapps/whatsabot` · branch: `alphabot-constitution` (90 uncommitted: 80 outside `alphabot/`, 10 untracked in it; 1 unpushed, no upstream)
*Spec Kit:* none yet · phase: before specify · tasks: none

**Start with:** run `/speckit-specify` with the text of `alphabot/docs/specify-prompt.md` (feature 1, admin-foundation). The spec lands in `alphabot/specs/001-admin-foundation/`. Then run `/speckit-clarify`.

**Verify first** (`$G` is the git prefix from the handoff skill):
- `$G log --oneline -1` → expect `0a200aa docs: ratify AlphaBot constitution v1.0.1 ...` or newer
- `$G -c core.fileMode=false status --short | grep -v '^??'` → expect only the 4 non-AlphaBot files under Gotchas
- `ls alphabot/specs 2>/dev/null` → expect nothing yet

- **State:**
  - Constitution v1.0.1 is ratified and committed in `0a200aa`, together with the amended `docs/PLAN.md`, `CLAUDE.md` and `docs/constitution-prompt.md`.
  - The handoff skill is adapted to this folder, and its commands were dry-run successfully.
  - No code exists yet.
- **Not verified:** handoff RESUME mode has never run. Test it with `/handoff resume` next session.
- **In progress:** none. Untracked but done: the Spec Kit setup (`.specify/` scripts, templates, workflows), `.claude/skills/` (Spec Kit and handoff), `docs/specify-prompt.md` and this README.
- **Waiting on:**
  - Min:
    - commit the untracked files (suggested: `chore: add Spec Kit scaffolding, handoff skill and feature-1 prompt for AlphaBot`)
    - merge `alphabot-constitution` into `main` (ff-only), and decide whether to push
    - review the 3 choices in `specify-prompt.md`: used TOTP codes stay rejected after a restart; a failed audit write blocks the action; weak bootstrap settings stop startup
  - MySQL admin: nothing yet (the Step 0 inspection account is needed before the setup script)
- **Next:**
  1. `/speckit-clarify`: the owner 2FA recovery path, and the Step 0 MySQL facts
  2. `/speckit-plan`: the state classification table; where the TOTP last-used step is stored
  3. `/speckit-tasks`, then `/speckit-analyze`, then `/speckit-implement`
  4. Then features 2 to 4: whatsapp-registration, command-gateway, monitoring-retention
- **Read only if needed:**
  - `docs/PLAN.md` "Open questions": the two open items
  - `docs/PLAN.md` "Build order"
  - `docs/constitution-prompt.md`: keep it in sync whenever the constitution is amended
- **Facts:**
  - Admin page `10.49.39.144:8061` (container port 5200). MVP upstreams `:5505`, `:5507`, `:5514`.
  - Databases `alphabot` and `alphabot_audit`; accounts `alphabot_app` and `alphabot_migrate`; env files `.env.alphabot` and `.env.alphabot-migrate` (names only).
  - Decisions agreed with Min on 2026-11-20:
    - runtime state lives in memory and fails closed
    - JAMStack dashboard with Tailwind as the only build step
    - the `require` ban covers `parking-permit/` only (v1.0.1)
    - the MVP is split into 4 features
- **Gotchas:**
  - Git: the repo is root-owned, so use the `-c safe.directory` prefix. No git identity is set: pass `-c user.name/-c user.email` per commit, using the author of the initial commit.
  - 76 files show only a permission change (`100644 → 100755`); compare with `-c core.fileMode=false`.
  - 4 files outside AlphaBot have real changes that predate this work: `Dockerfile`, `server/whatsapp.js`, `parking-permit/parkpermit/CLAUDE.md` and `parking-permit/parkpermit/Dockerfile`. Keep them out of AlphaBot commits; `parking-permit/` is off-limits for this project.
