# Contract: operator steps (feature 005)

All steps are [OPERATOR]: run by Min on the server, never by the agent (constitution I). Commands from the repo root `/home/amin/whatapps/whatsabot`.

## 0. Before building (Min)

- Unit tests and DB tests pass (quickstart §1 and §2).
- Constitution v1.3.0 (amendment A1, approved 2026-12-09) is committed with this feature.
- Feature 004's open server checks (T066 to T068) do not block this feature.

## 1. Build and migrate

```sh
sudo docker compose build alphabot
sudo docker compose run --rm alphabot-migrate      # applies 008_audit_indexes; expect "applied 008_audit_indexes", "ok"
```

008 builds four indexes online; on today's table size it takes seconds. A second run prints nothing new.

## 2. Environment

No new setting. `.env.alphabot` is unchanged.

## 3. Deploy

```sh
sudo docker compose up -d alphabot
sudo docker logs --tail 50 alphabot               # expect "admin page listening", no "refusing to start"
```

Every admin is signed out by the restart (sessions are in memory).

## 4. Rollback

- `sudo docker compose up -d` with the previous image (feature 004). The 008 indexes can stay: the old code ignores them.
- Only if the indexes themselves cause trouble, a MySQL admin drops them (`ALTER TABLE alphabot_audit.audit_log DROP INDEX ix_audit_actor, …`) and deletes the `008_audit_indexes` row from `alphabot.schema_migrations`. No audit row is touched.

## 5. End-to-end check of the MVP (FR-033; PLAN.md "Verification")

With a test WhatsApp number and a test phone. Record pass or fail for each; mask phone numbers in anything pasted back.

1. The WhatsApp tab shows the bot linked and connected (link by QR first if it isn't).
2. From the test phone send `JOIN`, approve it in the admin group, then send `MENU`: the command list arrives.
3. `OLT LIST` matches `curl -s http://10.49.39.144:5505/api/olt/huawei/list` (read-only list endpoint).
4. From an unknown number send two messages: exactly one reply.
5. Suspend the test user on the Users tab; their next command is refused. Reactivate.
6. Sign-in needs password plus authenticator code. The Audit tab shows every step above, and **Check the log** reports intact.
7. `ss -tlnp | grep 8061` shows only `10.49.39.144:8061`.
8. `sudo docker inspect alphabot --format '{{.Config.User}} {{.HostConfig.ReadonlyRootfs}}'` prints `node true`.
9. The MySQL connection uses TLS: `sudo docker compose exec alphabot node cli.js db-tls` prints a cipher name (new read-only CLI command; it runs `SHOW STATUS LIKE 'Ssl_cipher'` as the app account and prints only the cipher).

## 6. Feature 005 checks on the server

1. **Activity**: with the tab open, send a command from the test phone; it appears within 10 s with its ref. Filter by that user, by the command and by result.
2. **Ref lookup**: make a command fail (e.g. a wrong value); search the Audit tab for the `Q-` ref from the reply; the reason is shown.
3. **Export**: export one day; open it in a spreadsheet; the row count matches the screen; the export appears in the Audit tab.
4. **Overview**: totals and top commands match the Activity tab for today; WhatsApp, database and the three upstreams show healthy.
5. **Health change** (optional, only if an upstream is stopped for other reasons; never stop one for this test): it shows "Not reachable" within 2 minutes and one `upstream_health_changed` record appears.
6. **Retention**: on Settings, try 60 days (refused). Enter a shorter value: the page shows how many records would go and asks to confirm. **Cancel**, or if saved, put 365 back before the next purge time shown on the Audit tab.
7. **Idle sign-out**: leave the Activity tab open without touching it for 31 minutes; the page returns to sign-in.
8. **Auditor**: as an auditor, the three tabs work, export and the check work, and changing retention is refused.
