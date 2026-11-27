#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${1:-8080}"

echo "Starting Mini Arcade at http://localhost:${PORT}"
echo "Serving: ${DIR}"
echo "Press Ctrl+C to stop."

exec python3 -m http.server "${PORT}" --directory "${DIR}"
