# Quickstart: validate Admin Foundation

How to prove feature 001 works. Agent steps use only the throwaway containers that constitution I allows without asking. Every step marked [OPERATOR] is run by Min at the server.

Contracts: [admin-api.md](contracts/admin-api.md), [operator.md](contracts/operator.md). Model: [data-model.md](data-model.md).

## 1. Unit and HTTP tests (agent, no database)

```sh
cd /home/amin/whatapps/whatsabot/alphabot
sudo docker run --rm -v "$PWD/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  node:22-bookworm-slim sh -c 'npm ci --no-audit --no-fund --ignore-scripts && npm test'
```

Expect all suites to pass, including:
- TOTP against the RFC 6238 vectors, ±1 accepted, ±2 refused, reuse refused (SC-001, FR-005, FR-006)
- password policy and scrypt round trip; the unknown-user path takes the same time to within tolerance
- the full sign-in flow against in-memory fake stores: change password, enrol, done; generic 401 for every failure (FR-008)
- sessions: 30 min idle, 8 h absolute, one per admin, restart (a new store) accepts no old token (SC-005)
- CSRF: a write without the header or with a foreign `Origin` is refused (FR-016)
- lockout: the 6th attempt is refused; 1,000 refusals give exactly 5 + 1 + 1 audit records (SC-010, FR-017a)
- bounds: 100,000 distinct IPs never exceed the cap (SC-008)
- audit canonical form and verify: an edit at the first, middle and last record is reported at that id (SC-004)
- scans: responses and captured stdout contain no planted password, code, secret, token, `scrypt$` or `/app/` / `/data/` path (SC-007)
- contrast: every colour pair in `admin/palette.js` is ≥ 4.5:1 for text (SC-009)

## 2. DB tests (agent, throwaway `mysql:9.3`)

```sh
cd /home/amin/whatapps/whatsabot/alphabot
bot/test/db/run.sh   # no sudo for the script; it issues only the sudo docker commands listed in tasks.md T022:
                     # private network, mysql:9.3 (--rm, no published port), a mysql client container for the setup SQL,
                     # node:22 running npm ci + npm run test:db (migrations run inside the tests), then stop + network rm
```

Expect:
- as `alphabot_app`, `UPDATE` and `DELETE` on `audit_log` fail with error 1142 (SC-006, FR-026)
- a connection without TLS is refused (`REQUIRE SSL`)
- `CALL purge_older_than(30)` is refused; a 365-day purge over back-dated rows writes one `audit_purged`, and the Node verifier reports `intact` (FR-031); a purge with nothing to delete also writes one anchor (`deleted: 0`)
- a root edit of one row is reported at that row (FR-028)
- two concurrent sign-ins with the same code: exactly one succeeds (FR-007)
- an admin change with the audit insert forced to fail leaves the admin row unchanged (FR-025)
- the last-owner rule holds when two owners demote each other at the same time
- migrations run twice: the second run reports `skip` for each file
- the setup script with a placeholder left in creates nothing (checked by `run.sh` itself through the `mysql:9.3` client container, before the real setup)

Afterwards the script's `trap` reports that the test container and network were removed.

## 3. Image build (agent may build; starting it needs Min)

```sh
sudo docker build -t alphabot:test /home/amin/whatapps/whatsabot/alphabot/bot
```

This needs Min's approval, because it is not one of the standing test containers. Expect the Tailwind stage to compile `admin/assets/app.css`, and the runtime image to have no `node_modules/.bin/tailwindcss`.

## 4. On the server [OPERATOR]

**Prerequisites**:
- Step 0 is done and its results are filled into `deploy/mysql-setup.sql`.
- `.env.alphabot` and `.env.alphabot-migrate` are created from the examples (chmod 600).
- The MySQL CA is copied to the `alphabot_data` volume as `DB_CA_FILE`.

**Steps**:
1. `mysql -u root -p < deploy/mysql-setup.sql` (MySQL admin).
2. `sudo docker compose run --rm alphabot-migrate` → `applied 001_init`, `applied 002_audit`, `applied 003_purge`, `ok`.
3. `mysql -u root -p < deploy/mysql-grant-purge.sql` (MySQL admin).
4. `sudo docker compose up -d --build alphabot`, then `curl -s http://10.49.39.144:8061/healthz` → `{"status":"ok"}`.
5. In a browser at `http://10.49.39.144:8061`, go through the first owner's sign-in:
   - sign in with the bootstrap password → choose a password → scan the QR → confirm a code → Admins tab
   - SC-002: under 5 minutes
6. Use the keyboard only (Tab, Shift+Tab, Enter, arrow keys on the tabs) through every page. Focus must always be visible (SC-009).
7. Add an admin, sign in as them in another browser, disable them from the first browser → their next click returns them to sign-in.
8. Fail 5 sign-ins from one PC → the 6th is refused.
   - Check that `client_ip` in the audit records is the PC's address, not a `172.x` Docker gateway (R9).
9. Restart: `sudo docker compose restart alphabot` → every browser is back at sign-in.
10. `sudo docker compose exec alphabot node cli.js verify-audit` → `intact (N records)`.
11. `Ssl_cipher` → not empty (TLS with the pinned CA). A login as `alphabot_app` from the host shell is denied (the host shows as `10.49.39.144`, the account is `@192.100.0.1`), so the MySQL admin checks the bot's own connection instead: `SELECT t.PROCESSLIST_USER, s.VARIABLE_VALUE FROM performance_schema.status_by_thread s JOIN performance_schema.threads t USING (THREAD_ID) WHERE t.PROCESSLIST_USER='alphabot_app' AND s.VARIABLE_NAME='Ssl_cipher';`
12. `ss -tlnp | grep 8061` → bound to `10.49.39.144` only.
