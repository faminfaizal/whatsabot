# Contract: Operator interfaces (feature 001)

Everything here is run by a person at the server ([OPERATOR]), never by the development agent (constitution I). Commands that need `sudo` are run by the operator.

## 1. `deploy/mysql-setup.sql` (MySQL admin, once)

- **Run with**: `mysql -u root -p < deploy/mysql-setup.sql`. Use batch mode: it stops at the first error. `source` inside an interactive session does not stop.
- **Placeholders**: `__STEP0_CLIENT_HOST__`, `__APP_PASSWORD__` and `__MIGRATE_PASSWORD__`, each replaced with a quoted string.
  - The first statement, `DO __STEP0_CLIENT_HOST__, __APP_PASSWORD__, __MIGRATE_PASSWORD__;`, fails while any of them is still a bare word, so nothing runs (FR-034).
  - Fill the passwords on the server only. Never commit them.
- **Creates**:
  - databases `alphabot` and `alphabot_audit` (`utf8mb4`)
  - `'alphabot_app'@<host>` with `REQUIRE SSL`: `SELECT, INSERT, UPDATE, DELETE ON alphabot.*` and `SELECT, INSERT ON alphabot_audit.*`
  - `'alphabot_migrate'@<host>` with `REQUIRE SSL`: DDL and DML on both databases, plus `CREATE ROUTINE` and `ALTER ROUTINE`, with no `GRANT OPTION`
- **Re-running**: safe. It uses `CREATE … IF NOT EXISTS`, and the grants are idempotent.

## 2. `alphabot-migrate` (each deploy, before starting the bot)

- **Run with**: `sudo docker compose run --rm alphabot-migrate` (compose profile `tools`, `.env.alphabot-migrate`).
- **Output**: one line per file, `applied 001_init` or `skip 001_init`, then `ok`. Exit codes: 0 on success, 1 on error. No credentials or paths are printed.
- **Refuses** if an applied file's checksum changed.

## 3. `deploy/mysql-grant-purge.sql` (MySQL admin, once, after the first migrate)

- `GRANT EXECUTE ON PROCEDURE alphabot_audit.purge_older_than TO 'alphabot_app'@<host>;` with the same host guard as script 1.

## 4. `cli.js` inside the running container

- **Run with**: `sudo docker compose exec alphabot node cli.js <command>`.
  - It uses the app account from the container's own environment.

| Command | Effect | Output | Exit |
|---|---|---|---|
| `verify-audit` | Walks the whole chain (FR-036) | `intact (N records)` or `broken at record <id> (hash\|link)` | 0 / 1 |
| `recover-owner --username <u> --reset 2fa` | Clears that active owner's TOTP, bumps `session_version`, writes `2fa_reset` (system, `via: cli`) | `done: <u> must enrol a new authenticator at next sign-in` | 0 / 1 |
| `recover-owner --username <u> --reset password` | Prompts twice for a new one-time password (no echo, same rules as FR-009), sets it to expire in 72 h, bumps `session_version`, writes `password_reset` (system, `via: cli`) | `done: give <u> the one-time password you typed; it expires in 72 h` | 0 / 1 |

- `recover-owner` refuses (exit 1, `refused: not an active owner`) for anyone else; other admins are recovered from the dashboard.
- Nothing is printed except these lines and generic errors with a ref. No secret is ever printed (FR-040).

## 5. Bootstrap environment check (bot start)

- **When**: at start, if `admins` is empty.
- **Refuses** (exit 1) if `BOT_ADMIN_USER` is missing or invalid, if `BOT_ADMIN_PASSWORD` is under 12 characters or on the defaults list, or if `BOT_SECRET` is under 32 bytes. The log names the setting, never its value.
- `BOT_SECRET` and the DB settings are checked on every start, not only the first.
