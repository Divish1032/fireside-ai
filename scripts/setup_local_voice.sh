#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if [ ! -d "$ROOT_DIR/.venv" ]; then
  echo "Run ./scripts/setup.sh first to create the Python environment."
  exit 1
fi

echo "🎙️ Installing optional local Apple Silicon voice stack (mlx-whisper + mlx-audio)..."
"$ROOT_DIR/.venv/bin/pip" install -r "$ROOT_DIR/backend/requirements-voice-local.txt"

echo ""
echo "✅ Local voice packages installed!"
echo "   Models download automatically the first time you hit 'Warm Up Now' inside Fireside Settings → Voice."
echo "   • Local STT:  mlx-community/whisper-large-v3-turbo (~1.6 GB)"
echo "   • Local TTS:  Kokoro-82M (~0.6 GB) or Qwen3-TTS 0.6B (~1.2 GB)"
echo "   • Idle RAM:   Worker subprocess terminates automatically after idle timer (0 MB GPU/RAM)."
