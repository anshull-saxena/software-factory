#!/bin/sh
# Copies the factory into a git repo, or updates the one already there. Settings, queue and lessons are kept.
set -e
from="$(cd "$(dirname "$0")" && pwd)/factory"
repo="$(git -C "${1:-.}" rev-parse --show-toplevel 2>/dev/null)" || { echo "Run this inside a git repo (or 'git init' first)." >&2; exit 1; }
to="$repo/factory"

if [ -e "$to" ] && [ ! -f "$to/start.sh" ]; then
  echo "$to already exists and is not a software factory. Nothing was changed." >&2
  exit 1
fi
mkdir -p "$to"
for part in server dashboard test; do rm -rf "${to:?}/$part"; done
cp -R "$from/." "$to/"
chmod +x "$to/start.sh"

touch "$repo/.gitignore"
[ -z "$(tail -c1 "$repo/.gitignore")" ] || echo >> "$repo/.gitignore"
for line in ".factory/" "factory/state/" "factory/brain/memory.db*" "factory/node_modules/"; do
  grep -qxF "$line" "$repo/.gitignore" || echo "$line" >> "$repo/.gitignore"
done
if [ -f "$repo/package.json" ] && ! grep -q '"factory"' "$repo/package.json"; then
  (cd "$repo" && npm pkg set scripts.factory=./factory/start.sh) || true
fi
echo "Software Factory is in $to"
echo "Start it with ./factory/start.sh and open http://localhost:4173"
