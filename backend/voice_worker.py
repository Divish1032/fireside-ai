"""Isolated disposable subprocess for local Apple Silicon MLX voice models.
Killing this process guarantees macOS frees 100% of Metal / unified RAM immediately.
Communicates via JSON lines over stdin/stdout.
"""
from __future__ import annotations

import base64
import io
import json
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Any

# Loaded lazily inside this subprocess ONLY
_whisper_loaded_model: str | None = None
_kokoro_model: Any = None
_kokoro_pipelines: dict[str, Any] = {}
_qwen3_model: Any = None


def _respond(obj: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def _load_whisper(model_name: str) -> None:
    global _whisper_loaded_model
    import mlx_whisper  # noqa: F401
    import numpy as np

    # Run a tiny silent warmup so Metal shaders compile before the user speaks
    if _whisper_loaded_model != model_name:
        silence = np.zeros(16000, dtype=np.float32)
        mlx_whisper.transcribe(silence, path_or_hf_repo=model_name)
        _whisper_loaded_model = model_name


def _transcribe_local(audio_b64: str, model_name: str, language: str = "") -> str:
    import mlx_whisper

    _load_whisper(model_name)
    raw = base64.b64decode(audio_b64)
    with tempfile.NamedTemporaryFile(suffix=".webm", delete=True) as tf:
        tf.write(raw)
        tf.flush()
        kwargs: dict[str, Any] = {
            "path_or_hf_repo": model_name,
            "initial_prompt": "Discussion in English, Hindi, or mixed Hinglish.",
        }
        if language in ("en", "hi"):
            kwargs["language"] = language
        result = mlx_whisper.transcribe(tf.name, **kwargs)
        return (result.get("text") or "").strip()


def _load_kokoro() -> None:
    global _kokoro_model
    if _kokoro_model is not None:
        return
    from mlx_audio.tts.utils import load_model

    _kokoro_model = load_model("prince-canuma/Kokoro-82M")


def _synth_kokoro(text: str, voice: str = "af_heart", speed: float = 1.0) -> tuple[str, str]:
    import numpy as np
    import soundfile as sf
    from mlx_audio.tts.models.kokoro import KokoroPipeline

    _load_kokoro()
    lang_code = "a"
    if voice.startswith("bf_") or voice.startswith("bm_"):
        lang_code = "b"
    elif voice.startswith("hf_") or voice.startswith("hm_"):
        lang_code = "h"

    if lang_code not in _kokoro_pipelines:
        _kokoro_pipelines[lang_code] = KokoroPipeline(lang_code=lang_code, model=_kokoro_model)

    pipe = _kokoro_pipelines[lang_code]
    chunks = []
    for _, _, audio in pipe(text, voice=voice, speed=speed):
        chunks.append(np.asarray(audio[0], dtype=np.float32))
    if not chunks:
        raise RuntimeError("Kokoro returned no audio.")
    merged = np.concatenate(chunks, axis=0)
    buf = io.BytesIO()
    sf.write(buf, merged, 24000, format="WAV")
    return base64.b64encode(buf.getvalue()).decode("ascii"), "audio/wav"


def _load_qwen3_tts() -> None:
    global _qwen3_model
    if _qwen3_model is not None:
        return
    from mlx_audio.tts.utils import load_model

    _qwen3_model = load_model("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16")


def _synth_qwen3_tts(text: str, voice: str = "ryan", speed: float = 1.0) -> tuple[str, str]:
    import numpy as np
    import soundfile as sf

    _load_qwen3_tts()
    chunks = []
    for result in _qwen3_model.generate(text=text, voice=voice, speed=speed):
        chunks.append(np.asarray(result.audio, dtype=np.float32))
    if not chunks:
        raise RuntimeError("Qwen3-TTS returned no audio.")
    merged = np.concatenate(chunks, axis=0)
    buf = io.BytesIO()
    sf.write(buf, merged, 24000, format="WAV")
    return base64.b64encode(buf.getvalue()).decode("ascii"), "audio/wav"


def main() -> None:
    _respond({"status": "booted"})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            cmd = req.get("cmd")
            req_id = req.get("id")
            if cmd == "ping":
                _respond({"id": req_id, "ok": True, "status": "ready"})
            elif cmd == "warmup":
                stt = req.get("stt_provider", "")
                tts = req.get("tts_provider", "")
                stt_model = req.get("stt_local_model", "mlx-community/whisper-large-v3-turbo")
                if stt == "local_mlx_whisper":
                    _load_whisper(stt_model)
                if tts == "local_kokoro":
                    _load_kokoro()
                elif tts == "local_qwen3_tts":
                    _load_qwen3_tts()
                _respond({"id": req_id, "ok": True, "status": "warm"})
            elif cmd == "stt":
                text = _transcribe_local(
                    req["audio_b64"],
                    req.get("model", "mlx-community/whisper-large-v3-turbo"),
                    req.get("language", ""),
                )
                _respond({"id": req_id, "ok": True, "text": text})
            elif cmd == "tts":
                provider = req.get("provider", "local_kokoro")
                if provider == "local_qwen3_tts":
                    audio_b64, mime = _synth_qwen3_tts(req["text"], req.get("voice", "ryan"), float(req.get("speed", 1.0)))
                else:
                    audio_b64, mime = _synth_kokoro(req["text"], req.get("voice", "af_heart"), float(req.get("speed", 1.0)))
                _respond({"id": req_id, "ok": True, "audio_b64": audio_b64, "mime": mime})
            elif cmd == "shutdown":
                _respond({"id": req_id, "ok": True, "status": "bye"})
                break
            else:
                _respond({"id": req_id, "ok": False, "error": f"Unknown cmd: {cmd}"})
        except Exception as exc:
            _respond({
                "id": req.get("id") if isinstance(req, dict) else None,
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "trace": traceback.format_exc()[-400:],
            })


if __name__ == "__main__":
    main()
