# Security Policy

## Local-First Security Model

Fireside is designed to run strictly locally on the user's machine:

- **Network binding:** The FastAPI backend binds only to `127.0.0.1` and enforces CORS restricted to `localhost` / `127.0.0.1` origins.
- **API key storage:** API keys are stored in `~/.fireside/.secrets.json` (`chmod 0600`, owner-readable only) and mirrored best-effort to macOS Keychain. Keys are never stored in SQLite (spend tracking stores only a non-reversible 12-char SHA-256 hash prefix).
- **Direct provider calls:** Prompts and audio are sent only to the LLM / STT / TTS provider explicitly selected by the user — or kept 100% on-device when using local MLX / ONNX models.
- **No telemetry:** Fireside collects zero analytics, crash reports, or usage telemetry.

## Reporting a Vulnerability

If you find a security issue (such as CORS bypass, secret leakage, or command injection in installers/launchers), please open a private security advisory on GitHub rather than a public issue, with reproduction steps so it can be patched promptly.
