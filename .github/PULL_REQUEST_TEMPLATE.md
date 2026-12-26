## Summary
Briefly describe what this PR changes and why.

## Checklist
- [ ] Backend Python syntax check passes (`python3 -m py_compile backend/*.py backend/stt/*.py backend/tts/*.py`)
- [ ] Frontend builds cleanly (`cd frontend && pnpm build`)
- [ ] No API keys, personal paths, databases (`*.db`), or build artifacts are committed
- [ ] Any SQLite / settings changes preserve backwards compatibility with existing `~/.fireside` user data
