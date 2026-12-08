# Contract: Operator steps (feature 002)

Every step here is **[OPERATOR]**: Min runs it on the server. The agent prepares the files and never runs these against the shared MySQL, the live container or WhatsApp (constitution I).

## Prerequisites (already done)

- Feature 001 deployed (T089, 2026-12-08).
- `/data` in the `alphabot_data` volume is owned by `node` (1000:1000), checked 2026-12-08, so the bot can create `/data/auth`.
- A phone with the bot's **own** WhatsApp number. Never the whatsabot or parking-permit number (`connectionReplaced` would kick one of them off).

## Deploy order

1. Pull the code, then `sudo docker compose build alphabot`. The image now installs Baileys; the `deps` stage needs internet for GitHub (research W1).
2. `sudo docker compose run --rm alphabot-migrate` → `applied 004_registration`, `applied 005_group_msg_id`, `ok`. Migrations 001 to 003 are already applied and are skipped (and 004, if it was applied before decisions by reply were added).
3. `sudo docker compose up -d alphabot`. The container's memory limit rises to 512 MB (research W20).
4. `curl -s http://10.49.39.144:8061/healthz` → `{"status":"ok"}`.

No grant changes: `alphabot_app` already has `SELECT, INSERT, UPDATE, DELETE` on `alphabot.*`, which covers the new tables. `mysql-setup.sql` and `mysql-grant-purge.sql` are not re-run.

## Linking (from the dashboard, no shell)

- Owner or admin: WhatsApp tab → Link → scan the QR from the bot's phone (WhatsApp → Linked devices → Link a device).
- Unlink deletes `/data/auth` inside the container. To start over by hand, the operator can do the same with the container stopped: `sudo docker run --rm -v whatsabot_alphabot_data:/data alpine rm -rf /data/auth` (exact path, never a variable; parking-permit lesson 5).

## Rollback

- Code: redeploy the previous image tag. Migration 004 only adds tables and settings rows, so the feature 001 code runs against it unchanged.
- Never drop the new tables by hand: registrations and users are referenced by audit records.
