# Quickstart: validating the Command Gateway

Prerequisites: features 001 to 003 deployed; `007_commands` applied ([operator.md](contracts/operator.md)). The agent cannot run Docker; Min runs §1 and §2 and pastes the summary lines, then §3 on the server.

## 1. Unit and functional tests (Min, `node:22` container)

```sh
cd /home/amin/whatapps/whatsabot
sudo docker run --rm -v "$PWD/alphabot/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm ci --no-audit --no-fund --ignore-scripts && npm test'
```

Expect `# fail 0`. What proves what (spec scenario → test):

| Test | Proves |
|---|---|
| `gw-us1-run` | a granted command runs and replies; usage, upstream failure (friendly reply, ref, no upstream text), not-allowed, non-command notice (US1, FR-001 to FR-009) |
| `gw-us2-menu` | `MENU` and `BANTUAN` per role and language, disabled commands vanish, empty role, long menu as a file, one audit record each (US2, FR-010) |
| `gw-us3-safety` | GET only, hard and soft denylist on save, import and run, host or path never from text, redirect refused, redaction on every path, no response body in audit, one call per device with the live cooldown, 4 calls in flight with a 5 s wait (US3; US6 scenarios 3 and 4) |
| `gw-executor` | the executor alone: GET only, no redirects, 15 s / 60 s timeouts, the 1 MB cap, the device guard and cooldown, the semaphore, release on errors, bounds (constitution II) |
| `gw-us4-catalog` | create, edit, enable, delete, keyword uniqueness and reserved words, forbidden ports, auditor refusal, change applies to the next message, grant-all-of-an-upstream (US4, FR-027a) |
| `gw-us5-import` | import lists only safe GETs, pre-fill starts disabled, test run equals the WhatsApp text and is audited, description failure message (US5) |
| `gw-us6-limits` | minute and day limits, per-role and per-command overrides, day count survives a simulated restart, one `rate_limited` record per window, the answer cache, 1 MB cap end to end, attachment at 3,500 (US6) |
| `gw-us7-lists` | closest names, list endpoint down, list cache, usage line (US7) |
| `gw-denylist-fixtures` | every destructive or secret path in all 13 fixtures is refused (SC-002) |
| `gw-params-injection` | `..`, `/`, `%2F`, `?`, `#`, whitespace, control characters, overlong values for every type; `iface` shape and the `allow_iface` gate (SC-003) |
| `gw-redact` | planted secret in a reply, a table, an attachment, a test run, a registration reply (SC-004) |
| `gw-bounds` | every structure's cap and TTL; restart: windows empty, locks free, nobody gains access (SC-007) |
| `gw-seed-contract` | every seed path and parameter exists in the 5505, 5507, 5514 fixtures; none matches the hard denylist |
| `leak-scan`, `audit-content`, `audit-coverage`, `no-raw-query` (extended) | no PII, text or upstream text in logs or audit; every new event covered; no `query()` in app code (SC-004, SC-005) |

## 2. Database tests (Min, no sudo)

```sh
cd /home/amin/whatapps/whatsabot/alphabot
bot/test/db/run.sh
```

Expect `# fail 0`. `commands.test.js` covers: migration 007 on a throwaway `mysql:9.3`; keyword uniqueness across keywords and aliases; the grant and keyword cascades; the upstream `RESTRICT`; the 500-item list limit under concurrent adds; the day-count query returns the right rows through `ix_audit_event_ts`.

## 3. On the server ([OPERATOR], after contracts/operator.md §1 to §4)

1. **Seed**: `docker logs alphabot` shows the catalog seeded once; Commands tab lists 26 commands, 3 upstreams; 8 are disabled.
2. **Deny by default**: with no commands ticked for its role, an approved test number's `MENU` says no commands are available (if you already granted some, remove them first).
3. **Grant and run**: grant the AMCC upstream to `STAFF`; `MENU` lists 8 (answer within 3 s); `OLT LIST` returns names; `OLT VERSION <a real OLT>` returns a version (SC-001: under 20 s). Check `docker logs` shows a `command Q-… ok` line with no number or name. The OLT list's response shape is not in the API description: confirm that the `field` setting of the list source picks the names, and tune it on the dashboard if not.
   Also time yourself creating a new command from an imported endpoint with a test run and a grant (SC-008: under 5 minutes).
4. **Safety**: send `OLT VERSION ../x` and `OLT VERSION a/b`: usage or bad-value reply, the upstream's log shows no request carrying that text (it may show the OLT list being read; Min can check its access log). On the dashboard try to save a command with path `/api/olt/huawei/{hostname}/refresh/x`: refused.
5. **Limits**: send 11 commands in a minute: the 11th gets the wait reply; two phones asking for one OLT at once: one gets the busy reply.
6. **Attachment**: run a command with a long answer (for example `OLT MAC <olt>`); a file arrives: `.csv` for a table, `.txt` otherwise (only over 3,500 characters).
7. **Audit**: Audit view (feature 005 is later): `docker compose exec alphabot node cli.js verify-audit` → ok; spot-check that each request above has one record with a `Q-` ref.
8. **Failure**: stop nothing. A device name that does not exist gets the closest names, with no call for that device. For an upstream failure, ask for an ONT that does not exist (`ONT INFO <olt> 0 40 64 255`): expect the friendly reply with a ref and no upstream text. If the upstream answers 200 with an error message instead, note it.
9. **Config commands**: confirm `AGG HW CONFIG` and `METRO HUAWEI CONFIG` are disabled and their test runs, once enabled by an admin after the constitution decision, show redacted output.
10. **Restart**: `sudo docker compose restart alphabot`; `MENU` still works and the day count did not reset: set "Commands per day" on Settings to 1, send `MENU` (daily-limit reply), restart, send `MENU` again (the same reply), then restore 150.

Mark the feature's final operator task done only when 1 to 10 pass.
