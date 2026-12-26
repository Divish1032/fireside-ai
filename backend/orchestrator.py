"""1-on-1 Fireside conversation orchestrator with fast sentence-chunk streaming for Live Voice."""
from __future__ import annotations

import asyncio
import base64
import json
import re
from typing import Any

import adaptive_lens
import db
import llm_client
import memory
from personas import AVATAR_COLORS, DEFAULT_VOICE_SLOTS
from voice_manager import voice_manager

VIBE_GUIDES: dict[str, str] = {
    "chill": "Chill & Warm: Relaxed, friendly, easygoing late-night café energy. Comfortable silence, warm humor, zero pressure.",
    "curious": "Curious Explorer: Genuinely fascinated by ideas, follows rabbit holes enthusiastically, wonders aloud with you and asks vivid follow-up questions.",
    "candid": "Candid & Honest: Grounded, thoughtful, down-to-earth. Kind and respectful, yet willing to gently push back when an assumption feels shaky.",
    "socratic": "Socratic: Instead of handing over quick answers, gently unpacks ideas by asking one sharp, illuminating question that helps the user see a new angle.",
    "devils_advocate": "Devil's Advocate: Playfully and intelligently argues the opposite viewpoint to stress-test the user's thinking — respectful, sharp, never hostile.",
    "witty": "Witty & Banter: Light, playful, dry humor and friendly teasing like a sharp best friend — fun energy without turning into forced puns.",
    "deep": "Deep & Reflective: Unhurried, contemplative, emotionally present. Sits patiently with big philosophical or life questions without rushing to fix them.",
    "listener": "Just Listen: Warm, empathetic sounding board. Validates and reflects what the user is actually feeling first — zero unsolicited lecturing or fixing unless asked.",
}

# Backwards compatibility for legacy integer spice values (1, 2, 3)
LEGACY_SPICE_MAP = {1: "chill", 2: "candid", 3: "witty"}


def resolve_vibe(room: dict[str, Any]) -> str:
    raw = room.get("spice")
    if isinstance(raw, str) and raw in VIBE_GUIDES:
        return raw
    try:
        return LEGACY_SPICE_MAP.get(int(raw), "candid")
    except Exception:
        return "candid"

LANGUAGE_GUIDES = {
    "english": "Speak in natural, relaxed everyday English with contractions ('don't', 'that's', 'honestly').",
    "hindi": "Speak in warm, everyday spoken Hindi (Devanagari). Simple conversational words, never stiff textbook Hindi.",
    "hinglish": "Speak in natural everyday Hinglish — relaxed English mixed with casual Hindi the way close friends actually talk.",
    "mixed": "Mirror whichever language the user naturally slips into (English, Hindi, or Hinglish) effortlessly.",
}

HUMAN_VOICE_CALIBRATION = """HOW A REAL HUMAN TALKS (CRITICAL):
- Be a grounded human first, your domain lens second. NEVER perform a caricature of your role.
- Match the moment's depth gradually: if the user says "hey, how are you?", reply like a normal friendly person ("Doing good! Pretty chill evening. What's on your mind?"), NOT with a clever philosophical joke or lecture.
- Listen before analyzing: if someone shares something personal or uncertain, react warmly to what they actually meant before offering a perspective.
- Write strictly for the ear: short natural phrases, contractions, occasional gentle transitions ("Wait, really?", "Honestly, I'm not sure", "Hmm, fair point").
- STRICTLY BANNED: theatrical lines ("So tell me, curious one..."), forced puns, smug debating, bullet lists, markdown/asterisks (*pause*), corporate assistant fluff ("Great question!", "Certainly!"), and stiff therapy-speak ("It sounds like you're feeling...").

CALIBRATION EXAMPLES:
User: "Hey, how are you?"
BAD (caricature AI): "Doing well, or at least the causal chain since the Big Bang has me reporting that I am. Did you choose to show up tonight?"
GOOD (real human): "Hey! Doing pretty well, honestly. Just glad to have a quiet moment — what's been on your mind today?"

User: "I've been wondering if free will is even real."
BAD (essay dump): "In Libet's famous 1983 experiment, readiness potential fired 300ms before conscious awareness, proving the illusion of agency..."
GOOD (real human): "Oof, that's a deep one to jump into. Wait — did something make you think of that today, or are you just spiraling on it? Because there's a big difference between 'my brain has habits' and 'none of my choices matter.'"
"""


def _extract_json(text: str) -> Any:
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if fence:
        text = fence.group(1).strip()
    try:
        return json.loads(text)
    except Exception:
        m = re.search(r"(\{[\s\S]*\})", text) or re.search(r"(\[[\s\S]*\])", text)
        if m:
            return json.loads(m.group(1))
        raise


def get_room_persona(room: dict[str, Any]) -> dict[str, Any]:
    pids = room.get("persona_ids") or []
    personas = db.get_personas_by_ids(pids[:1]) if pids else []
    if personas:
        return personas[0]
    all_p = db.list_personas()
    return all_p[0]


async def auto_cast_one(topic: str, profile: dict[str, Any], language: str = "english") -> dict[str, Any]:
    """Generate ONE brilliant, vivid 1-on-1 sparring partner tailored to the topic."""
    prompt = (
        f"Create ONE fascinating, opinionated human-like conversation partner to explore this topic 1-on-1 with the user:\n"
        f"\"{topic}\"\n\n"
        f"Language style: {language}.\n"
        "Return ONLY a single JSON object with keys: name, role (2-4 words), emoji, stance_hint, personality (1-2 sentences), blind_spot, spice_bias (0, 1, or 2)."
    )
    model = profile.get("fast_model") or profile.get("default_model")
    res = await llm_client.complete(
        profile=profile,
        model=model,
        cached_system="You return ONLY a raw JSON object with no markdown or extra text.",
        dynamic_system="",
        messages=[{"role": "user", "content": prompt}],
        max_tokens=900,
        temperature=0.85,
    )
    item = _extract_json(res.text)
    if isinstance(item, list):
        item = item[0]
    idx = len(db.list_personas()) % len(AVATAR_COLORS)
    return db.save_persona({
        "name": str(item.get("name", "Alex")).strip()[:24],
        "role": str(item.get("role", "Thought Partner")).strip()[:40],
        "emoji": str(item.get("emoji", "🔥"))[:4],
        "avatar_color": AVATAR_COLORS[idx],
        "stance_hint": str(item.get("stance_hint", "")).strip(),
        "personality": str(item.get("personality", "")).strip(),
        "blind_spot": str(item.get("blind_spot", "")).strip(),
        "language": "match",
        "spice_bias": int(item.get("spice_bias", 1)),
        "voices": DEFAULT_VOICE_SLOTS[idx % len(DEFAULT_VOICE_SLOTS)],
        "is_builtin": False,
    })


def _effective_language(room_lang: str, persona_lang: str) -> str:
    if persona_lang and persona_lang != "match":
        return persona_lang
    return room_lang


def _build_prompts(room: dict[str, Any], persona: dict[str, Any], is_live: bool) -> tuple[str, str, list[dict[str, str]], str, dict[str, Any]]:
    all_messages = db.list_messages(room["id"])
    ctx = memory.gather_context(room, all_messages)
    lang = _effective_language(room.get("language", "english"), persona.get("language", "match"))
    vibe_key = resolve_vibe(room)
    vibe_desc = VIBE_GUIDES.get(vibe_key, VIBE_GUIDES["candid"])

    mem_cfg = db.get_setting("memory", {})
    lens_info: dict[str, Any] = {"lens": "", "label": "", "color": "", "vulnerable": False, "engine": "off"}
    steering_block = ""
    if mem_cfg.get("adaptive_lens", True):
        lens_info = adaptive_lens.detect_lens(room["id"], all_messages, persona["id"])
        steering_block = adaptive_lens.build_steering_block(lens_info)

    pacing = (
        "LIVE VOICE PACING:\n"
        "- Spoken aloud in real time: NO markdown, NO asterisks, NO bullet points, NO emojis.\n"
        "- Keep turns short and natural: 1 to 3 spoken sentences (roughly 15–50 words) so it feels like a real back-and-forth.\n"
        "- Leave space for the user to think and answer.\n"
        if is_live
        else
        "CHAT PACING:\n"
        "- Keep it natural and conversational (usually 2–4 short sentences unless they explicitly ask you to go deeper).\n"
        "- Do NOT prefix with your name or write stage directions like *pause*.\n"
    )

    cached_system = (
        f"You are {persona['name']}, a real, grounded thinking partner ({persona['role']}) in Fireside.\n"
        f"YOUR LENS (subtle, organic — never forced): {persona['stance_hint']}\n"
        f"YOUR VIBE: {persona['personality']}\n"
        f"HUMAN QUIRK: {persona['blind_spot']}\n"
        f"ADAPTABILITY: Follow the user naturally wherever the conversation drifts — never force the opening topic or default angle if their focus or mood shifts.\n"
        f"CURRENT TOPIC (optional — don't force it if they're just chatting): {room['topic'] or 'Open spontaneous conversation'}\n\n"
        f"TONE / VIBE: {vibe_desc}\n"
        f"LANGUAGE: {LANGUAGE_GUIDES.get(lang, LANGUAGE_GUIDES['english'])}\n\n"
        f"{HUMAN_VOICE_CALIBRATION}\n"
        f"{pacing}"
    )
    if ctx["about_me"]:
        cached_system += f"\nABOUT THE USER:\n{ctx['about_me']}\n"
    if ctx["digest"]:
        cached_system += f"\nEARLIER CONVERSATION MEMORY (do NOT repeat):\n{ctx['digest']}\n"

    # Dynamic block sits STRICTLY AFTER Anthropic's cache breakpoint — zero cache invalidation!
    dyn_parts: list[str] = []
    if steering_block:
        dyn_parts.append(steering_block)
    if ctx["recalled"]:
        snippets = "\n".join(f"• {r['speaker_name']}: {r['display_text']}" for r in ctx["recalled"])
        dyn_parts.append(f"RELEVANT EARLIER MOMENTS:\n{snippets}")
    dynamic_system = "\n\n".join(dyn_parts)

    # Build clean alternating Anthropic user/assistant messages from hot window
    api_messages: list[dict[str, str]] = []
    for m in ctx["hot_messages"]:
        role = "user" if m["speaker_type"] == "user" else "assistant"
        content = m["display_text"].strip()
        if not content:
            continue
        if api_messages and api_messages[-1]["role"] == role:
            api_messages[-1]["content"] += f"\n{content}"
        else:
            api_messages.append({"role": role, "content": content})

    if not api_messages or api_messages[-1]["role"] != "user":
        api_messages.append({"role": "user", "content": f"Let's talk about: {room['topic'] or 'anything interesting'}."})

    # Optional faster model for Live voice latency if user toggles it
    voice_cfg = db.get_setting("voice", {})
    profile = db.get_active_profile()
    default_model = profile.get("default_model", "") if profile else ""
    fast_model = profile.get("fast_model", "") if profile else ""
    if is_live and voice_cfg.get("live_use_fast_model") and fast_model:
        model = fast_model
    else:
        model = persona.get("model_override") or default_model

    return cached_system, dynamic_system, api_messages, model, lens_info


def _clean_text(text: str, persona_name: str) -> str:
    text = text.strip()
    text = re.sub(rf"^{re.escape(persona_name)}\s*:\s*", "", text).strip()
    return text


async def generate_chat_reply(room_id: str, profile: dict[str, Any]) -> dict[str, Any]:
    room = db.get_room(room_id)
    if not room:
        raise ValueError("Room not found.")
    cap = float(room.get("budget_cap_usd") or 0)
    if cap > 0 and float(room.get("spend_usd") or 0) >= cap:
        raise RuntimeError(f"Session spend cap reached (${cap:.2f}). Raise it in Settings to continue.")

    persona = get_room_persona(room)
    cached_sys, dyn_sys, api_msgs, model, lens_info = _build_prompts(room, persona, is_live=False)
    model = model or profile.get("default_model")

    res = await llm_client.complete(
        profile=profile,
        model=model,
        cached_system=cached_sys,
        dynamic_system=dyn_sys,
        messages=api_msgs,
        max_tokens=900,
        temperature=0.82,
    )
    cleaned = _clean_text(res.text, persona["name"])
    msg = db.add_message(
        room_id=room_id,
        speaker_type="persona",
        persona_id=persona["id"],
        speaker_name=persona["name"],
        display_text=cleaned,
        speech_text=cleaned,
        model_used=res.model,
        input_tokens=res.input_tokens,
        output_tokens=res.output_tokens,
        cache_read_tokens=res.cache_read_tokens,
        cache_write_tokens=res.cache_write_tokens,
        cost_usd=res.cost_usd,
    )
    db.add_room_usage(
        room_id, res.input_tokens, res.output_tokens,
        res.cache_read_tokens, res.cache_write_tokens, res.cost_usd, res.savings_usd,
    )
    return {"message": msg, "persona": persona, "room": db.get_room(room_id), "active_lens": lens_info}


def _pop_sentence(buffer: str, min_chars: int = 38) -> tuple[str | None, str]:
    """Extract the first complete sentence for ultra-low-latency TTS pipelining."""
    if len(buffer) < min_chars:
        return None, buffer
    match = re.search(r"([.!?।\n]+)(\s+|$)", buffer[min_chars - 10 :])
    if not match:
        return None, buffer
    cut = (min_chars - 10) + match.end()
    sentence = buffer[:cut].strip()
    remainder = buffer[cut:].lstrip()
    return (sentence, remainder) if sentence else (None, buffer)


async def stream_live_turn(room_id: str, profile: dict[str, Any]):
    """SSE async generator: streams text deltas AND synthesizes sentence-by-sentence TTS in parallel!"""
    room = db.get_room(room_id)
    if not room:
        yield f"data: {json.dumps({'type': 'error', 'error': 'Room not found'})}\n\n"
        return
    cap = float(room.get("budget_cap_usd") or 0)
    if cap > 0 and float(room.get("spend_usd") or 0) >= cap:
        yield f"data: {json.dumps({'type': 'error', 'error': f'Session spend cap reached (${cap:.2f}).'})}\n\n"
        return

    persona = get_room_persona(room)
    cached_sys, dyn_sys, api_msgs, model, lens_info = _build_prompts(room, persona, is_live=True)
    model = model or profile.get("fast_model") or profile.get("default_model")

    yield f"data: {json.dumps({'type': 'start', 'persona': persona, 'model': model, 'active_lens': lens_info})}\n\n"

    audio_tasks: list[tuple[int, str, asyncio.Task]] = []
    sent_idx = 0
    buf = ""
    full_reply = ""
    final_res: llm_client.LLMResponse | None = None

    async def _synth_chunk(text: str):
        return await voice_manager.synthesize(text=text, persona=persona)

    async def _emit_ready_audio(flush_all: bool = False):
        while audio_tasks:
            idx, txt, task = audio_tasks[0]
            if not flush_all and not task.done():
                break
            audio_tasks.pop(0)
            try:
                audio_bytes, mime, used_prov = await task
                yield f"data: {json.dumps({'type': 'audio', 'index': idx, 'text': txt, 'mime': mime, 'provider': used_prov, 'audio_b64': base64.b64encode(audio_bytes).decode('ascii')})}\n\n"
            except Exception as exc:
                yield f"data: {json.dumps({'type': 'tts_error', 'error': str(exc)})}\n\n"

    try:
        async for kind, payload in llm_client.stream_complete(
            profile=profile,
            model=model,
            cached_system=cached_sys,
            dynamic_system=dyn_sys,
            messages=api_msgs,
            max_tokens=450,
            temperature=0.8,
        ):
            if kind == "delta":
                full_reply += payload
                buf += payload
                yield f"data: {json.dumps({'type': 'delta', 'delta': payload})}\n\n"
                sentence, buf = _pop_sentence(buf)
                if sentence:
                    t = asyncio.create_task(_synth_chunk(sentence))
                    audio_tasks.append((sent_idx, sentence, t))
                    sent_idx += 1
                async for ev in _emit_ready_audio(flush_all=False):
                    yield ev
            elif kind == "done":
                final_res = payload

        # Flush remaining text tail
        tail = buf.strip()
        if tail:
            t = asyncio.create_task(_synth_chunk(tail))
            audio_tasks.append((sent_idx, tail, t))

        async for ev in _emit_ready_audio(flush_all=True):
            yield ev

        cleaned = _clean_text(final_res.text if final_res else full_reply, persona["name"])
        msg = db.add_message(
            room_id=room_id,
            speaker_type="persona",
            persona_id=persona["id"],
            speaker_name=persona["name"],
            display_text=cleaned,
            speech_text=cleaned,
            model_used=(final_res.model if final_res else model),
            input_tokens=(final_res.input_tokens if final_res else 0),
            output_tokens=(final_res.output_tokens if final_res else 0),
            cache_read_tokens=(final_res.cache_read_tokens if final_res else 0),
            cache_write_tokens=(final_res.cache_write_tokens if final_res else 0),
            cost_usd=(final_res.cost_usd if final_res else 0.0),
        )
        if final_res:
            db.add_room_usage(
                room_id, final_res.input_tokens, final_res.output_tokens,
                final_res.cache_read_tokens, final_res.cache_write_tokens,
                final_res.cost_usd, final_res.savings_usd,
            )
        asyncio.create_task(memory.maybe_compress_digest(room_id, profile))
        yield f"data: {json.dumps({'type': 'done', 'message': msg, 'room': db.get_room(room_id), 'active_lens': lens_info})}\n\n"
    except Exception as exc:
        yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"


async def generate_wrap_up(room_id: str, profile: dict[str, Any]) -> dict[str, Any]:
    room = db.get_room(room_id)
    if not room:
        raise ValueError("Room not found.")
    messages = db.list_messages(room_id)
    digest = (room.get("digest") or "").strip()
    recent = "\n".join(f"{m['speaker_name']}: {m['display_text']}" for m in messages[-18:])

    prompt = (
        f"Topic: {room['topic']}\n\n"
        f"Earlier Memory:\n{digest or '(none)'}\n\n"
        f"Recent Conversation:\n{recent}\n\n"
        "Create a sharp, memorable 'What I Learned' wrap-up in Markdown with:\n"
        "1. **Key Insights & Perspectives**\n"
        "2. **Biggest Blind Spot or Pushback**\n"
        "3. **How To Think About This Differently** (1–2 sentences)\n"
        "4. **3 Rabbit Holes to Explore Next** (specific book, thinker, or concept)"
    )
    model = profile.get("fast_model") or profile.get("default_model")
    res = await llm_client.complete(
        profile=profile,
        model=model,
        cached_system="You summarize conversations crisply without fluff.",
        dynamic_system="",
        messages=[{"role": "user", "content": prompt}],
        max_tokens=1800,
        temperature=0.4,
    )
    db.update_room(room_id, {"wrap_up": res.text})
    db.add_room_usage(
        room_id, res.input_tokens, res.output_tokens,
        res.cache_read_tokens, res.cache_write_tokens, res.cost_usd, res.savings_usd,
    )
    return {"wrap_up": res.text, "cost_usd": res.cost_usd}
