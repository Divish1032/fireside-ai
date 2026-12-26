#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${FIRESIDE_PORT:-8765}"

if [ ! -f "$ROOT_DIR/.venv/bin/uvicorn" ]; then
  echo "Virtualenv missing. Run ./scripts/setup.sh first."
  exit 1
fi

echo "🔥 Starting Fireside on http://127.0.0.1:$PORT"
echo "   Press Ctrl+C to stop (frees 100% of CPU & RAM)."

cd "$ROOT_DIR/backend"
(sleep 1.2 && open "http://127.0.0.1:$PORT") &
exec "$ROOT_DIR/.venv/bin/uvicorn" main:app --host 127.0.0.1 --port "$PORT"
