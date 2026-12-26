"""Cloud STT adapters: Groq Whisper, Deepgram Nova, Sarvam AI."""
from __future__ import annotations

import httpx
from secrets_store import get_secret


async def transcribe_groq(audio_bytes: bytes, filename: str, model: str = "whisper-large-v3-turbo", language: str = "") -> str:
    api_key = get_secret("voice:groq_api_key")
    if not api_key:
        raise ValueError("Groq API key not set. Open Settings → Voice to add it.")
    data: dict[str, str] = {"model": model or "whisper-large-v3-turbo", "response_format": "json"}
    if language in ("en", "hi"):
        data["language"] = language
    else:
        data["prompt"] = "Conversation in English, Hindi, or mixed Hinglish."
    files = {"file": (filename or "speech.webm", audio_bytes, "audio/webm")}
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {api_key}"},
            data=data,
            files=files,
        )
        if res.status_code >= 400:
            raise RuntimeError(f"Groq Whisper error {res.status_code}: {res.text[:300]}")
        return (res.json().get("text") or "").strip()


async def transcribe_deepgram(audio_bytes: bytes, content_type: str = "audio/webm", language: str = "") -> str:
    api_key = get_secret("voice:deepgram_api_key")
    if not api_key:
        raise ValueError("Deepgram API key not set. Open Settings → Voice to add it.")
    params = {"model": "nova-3", "smart_format": "true"}
    if language == "en":
        params["language"] = "en"
    elif language == "hi":
        params["language"] = "hi"
    else:
        params["detect_language"] = "true"
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(
            "https://api.deepgram.com/v1/listen",
            headers={"Authorization": f"Token {api_key}", "Content-Type": content_type or "audio/webm"},
            params=params,
            content=audio_bytes,
        )
        if res.status_code >= 400:
            raise RuntimeError(f"Deepgram error {res.status_code}: {res.text[:300]}")
        data = res.json()
        alts = (
            data.get("results", {})
            .get("channels", [{}])[0]
            .get("alternatives", [{}])
        )
        return (alts[0].get("transcript") or "").strip() if alts else ""


async def transcribe_sarvam(audio_bytes: bytes, filename: str = "speech.wav", language: str = "") -> str:
    api_key = get_secret("voice:sarvam_api_key")
    if not api_key:
        raise ValueError("Sarvam AI API key not set. Open Settings → Voice to add it.")
    data = {"model": "saarika:v2.5"}
    if language == "en":
        data["language_code"] = "en-IN"
    elif language == "hi":
        data["language_code"] = "hi-IN"
    else:
        data["language_code"] = "unknown"
    files = {"file": (filename or "speech.wav", audio_bytes, "audio/wav")}
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(
            "https://api.sarvam.ai/speech-to-text",
            headers={"api-subscription-key": api_key},
            data=data,
            files=files,
        )
        if res.status_code >= 400:
            raise RuntimeError(f"Sarvam STT error {res.status_code}: {res.text[:300]}")
        return (res.json().get("transcript") or "").strip()
