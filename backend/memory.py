"""Private Per-Conversation 3-Layer Hierarchical Memory Engine.

Every conversation is 100% isolated (zero cross-room memory leakage):
1. Active Working Window: Last N verbatim turns kept crisp & unpolluted.
2. Hierarchical Compaction (Immutable Episodes + Session State Card):
   When older turns outside the working window reach `digest_trigger_turns`, one cheap
   fast-model call creates an immutable `memory_episode` (preserving specific details,
   stories & facts so repeated compaction never suffers telephone-game loss) AND refreshes
   the compact <=260-token Session State Card placed inside Anthropic's prompt-cached prefix.
3. Gated Zero-Token Local Retrieval (SQLite FTS5 BM25):
   Skips filler turns ("yeah", "tell me more") so context is never polluted. When the user
   references earlier topics or asks a substantive question, pulls ONLY the top K relevant
   episodes/messages from THIS conversation outside the active window.
"""
from __future__ import annotations

import json
import re
from typing import Any

import db
import llm_client

STOPWORDS = {
    "the", "and", "for", "that", "this", "with", "you", "your", "are", "but", "not",
    "have", "was", "what", "about", "from", "they", "them", "been", "were", "will",
    "would", "could", "should", "can", "just", "like", "know", "think", "yeah", "okay",
    "sure", "really", "actually", "honestly", "maybe", "going", "want", "tell", "more",
    "right", "well", "good", "nice", "cool", "thanks", "hello", "hey", "how", "why",
    "hai", "kya", "nahi", "aur", "mein", "bhi", "toh", "yeh", "woh", "kar", "raha",
    "hoon", "baat", "lagta", "yaar", "bhai", "haan", "theek", "acha", "some", "very",
    "into", "than", "then", "also", "here", "there", "when", "where", "something",
}

RECALL_CUES = (
    "earlier", "before", "remember", "mentioned", "you said", "we talked", "go back",
    "back to", "previously", "first thing", "start of", "pehle", "yaad", "bola tha", "kaha tha",
)


def extract_keywords(text: str) -> list[str]:
    tokens = re.findall(r"[A-Za-z\u0900-\u097F]{3,}", (text or "").lower())
    out: list[str] = []
    for t in tokens:
        if t not in STOPWORDS and t not in out:
            out.append(t)
        if len(out) >= 6:
            break
    return out


def should_run_recall(text: str, keywords: list[str]) -> bool:
    """Gate retrieval so casual filler ('yeah', 'haha', 'go on') never pollutes context."""
    low = (text or "").lower()
    if any(cue in low for cue in RECALL_CUES):
        return len(keywords) >= 1
    # Require at least 2 meaningful topical words for automatic recall
    return len(keywords) >= 2


def build_fts_query(keywords: list[str]) -> str:
    return " OR ".join(keywords[:5])


def gather_context(room: dict[str, Any], all_messages: list[dict[str, Any]]) -> dict[str, Any]:
    mem_cfg = db.get_setting("memory", {})
    hot_n = int(mem_cfg.get("hot_window_turns", 10))
    fts_limit = int(mem_cfg.get("fts_recall_limit", 2))
    gating = bool(mem_cfg.get("smart_recall_gating", True))

    hot_messages = all_messages[-hot_n:] if hot_n > 0 else all_messages
    hot_ids = {m["id"] for m in hot_messages}

    recalled: list[dict[str, Any]] = []
    if len(all_messages) > hot_n and fts_limit > 0:
        # Look at latest user message specifically for recall intent
        latest_user = next((m for m in reversed(all_messages) if m["speaker_type"] == "user"), all_messages[-1])
        keywords = extract_keywords(latest_user["display_text"])
        if keywords and (not gating or should_run_recall(latest_user["display_text"], keywords)):
            q = build_fts_query(keywords)
            # 1. Prefer high-signal compacted episode chunks first (cleaner, less noisy!)
            ep_hits = db.search_room_episodes(q, room["id"], limit=fts_limit)
            for ep in ep_hits:
                fact_part = f" | Facts: {ep['key_facts']}" if ep.get("key_facts") else ""
                recalled.append({
                    "speaker_name": f"Earlier ({ep.get('topic_tag') or 'Memory'})",
                    "display_text": f"{ep['summary']}{fact_part}",
                })
            # 2. Fill any remaining slot with exact verbatim message hit outside hot window
            remaining = fts_limit - len(recalled)
            if remaining > 0:
                msg_hits = db.search_fts_messages(q, room["id"], exclude_ids=hot_ids, limit=remaining)
                recalled.extend(msg_hits)

    return {
        "about_me": (db.get_setting("about_me", "") or "").strip(),
        "digest": (room.get("digest") or "").strip(),
        "recalled": recalled,
        "hot_messages": hot_messages,
    }


def get_room_memory_stats(room_id: str) -> dict[str, Any]:
    room = db.get_room(room_id)
    if not room:
        return {}
    mem_cfg = db.get_setting("memory", {})
    hot_n = int(mem_cfg.get("hot_window_turns", 10))
    trigger_n = int(mem_cfg.get("digest_trigger_turns", 10))
    messages = db.list_messages(room_id)
    episodes = db.list_memory_episodes(room_id)
    older = messages[:-hot_n] if len(messages) > hot_n else []
    up_to = int(room.get("digest_up_to_id") or 0)
    uncompacted = [m for m in older if m["id"] > up_to]
    return {
        "digest": room.get("digest") or "",
        "episodes": episodes,
        "total_messages": len(messages),
        "hot_window_size": min(len(messages), hot_n),
        "hot_window_limit": hot_n,
        "uncompacted_older": len(uncompacted),
        "compact_trigger": trigger_n,
        "cache_read_tokens": int(room.get("cache_read_tokens") or 0),
        "cache_savings_usd": float(room.get("cache_savings_usd") or 0.0),
    }


def _parse_json_safe(text: str) -> dict[str, Any]:
    text = text.strip()
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if m:
        text = m.group(1).strip()
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        m2 = re.search(r"\{[\s\S]*\}", text)
        if m2:
            try:
                return json.loads(m2.group(0))
            except Exception:
                pass
    return {}


async def maybe_compress_digest(room_id: str, profile: dict[str, Any], force: bool = False) -> bool:
    """Create an immutable Episode chunk for older turns + refresh compact Session State Card."""
    room = db.get_room(room_id)
    if not room:
        return False
    mem_cfg = db.get_setting("memory", {})
    hot_n = int(mem_cfg.get("hot_window_turns", 10))
    trigger_n = int(mem_cfg.get("digest_trigger_turns", 10))

    messages = db.list_messages(room_id)
    # When manually forced, keep at least the last 4 turns verbatim and compact anything older
    keep_n = min(hot_n, 4) if force else hot_n
    if len(messages) <= keep_n:
        return False

    older = messages[:-keep_n]
    up_to = int(room.get("digest_up_to_id") or 0)
    uncompacted = [m for m in older if m["id"] > up_to]
    if not uncompacted:
        return False
    if not force and len(uncompacted) < trigger_n:
        return False

    chunk_text = "\n".join(f"{m['speaker_name']}: {m['display_text']}" for m in uncompacted)
    existing_eps = db.list_memory_episodes(room_id)
    prior_state = (room.get("digest") or "").strip() or "(none yet)"

    prompt = (
        "Compact this segment of a private 1-on-1 conversation into TWO crisp things (JSON only):\n"
        "1. `topic_tag`: 2–4 word label for this segment (e.g. 'Career burnout & ego')\n"
        "2. `episode_summary`: 2–3 dense sentences preserving exact stories, examples, or opinions shared.\n"
        "3. `key_facts`: comma-separated concrete facts, names, beliefs, or decisions mentioned by the user.\n"
        "4. `session_state`: updated overall memory card (max 200 words, crisp bullets) combining the previous "
        "state with this new episode so the AI remembers the arc without repeating earlier points.\n\n"
        f"PREVIOUS SESSION STATE ({len(existing_eps)} earlier episodes):\n{prior_state}\n\n"
        f"SEGMENT TO COMPACT ({len(uncompacted)} messages):\n{chunk_text}\n\n"
        "Return ONLY valid JSON with keys: topic_tag, episode_summary, key_facts, session_state."
    )

    model = profile.get("fast_model") or profile.get("default_model")
    res = await llm_client.complete(
        profile=profile,
        model=model,
        cached_system="You are a precise conversation memory compactor. Return ONLY valid JSON.",
        dynamic_system="",
        messages=[{"role": "user", "content": prompt}],
        max_tokens=1100,
        temperature=0.2,
    )
    parsed = _parse_json_safe(res.text)
    ep_summary = (parsed.get("episode_summary") or res.text).strip()
    topic_tag = str(parsed.get("topic_tag") or "Earlier thread").strip()[:48]
    key_facts = str(parsed.get("key_facts") or "").strip()
    session_state = str(parsed.get("session_state") or ep_summary).strip()

    if ep_summary:
        db.add_memory_episode(
            room_id=room_id,
            start_msg_id=uncompacted[0]["id"],
            end_msg_id=uncompacted[-1]["id"],
            topic_tag=topic_tag,
            summary=ep_summary,
            key_facts=key_facts,
        )
        db.update_room(room_id, {"digest": session_state, "digest_up_to_id": uncompacted[-1]["id"]})
        db.add_room_usage(
            room_id,
            res.input_tokens,
            res.output_tokens,
            res.cache_read_tokens,
            res.cache_write_tokens,
            res.cost_usd,
            res.savings_usd,
        )
        return True
    return False
