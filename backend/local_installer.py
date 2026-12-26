"""Inventory & one-click in-app installer for local Apple Silicon voice models + Smart Turn v3.
Checks actual installed Python packages and downloaded Hugging Face cache / ~/.fireside/models
so Settings always reports true install status (and lets non-technical users install with 1 click).
"""
from __future__ import annotations

import asyncio
import importlib.util
import sys
import time
from pathlib import Path
from typing import Any

from secrets_store import DATA_DIR
import turn_detector

HF_CACHE_HUB = Path.home() / ".cache" / "huggingface" / "hub"

LOCAL_MODEL_CATALOG: dict[str, dict[str, Any]] = {
    "stt_whisper_turbo": {
        "id": "stt_whisper_turbo",
        "kind": "stt",
        "provider": "local_mlx_whisper",
        "label": "Whisper Large v3 Turbo",
        "repo": "mlx-community/whisper-large-v3-turbo",
        "size_label": "~1.6 GB",
        "ram_label": "~1.8 GB active",
        "desc": "Best local accuracy for English, Hindi & Hinglish on Apple Silicon",
        "requires_pkg": "mlx_whisper",
    },
    "stt_whisper_small": {
        "id": "stt_whisper_small",
        "kind": "stt",
        "provider": "local_mlx_whisper",
        "label": "Whisper Small (Multilingual)",
        "repo": "mlx-community/whisper-small-mlx",
        "size_label": "~480 MB",
        "ram_label": "~0.6 GB active",
        "desc": "Ultra-lightweight & super fast on small RAM",
        "requires_pkg": "mlx_whisper",
    },
    "tts_kokoro": {
        "id": "tts_kokoro",
        "kind": "tts",
        "provider": "local_kokoro",
        "label": "Kokoro-82M (US / UK / Hindi)",
        "repo": "prince-canuma/Kokoro-82M",
        "size_label": "~330 MB",
        "ram_label": "~0.6 GB active",
        "desc": "Tiny, crisp human English & Hindi voices on Apple Silicon",
        "requires_pkg": "mlx_audio",
    },
    "tts_qwen3": {
        "id": "tts_qwen3",
        "kind": "tts",
        "provider": "local_qwen3_tts",
        "label": "Qwen3-TTS 0.6B (Global English)",
        "repo": "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16",
        "size_label": "~1.2 GB",
        "ram_label": "~1.4 GB active",
        "desc": "Expressive natural global English voices",
        "requires_pkg": "mlx_audio",
    },
    "smart_turn": {
        "id": "smart_turn",
        "kind": "turn",
        "provider": "smart_turn_v3",
        "label": "Smart Turn v3.2 (CPU ONNX)",
        "repo": "pipecat-ai/smart-turn-v3",
        "size_label": "~8.7 MB",
        "ram_label": "~15 MB CPU",
        "desc": "Detects thinking pauses vs. finished turns (English + Hindi)",
        "requires_pkg": "onnxruntime",
    },
}

_jobs: dict[str, dict[str, Any]] = {}


def _pkg_installed(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def _hf_repo_downloaded(repo_id: str) -> bool:
    folder = HF_CACHE_HUB / f"models--{repo_id.replace('/', '--')}" / "snapshots"
    if not folder.exists():
        return False
    for snap in folder.iterdir():
        if snap.is_dir():
            # Verify at least one real weight file exists inside snapshot
            for f in snap.rglob("*"):
                if f.is_file() and f.suffix in (".safetensors", ".npz", ".onnx", ".bin", ".pth"):
                    return True
    return False


def get_inventory() -> dict[str, Any]:
    pkgs = {
        "mlx_whisper": _pkg_installed("mlx_whisper"),
        "mlx_audio": _pkg_installed("mlx_audio"),
        "soundfile": _pkg_installed("soundfile"),
        "onnxruntime": _pkg_installed("onnxruntime"),
        "edge_tts": _pkg_installed("edge_tts"),
    }
    models: dict[str, Any] = {}
    for mid, spec in LOCAL_MODEL_CATALOG.items():
        pkg_ok = pkgs.get(spec["requires_pkg"], False)
        if mid == "smart_turn":
            weights_ok = turn_detector.is_smart_turn_available()
        else:
            weights_ok = _hf_repo_downloaded(spec["repo"])
        job = _jobs.get(mid)
        status = "ready" if (pkg_ok and weights_ok) else "not_installed"
        if job and job["state"] == "installing":
            status = "installing"
        elif job and job["state"] == "error" and status != "ready":
            status = "error"
        models[mid] = {
            **spec,
            "pkg_installed": pkg_ok,
            "weights_downloaded": weights_ok,
            "status": status,
            "job": job,
        }
    return {"packages": pkgs, "models": models}


async def _run_cmd(cmd: list[str]) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    out, _ = await proc.communicate()
    return proc.returncode or 0, out.decode("utf-8", errors="ignore")[-600:]


async def _install_worker(model_id: str) -> None:
    spec = LOCAL_MODEL_CATALOG[model_id]
    job = _jobs[model_id]
    try:
        # Step 1: Ensure required Python runtime package is installed
        req_pkg = spec["requires_pkg"]
        if not _pkg_installed(req_pkg):
            job["stage"] = f"Installing Python runtime ({req_pkg})…"
            pkgs_to_install = (
                ["onnxruntime", "numpy", "transformers", "huggingface-hub"]
                if req_pkg == "onnxruntime"
                else (["mlx-whisper", "numpy", "huggingface-hub"] if req_pkg == "mlx_whisper" else ["mlx-audio", "soundfile", "numpy", "scipy", "huggingface-hub"])
            )
            code, out = await _run_cmd([sys.executable, "-m", "pip", "install", "-q", *pkgs_to_install])
            if code != 0:
                raise RuntimeError(f"pip install failed: {out}")

        # Step 2: Download model weights from Hugging Face
        job["stage"] = f"Downloading {spec['label']} ({spec['size_label']})…"
        if model_id == "smart_turn":
            dl_code = (
                "from huggingface_hub import list_repo_files, hf_hub_download; "
                "files = [f for f in list_repo_files('pipecat-ai/smart-turn-v3') if f.endswith('.onnx')]; "
                "target = next((f for f in sorted(files, reverse=True) if 'cpu' in f), files[0]); "
                f"hf_hub_download('pipecat-ai/smart-turn-v3', target, local_dir={str(DATA_DIR / 'models' / 'smart-turn-v3')!r})"
            )
            code, out = await _run_cmd([sys.executable, "-c", dl_code])
            if code != 0:
                raise RuntimeError(f"Download failed: {out}")
        else:
            repo = spec["repo"]
            dl_code = f"from huggingface_hub import snapshot_download; snapshot_download({repo!r})"
            code, out = await _run_cmd([sys.executable, "-c", dl_code])
            if code != 0:
                raise RuntimeError(f"Download failed: {out}")

        job["state"] = "done"
        job["stage"] = "Installed & ready"
        job["finished_at"] = time.time()
    except Exception as exc:
        job["state"] = "error"
        job["stage"] = "Failed"
        job["error"] = str(exc)
        job["finished_at"] = time.time()


def start_install(model_id: str) -> dict[str, Any]:
    if model_id not in LOCAL_MODEL_CATALOG:
        raise ValueError(f"Unknown model id: {model_id}")
    existing = _jobs.get(model_id)
    if existing and existing.get("state") == "installing":
        return existing
    job = {
        "model_id": model_id,
        "state": "installing",
        "stage": "Starting installation…",
        "error": "",
        "started_at": time.time(),
    }
    _jobs[model_id] = job
    asyncio.create_task(_install_worker(model_id))
    return job
