"""Semantic & Prosodic End-of-Turn Detector powered by Pipecat Smart Turn v3 ONNX (~8 MB, ~12ms CPU)
with English/Hindi/Hinglish linguistic hold-floor fallback.
"""
from __future__ import annotations

import io
import math
import re
import time
import wave
from pathlib import Path
from typing import Any

from secrets_store import DATA_DIR

SMART_TURN_DIR = DATA_DIR / "models" / "smart-turn-v3"

_ort_session: Any = None
_feature_extractor: Any = None
_load_attempted = False
_loaded_model_path: str = ""

# Words/fillers that strongly signal the speaker is pausing mid-thought (English + Hindi/Hinglish)
HOLD_FLOOR_ENDINGS = {
    "um", "uh", "erm", "hmm", "like", "so", "and", "but", "or", "because", "cause",
    "though", "although", "while", "if", "when", "where", "which", "that", "who",
    "actually", "basically", "wait", "well", "mean", "thinking", "about", "into",
    "for", "with", "from", "just", "maybe", "probably", "honestly",
    # Hindi / Hinglish (Roman & Devanagari)
    "toh", "to", "aur", "matlab", "ki", "lekin", "par", "phir", "fir", "jaise",
    "kyunki", "kyuki", "agar", "ya", "woh", "wo", "yeh", "ye", "ek", "koi",
    "तो", "और", "मतलब", "कि", "लेकिन", "पर", "फिर", "जैसे", "क्योंकि", "अगर", "या", "वह", "यह",
}


def find_smart_turn_model() -> Path | None:
    if not SMART_TURN_DIR.exists():
        return None
    candidates = sorted(SMART_TURN_DIR.glob("*.onnx"), reverse=True)
    for c in candidates:
        if "cpu" in c.name.lower():
            return c
    return candidates[0] if candidates else None


def _ensure_loaded() -> bool:
    global _ort_session, _feature_extractor, _load_attempted, _loaded_model_path
    if _ort_session is not None:
        return True
    if _load_attempted:
        return False
    _load_attempted = True
    model_path = find_smart_turn_model()
    if not model_path:
        return False
    try:
        import onnxruntime as ort
        from transformers import WhisperFeatureExtractor

        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 2
        _ort_session = ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])
        _feature_extractor = WhisperFeatureExtractor(chunk_length=8)
        _loaded_model_path = str(model_path)
        return True
    except Exception:
        _ort_session = None
        return False


def is_smart_turn_available() -> bool:
    return find_smart_turn_model() is not None


def _decode_wav_16k(wav_bytes: bytes):
    import numpy as np

    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        frames = wf.readframes(wf.getnframes())
    audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if nch > 1:
        audio = audio.reshape(-1, nch).mean(axis=1)
    if sr != 16000 and len(audio) > 0:
        # Lightweight linear resample to 16kHz
        ratio = 16000.0 / sr
        new_len = max(1, int(round(len(audio) * ratio)))
        xp = np.linspace(0, 1, len(audio), endpoint=False)
        x = np.linspace(0, 1, new_len, endpoint=False)
        audio = np.interp(x, xp, audio).astype(np.float32)
    return audio


def predict_audio_turn_complete(wav_bytes: bytes, threshold: float = 0.55) -> dict[str, Any]:
    """Run Pipecat Smart Turn v3 ONNX on the last 8s of speech (~12ms on CPU)."""
    t0 = time.perf_counter()
    if not _ensure_loaded():
        return {
            "complete": True,
            "probability": 1.0,
            "engine": "unavailable",
            "latency_ms": 0.0,
        }
    import numpy as np

    audio = _decode_wav_16k(wav_bytes)
    max_samples = 8 * 16000
    if len(audio) > max_samples:
        audio = audio[-max_samples:]
    elif len(audio) < max_samples:
        # Smart Turn expects audio aligned to the END of the 8-second window (left-padded with zeros)
        pad = np.zeros(max_samples - len(audio), dtype=np.float32)
        audio = np.concatenate([pad, audio], axis=0)

    inputs = _feature_extractor(
        audio,
        sampling_rate=16000,
        return_tensors="np",
        padding="max_length",
        max_length=max_samples,
        truncation=True,
        do_normalize=True,
    )
    input_name = _ort_session.get_inputs()[0].name
    feats = inputs["input_features"].astype(np.float32)
    outputs = _ort_session.run(None, {input_name: feats})
    raw_val = float(np.asarray(outputs[0]).reshape(-1)[0])
    # Smart Turn v3 outputs probability in [0, 1] or raw logit; normalize safely
    prob = raw_val if 0.0 <= raw_val <= 1.0 else (1.0 / (1.0 + math.exp(-raw_val)))
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    return {
        "complete": prob >= threshold,
        "probability": round(prob, 4),
        "engine": "smart_turn_v3",
        "latency_ms": latency_ms,
    }


def check_text_incomplete(text: str) -> bool:
    """Fast zero-cost linguistic check for mid-sentence pauses (EN + Hindi/Hinglish)."""
    s = (text or "").strip()
    if not s:
        return False
    if s.endswith(("...", "…", ",", "-", "—")):
        return True
    words = re.findall(r"[A-Za-z\u0900-\u097F']+", s.lower())
    if not words:
        return False
    last = words[-1]
    if last in HOLD_FLOOR_ENDINGS:
        return True
    # Very short trailing filler starter like "I think" / "so basically" / "haan toh"
    if len(words) <= 2 and any(w in HOLD_FLOOR_ENDINGS for w in words):
        return True
    return False
