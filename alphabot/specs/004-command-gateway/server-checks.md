# Feature 004: server checks (T066 to T068)

Run these on the server when ready. Use an approved test phone, in a direct chat with the bot. Replace `<olt>` with a real name from `OLT LIST`. Source: [quickstart.md](quickstart.md) §3 and [contracts/operator.md](contracts/operator.md).

Done so far (2026-12-09): tests pass (396 unit, 60 DB), build and migrate (T064), deploy (T065), and `MENU` returns a command list.

## First: finish T066

- [x] Commands tab: fill the `AGG-HOSTS` value list with the aggregation host names.

## T067: all of these must pass

Dashboard: http://10.49.39.144:8061

| Done | # | Do this | Expect |
|---|---|---|---|
| [x] | 1 | `sudo docker logs alphabot 2>&1 \| grep "catalog seeded"`, then open the Commands tab | One line (none if the container was recreated since the first start); 26 commands, 3 upstreams, 8 disabled (plus any you added) |
| [x] | 2 | On the Roles tab, remove all `STAFF` commands, then send `MENU` | "No commands are available to your role yet" |
| [x] | 3a | Grant only AMCC to `STAFF`, then send `MENU` | 8 commands, within 3 s |
| [x] | 3b | `OLT LIST`, then `OLT VERSION <olt>` | Names, then a version, within 20 s |
| [x] | 3c | `sudo docker logs --tail 20 alphabot` | `command ok` lines with a `Q-` ref, no phone number or name |
| [x] | 3d | Time this: Commands tab → **Read API** on an upstream → make a command from an endpoint → **Test run** → grant it | Under 5 minutes |
| [x] | 4a | `OLT VERSION ../x`, then `OLT VERSION a/b` | "is not valid for olt" |
| [x] | 4b | Edit `OLT VERSION`, change the path to `/api/olt/huawei/{hostname}/refresh/x`, save, then cancel | Save is refused |
| [x] | 5a | Send `OLT VERSION <olt>` twice, back to back | The second gets "This device is busy" |
| [x] | 5b | Wait a minute, then send `MENU` 11 times quickly | The 11th gets "Too many requests" |
| [x] | 6 | `OLT MAC <olt>` on a busy OLT | A `.csv` or `.txt` file, if the answer is over 3,500 characters |
| [x] | 7 | `sudo docker compose exec alphabot node cli.js verify-audit`, then the query below | ok; one record per request above |
| [x] | 8 | `ONT INFO <olt> 0 40 64 255` (an ONT that does not exist) | "Sorry, could not get this now. Ref Q-…" |
| [x] | 9 | Check `AGG HW CONFIG` and `METRO HUAWEI CONFIG` on the Commands tab | Both disabled |
| [x] | 10 | Set Settings → **Commands per day** to 1, send `MENU`, run `sudo docker compose restart alphabot`, send `MENU` again, then set it back to 150 | The daily-limit reply both times |

Run the `docker compose` commands from `/home/amin/whatapps/whatsabot`.

Query for step 7, in a MySQL client that can read the audit database (times are UTC):

```sql
SELECT ts, request_id, event, command, result, detail
FROM alphabot_audit.audit_log
WHERE request_id LIKE 'Q-%'
ORDER BY id DESC LIMIT 30;
```

### Watch for

- **Step 3b:** `OLT LIST` works but `OLT VERSION <olt>` says "could not get this now". The bot probably can't pick the names out of the list's response. Note the response's field names (with fake values) and add `"field": "<name field>"` inside `source` in the command's **Parameters (JSON)**. Every command that uses that list needs it.
- **Step 8:** the upstream's own error message reaches the phone. That means it reports errors as successful answers, and the bot needs a change.

## T068: interface commands (closed 2026-12-09: only AGG HW IPINT tested; the other 7 and the config redaction check were skipped by Min, keep those disabled)

- [x] `sudo docker compose exec alphabot node cli.js set-flag allow_iface 1`
- [x] For each of the 8 interface commands: test run, then enable.
- [x] Before staff get them, confirm that the `AGG HW CONFIG` and `METRO HUAWEI CONFIG` output shows no secrets.

To turn them off again: the same command with `0`.
