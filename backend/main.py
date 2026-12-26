"""Fireside FastAPI backend — serves REST API + built React UI on 127.0.0.1."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import sys
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

# Ensure local imports resolve cleanly
sys.path.insert(0, str(Path(__file__).parent))

import db
import llm_client
import local_installer
import memory
import orchestrator
import turn_detector
from personas import TOPIC_SPARKS, VOICE_CATALOG
from secrets_store import get_secret, key_fingerprint, mask_secret, set_secret
from voice_manager import voice_manager

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"


async def _idle_reaper() -> None:
    while True:
        await asyncio.sleep(30)
        try:
            await voice_manager.maybe_auto_sleep()
        except Exception:
            pass


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    # Pre-warm tiny CPU ONNX semantic router in background so Turn 1 runs in ~50ms
    if (db.get_setting("memory", {}) or {}).get("adaptive_lens", True):
        import adaptive_lens
        asyncio.create_task(asyncio.to_thread(adaptive_lens._ensure_embedder))
    task = asyncio.create_task(_idle_reaper())
    try:
        yield
    finally:
        task.cancel()
        await voice_manager.sleep()


app = FastAPI(title="Fireside API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---- Pydantic models ----
class ProfileUpsert(BaseModel):
    id: str | None = None
    name: str
    provider: str  # 'anthropic' | 'openrouter' | 'openai_compat'
    base_url: str = ""
    api_key: str | None = None  # Only updated if provided
    default_model: str = ""
    fast_model: str = ""
    available_models: list[str] = []
    is_active: bool = False


class FetchModelsReq(BaseModel):
    profile_id: str | None = None
    provider: str | None = None
    base_url: str | None = None
    api_key: str | None = None


class VoiceKeysReq(BaseModel):
    groq_api_key: str | None = None
    deepgram_api_key: str | None = None
    sarvam_api_key: str | None = None


class RoomCreate(BaseModel):
    title: str = ""
    topic: str = ""
    mode: str = "chat"
    language: str = "english"
    spice: str | int = "candid"
    turn_length: str = "punchy"
    persona_ids: list[str] = []
    auto_cast: bool = False
    cast_count: int = 1
    budget_cap_usd: float = 1.0


class UserMessageReq(BaseModel):
    text: str
    trigger_reply: bool = True


class NextTurnReq(BaseModel):
    forced_persona_id: str | None = None
    user_nudge: str = ""


class SynthReq(BaseModel):
    text: str
    persona_id: str | None = None
    provider: str = ""
    voice: str = ""
    speed: float | None = None


class PersonaSave(BaseModel):
    id: str | None = None
    name: str
    role: str
    emoji: str = "💬"
    avatar_color: str = "#E07A5F"
    stance_hint: str = ""
    personality: str = ""
    blind_spot: str = ""
    language: str = "match"
    spice_bias: int = 0
    model_override: str = ""
    voices: dict[str, str] = {}


# ---- Health & Meta ----
@app.get("/api/health")
async def health():
    active = db.get_active_profile()
    has_key = bool(active and llm_client.get_profile_api_key(active))
    return {
        "ok": True,
        "has_api_key": has_key,
        "active_profile": active,
        "voice": voice_manager.status(),
    }


@app.get("/api/meta")
async def meta():
    return {
        "topic_sparks": TOPIC_SPARKS,
        "voice_catalog": VOICE_CATALOG,
    }


def _compute_usage() -> dict[str, Any]:
    profiles = db.list_profiles()
    profile_hashes = {p["id"]: key_fingerprint(llm_client.get_profile_api_key(p)) for p in profiles}
    voice_hashes = {
        "groq": key_fingerprint(get_secret("voice:groq_api_key")),
        "deepgram": key_fingerprint(get_secret("voice:deepgram_api_key")),
        "sarvam": key_fingerprint(get_secret("voice:sarvam_api_key")),
    }
    return db.get_usage_summary(profile_hashes, voice_hashes)


# ---- Settings & Secrets ----
@app.get("/api/settings")
async def get_settings():
    profiles = db.list_profiles()
    for p in profiles:
        k = llm_client.get_profile_api_key(p)
        p["has_key"] = bool(k)
        p["key_preview"] = mask_secret(k)
    return {
        "profiles": profiles,
        "about_me": db.get_setting("about_me", ""),
        "voice": db.get_setting("voice", {}),
        "memory": db.get_setting("memory", {}),
        "voice_keys": {
            "groq": {"has_key": bool(get_secret("voice:groq_api_key")), "preview": mask_secret(get_secret("voice:groq_api_key"))},
            "deepgram": {"has_key": bool(get_secret("voice:deepgram_api_key")), "preview": mask_secret(get_secret("voice:deepgram_api_key"))},
            "sarvam": {"has_key": bool(get_secret("voice:sarvam_api_key")), "preview": mask_secret(get_secret("voice:sarvam_api_key"))},
        },
        "voice_status": voice_manager.status(),
        "usage": _compute_usage(),
    }


@app.get("/api/usage")
async def get_usage():
    return _compute_usage()


@app.post("/api/usage/reset")
async def reset_usage(payload: dict[str, Any]):
    db.reset_usage(
        category=str(payload.get("category") or ""),
        profile_id=str(payload.get("profile_id") or ""),
        provider=str(payload.get("provider") or ""),
    )
    return {"ok": True, "usage": _compute_usage()}


@app.post("/api/settings/general")
async def update_general_settings(payload: dict[str, Any]):
    for key in ("about_me", "voice", "memory"):
        if key in payload:
            db.set_setting(key, payload[key])
    return {"ok": True, "voice_status": voice_manager.status()}


@app.post("/api/settings/voice-keys")
async def update_voice_keys(req: VoiceKeysReq):
    if req.groq_api_key is not None and req.groq_api_key != "":
        set_secret("voice:groq_api_key", req.groq_api_key.strip())
    if req.deepgram_api_key is not None and req.deepgram_api_key != "":
        set_secret("voice:deepgram_api_key", req.deepgram_api_key.strip())
    if req.sarvam_api_key is not None and req.sarvam_api_key != "":
        set_secret("voice:sarvam_api_key", req.sarvam_api_key.strip())
    return {"ok": True}


@app.post("/api/profiles")
async def save_profile(req: ProfileUpsert):
    data = req.model_dump(exclude={"api_key"})
    profile = db.upsert_profile(data)
    new_key = (req.api_key or "").strip()
    if new_key:
        set_secret(llm_client.profile_secret_key(profile["id"]), new_key)
        # Smooth new-user onboarding: auto-fetch available models & heal defaults when a new key is saved
        try:
            models = await llm_client.fetch_available_models(profile, api_key_override=new_key)
            if models:
                profile["available_models"] = models
                best_main, best_fast = db.pick_best_models(models)
                if profile.get("default_model") not in models:
                    profile["default_model"] = best_main
                if profile.get("fast_model") not in models:
                    profile["fast_model"] = best_fast
                profile = db.upsert_profile(profile)
        except Exception:
            # Keep saved key even if offline or provider doesn't expose /models
            pass
    k = llm_client.get_profile_api_key(profile)
    profile["has_key"] = bool(k)
    profile["key_preview"] = mask_secret(k)
    return profile


@app.post("/api/profiles/{profile_id}/activate")
async def activate_profile(profile_id: str):
    p = db.activate_profile(profile_id)
    if not p:
        raise HTTPException(404, "Profile not found")
    return p


@app.delete("/api/profiles/{profile_id}")
async def delete_profile(profile_id: str):
    db.delete_profile(profile_id)
    return {"ok": True}


@app.post("/api/profiles/fetch-models")
async def fetch_models(req: FetchModelsReq):
    try:
        if req.profile_id:
            profile = db.get_profile(req.profile_id)
            if not profile:
                raise HTTPException(404, "Profile not found")
            models = await llm_client.fetch_available_models(profile, api_key_override=req.api_key or "")
            if models:
                profile["available_models"] = models
                best_main, best_fast = db.pick_best_models(models)
                if profile.get("default_model") not in models:
                    profile["default_model"] = best_main
                if profile.get("fast_model") not in models:
                    profile["fast_model"] = best_fast
                db.upsert_profile(profile)
            return {"models": models, "default_model": profile.get("default_model"), "fast_model": profile.get("fast_model")}
        temp = {
            "id": "__temp__",
            "provider": req.provider or "anthropic",
            "base_url": req.base_url or "",
        }
        models = await llm_client.fetch_available_models(temp, api_key_override=req.api_key or "")
        return {"models": models}
    except Exception as exc:
        raise HTTPException(400, str(exc))


# ---- Personas ----
@app.get("/api/personas")
async def list_personas():
    return db.list_personas()


@app.post("/api/personas")
async def save_persona(req: PersonaSave):
    return db.save_persona(req.model_dump())


@app.delete("/api/personas/{persona_id}")
async def delete_persona(persona_id: str):
    db.delete_persona(persona_id)
    return {"ok": True}


# ---- Rooms ----
@app.get("/api/rooms")
async def list_rooms():
    return db.list_rooms()


@app.get("/api/rooms/{room_id}")
async def get_room(room_id: str):
    room = db.get_room(room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    return {
        "room": room,
        "personas": db.get_personas_by_ids(room["persona_ids"]),
        "messages": db.list_messages(room_id),
    }


@app.post("/api/rooms")
async def create_room(req: RoomCreate):
    persona_ids = list(req.persona_ids)
    if req.auto_cast or not persona_ids:
        profile = db.get_active_profile()
        if not profile:
            raise HTTPException(400, "No active API profile configured.")
        if req.auto_cast and req.topic.strip():
            try:
                guest = await orchestrator.auto_cast_one(
                    topic=req.topic,
                    profile=profile,
                    language=req.language,
                )
                persona_ids = [guest["id"]]
            except Exception as exc:
                raise HTTPException(400, f"Auto-cast failed: {exc}")
        else:
            # Prefer Sam (Everyday Thinking Partner) when no topic or persona specified
            all_p = db.list_personas()
            sam = next((p for p in all_p if p["id"] == "sam"), all_p[0])
            persona_ids = [sam["id"]]
    else:
        persona_ids = persona_ids[:1]

    picked = db.get_personas_by_ids(persona_ids)
    partner_name = picked[0]["name"] if picked else "Fireside"
    default_title = req.topic.strip()[:60] if req.topic.strip() else f"{'Live' if req.mode == 'live' else 'Chat'} with {partner_name}"

    room = db.create_room({
        "title": req.title.strip() or default_title,
        "topic": req.topic.strip(),
        "mode": req.mode,
        "language": req.language,
        "spice": req.spice,
        "turn_length": req.turn_length,
        "persona_ids": persona_ids,
        "budget_cap_usd": req.budget_cap_usd,
    })
    return {
        "room": room,
        "personas": db.get_personas_by_ids(persona_ids),
        "messages": [],
    }


@app.patch("/api/rooms/{room_id}")
async def update_room(room_id: str, fields: dict[str, Any]):
    room = db.update_room(room_id, fields)
    if not room:
        raise HTTPException(404, "Room not found")
    return {
        "room": room,
        "personas": db.get_personas_by_ids(room["persona_ids"]),
    }


@app.delete("/api/rooms/{room_id}")
async def delete_room(room_id: str):
    db.delete_room(room_id)
    return {"ok": True}


@app.post("/api/rooms/{room_id}/messages")
async def post_user_message(room_id: str, req: UserMessageReq):
    room = db.get_room(room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    msg = db.add_message(
        room_id=room_id,
        speaker_type="user",
        speaker_name="You",
        display_text=req.text.strip(),
        speech_text=req.text.strip(),
    )
    return {"message": msg}


@app.post("/api/rooms/{room_id}/next-turn")
async def next_turn(room_id: str, req: NextTurnReq):
    profile = db.get_active_profile()
    if not profile:
        raise HTTPException(400, "No active API profile configured. Open Settings first.")
    try:
        result = await orchestrator.generate_chat_reply(room_id=room_id, profile=profile)
        asyncio.create_task(memory.maybe_compress_digest(room_id, profile))
        return result
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.post("/api/rooms/{room_id}/live-turn-stream")
async def live_turn_stream(room_id: str):
    profile = db.get_active_profile()
    if not profile:
        raise HTTPException(400, "No active API profile configured.")
    return StreamingResponse(
        orchestrator.stream_live_turn(room_id=room_id, profile=profile),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/rooms/{room_id}/wrap-up")
async def wrap_up(room_id: str):
    profile = db.get_active_profile()
    if not profile:
        raise HTTPException(400, "No active API profile configured.")
    try:
        res = await orchestrator.generate_wrap_up(room_id, profile)
        res["room"] = db.get_room(room_id)
        return res
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.get("/api/rooms/{room_id}/export")
async def export_room(room_id: str):
    room = db.get_room(room_id)
    if not room:
        raise HTTPException(404, "Room not found")
    msgs = db.list_messages(room_id)
    lines = [f"# {room['title']}", "", f"**Topic:** {room['topic']}", ""]
    for m in msgs:
        lines.append(f"### {m['speaker_name']}")
        lines.append(m["display_text"])
        lines.append("")
    if room.get("wrap_up"):
        lines.extend(["---", "", "## Wrap Up", "", room["wrap_up"]])
    md = "\n".join(lines)
    return Response(
        content=md,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="fireside-{room_id}.md"'},
    )


# ---- Voice endpoints ----
@app.get("/api/rooms/{room_id}/memory")
async def get_room_memory(room_id: str):
    stats = memory.get_room_memory_stats(room_id)
    if not stats:
        raise HTTPException(404, "Room not found")
    return stats


@app.post("/api/rooms/{room_id}/compact")
async def compact_room_now(room_id: str):
    profile = db.get_active_profile()
    if not profile:
        raise HTTPException(400, "No active API profile configured.")
    try:
        compacted = await memory.maybe_compress_digest(room_id, profile, force=True)
        return {"compacted": compacted, "memory": memory.get_room_memory_stats(room_id), "room": db.get_room(room_id)}
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.get("/api/voice/models")
async def voice_models():
    return local_installer.get_inventory()


@app.post("/api/voice/install")
async def voice_install(payload: dict[str, Any]):
    model_id = str(payload.get("model_id") or "")
    try:
        job = local_installer.start_install(model_id)
        return {"ok": True, "job": job, "inventory": local_installer.get_inventory()}
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.get("/api/voice/status")
async def voice_status():
    st = voice_manager.status()
    st["smart_turn_available"] = turn_detector.is_smart_turn_available()
    return st


@app.post("/api/voice/turn-check")
async def voice_turn_check(
    file: UploadFile = File(...),
    transcript_hint: str = Form(""),
):
    """Sub-20ms semantic/prosodic end-of-turn check using Smart Turn v3 ONNX + linguistic rules."""
    wav_bytes = await file.read()
    voice_cfg = db.get_setting("voice", {})
    use_smart_turn = bool(voice_cfg.get("smart_turn_enabled", True))
    res = (
        turn_detector.predict_audio_turn_complete(wav_bytes)
        if use_smart_turn
        else {"complete": True, "probability": 1.0, "engine": "disabled", "latency_ms": 0.0}
    )
    if transcript_hint and turn_detector.check_text_incomplete(transcript_hint):
        res["complete"] = False
        res["reason"] = "linguistic_hold"
    return res


@app.post("/api/voice/warmup")
async def voice_warmup():
    return await voice_manager.warmup()


@app.post("/api/voice/sleep")
async def voice_sleep():
    return await voice_manager.sleep()


@app.post("/api/voice/stt")
async def voice_stt(
    file: UploadFile = File(...),
    language: str = Form(""),
):
    try:
        audio_bytes = await file.read()
        text = await voice_manager.transcribe(
            audio_bytes=audio_bytes,
            filename=file.filename or "speech.webm",
            content_type=file.content_type or "audio/webm",
            language=language,
        )
        return {"text": text}
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.post("/api/voice/tts")
async def voice_tts(req: SynthReq):
    try:
        persona = None
        if req.persona_id:
            found = db.get_personas_by_ids([req.persona_id])
            persona = found[0] if found else None
        audio, mime, used_provider = await voice_manager.synthesize(
            text=req.text,
            persona=persona,
            provider_override=req.provider,
            voice_override=req.voice,
            speed_override=req.speed,
        )
        return {
            "audio_b64": base64.b64encode(audio).decode("ascii"),
            "mime": mime,
            "provider": used_provider,
        }
    except Exception as exc:
        raise HTTPException(400, str(exc))


# ---- Serve built React frontend ----
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(404, "Not found")
        target = FRONTEND_DIST / full_path
        if full_path and target.exists() and target.is_file():
            return FileResponse(str(target))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
