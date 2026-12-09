#!/usr/bin/env bash
# DB tests against a throwaway mysql:9.3 (tasks.md T022; constitution I, v1.0.3).
#
#   cd /home/amin/whatapps/whatsabot/alphabot && bot/test/db/run.sh        <- WITHOUT sudo
#
# The script itself never runs as root. The only privileged commands it issues are:
#   sudo docker network create / network rm   of its own network
#   sudo docker run -d --rm mysql:9.3           its own server (no published port), and docker stop of it
#   sudo docker run --rm -i mysql:9.3 mysql     a client container, to wait for readiness and apply test SQL
#   sudo docker run --rm node:22-bookworm-slim  apt-get git (Baileys' libsignal is on GitHub), npm ci,
#                                               test/db/prepare.js (migrate), then npm run test:db
# No docker exec, docker cp or docker network ls. Nothing outside alphabot/ is mounted. Credentials are random
# per run, passed with -e, and never written to disk or to a .env file.
set -euo pipefail

if [[ ${EUID:-$(id -u)} -eq 0 ]]; then
  echo "refusing: run this script without sudo; it calls sudo only for its own docker commands" >&2
  exit 2
fi

ALPHABOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
[[ -f "$ALPHABOT/deploy/mysql-setup.sql" && -f "$ALPHABOT/bot/package.json" ]] || { echo "error: alphabot folder not found" >&2; exit 2; }

IMG_DB=mysql:9.3
IMG_NODE=node:22-bookworm-slim
ID="$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
NET="alphabot-test-$ID"
DBC="alphabot-test-mysql-$ID"
rand() { od -An -N18 -tx1 /dev/urandom | tr -d ' \n'; }
ROOT_PW="R$(rand)"
APP_PW="App-$(rand)"
MIG_PW="Mig-$(rand)"

cleanup() {
  local rc=$? ok=1
  if sudo docker stop "$DBC" >/dev/null 2>&1; then echo "cleanup: stopped $DBC"; fi
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if sudo docker network rm "$NET" >/dev/null 2>&1; then echo "cleanup: removed network $NET"; ok=0; break; fi
    sleep 1   # the --rm container may still be detaching
  done
  if [[ $ok -ne 0 ]]; then echo "cleanup: WARNING network $NET was not removed; ask Min before removing it by hand" >&2; fi
  exit "$rc"
}

sudo docker network create "$NET" >/dev/null
trap cleanup EXIT
echo "network $NET created"

sudo docker run -d --rm --name "$DBC" --network "$NET" -e MYSQL_ROOT_PASSWORD="$ROOT_PW" "$IMG_DB" >/dev/null
echo "mysql $DBC starting"

myclient() {
  sudo docker run --rm -i --network "$NET" "$IMG_DB" \
    mysql -h "$DBC" -uroot --password="$ROOT_PW" --batch --skip-column-names "$@"
}

for i in $(seq 1 60); do
  if myclient -e 'SELECT 1' >/dev/null 2>&1; then break; fi
  if [[ $i -eq 60 ]]; then echo "error: mysql did not become ready" >&2; exit 1; fi
  sleep 2
done
echo "mysql ready"

# FR-034: the unfilled setup script must stop at its guard and create nothing.
if myclient < "$ALPHABOT/deploy/mysql-setup.sql" >/dev/null 2>&1; then
  echo "FAIL: the unfilled mysql-setup.sql ran" >&2; exit 1
fi
if [[ -n "$(myclient -e "SHOW DATABASES LIKE 'alphabot%'")" ]]; then
  echo "FAIL: the unfilled mysql-setup.sql created databases" >&2; exit 1
fi
echo "ok: placeholder guard stops the unfilled setup script"

# The real setup, with test values piped in (never written to a file).
sed -e "s/__STEP0_CLIENT_HOST__/'%'/g" -e "s/__APP_PASSWORD__/'$APP_PW'/g" -e "s/__MIGRATE_PASSWORD__/'$MIG_PW'/g" \
  "$ALPHABOT/deploy/mysql-setup.sql" | myclient
echo "ok: setup applied"

# Inside the node container: git and the GitHub SSH-to-HTTPS rewrite, then npm ci (feature 002 research W1).
NPM_CI='apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm ci --no-audit --no-fund --ignore-scripts >/dev/null'

# Migrate first, so the purge procedure exists, then grant EXECUTE on it (deploy/mysql-grant-purge.sql, T067).
NODE_RUN=(sudo docker run --rm --network "$NET"
  -v "$ALPHABOT/bot":/app -v alphabot_test_modules:/app/node_modules -w /app
  -e TEST_DB_HOST="$DBC" -e TEST_DB_ROOT_PASSWORD="$ROOT_PW"
  -e TEST_DB_APP_PASSWORD="$APP_PW" -e TEST_DB_MIGRATE_PASSWORD="$MIG_PW" "$IMG_NODE")
"${NODE_RUN[@]}" sh -c "$NPM_CI && node test/db/prepare.js"
if myclient < "$ALPHABOT/deploy/mysql-grant-purge.sql" >/dev/null 2>&1; then
  echo "FAIL: the unfilled mysql-grant-purge.sql ran" >&2; exit 1
fi
echo "ok: placeholder guard stops the unfilled grant script"
sed -e "s/__STEP0_CLIENT_HOST__/'%'/g" "$ALPHABOT/deploy/mysql-grant-purge.sql" | myclient
echo "ok: purge grant applied"

set +e
sudo docker run --rm --network "$NET" \
  -v "$ALPHABOT/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
  -e TEST_DB_HOST="$DBC" -e TEST_DB_ROOT_PASSWORD="$ROOT_PW" \
  -e TEST_DB_APP_PASSWORD="$APP_PW" -e TEST_DB_MIGRATE_PASSWORD="$MIG_PW" \
  -e AUDIT_PERF_ROWS="${AUDIT_PERF_ROWS:-}" \
  "$IMG_NODE" sh -c "$NPM_CI && npm run --silent test:db"
rc=$?
set -e
exit "$rc"
