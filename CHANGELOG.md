# Changelog

All notable changes to **Fireside AI** are documented in this file.

## [1.0.0] - 2026-12-26

### Added
- **1-on-1 Chat & Live Voice Modes:** Clean text chat with inline voice dictation (live 14-bar audiograph) and hands-free Live Voice with a breathing Voice Orb and slide-over transcript drawer.
- **BYOK Multi-Provider Support:** Anthropic Direct (with automatic prompt caching), OpenRouter, and OpenAI-compatible providers with automatic model discovery and per-key Today & All-Time spend tracking.
- **Pause-Aware Live Voice:** Local Smart Turn v3 ONNX pause detection (~8.7 MB CPU), `TurnResumed` merge-and-cancel, WebKit AEC hands-free barge-in, and sentence-pipelined audio streaming.
- **Switchable Cloud ↔ Local Voice:** Free Edge Neural TTS, Groq Whisper / Deepgram / Sarvam AI cloud options, and 1-click in-app installation for Apple Silicon `mlx-whisper`, `Kokoro-82M`, and `Qwen3-TTS 0.6B` with automatic idle sleep (0 MB idle RAM).
- **Private 3-Layer Conversation Memory:** Isolated per-conversation working window, immutable episode compaction, gated SQLite `FTS5` BM25 recall, and live Memory Inspector.
- **Adaptive Lens:** Local multilingual ONNX semantic router (`FastEmbed`) for smooth topic-drift adaptation and implicit emotional attunement without invalidating prompt caches.
- **Native macOS Launcher:** Swift `WKWebView` app (`Fireside.app`) with custom icon, dynamic port fallback (`8765–8769`), persistent `~/.fireside` storage, and clean shutdown.
