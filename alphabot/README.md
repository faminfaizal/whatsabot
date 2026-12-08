# AlphaBot

Rules: [`CLAUDE.md`](CLAUDE.md) and the constitution, [`.specify/memory/constitution.md`](.specify/memory/constitution.md). Design: [`docs/PLAN.md`](docs/PLAN.md).

## Handoff

*Updated: 2026-12-08* · repo: `/home/amin/whatapps/whatsabot` · branch: `main` (4 uncommitted + untracked `.claude/`: `alphabot/README.md`, `alphabot/docs/PLAN.md`, `alphabot/specs/001-admin-foundation/tasks.md`, `alphabot/specs/001-admin-foundation/quickstart.md`; 19 unpushed)
*Spec Kit:* `specs/001-admin-foundation/` · phase: implement, agent tasks done · tasks: 87/89 ticked (T084 skipped), open: T089 only

**Start with:** T089 [OPERATOR] with Min: ask which of quickstart §4 steps 5 to 11 he has run and the result of each (owner sign-in, keyboard walkthrough, disable admin, lockout with `client_ip`, restart, `verify-audit`, `Ssl_cipher`). Tick T089 only when all pass.

**Verify first:**
- `curl -s -m 8 http://10.49.39.144:8061/healthz` -> expect `{"status":"ok"}`
- `ss -tln | grep 8061` -> expect `10.49.39.144:8061` only
- `grep -c '^- \[[xX]\]' /home/amin/whatapps/whatsabot/alphabot/specs/001-admin-foundation/tasks.md` -> expect `87`

- **State:** on 2026-12-08 the setup ran on the shared MySQL and the grants and `REQUIRE SSL` were checked by Min's pastes. Accounts were renamed to `@'192.100.0.1'`. T087 passed (`001_init`, `002_audit`, `003_purge`, `ok`). `ca.pem` is in the volume. Container `alphabot` is up: `/healthz` 200, bound to `10.49.39.144:8061` only (checked by the agent).
- **Not verified:** T088 grant (Min ran it, no `SHOW GRANTS` pasted); the bot's own TLS (`Ssl_cipher`); browser pages and the keyboard walkthrough (SC-009); `readHidden` in `cli.js`; `client_ip` behind Docker (R9); startup log (`sudo docker logs --tail 30 alphabot`, not seen).
- **In progress:** nothing mid-edit. Records updated: `docs/PLAN.md` "MySQL design" (setup result and the host correction), `tasks.md` (T085, T086, T087, T088 ticked), `quickstart.md` step 11 (host-shell login would be denied; use the performance_schema query).
- **Waiting on:** Min: T089 results (above); fill `BOT_ADMIN_PASSWORD` before first sign-in if not yet, then blank it after; back up `BOT_SECRET` (changing it resets every admin's 2FA); push `main` (not pushed, needs his go-ahead); commit these 4 files; agent docker-access decision. MySQL admin: the `Ssl_cipher` query and a `SHOW GRANTS FOR 'alphabot_app'@'192.100.0.1'` showing `EXECUTE` on `purge_older_than`; drop `amin_ro` if it still exists.
- **Next:** after T089, feature 002 `whatsapp-registration` via `/speckit-specify` (copy parking-permit's current `connection.js` with `sentCache.js`). The `alphabot_data` volume is root-owned (created by an `alpine` container), so the bot (`node`) can't write `/data/auth`: fix ownership before 002. whatsabot WAHA-review items are still undecided (see git log `0e6f4b6`).
- **Read only if needed:** `docs/PLAN.md` "MySQL design"; `specs/001-admin-foundation/quickstart.md` §4; `bot/migrate.js:80` (CA and error handling).
- **Facts:**
  - Server `alphalab` = `10.49.39.144`, the agent runs on it. MySQL container `192.100.0.6`, published `:3306`, TLS on (`Cipher in use is TLS_AES_128_GCM_SHA256`, 2026-12-08), CA valid to 2035. Volume `whatsabot_alphabot_data` holds `/data/mysql-ca.pem` (mode 644).
  - MySQL sees containers as **`192.100.0.1`**, not `10.49.39.144`. Accounts `alphabot_app` and `alphabot_migrate` are `@'192.100.0.1'` (renamed from `10.49.39.144`). Any container on this host looks the same.
  - Env files `.env.alphabot` and `.env.alphabot-migrate` at the repo root, mode 600, gitignored. `BOT_SECRET` generated locally and never printed. Passwords are Min's, entered by him.
  - Image `alphabot:latest` comes from `docker compose build alphabot`; `alphabot-migrate` has no build of its own, so build first or it tries to pull.
  - Decision with Min 2026-12-08: the constitution stays (pinned CA). The "server has no SSL" worry was wrong: `have_ssl` no longer exists in MySQL 9.x, an empty result means nothing.
- **Gotchas:**
  - A failed migrate login counts against `alphabot_migrate`: don't loop. `migrate.js` prints only the error code. To see the host MySQL sees, log in as a made-up user from `--network whatsabot_default` with the `alphabot` image.
  - `SHOW GRANTS` in MySQL 8+ does not show `REQUIRE SSL`; use `SHOW CREATE USER`.
  - The agent can't run docker or sudo; the host Node is v12. A paste identical to the previous one is a re-paste.
  - `parking-permit/` and whatsabot app changes (`0e6f4b6`) are on local `main` too; pushing publishes them.
  - Compose prints "volume already exists but was not created by Docker Compose": harmless.
