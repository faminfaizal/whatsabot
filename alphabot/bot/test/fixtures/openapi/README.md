# OpenAPI fixtures

Copies of each upstream's `/openapi.json`, fetched on 2026-12-09 with one `GET http://10.49.39.144:<port>/openapi.json` per port (5501 to 5507, 5510 to 5515; 13 files). Keys are sorted and the JSON is pretty-printed so a refresh shows a clean diff.

Only `/openapi.json` is ever fetched, by the agent or by hand (constitution I). No other upstream endpoint is called, and the tests never open a socket to an upstream: they use these files.

Used by `gw-denylist-fixtures.test.js` (every operation of every file is checked against the path denylist) and `gw-seed-contract.test.js` (every seed command path exists in the 5505, 5507 or 5514 file as a GET).

Refreshing: re-run the 13 GETs, review the diff, and update the reviewed lists in the tests if a new endpoint appears.
