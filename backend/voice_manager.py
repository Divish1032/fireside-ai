"""Lifecycle manager for the on-demand voice worker subprocess + cloud/local routing."""
from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any

import db
import pricing
from secrets_store import get_secret, key_fingerprint
import turn_detector
from stt import cloud as stt_cloud
from tts import cloud as tts_cloud

WORKER_SCRIPT = Path(__file__).parent / "voice_worker.py"


def check_local_voice_capabilities() -> dict[str, bool]:
    return {
        "mlx_whisper": importlib.util.find_spec("mlx_whisper") is not None,
        "mlx_audio": importlib.util.find_spec("mlx_audio") is not None,
        "soundfile": importlib.util.find_spec("soundfile") is not None,
        "edge_tts": importlib.util.find_spec("edge_tts") is not None,
    }


class VoiceManager:
    def __init__(self) -> None:
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()
        self._state: str = "sleeping"  # 'sleeping' | 'warming' | 'ready' | 'error'
        self._error: str = ""
        self._last_used: float = 0.0
        self._warmed_stt: str = ""
        self._warmed_tts: str = ""

    def status(self) -> dict[str, Any]:
        cfg = db.get_setting("voice", {})
        caps = check_local_voice_capabilities()
        stt_p = cfg.get("stt_provider", "cloud_groq")
        tts_p = cfg.get("tts_provider", "cloud_edge_tts")
        uses_local = stt_p.startswith("local_") or tts_p.startswith("local_")
        idle_s = round(time.time() - self._last_used, 1) if self._last_used and self._proc else 0.0
        return {
            "state": self._state if uses_local else "ready",
            "worker_alive": self._proc is not None and self._proc.returncode is None,
            "uses_local": uses_local,
            "stt_provider": stt_p,
            "tts_provider": tts_p,
            "error": self._error,
            "idle_seconds": idle_s,
            "idle_sleep_minutes": int(cfg.get("idle_sleep_minutes", 5)),
            "capabilities": caps,
            "smart_turn_available": turn_detector.is_smart_turn_available(),
        }

    async def _ensure_worker(self) -> asyncio.subprocess.Process:
        if self._proc is not None and self._proc.returncode is None:
            return self._proc
        self._proc = await asyncio.create_subprocess_exec(
            sys.executable,
            str(WORKER_SCRIPT),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        # Wait for booted line
        assert self._proc.stdout is not None
        boot = await asyncio.wait_for(self._proc.stdout.readline(), timeout=20.0)
        if not boot:
            raise RuntimeError("Voice worker failed to boot.")
        return self._proc

    async def _rpc(self, payload: dict[str, Any], timeout: float = 120.0) -> dict[str, Any]:
        async with self._lock:
            proc = await self._ensure_worker()
            assert proc.stdin is not None and proc.stdout is not None
            payload = dict(payload)
            payload["id"] = uuid.uuid4().hex[:8]
            proc.stdin.write((json.dumps(payload) + "\n").encode("utf-8"))
            await proc.stdin.drain()
            raw = await asyncio.wait_for(proc.stdout.readline(), timeout=timeout)
            if not raw:
                raise RuntimeError("Voice worker exited unexpectedly.")
            resp = json.loads(raw.decode("utf-8"))
            self._last_used = time.time()
            if not resp.get("ok"):
                raise RuntimeError(resp.get("error", "Voice worker error"))
            return resp

    async def warmup(self) -> dict[str, Any]:
        # Pre-warm lightweight 8 MB CPU Smart Turn v3 ONNX (~42ms thereafter, 0 GPU RAM)
        cfg = db.get_setting("voice", {})
        if cfg.get("smart_turn_enabled", True) and turn_detector.is_smart_turn_available():
            await asyncio.to_thread(turn_detector._ensure_loaded)
        stt_p = cfg.get("stt_provider", "cloud_groq")
        tts_p = cfg.get("tts_provider", "cloud_edge_tts")
        if not (stt_p.startswith("local_") or tts_p.startswith("local_")):
            self._state = "ready"
            self._error = ""
            return self.status()

        caps = check_local_voice_capabilities()
        if stt_p == "local_mlx_whisper" and not caps["mlx_whisper"]:
            self._state = "error"
            self._error = "Local mlx-whisper not installed. Run scripts/setup_local_voice.sh or switch STT to Groq/Deepgram."
            return self.status()
        if tts_p in ("local_kokoro", "local_qwen3_tts") and not caps["mlx_audio"]:
            self._state = "error"
            self._error = "Local mlx-audio not installed. Run scripts/setup_local_voice.sh or switch TTS to Edge TTS / Deepgram / Sarvam."
            return self.status()

        self._state = "warming"
        self._error = ""
        try:
            await self._rpc(
                {
                    "cmd": "warmup",
                    "stt_provider": stt_p,
                    "tts_provider": tts_p,
                    "stt_local_model": cfg.get("stt_local_model", "mlx-community/whisper-large-v3-turbo"),
                },
                timeout=180.0,
            )
            self._warmed_stt = stt_p
            self._warmed_tts = tts_p
            self._state = "ready"
        except Exception as exc:
            self._state = "error"
            self._error = str(exc)
        return self.status()

    async def sleep(self) -> dict[str, Any]:
        """Kill worker subprocess completely so macOS reclaims 100% of GPU/RAM."""
        async with self._lock:
            if self._proc is not None and self._proc.returncode is None:
                try:
                    self._proc.terminate()
                    await asyncio.wait_for(self._proc.wait(), timeout=3.0)
                except Exception:
                    try:
                        self._proc.kill()
                    except Exception:
                        pass
            self._proc = None
            self._state = "sleeping"
            self._warmed_stt = ""
            self._warmed_tts = ""
            self._last_used = 0.0
        return self.status()

    async def maybe_auto_sleep(self) -> None:
        if self._proc is None or self._proc.returncode is not None:
            return
        cfg = db.get_setting("voice", {})
        mins = max(1, int(cfg.get("idle_sleep_minutes", 5)))
        if self._last_used and (time.time() - self._last_used) > mins * 60:
            await self.sleep()

    async def transcribe(self, audio_bytes: bytes, filename: str, content_type: str, language: str = "") -> str:
        cfg = db.get_setting("voice", {})
        provider = cfg.get("stt_provider", "cloud_groq")
        # Estimate audio duration from 16kHz PCM16 WAV (32,000 B/s) or compressed audio (~6,000 B/s)
        audio_sec = (
            max(0.5, (len(audio_bytes) - 44) / 32000.0)
            if audio_bytes[:4] == b"RIFF"
            else max(0.5, len(audio_bytes) / 6000.0)
        )
        short = provider.replace("cloud_", "")
        if provider == "cloud_groq":
            text = await stt_cloud.transcribe_groq(
                audio_bytes, filename, cfg.get("stt_cloud_model", "whisper-large-v3-turbo"), language
            )
            db.record_usage_event(
                category="stt", provider="groq",
                key_hash=key_fingerprint(get_secret("voice:groq_api_key")),
                model=cfg.get("stt_cloud_model", "whisper-large-v3-turbo"),
                audio_seconds=audio_sec, cost_usd=pricing.estimate_stt_cost_usd("groq", audio_sec),
            )
            return text
        if provider == "cloud_deepgram":
            text = await stt_cloud.transcribe_deepgram(audio_bytes, content_type, language)
            db.record_usage_event(
                category="stt", provider="deepgram",
                key_hash=key_fingerprint(get_secret("voice:deepgram_api_key")),
                model="nova-3", audio_seconds=audio_sec, cost_usd=pricing.estimate_stt_cost_usd("deepgram", audio_sec),
            )
            return text
        if provider == "cloud_sarvam":
            text = await stt_cloud.transcribe_sarvam(audio_bytes, filename, language)
            db.record_usage_event(
                category="stt", provider="sarvam",
                key_hash=key_fingerprint(get_secret("voice:sarvam_api_key")),
                model="saarika:v2.5", audio_seconds=audio_sec, cost_usd=pricing.estimate_stt_cost_usd("sarvam", audio_sec),
            )
            return text
        if provider == "local_mlx_whisper":
            if self._state != "ready":
                st = await self.warmup()
                if st["state"] == "error":
                    raise RuntimeError(st["error"])
            resp = await self._rpc(
                {
                    "cmd": "stt",
                    "audio_b64": base64.b64encode(audio_bytes).decode("ascii"),
                    "model": cfg.get("stt_local_model", "mlx-community/whisper-large-v3-turbo"),
                    "language": language,
                },
                timeout=90.0,
            )
            db.record_usage_event(category="stt", provider=short, model=cfg.get("stt_local_model", ""), audio_seconds=audio_sec, cost_usd=0.0)
            return resp.get("text", "")
        raise ValueError(f"Unknown STT provider: {provider}")

    async def synthesize(
        self,
        text: str,
        persona: dict[str, Any] | None = None,
        provider_override: str = "",
        voice_override: str = "",
        speed_override: float | None = None,
    ) -> tuple[bytes, str, str]:
        cfg = db.get_setting("voice", {})
        provider = provider_override or cfg.get("tts_provider", "cloud_edge_tts")
        speed = speed_override if speed_override is not None else float(cfg.get("tts_speed", 1.0))

        short_key = provider.replace("cloud_", "").replace("local_", "")
        voices = (persona or {}).get("voices") or {}
        voice = voice_override or voices.get(short_key, "")
        chars = len(text or "")

        if provider == "cloud_edge_tts":
            audio, mime = await tts_cloud.synth_edge_tts(text, voice or "en-US-GuyNeural", speed)
            db.record_usage_event(category="tts", provider="edge_tts", model=voice or "en-US-GuyNeural", chars=chars, cost_usd=0.0)
            return audio, mime, provider
        if provider == "cloud_deepgram":
            audio, mime = await tts_cloud.synth_deepgram(text, voice or "aura-2-apollo-en")
            db.record_usage_event(
                category="tts", provider="deepgram",
                key_hash=key_fingerprint(get_secret("voice:deepgram_api_key")),
                model=voice or "aura-2-apollo-en", chars=chars, cost_usd=pricing.estimate_tts_cost_usd("deepgram", chars),
            )
            return audio, mime, provider
        if provider == "cloud_sarvam":
            audio, mime = await tts_cloud.synth_sarvam(text, voice or "anushka", "hi-IN", speed)
            db.record_usage_event(
                category="tts", provider="sarvam",
                key_hash=key_fingerprint(get_secret("voice:sarvam_api_key")),
                model=voice or "anushka", chars=chars, cost_usd=pricing.estimate_tts_cost_usd("sarvam", chars),
            )
            return audio, mime, provider
        if provider in ("local_kokoro", "local_qwen3_tts"):
            if self._state != "ready" or self._warmed_tts != provider:
                st = await self.warmup()
                if st["state"] == "error":
                    raise RuntimeError(st["error"])
            default_v = "af_heart" if provider == "local_kokoro" else "ryan"
            resp = await self._rpc(
                {
                    "cmd": "tts",
                    "provider": provider,
                    "text": text,
                    "voice": voice or default_v,
                    "speed": speed,
                },
                timeout=90.0,
            )
            db.record_usage_event(category="tts", provider=provider, model=voice or default_v, chars=chars, cost_usd=0.0)
            return base64.b64decode(resp["audio_b64"]), resp.get("mime", "audio/wav"), provider
        raise ValueError(f"Unknown TTS provider: {provider}")


voice_manager = VoiceManager()
