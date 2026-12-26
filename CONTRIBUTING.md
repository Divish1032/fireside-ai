# Contributing to Fireside

Thanks for your interest in improving Fireside!

## Local Development Workflow

1. Run one-time setup:
   ```bash
   ./scripts/setup.sh
   ```
2. Start the backend with auto-reload (Terminal 1):
   ```bash
   cd backend
   ../.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8765 --reload
   ```
3. Start the Vite frontend dev server with hot module reload (Terminal 2):
   ```bash
   cd frontend
   pnpm dev
   ```
   Open `http://localhost:5173` (API requests proxy automatically to `127.0.0.1:8765`).

## Before Opening a PR

- **Backend syntax check:**
  ```bash
  python3 -m py_compile backend/*.py backend/stt/*.py backend/tts/*.py
  ```
- **Frontend type-check & production build:**
  ```bash
  cd frontend && pnpm build
  ```
- **Keep data out of git:** Never commit `.venv/`, `frontend/dist/`, `node_modules/`, `Fireside.app`, `*.db`, or API keys.
- **Preserve user settings:** Any new SQLite tables or settings keys must be backwards-compatible and merged cleanly in `backend/db.py` without wiping existing user data in `~/.fireside`.
