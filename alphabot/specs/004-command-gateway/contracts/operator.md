# Contract: operator steps (feature 004)

Every step here is **[OPERATOR]**: the agent prepares and documents them and does not run them (constitution I).

## 0. Before building (Min)

- **Constitution**: the `iface` exception to principle II was approved on 2026-12-09 (v1.2.0). Until `allow_iface` is set (§5) the 8 interface commands stay disabled; everything else works.

## 1. Build and migrate

```sh
cd /home/amin/whatapps/whatsabot
sudo docker compose build alphabot
sudo docker compose run --rm alphabot-migrate      # applies 007_commands, expect: applied 007_commands, ok
```

Rollback is safe without a restore: the new tables and the two nullable `roles` columns are unused by the previous image. Do not run the previous image's migrate.

## 2. Environment

`.env.alphabot` gains (example in `.env.alphabot.example`): `UPSTREAM_HOST=10.49.39.144` (optional; the seed builds the three base URLs from it). No new secret, no new credential. The upstream ports are not configurable.

## 3. Deploy

```sh
sudo docker compose up -d alphabot
sudo docker logs --tail 50 alphabot                # expect: catalog seeded (26 commands, 3 upstreams); no errors
```

The first start seeds the catalog once (system `command_changed`, `change: seeded`). Nothing is granted to any role.

## 4. First grants (dashboard, owner or admin)

1. Commands tab: check the 26 commands, the three upstreams and that `AGG HW CONFIG`, `METRO HUAWEI CONFIG` and the six other interface commands are disabled.
2. Roles tab: for the `STAFF` role, choose the upstreams or commands to allow (grant all of an upstream in one action).
3. Value lists: fill `AGG-HOSTS` with the aggregation host names.
4. Send `MENU` from an approved test number: expect the granted commands.

## 5. Turn the interface commands on (when ready)

Set `allow_iface` to `1`: `sudo docker compose exec alphabot node cli.js set-flag allow_iface 1` (it writes a system audit record and the running bot sees it within 60 s; the dashboard has no switch), then enable the interface commands one by one after a test run each.

## 6. On-server checks

See [quickstart.md](../quickstart.md) §3.
