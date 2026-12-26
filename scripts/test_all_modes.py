#!/usr/bin/env python3
"""Safe live test for Fireside 1-on-1 Chat + streaming Live Voice SSE latency.
Never prints any API key; cleans up its temp room afterward.
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

import db  # noqa: E402
import orchestrator  # noqa: E402


async def main() -> None:
    db.init_db()
    profile = db.get_active_profile()
    assert profile, "No active profile"
    import llm_client
    if not llm_client.get_profile_api_key(profile):
        print("No API key saved for active profile yet. Open Fireside → Settings → API Keys first.")
        return
    room = db.create_room({
        "title": "[Smoke Test] 1-on-1",
        "topic": "Free will",
        "mode": "chat",
        "language": "english",
        "spice": "candid",
        "persona_ids": ["sam"],
    })
    try:
        print(f"Profile: {profile['name']} | main={profile['default_model']} | fast={profile['fast_model']}")

        # 1. Natural casual greeting in Chat mode (should NOT dump a 120-word lecture!)
        db.add_message(room["id"], "user", "You", "Hey, how are you?")
        t0 = time.time()
        c = await orchestrator.generate_chat_reply(room["id"], profile)
        print(f"\n[1/2] CHAT ({time.time() - t0:.2f}s):\n  {c['message']['display_text']}")

        # 2. Streaming Live Voice turn (text deltas + parallel sentence-chunked TTS)
        db.add_message(room["id"], "user", "You", "Wait, do you actually think free will is fake?")
        t1 = time.time()
        first_delta = None
        first_audio = None
        audio_chunks = 0
        async for raw in orchestrator.stream_live_turn(room["id"], profile):
            if not raw.startswith("data: "):
                continue
            ev = json.loads(raw[6:].strip())
            if ev["type"] == "delta" and first_delta is None:
                first_delta = time.time() - t1
            elif ev["type"] == "audio":
                audio_chunks += 1
                if first_audio is None:
                    first_audio = time.time() - t1
            elif ev["type"] == "done":
                print(
                    f"\n[2/2] LIVE STREAM: first_text={first_delta or -1:.2f}s | "
                    f"first_audio={first_audio or -1:.2f}s | chunks={audio_chunks} | total={time.time() - t1:.2f}s"
                )
                print(f"  REPLY: {ev['message']['display_text']}")
            elif ev["type"] == "error":
                raise RuntimeError(ev["error"])
            elif ev["type"] == "tts_error":
                print(f"  (tts warning: {ev['error']})")
    finally:
        db.delete_room(room["id"])


if __name__ == "__main__":
    asyncio.run(main())
