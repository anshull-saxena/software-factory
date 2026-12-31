#!/bin/sh
# ./factory/start.sh                  open the factory at http://localhost:4173
# ./factory/start.sh add "a task"     queue a task  [--type=ask] [--project=name] [--plan=always]
# ./factory/start.sh learn "a rule"   teach it something; works while it is off
# ./factory/start.sh lessons | status | stop
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  echo "The factory needs Node 22.18 or newer: https://nodejs.org" >&2
  exit 1
fi

case "${1:-start}" in
  start)
    url="http://localhost:${FACTORY_PORT:-4173}"
    if curl -fs "$url/api/state" >/dev/null 2>&1; then echo "Already running: $url"; exit 0; fi
    exec node --disable-warning=ExperimentalWarning server/index.ts ;;
  add|learn|lessons|status|stop) exec node --disable-warning=ExperimentalWarning server/cli.ts "$@" ;;
  *) sed -n '2,5s/^# //p' "$0"; exit 1 ;;
esac
