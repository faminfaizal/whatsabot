#!/usr/bin/env bash
# [OPERATOR] Rebuild and restart the alphabot service (admin page + bot) from the working tree.
#
#   alphabot/deploy/rebuild.sh                 run the unit tests, tag the running image, build, restart, show logs
#   alphabot/deploy/rebuild.sh --skip-tests    same without the tests
#   alphabot/deploy/rebuild.sh --name sendlimit   rollback tag alphabot:pre-sendlimit (default: pre-<date and time>)
#   alphabot/deploy/rebuild.sh --rollback pre-sendlimit    put that image back and restart (no build, no tests)
#
# Needs sudo for docker (amin is not in the docker group). It never runs migrations and touches only the alphabot
# service: not whatsabot, the permit app or the shared MySQL. If a release has a migration, run it first
# (sudo docker compose run --rm alphabot-migrate).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
G=(git -c "safe.directory=$REPO" -C "$REPO")
SKIP_TESTS=0
NAME="pre-$(date +%Y%m%d-%H%M)"
ROLLBACK=""

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-tests) SKIP_TESTS=1 ;;
    --name) shift; NAME="pre-${1:?--name needs a value}" ;;
    --rollback) shift; ROLLBACK="${1:?--rollback needs a tag, e.g. pre-sendlimit}" ;;
    -h|--help) sed -n '2,12p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

cd "$REPO"

if [ -n "$ROLLBACK" ]; then
  sudo docker image inspect "alphabot:$ROLLBACK" >/dev/null 2>&1 || { echo "No image alphabot:$ROLLBACK" >&2; exit 1; }
  echo "==> Rolling back to alphabot:$ROLLBACK"
  sudo docker tag "alphabot:$ROLLBACK" alphabot:latest
  sudo docker compose up -d alphabot
  sudo docker logs --tail 40 alphabot
  exit 0
fi

echo "==> Branch: $("${G[@]}" branch --show-current)  ($("${G[@]}" status --short | wc -l) uncommitted files)"
"${G[@]}" status --short | head -20

if [ "$SKIP_TESTS" -eq 0 ]; then
  echo "==> Unit tests (node:22 container)"
  sudo docker run --rm -v "$REPO/alphabot/bot":/app -v alphabot_test_modules:/app/node_modules -w /app \
    node:22-bookworm-slim sh -c 'apt-get update -qq && apt-get install -y -qq git >/dev/null && git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && npm ci --no-audit --no-fund --ignore-scripts && npm test'
else
  echo "==> Tests skipped"
fi

if sudo docker image inspect alphabot:latest >/dev/null 2>&1; then
  echo "==> Tagging the running image as alphabot:$NAME (roll back with: $0 --rollback $NAME)"
  sudo docker tag alphabot:latest "alphabot:$NAME"
else
  echo "==> No alphabot:latest image yet; nothing to tag"
fi

echo "==> Build and restart alphabot"
sudo docker compose up -d --build alphabot

echo "==> Waiting a few seconds, then status and logs"
sleep 8
sudo docker compose ps alphabot
sudo docker logs --tail 40 alphabot

echo
echo "Done. Hard-refresh the admin page (Ctrl+Shift+R) at http://10.49.39.144:8061 so the browser loads the new scripts."
