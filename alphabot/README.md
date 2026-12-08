# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-08* · repo: `/home/amin/whatapps/whatsabot` · branch: `main` (1 uncommitted: this README, plus untracked `.claude/`; 21 unpushed)
*Spec Kit:* none active (`.specify/feature.json` still points at `specs/001-admin-foundation/`, which is complete) · tasks: 88/89 ticked (T084 skipped by Min), open: none

**Start with:** fix ownership of the root-owned `alphabot_data` volume (the bot runs as `node` and can't write `/data/auth`; needs `sudo docker`, so Min runs it or approves it), then run `/speckit-specify` for feature 002 `whatsapp-registration`.

**Verify first:**
- `curl -s -m 8 http://10.49.39.144:8061/healthz` -> expect `{"status":"ok"}`
- `ss -tln | grep 8061` -> expect `10.49.39.144:8061` only
- `grep -c '^- \[[xX]\]' /home/amin/whatapps/whatsabot/alphabot/specs/001-admin-foundation/tasks.md` -> expect `88`

- **State:** feature 001 is built, deployed and accepted. Min ran T089 (quickstart §4 steps 4 to 12) on 2026-12-08 and reported "done, verified". Earlier the same day the setup ran on the shared MySQL and T087 passed (`001_init`, `002_audit`, `003_purge`, `ok`). Container `alphabot` is up, `/healthz` 200, bound to `10.49.39.144:8061` only (checked by the agent).
- **Not verified:** the per-step results of T089 were not pasted, only the summary. No `SHOW GRANTS FOR 'alphabot_app'@'192.100.0.1'` was pasted. Ask Min only if one of these matters.
- **In progress:** nothing mid-edit. Feature 002 has no spec yet.
- **Waiting on:** Min: the volume ownership fix (`sudo docker`); back up `BOT_SECRET` (changing it resets every admin's 2FA) and blank `BOT_ADMIN_PASSWORD` if not yet; push `main` (21 commits, needs his go-ahead); agent docker-access decision (still undecided). MySQL admin: drop `amin_ro` if it still exists.
- **Next:**
  - `/speckit-specify` for 002 `whatsapp-registration`; copy parking-permit's current `connection.js` with `sentCache.js` (`../parking-permit/parkpermit/`, never `require` it).
  - Read parking-permit `tasks/lessons.md` before planning.
  - Decide the whatsabot WAHA-review items (undecided, see git log `0e6f4b6`).
- **Read only if needed:** `docs/PLAN.md` "MySQL design"; `specs/001-admin-foundation/quickstart.md` §4; `bot/migrate.js:80` (CA and error handling).
- **Facts:**
  - Server `alphalab` = `10.49.39.144`, the agent runs on it. MySQL container `192.100.0.6`, published `:3306`, TLS on (`TLS_AES_128_GCM_SHA256`), CA valid to 2035. Volume `whatsabot_alphabot_data` holds `/data/mysql-ca.pem` (mode 644).
  - MySQL sees containers as **`192.100.0.1`**, not `10.49.39.144`. Accounts `alphabot_app` and `alphabot_migrate` are `@'192.100.0.1'`.
  - Env files `.env.alphabot` and `.env.alphabot-migrate` at the repo root, mode 600, gitignored. `BOT_SECRET` was generated locally and never printed.
  - Image `alphabot:latest` comes from `docker compose build alphabot`; `alphabot-migrate` has no build of its own, so build first or it tries to pull.
  - Decision with Min 2026-12-08: the constitution stays (pinned CA). `have_ssl` no longer exists in MySQL 9.x, so an empty result means nothing.
  - Git has no identity on this server. Commits pass `-c user.name=faminfaizal -c user.email=<Min's email>` per command (the same author as earlier commits); never edit the global config.
- **Gotchas:**
  - A failed migrate login counts against `alphabot_migrate`: don't loop. `migrate.js` prints only the error code.
  - `SHOW GRANTS` in MySQL 8+ does not show `REQUIRE SSL`; use `SHOW CREATE USER`.
  - The agent can't run docker or sudo; the host Node is v12. A paste identical to the previous one is a re-paste.
  - `parking-permit/` and whatsabot app changes (`0e6f4b6`) are on local `main` too; pushing publishes them.
  - Compose prints "volume already exists but was not created by Docker Compose": harmless.
