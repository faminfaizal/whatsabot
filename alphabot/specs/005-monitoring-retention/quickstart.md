# Quickstart: validating Monitoring and retention

Contracts: [admin-api.md](contracts/admin-api.md), [operator.md](contracts/operator.md). Data: [data-model.md](data-model.md).

## 1. Unit and functional tests (Min, `node:22` container)

From the repo root, once `alphabot_test_modules` is filled (full command in `alphabot/CLAUDE.md`):

```sh
sudo docker run --rm -v "$PWD/alphabot/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  node:22-bookworm-slim node --test --test-timeout=60000 --test-reporter=spec 'test/unit/*.test.js'
```

Expect every test to pass, including:

| Test | Proves |
|---|---|
| `mon-us1-activity` | staff requests listed with name, values, result, reason, ref; filters; 100 cap with `more`; test runs and daily summaries left out |
| `mon-us2-audit` | search by every filter, keyset pages, single record; check intact, broken at the edited record, "changed" during a purge, one at a time, recorded |
| `mon-us3-export` | every match exported (not one page); 50,000 cap refused and recorded; no file when the record can't be written; one at a time |
| `mon-us4-overview` | figures equal counts from the records; empty day shows "no data"; WhatsApp and upstream states in words |
| `mon-us5-retention` | 365 by default; 60 and 4000 refused; shorter needs `confirm`; auditor refused and recorded; pending notice; nothing deleted on save |
| `mon-session-idle` | 31 min of background polls ends the session; one real request renews it; the WhatsApp and Teams polls send the header |
| `mon-health` | no checks without viewers; one per upstream per minute with many viewers; skipped when no slot is free; state changes recorded once; daily counts |
| `mon-csv` | formula guard, quoting, BOM, CRLF, UTC times |
| `mon-bounds` | every new in-memory structure stays within its cap |
| `leak-scan` (extended) | planted phone, staff ID, department and secret appear in no page, record view or export, and in no new log line |
| `static`, `audit-coverage` (extended) | no `innerHTML` or inline style in the new files; literal classes; every new event has a rule and a test |

## 2. Database tests (Min, no sudo)

```sh
cd /home/amin/whatapps/whatsabot/alphabot && bot/test/db/run.sh
```

Expect `monitor` and `monitor-verify` to pass with the rest: 008 applies and is skipped on a second run; each list query's `EXPLAIN` uses its index; a timed-out query becomes the "too broad" reply; the names query reads only `id` and `name`; a check during a purge is never reported broken.

Optional size run (SC-003, SC-004), a few minutes:

```sh
AUDIT_PERF_ROWS=1000000 bot/test/db/run.sh
```

`monitor-perf` skips itself unless `AUDIT_PERF_ROWS` is set; `run.sh` passes that one variable into the test container (a task of this feature).

Expect each page, the Activity list and the Overview under 3 s, and the check under 5 min while a parallel loop of single-row appends keeps succeeding.

## 3. On the server ([OPERATOR])

[operator.md](contracts/operator.md): §1 build and migrate 008, §3 deploy, then §5 (the MVP end-to-end check) and §6 (this feature's checks). Paste back pass or fail per step, with phone numbers masked.
