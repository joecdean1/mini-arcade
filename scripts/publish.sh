#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ $# -ge 1 ]; then
  COMMIT_MSG="$1"
else
  COMMIT_MSG="Update Joe & Kim's Arcade"
fi

cd "${ROOT}"

# 1. Rebuild and validate games.js from games/*/game.json
python3 scripts/build_registry.py

# 2. Verify JS syntax if node is available
if command -v node >/dev/null 2>&1; then
  node --check games.js
fi

# 3. Sync, commit, and push to GitHub Pages (main branch)
git add -A

if git diff --cached --quiet; then
  echo "No new changes to publish."
  exit 0
fi

git commit -m "${COMMIT_MSG}"
git pull --rebase origin main
git push origin main

echo ""
echo "Published! Live in ~20-30s at: https://joecdean1.github.io/mini-arcade/"
