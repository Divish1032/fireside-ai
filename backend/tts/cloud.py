"""Cloud TTS adapters: edge-tts (free neutral/global neural), Deepgram Aura, Sarvam Bulbul."""
from __future__ import annotations

import asyncio
import base64
import io
import re

import httpx
from secrets_store import get_secret


def _clean_for_speech(text: str) -> str:
    # Remove markdown emphasis/links so TTS doesn't choke on *asterisks* or **bold**
    text = re.sub(r"\*{1,3}([^*]+)\*{1,3}", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


async def synth_edge_tts(text: str, voice: str = "en-US-AndrewMultilingualNeural", speed: float = 1.0) -> tuple[bytes, str]:
    import edge_tts

    cleaned = _clean_for_speech(text)
    if not cleaned:
        raise RuntimeError("Empty text for TTS.")
    pct = int(round((speed - 1.0) * 100))
    rate = f"{pct:+d}%"

    # Try requested voice first, then reliable non-multilingual fallbacks if MS drops socket (1006)
    candidates = [voice]
    for fb in ("en-US-GuyNeural", "en-GB-RyanNeural", "en-US-AriaNeural"):
        if fb not in candidates:
            candidates.append(fb)

    last_err: Exception | None = None
    for cand_voice in candidates[:3]:
        try:
            async def _fetch() -> bytes:
                comm = edge_tts.Communicate(cleaned, voice=cand_voice, rate=rate)
                buf = io.BytesIO()
                async for chunk in comm.stream():
                    if chunk.get("type") == "audio":
                        buf.write(chunk["data"])
                return buf.getvalue()

            audio = await asyncio.wait_for(_fetch(), timeout=7.0)
            if audio:
                return audio, "audio/mpeg"
            last_err = RuntimeError("edge-tts returned empty audio.")
        except Exception as exc:
            last_err = exc
        await asyncio.sleep(0.2)
    raise RuntimeError(f"edge-tts failed across fallback voices: {last_err}")


async def synth_deepgram(text: str, voice: str = "aura-2-apollo-en") -> tuple[bytes, str]:
    api_key = get_secret("voice:deepgram_api_key")
    if not api_key:
        raise ValueError("Deepgram API key not set. Open Settings → Voice to add it.")
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(
            "https://api.deepgram.com/v1/speak",
            params={"model": voice or "aura-2-apollo-en", "encoding": "mp3"},
            headers={"Authorization": f"Token {api_key}", "Content-Type": "application/json"},
            json={"text": text},
        )
        if res.status_code >= 400:
            raise RuntimeError(f"Deepgram TTS error {res.status_code}: {res.text[:300]}")
        return res.content, "audio/mpeg"


async def synth_sarvam(text: str, voice: str = "anushka", language: str = "hi-IN", speed: float = 1.0) -> tuple[bytes, str]:
    api_key = get_secret("voice:sarvam_api_key")
    if not api_key:
        raise ValueError("Sarvam AI API key not set. Open Settings → Voice to add it.")
    payload = {
        "inputs": [text[:500]],
        "target_language_code": language,
        "speaker": (voice or "anushka").lower(),
        "pace": max(0.5, min(2.0, speed)),
        "model": "bulbul:v2",
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(
            "https://api.sarvam.ai/text-to-speech",
            headers={"api-subscription-key": api_key, "Content-Type": "application/json"},
            json=payload,
        )
        if res.status_code >= 400:
            raise RuntimeError(f"Sarvam TTS error {res.status_code}: {res.text[:300]}")
        audios = res.json().get("audios") or []
        if not audios:
            raise RuntimeError("Sarvam TTS returned no audio.")
        return base64.b64decode(audios[0]), "audio/wav"
