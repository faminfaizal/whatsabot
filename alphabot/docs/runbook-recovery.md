# AlphaBot recovery runbook

Operator steps for the admin dashboard (feature 001). Every command runs on the server, as `amin`, from
`/home/amin/whatapps/whatsabot`. Steps marked [OPERATOR] are yours to run; the agent only prepares them.
Nothing here prints a secret. If a command prints a `ref`, look that ref up in the audit log or the container log.

## 1. The only owner lost their authenticator

The owner can't sign in, so the dashboard can't help. Use the recovery command inside the running container:

```sh
sudo docker compose exec alphabot node cli.js recover-owner --username <owner> --reset 2fa     # [OPERATOR]
```

- Expect: `done: <owner> must enrol a new authenticator at next sign-in`.
- Their open sessions end on their next request. They sign in with their password and enrol a new authenticator.
- The command refuses anyone who is not an active owner (`refused: not an active owner`). For any other admin, an
  owner resets them from the dashboard (Admins tab, Reset 2FA).
- Audit: one `2fa_reset` record, actor `system`, detail `via: cli`.

## 2. The only owner forgot their password

```sh
sudo docker compose exec alphabot node cli.js recover-owner --username <owner> --reset password   # [OPERATOR]
```

- It asks twice for a new one-time password, with echo off. It needs a terminal, so don't add `-T`.
- The password must be 12 to 128 characters, not the username, not a common default.
- Expect: `done: give <owner> the one-time password you typed; it expires in 72 h`. Tell them the password yourself.
  They sign in with it and must choose their own. Their authenticator stays enrolled.
- Audit: one `password_reset` record, actor `system`, detail `via: cli`.

## 3. Rotating `BOT_SECRET`

`BOT_SECRET` encrypts every admin's authenticator secret (research R5). A new value makes all of them unreadable, so
**every admin must enrol again**. Only rotate it if it may have leaked.

1. Put the new value in `.env.alphabot` (32+ random bytes).
2. Restart: `sudo docker compose up -d alphabot` [OPERATOR]. Every session ends on restart.
3. Reset the owner: `recover-owner --username <owner> --reset 2fa` (section 1). Until it is reset, that owner's
   sign-in fails with a service error, because their stored secret can't be decrypted.
4. The owner signs in, enrols, then resets every other admin's 2FA from the Admins tab.

## 4. Checking the audit log

```sh
sudo docker compose exec alphabot node cli.js verify-audit     # [OPERATOR]
```

- `intact (N records)`, exit 0: nothing was changed, removed or inserted out of order.
- `broken at record <id> (hash)`: that row's content was changed after it was written.
- `broken at record <id> (link)`: a row before it was removed, inserted or reordered.

If it reports `broken`:

1. Don't purge, restart the database or run migrations. Note the record id and the time.
2. Stop writing to the log if you can do so safely: the bot only appends, so leaving it running is fine, but nothing
   else should touch `alphabot_audit`.
3. Ask the MySQL admin who changed `alphabot_audit.audit_log` and when (the server's own logs and the admins'
   accounts). The app account can't update or delete rows, so a change came from a root-level or migrate-level session.
4. Keep a copy of the rows around that id for the investigation. Do not repair hashes by hand: a repaired chain hides
   the evidence.

The check reads the whole log. A purged log is fine: the newest `audit_purged` record tells the verifier where the log
now begins.

## 5. Retention

The bot purges once a day (first run 5 minutes after start). The retention is the `audit_retention_days` setting
(default 365; 90 to 3650). Each run writes one `audit_purged` record, even when nothing was old enough. A bad value is
refused and logged: `audit purge skipped: audit_retention_days must be a whole number from 90 to 3650`.
