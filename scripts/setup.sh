#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
echo "🔥 Setting up Fireside in $ROOT_DIR"

# 1. Pick a compatible Python 3.10–3.13 interpreter dynamically (no hardcoded machine paths)
find_python() {
  if [ -n "${FIRESIDE_PYTHON:-}" ] && command -v "$FIRESIDE_PYTHON" >/dev/null 2>&1; then
    echo "$FIRESIDE_PYTHON"
    return
  fi
  for candidate in python3.12 python3.11 python3.13 python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      if "$candidate" -c "import sys; assert (3, 10) <= sys.version_info[:2] <= (3, 13)" 2>/dev/null; then
        command -v "$candidate"
        return
      fi
    fi
  done
  if command -v python3 >/dev/null 2>&1; then
    if python3 -c "import sys; assert sys.version_info >= (3, 10)" 2>/dev/null; then
      command -v python3
      return
    fi
  fi
  echo ""
}

PYTHON_BIN="$(find_python)"
if [ -z "$PYTHON_BIN" ]; then
  echo "❌ Python 3.10+ is required (3.11 or 3.12 recommended). Install via: brew install python@3.12"
  exit 1
fi
echo "✓ Using Python: $PYTHON_BIN ($("$PYTHON_BIN" --version))"

# 2. Create virtual environment & install core backend deps
if [ ! -d "$ROOT_DIR/.venv" ]; then
  "$PYTHON_BIN" -m venv "$ROOT_DIR/.venv"
fi
"$ROOT_DIR/.venv/bin/pip" install --upgrade pip -q
"$ROOT_DIR/.venv/bin/pip" install -r "$ROOT_DIR/backend/requirements.txt" -q
echo "✓ Python backend dependencies installed"

# 3. Install & build React frontend
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js 18+ is required. Install via: brew install node"
  exit 1
fi
cd "$ROOT_DIR/frontend"
if command -v pnpm >/dev/null 2>&1; then
  pnpm install
  pnpm build
elif command -v npm >/dev/null 2>&1; then
  npm install
  npm run build
else
  echo "❌ npm or pnpm is required."
  exit 1
fi
echo "✓ Frontend built to frontend/dist"

echo ""
echo "✅ Fireside is ready!"
echo "   • Run in browser:                 ./scripts/start_fireside.sh"
echo "   • Build & install Mac .app:       ./macos/build_app.sh"
echo "   • (Optional) Offline MLX voice:   Install right inside Settings → Voice, or run ./scripts/setup_local_voice.sh"
