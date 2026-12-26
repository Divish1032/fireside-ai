# 🔥 Fireside AI

[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](LICENSE)
[![CI](https://github.com/Divish1032/fireside-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/Divish1032/fireside-ai/actions/workflows/ci.yml)
[![Python 3.10–3.13](https://img.shields.io/badge/Python-3.10%E2%80%933.13-blue.svg)](https://www.python.org/)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-black.svg)](#quick-start)

A local-first, privacy-respecting **1-on-1 AI Voice & Chat Companion** for macOS (with browser support), built around **Bring Your Own Key (BYOK)**, hands-free real-time voice conversations in **English, Hindi & Hinglish**, pause-aware semantic turn detection, and token-efficient private conversation memory.

---

## ✨ Key Features

- **Two Clean Modes — Zero Clutter**
  - **Chat Mode:** Crisp 1-on-1 text chat with optional inline **voice dictation** (live 14-bar audiograph that transcribes directly into the input box so you can review before sending).
  - **Live Voice Mode:** Hands-free full-screen breathing **Voice Orb** with a slide-over transcript drawer — talk naturally, pause to think, and interrupt anytime.
- **100% Bring Your Own Key (BYOK) — No Subscriptions**
  - Supports **Anthropic Direct** (with prompt caching for ~90% cheaper cached input reads), **OpenRouter**, and **any OpenAI-compatible API** (OpenAI, Groq, Gemini OpenAI endpoint, local Ollama/LM Studio, etc.).
  - Save multiple key profiles, auto-fetch the live models available on each key, and track **Today & All-Time spend per API key** (plus prompt-cache savings).
- **Grounded Personas & 8 Conversation Vibes**
  - Ships with 6 natural, human-first personas (*Sam*, *Kabir*, *Nora*, *Dev*, *Arthur*, *Marcus*) plus custom persona creation.
  - Pair any persona with 8 vibes (*Chill & Warm*, *Curious Explorer*, *Candid & Honest*, *Socratic*, *Devil's Advocate*, *Witty & Banter*, *Deep & Reflective*, *Just Listen*) — and start a conversation immediately with or without typing a topic.
- **Smooth, Natural Live Voice**
  - **Smart Turn v3 ONNX** (~8.7 MB CPU model, ~40 ms inference, English + Hindi/Hinglish) detects mid-thought pauses and holds the floor while you think instead of cutting you off.
  - **`TurnResumed` Merge-and-Cancel:** Keep talking while the AI is still thinking and Fireside cancels the partial request and merges your full thought.
  - **Hands-Free Barge-In:** Speak over the AI to interrupt smoothly using WebKit AEC playback routing, voice bandpass filtering, and instant stream cancellation (tunable for **MacBook Speakers** vs. **Headphones / AirPods**).
  - **Sentence-Pipelined Streaming:** Synthesizes sentence 1 audio while sentence 2 is still streaming from the LLM.
- **Switchable Cloud ↔ Local Voice (with 1-Click In-App Installer)**
  - **Speech-to-Text (STT):** Groq Whisper (generous free tier), Deepgram Nova-3, Sarvam AI, or offline Apple Silicon **`mlx-whisper`** (`Large v3 Turbo` / `Small`).
  - **Text-to-Speech (TTS):** Free **Edge Neural** (0 MB local RAM, natural US/UK/AU/HI voices), Deepgram Aura, Sarvam Bulbul, or offline **`Kokoro-82M`** / **`Qwen3-TTS 0.6B`**.
  - **0% Idle Compute:** Local ML voice models run inside a disposable worker subprocess that automatically shuts down after your idle timer (default 5 min) or on app quit — releasing 100% of GPU and RAM.
- **Private 3-Layer Conversation Memory + Adaptive Lens**
  - **Strict Conversation Privacy:** Every conversation's memory is completely isolated (zero cross-conversation leakage).
  - **Token-Efficient Compaction:** Working Window + **Immutable Episode Compaction** + **Gated SQLite `FTS5` BM25 Recall** + live Memory Inspector & manual **Compact Now**.
  - **Adaptive Lens:** Local multilingual ONNX semantic router (`FastEmbed`) smoothly detects natural topic drift (e.g., philosophy → relationships) and gently softens harsh vibes if you sound stressed — running in ~50 ms on CPU, 0 extra LLM tokens, and strictly after Anthropic's prompt-cache breakpoint.
- **Light & Dark Themes:** Warm, modern macOS UI with full Light & Dark mode support.

---

## 🏗️ Architecture

```text
Fireside.app (Native macOS WKWebView launcher / Browser)
  ├── React 19 + TypeScript + Tailwind v4 UI
  │     ├── Home Lounge (Partner picker, Vibe selector, Optional topic + Dictation)
  │     ├── Chat Mode (Markdown, inline Mic Dictation + Audiograph, Memory Inspector)
  │     └── Live Voice Mode (Voice Orb, Smart Turn v3, AEC Barge-in, Transcript Drawer)
  └── Local FastAPI Backend (127.0.0.1:8765, localhost-only CORS)
        ├── LLM Router: Anthropic Direct (Prompt Caching) · OpenRouter · OpenAI-Compatible
        ├── Private Memory: SQLite + FTS5 + Immutable Episodes + Prompt-Cached State Card
        ├── Local CPU Models: Smart Turn v3 (8.7 MB ONNX) · Adaptive Lens (FastEmbed ONNX)
        ├── Key-Wise Spend Ledger: SHA-256 key fingerprint tracking (no raw keys in DB)
        └── On-Demand Voice Worker Subprocess (spawns only when Local MLX active, dies on idle)
```

---

## 🚀 Quick Start

### Prerequisites

- **macOS 13+** (Apple Silicon recommended for optional local MLX voice; Intel Macs & Linux work cleanly with Cloud STT/TTS in the browser)
- **Python 3.10–3.13** (`brew install python@3.12`)
- **Node.js 18+** (`brew install node`) and `pnpm` or `npm`
- **Xcode Command Line Tools** *(only needed to build the native `/Applications/Fireside.app` bundle)*:
  ```bash
  xcode-select --install
  ```

### 1. Clone & Run Setup

```bash
git clone https://github.com/Divish1032/fireside-ai.git
cd fireside-ai
chmod +x scripts/*.sh macos/build_app.sh

# Creates .venv, installs Python dependencies, and builds the React frontend
./scripts/setup.sh
```

### 2. Launch Fireside

**Option A — Native macOS App (recommended — installs to `/Applications/Fireside.app` for Spotlight):**
```bash
./macos/build_app.sh
open /Applications/Fireside.app
```

**Option B — Run Directly in Your Browser:**
```bash
./scripts/start_fireside.sh
```

---

## 🔑 Setting Up Your API Keys & Voice (No Hardcoded Keys!)

Fireside ships with **zero pre-configured API keys**. Everything is configured safely inside the app's **Settings** modal and persisted outside the repository in `~/.fireside` (so updating the repo or rebuilding `Fireside.app` never wipes your setup).

### Step 1: Connect an LLM Provider (Required)
Open **Settings → API Keys & Models**:
1. Pick a provider preset or create a new profile:
   - **Anthropic Direct** — paste your key from [console.anthropic.com](https://console.anthropic.com/) *(enables automatic prompt caching for ~90% savings on long conversations)*.
   - **OpenRouter** — paste your key from [openrouter.ai](https://openrouter.ai/) to access Claude, GPT, Gemini, Llama, DeepSeek, etc.
   - **OpenAI-Compatible** — enter any custom Base URL + key (OpenAI, Groq, Gemini OpenAI endpoint, or local Ollama/LM Studio).
2. Click **Save Profile** — Fireside automatically fetches the live models available to your key and lets you pick both your **Main Model** and **Fast / Digest Model** from dropdowns.

### Step 2: Configure Voice (Optional — Needed for Live Voice & Dictation)
Open **Settings → Voice (STT & TTS)**:

| Feature | Recommended Free Cloud Setup (0 MB Local RAM) | Recommended Local Apple Silicon Setup (100% Offline) |
| :--- | :--- | :--- |
| **Speech-to-Text (STT)** | Select **Groq Whisper** and paste a free API key from [console.groq.com](https://console.groq.com/) *(or Deepgram / Sarvam AI)* | Select **Apple Silicon Whisper (Local)** and click **Install & Download** right inside Settings |
| **Text-to-Speech (TTS)** | **Edge Neural Voices** — works out of the box with **zero API key** and natural global voices | Select **Kokoro-82M (Local)** or **Qwen3-TTS 0.6B (Local)** and click **Install & Download** in Settings |
| **Pause Detection** | Click **Install & Download** next to **Smart Turn v3** (~8.7 MB ONNX) so Live Voice never interrupts mid-thought | Same (~8.7 MB CPU ONNX, runs locally in ~40 ms) |

> **CLI Option for Local MLX Voice:** You can also pre-install the optional Apple Silicon MLX voice packages from your terminal via `./scripts/setup_local_voice.sh`.

### Step 3: Tune Memory & Adaptive Lens (Optional)
Open **Settings → Memory & Profile**:
- Optionally fill in **About You** (kept strictly local, used gently so companions know your context without repeating yourself).
- Toggle **Adaptive Lens** (auto-adjusts conversational angle when topics drift naturally).
- Configure Working Window size, Compaction trigger, and Episode recall limits.

---

## ⚙️ Environment Variables

All core settings live in the UI, and advanced overrides are available via environment variables:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `FIRESIDE_DATA_DIR` | `~/.fireside` | Directory for `fireside.db`, `.secrets.json`, and downloaded ONNX models |
| `FIRESIDE_PORT` | `8765` | Local backend port (`Fireside.app` automatically probes `8765–8769` if busy) |
| `FIRESIDE_PYTHON` | Auto-detected (`3.10–3.13`) | Override the Python binary used by `scripts/setup.sh` |
| `FIRESIDE_ROOT` | Embedded in `Info.plist` | Override repository root for `Fireside.app` |

---

## 🔒 Privacy & Security

- **Local-only backend:** Binds strictly to `127.0.0.1` with CORS restricted exclusively to `localhost` and `127.0.0.1`.
- **Keys stay on your machine:** Stored in owner-only `~/.fireside/.secrets.json` (`chmod 0600`) with macOS Keychain mirroring. Raw keys are never written to SQLite (spend tracking stores only a non-reversible 12-char SHA-256 fingerprint).
- **Private per-conversation database:** Conversations, compacted episodes, and spend logs live locally in `~/.fireside/fireside.db` with automatic pre-migration backups (`fireside.db.bak`).
- **Zero telemetry:** No analytics, no crash reporters, no third-party tracking.

See [SECURITY.md](SECURITY.md) for the full security policy.

---

## 🤝 Contributing

Contributions, bug reports, and ideas are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.

---

## 📄 License

Released under the [MIT License](LICENSE). Copyright © 2026 [Divish1032](https://github.com/Divish1032).
