# Contract: Operator steps (feature 003)

Every step is **[OPERATOR]**: Min runs it on the server; the agent prepares files and never runs these (constitution I).

## Prerequisites

- Feature 002 deployed, including migration 005 (decisions by reply).
- Tests pass in node:22 (unit and `bot/test/db/run.sh`).

## Deploy order

1. `sudo docker compose build alphabot`
2. `sudo docker compose run --rm alphabot-migrate` → `skip 001…005`, `applied 006_teams`, `ok`
3. `sudo docker compose up -d alphabot` (signs every admin out; the WhatsApp link stays)
4. `curl -s http://10.49.39.144:8061/healthz` → `{"status":"ok"}`

No grant changes: `alphabot_app` already has `SELECT, INSERT, UPDATE, DELETE` on `alphabot.*`.

## Rollback

Redeploy the previous image. Migration 006 only adds tables and one settings row; feature 002's code ignores them. Don't drop the tables by hand: audit records point at team and send ids.
