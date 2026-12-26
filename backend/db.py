"""SQLite persistence with FTS5 zero-token instant memory search."""
from __future__ import annotations

import json
import shutil
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

from personas import BUILTIN_PERSONAS
from secrets_store import DATA_DIR

DB_PATH = DATA_DIR / "fireside.db"
SCHEMA_VERSION = 5

DEFAULT_SETTINGS = {
    "about_me": "",
    "voice": {
        "stt_provider": "cloud_groq",       # 'local_mlx_whisper' | 'cloud_groq' | 'cloud_deepgram' | 'cloud_sarvam'
        "stt_local_model": "mlx-community/whisper-large-v3-turbo",
        "stt_cloud_model": "whisper-large-v3-turbo",
        "tts_provider": "cloud_edge_tts",   # 'local_kokoro' | 'local_qwen3_tts' | 'cloud_edge_tts' | 'cloud_deepgram' | 'cloud_sarvam'
        "tts_speed": 1.0,
        "idle_sleep_minutes": 5,
        "auto_play_next": True,
        "playback_interrupt": True,
        "silence_ms": 950,
        "hold_max_ms": 4200,
        "smart_turn_enabled": True,
        "barge_in": True,
        "audio_device_mode": "speakers",    # 'speakers' | 'headphones'
        "live_use_fast_model": True,
    },
    "memory": {
        "preset": "balanced",               # 'lean' | 'balanced' | 'deep' | 'custom'
        "hot_window_turns": 10,             # verbatim recent messages kept in context
        "digest_trigger_turns": 10,         # compact oldest batch into an immutable episode every N turns
        "fts_recall_limit": 2,              # max precision chunks recalled on demand (private to this room!)
        "smart_recall_gating": True,        # skip retrieval on filler turns ("yeah", "okay") to prevent pollution
        "adaptive_lens": True,              # local ONNX semantic topic & mood steering (0 LLM tokens, cache-safe)
        "show_adaptive_lens_badge": True,   # subtle pill in room header showing active lens when shifted
    },
}


def pick_best_models(available: list[str]) -> tuple[str, str]:
    """Pick the freshest live main (Sonnet-class) and fast (Haiku-class) models from a fetched list."""
    if not available:
        return ("", "")
    sonnets = [m for m in available if "sonnet" in m.lower()]
    main = sonnets[0] if sonnets else available[0]
    fasts = [m for m in available if any(k in m.lower() for k in ("haiku", "mini", "flash"))]
    fast = fasts[0] if fasts else main
    return (main, fast)


def _heal_profile_models(conn: sqlite3.Connection) -> None:
    """Auto-replace stale/retired default or fast models if live available_models are cached."""
    rows = conn.execute("SELECT id, default_model, fast_model, available_models FROM api_profiles").fetchall()
    for r in rows:
        avail = json.loads(r["available_models"] or "[]")
        if not avail:
            continue
        best_main, best_fast = pick_best_models(avail)
        cur_main = r["default_model"] or ""
        cur_fast = r["fast_model"] or ""
        new_main = cur_main if cur_main in avail else best_main
        new_fast = cur_fast if cur_fast in avail else best_fast
        if new_main != cur_main or new_fast != cur_fast:
            conn.execute(
                "UPDATE api_profiles SET default_model = ?, fast_model = ? WHERE id = ?",
                (new_main, new_fast, r["id"]),
            )


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    # Always snapshot existing user DB before applying schema updates
    if DB_PATH.exists():
        bak_path = DATA_DIR / "fireside.db.bak"
        try:
            shutil.copy2(DB_PATH, bak_path)
        except Exception:
            pass

    conn = get_conn()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS api_profiles (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL, -- 'anthropic' | 'openrouter' | 'openai_compat'
            base_url TEXT NOT NULL DEFAULT '',
            default_model TEXT NOT NULL DEFAULT '',
            fast_model TEXT NOT NULL DEFAULT '',
            available_models TEXT NOT NULL DEFAULT '[]',
            is_active INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS personas (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            emoji TEXT NOT NULL DEFAULT '💬',
            avatar_color TEXT NOT NULL DEFAULT '#E07A5F',
            stance_hint TEXT NOT NULL DEFAULT '',
            personality TEXT NOT NULL DEFAULT '',
            blind_spot TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'match',
            spice_bias INTEGER NOT NULL DEFAULT 0,
            model_override TEXT NOT NULL DEFAULT '',
            voices TEXT NOT NULL DEFAULT '{}',
            is_builtin INTEGER NOT NULL DEFAULT 0,
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS rooms (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            topic TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'chat',
            language TEXT NOT NULL DEFAULT 'english',
            spice INTEGER NOT NULL DEFAULT 2,
            turn_length TEXT NOT NULL DEFAULT 'punchy',
            persona_ids TEXT NOT NULL DEFAULT '[]',
            digest TEXT NOT NULL DEFAULT '',
            digest_up_to_id INTEGER NOT NULL DEFAULT 0,
            spend_usd REAL NOT NULL DEFAULT 0.0,
            cache_savings_usd REAL NOT NULL DEFAULT 0.0,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            budget_cap_usd REAL NOT NULL DEFAULT 1.0,
            wrap_up TEXT NOT NULL DEFAULT '',
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            room_id TEXT NOT NULL,
            speaker_type TEXT NOT NULL, -- 'user' | 'persona' | 'moderator' | 'system'
            persona_id TEXT,
            speaker_name TEXT NOT NULL,
            display_text TEXT NOT NULL,
            speech_text TEXT NOT NULL DEFAULT '',
            model_used TEXT NOT NULL DEFAULT '',
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0.0,
            created_at REAL NOT NULL,
            FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
            room_id UNINDEXED,
            speaker_name,
            display_text,
            content='messages',
            content_rowid='id'
        );

        CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
            INSERT INTO messages_fts(rowid, room_id, speaker_name, display_text)
            VALUES (new.id, new.room_id, new.speaker_name, new.display_text);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
            INSERT INTO messages_fts(messages_fts, rowid, room_id, speaker_name, display_text)
            VALUES ('delete', old.id, old.room_id, old.speaker_name, old.display_text);
        END;

        -- Immutable compacted episode chunks (100% private per room_id, prevents telephone-game summary loss)
        CREATE TABLE IF NOT EXISTS memory_episodes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            room_id TEXT NOT NULL,
            start_msg_id INTEGER NOT NULL,
            end_msg_id INTEGER NOT NULL,
            topic_tag TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL,
            key_facts TEXT NOT NULL DEFAULT '',
            created_at REAL NOT NULL,
            FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
            room_id UNINDEXED,
            topic_tag,
            summary,
            key_facts,
            content='memory_episodes',
            content_rowid='id'
        );

        CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON memory_episodes BEGIN
            INSERT INTO episodes_fts(rowid, room_id, topic_tag, summary, key_facts)
            VALUES (new.id, new.room_id, new.topic_tag, new.summary, new.key_facts);
        END;

        CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON memory_episodes BEGIN
            INSERT INTO episodes_fts(episodes_fts, rowid, room_id, topic_tag, summary, key_facts)
            VALUES ('delete', old.id, old.room_id, old.topic_tag, old.summary, old.key_facts);
        END;

        -- Key-wise & provider-wise spend ledger (Today + All-Time across all conversations)
        CREATE TABLE IF NOT EXISTS usage_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category TEXT NOT NULL,          -- 'llm' | 'stt' | 'tts'
            provider TEXT NOT NULL,          -- 'anthropic' | 'openrouter' | 'openai_compat' | 'groq' | 'deepgram' | 'sarvam' | 'edge_tts' | 'local_*'
            profile_id TEXT NOT NULL DEFAULT '',
            key_hash TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            room_id TEXT NOT NULL DEFAULT '',
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens INTEGER NOT NULL DEFAULT 0,
            cache_write_tokens INTEGER NOT NULL DEFAULT 0,
            audio_seconds REAL NOT NULL DEFAULT 0.0,
            chars INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0.0,
            savings_usd REAL NOT NULL DEFAULT 0.0,
            created_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_usage_events_created ON usage_events(created_at);
        CREATE INDEX IF NOT EXISTS idx_usage_events_key ON usage_events(category, profile_id, key_hash);
        """
    )

    # Seed default settings (never overwrite existing saved preferences!)
    for k, v in DEFAULT_SETTINGS.items():
        cur.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
            (k, json.dumps(v)),
        )
    cur.execute(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (str(SCHEMA_VERSION),),
    )

    # Seed default API profile (Anthropic Direct) if none exist
    cur.execute("SELECT COUNT(*) FROM api_profiles")
    if cur.fetchone()[0] == 0:
        cur.execute(
            """
            INSERT INTO api_profiles (id, name, provider, base_url, default_model, fast_model, available_models, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "anthropic-default",
                "Anthropic Direct",
                "anthropic",
                "https://api.anthropic.com",
                "claude-sonnet-4-6",
                "claude-haiku-4-5-20251001",
                json.dumps([
                    "claude-sonnet-4-6",
                    "claude-haiku-4-5-20251001",
                    "claude-opus-4-6",
                ]),
                1,
                time.time(),
            ),
        )
    _heal_profile_models(conn)

    # Seed & refresh built-in personas cleanly (preserves user-created personas and voice overrides!)
    now = time.time()
    builtin_ids = [p["id"] for p in BUILTIN_PERSONAS]
    for p in BUILTIN_PERSONAS:
        existing = cur.execute("SELECT id, voices, model_override FROM personas WHERE id = ?", (p["id"],)).fetchone()
        if existing:
            # Refresh grounded prompts/roles while preserving user's voice/model overrides
            cur.execute(
                """
                UPDATE personas
                SET name=?, role=?, emoji=?, avatar_color=?, stance_hint=?, personality=?, blind_spot=?, spice_bias=?, is_builtin=1
                WHERE id=?
                """,
                (
                    p["name"], p["role"], p["emoji"], p["avatar_color"],
                    p["stance_hint"], p["personality"], p["blind_spot"], p["spice_bias"], p["id"],
                ),
            )
        else:
            cur.execute(
                """
                INSERT INTO personas
                (id, name, role, emoji, avatar_color, stance_hint, personality, blind_spot, language, spice_bias, model_override, voices, is_builtin, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    p["id"], p["name"], p["role"], p["emoji"], p["avatar_color"],
                    p["stance_hint"], p["personality"], p["blind_spot"], p["language"],
                    p["spice_bias"], "", json.dumps(p["voices"]), 1, now,
                ),
            )
    # Remove retired legacy built-in personas ONLY if unused by any saved room
    used_room_rows = cur.execute("SELECT persona_ids FROM rooms").fetchall()
    used_ids: set[str] = set()
    for ur in used_room_rows:
        try:
            used_ids.update(json.loads(ur["persona_ids"] or "[]"))
        except Exception:
            pass
    for old_id in ("philosopher", "realist", "futurist"):
        if old_id not in builtin_ids and old_id not in used_ids:
            cur.execute("DELETE FROM personas WHERE id = ? AND is_builtin = 1", (old_id,))

    conn.commit()
    conn.close()


# ---- Settings helpers ----
def get_setting(key: str, default: Any = None) -> Any:
    conn = get_conn()
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    conn.close()
    fallback = DEFAULT_SETTINGS.get(key, default)
    if not row:
        return fallback
    try:
        parsed = json.loads(row["value"])
        # Deep-merge dicts over defaults so future app versions add new keys without resetting saved ones
        if isinstance(fallback, dict) and isinstance(parsed, dict):
            return {**fallback, **parsed}
        return parsed
    except Exception:
        return row["value"]


def set_setting(key: str, value: Any) -> None:
    # Preserve existing dict fields if a partial update is sent
    if isinstance(value, dict):
        current = get_setting(key, {})
        if isinstance(current, dict):
            value = {**current, **value}
    conn = get_conn()
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value)),
    )
    conn.commit()
    conn.close()


# ---- API Profiles ----
def _row_to_profile(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["available_models"] = json.loads(d.get("available_models") or "[]")
    d["is_active"] = bool(d.get("is_active"))
    return d


def list_profiles() -> list[dict[str, Any]]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM api_profiles ORDER BY created_at ASC").fetchall()
    conn.close()
    return [_row_to_profile(r) for r in rows]


def get_active_profile() -> dict[str, Any] | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM api_profiles WHERE is_active = 1 LIMIT 1").fetchone()
    if not row:
        row = conn.execute("SELECT * FROM api_profiles ORDER BY created_at ASC LIMIT 1").fetchone()
    conn.close()
    return _row_to_profile(row) if row else None


def get_profile(profile_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM api_profiles WHERE id = ?", (profile_id,)).fetchone()
    conn.close()
    return _row_to_profile(row) if row else None


def upsert_profile(data: dict[str, Any]) -> dict[str, Any]:
    conn = get_conn()
    pid = data.get("id") or f"prof-{uuid.uuid4().hex[:8]}"
    existing = conn.execute("SELECT id FROM api_profiles WHERE id = ?", (pid,)).fetchone()
    models_json = json.dumps(data.get("available_models") or [])
    if data.get("is_active"):
        conn.execute("UPDATE api_profiles SET is_active = 0")
    if existing:
        conn.execute(
            """
            UPDATE api_profiles
            SET name = ?, provider = ?, base_url = ?, default_model = ?, fast_model = ?, available_models = ?, is_active = ?
            WHERE id = ?
            """,
            (
                data["name"],
                data["provider"],
                data.get("base_url", ""),
                data.get("default_model", ""),
                data.get("fast_model", ""),
                models_json,
                1 if data.get("is_active") else 0,
                pid,
            ),
        )
    else:
        conn.execute(
            """
            INSERT INTO api_profiles (id, name, provider, base_url, default_model, fast_model, available_models, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                data["name"],
                data["provider"],
                data.get("base_url", ""),
                data.get("default_model", ""),
                data.get("fast_model", ""),
                models_json,
                1 if data.get("is_active") else 0,
                time.time(),
            ),
        )
    conn.commit()
    # Safety: ensure at least one profile stays active
    if not conn.execute("SELECT id FROM api_profiles WHERE is_active = 1 LIMIT 1").fetchone():
        conn.execute("UPDATE api_profiles SET is_active = 1 WHERE id = ?", (pid,))
        conn.commit()
    conn.close()
    return get_profile(pid)  # type: ignore[return-value]


def activate_profile(profile_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    conn.execute("UPDATE api_profiles SET is_active = 0")
    conn.execute("UPDATE api_profiles SET is_active = 1 WHERE id = ?", (profile_id,))
    conn.commit()
    conn.close()
    return get_profile(profile_id)


def delete_profile(profile_id: str) -> None:
    conn = get_conn()
    conn.execute("DELETE FROM api_profiles WHERE id = ?", (profile_id,))
    row = conn.execute("SELECT id FROM api_profiles WHERE is_active = 1 LIMIT 1").fetchone()
    if not row:
        first = conn.execute("SELECT id FROM api_profiles ORDER BY created_at ASC LIMIT 1").fetchone()
        if first:
            conn.execute("UPDATE api_profiles SET is_active = 1 WHERE id = ?", (first["id"],))
    conn.commit()
    conn.close()


# ---- Personas ----
def _row_to_persona(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["voices"] = json.loads(d.get("voices") or "{}")
    d["is_builtin"] = bool(d.get("is_builtin"))
    return d


def list_personas() -> list[dict[str, Any]]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM personas ORDER BY is_builtin DESC, created_at ASC").fetchall()
    conn.close()
    return [_row_to_persona(r) for r in rows]


def get_personas_by_ids(ids: list[str]) -> list[dict[str, Any]]:
    if not ids:
        return []
    conn = get_conn()
    placeholders = ",".join("?" for _ in ids)
    rows = conn.execute(f"SELECT * FROM personas WHERE id IN ({placeholders})", ids).fetchall()
    conn.close()
    mapping = {r["id"]: _row_to_persona(r) for r in rows}
    return [mapping[i] for i in ids if i in mapping]


def save_persona(p: dict[str, Any]) -> dict[str, Any]:
    conn = get_conn()
    pid = p.get("id") or f"p-{uuid.uuid4().hex[:8]}"
    existing = conn.execute("SELECT id FROM personas WHERE id = ?", (pid,)).fetchone()
    voices_json = json.dumps(p.get("voices") or {})
    if existing:
        conn.execute(
            """
            UPDATE personas
            SET name=?, role=?, emoji=?, avatar_color=?, stance_hint=?, personality=?, blind_spot=?, language=?, spice_bias=?, model_override=?, voices=?
            WHERE id=?
            """,
            (
                p["name"], p["role"], p.get("emoji", "💬"), p.get("avatar_color", "#E07A5F"),
                p.get("stance_hint", ""), p.get("personality", ""), p.get("blind_spot", ""),
                p.get("language", "match"), int(p.get("spice_bias", 0)), p.get("model_override", ""),
                voices_json, pid,
            ),
        )
    else:
        conn.execute(
            """
            INSERT INTO personas
            (id, name, role, emoji, avatar_color, stance_hint, personality, blind_spot, language, spice_bias, model_override, voices, is_builtin, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid, p["name"], p["role"], p.get("emoji", "💬"), p.get("avatar_color", "#E07A5F"),
                p.get("stance_hint", ""), p.get("personality", ""), p.get("blind_spot", ""),
                p.get("language", "match"), int(p.get("spice_bias", 0)), p.get("model_override", ""),
                voices_json, 1 if p.get("is_builtin") else 0, time.time(),
            ),
        )
    conn.commit()
    row = conn.execute("SELECT * FROM personas WHERE id = ?", (pid,)).fetchone()
    conn.close()
    return _row_to_persona(row)


def delete_persona(pid: str) -> None:
    conn = get_conn()
    conn.execute("DELETE FROM personas WHERE id = ? AND is_builtin = 0", (pid,))
    conn.commit()
    conn.close()


# ---- Rooms ----
def _row_to_room(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["persona_ids"] = json.loads(d.get("persona_ids") or "[]")
    return d


def list_rooms() -> list[dict[str, Any]]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM rooms ORDER BY updated_at DESC").fetchall()
    conn.close()
    return [_row_to_room(r) for r in rows]


def get_room(room_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
    conn.close()
    return _row_to_room(row) if row else None


def create_room(data: dict[str, Any]) -> dict[str, Any]:
    conn = get_conn()
    rid = f"r-{uuid.uuid4().hex[:8]}"
    now = time.time()
    title = (data.get("title") or data.get("topic") or "New Fireside").strip()[:72]
    conn.execute(
        """
        INSERT INTO rooms
        (id, title, topic, mode, language, spice, turn_length, persona_ids, budget_cap_usd, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            rid, title, data.get("topic", ""),
            data.get("mode", "chat"), data.get("language", "english"),
            str(data.get("spice", "candid")), data.get("turn_length", "punchy"),
            json.dumps(data.get("persona_ids") or []),
            float(data.get("budget_cap_usd", 1.0)), now, now,
        ),
    )
    conn.commit()
    conn.close()
    return get_room(rid)  # type: ignore[return-value]


def update_room(room_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {
        "title", "topic", "mode", "language", "spice", "turn_length",
        "persona_ids", "digest", "digest_up_to_id", "budget_cap_usd", "wrap_up",
    }
    updates = []
    values: list[Any] = []
    for k, v in fields.items():
        if k not in allowed:
            continue
        updates.append(f"{k} = ?")
        values.append(json.dumps(v) if k == "persona_ids" else v)
    if not updates:
        return get_room(room_id)
    updates.append("updated_at = ?")
    values.append(time.time())
    values.append(room_id)
    conn = get_conn()
    conn.execute(f"UPDATE rooms SET {', '.join(updates)} WHERE id = ?", values)
    conn.commit()
    conn.close()
    return get_room(room_id)


def add_room_usage(
    room_id: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int,
    cache_write_tokens: int,
    cost_usd: float,
    savings_usd: float,
) -> None:
    conn = get_conn()
    conn.execute(
        """
        UPDATE rooms
        SET input_tokens = input_tokens + ?,
            output_tokens = output_tokens + ?,
            cache_read_tokens = cache_read_tokens + ?,
            cache_write_tokens = cache_write_tokens + ?,
            spend_usd = spend_usd + ?,
            cache_savings_usd = cache_savings_usd + ?,
            updated_at = ?
        WHERE id = ?
        """,
        (
            input_tokens, output_tokens, cache_read_tokens,
            cache_write_tokens, cost_usd, savings_usd, time.time(), room_id,
        ),
    )
    conn.commit()
    conn.close()


def delete_room(room_id: str) -> None:
    conn = get_conn()
    conn.execute("DELETE FROM rooms WHERE id = ?", (room_id,))
    conn.commit()
    conn.close()


# ---- Messages & FTS5 ----
def add_message(
    room_id: str,
    speaker_type: str,
    speaker_name: str,
    display_text: str,
    speech_text: str = "",
    persona_id: str | None = None,
    model_used: str = "",
    input_tokens: int = 0,
    output_tokens: int = 0,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    cost_usd: float = 0.0,
) -> dict[str, Any]:
    conn = get_conn()
    now = time.time()
    cur = conn.execute(
        """
        INSERT INTO messages
        (room_id, speaker_type, persona_id, speaker_name, display_text, speech_text, model_used,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            room_id, speaker_type, persona_id, speaker_name, display_text,
            speech_text or display_text, model_used, input_tokens, output_tokens,
            cache_read_tokens, cache_write_tokens, cost_usd, now,
        ),
    )
    mid = cur.lastrowid
    conn.execute("UPDATE rooms SET updated_at = ? WHERE id = ?", (now, room_id))
    conn.commit()
    row = conn.execute("SELECT * FROM messages WHERE id = ?", (mid,)).fetchone()
    conn.close()
    return dict(row)


def list_messages(room_id: str) -> list[dict[str, Any]]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM messages WHERE room_id = ? ORDER BY id ASC", (room_id,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_memory_episode(
    room_id: str,
    start_msg_id: int,
    end_msg_id: int,
    topic_tag: str,
    summary: str,
    key_facts: str = "",
) -> dict[str, Any]:
    conn = get_conn()
    cur = conn.execute(
        """
        INSERT INTO memory_episodes (room_id, start_msg_id, end_msg_id, topic_tag, summary, key_facts, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (room_id, start_msg_id, end_msg_id, topic_tag, summary, key_facts, time.time()),
    )
    eid = cur.lastrowid
    conn.commit()
    row = conn.execute("SELECT * FROM memory_episodes WHERE id = ?", (eid,)).fetchone()
    conn.close()
    return dict(row)


def list_memory_episodes(room_id: str) -> list[dict[str, Any]]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM memory_episodes WHERE room_id = ? ORDER BY id ASC", (room_id,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def search_room_episodes(query: str, room_id: str, limit: int = 2) -> list[dict[str, Any]]:
    """Private per-room FTS5 BM25 search over compacted episode chunks."""
    if not query.strip():
        return []
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT e.id, e.topic_tag, e.summary, e.key_facts, bm25(episodes_fts) AS rank
            FROM episodes_fts
            JOIN memory_episodes e ON e.id = episodes_fts.rowid
            WHERE episodes_fts MATCH ? AND e.room_id = ?
            ORDER BY rank ASC
            LIMIT ?
            """,
            (query, room_id, limit),
        ).fetchall()
    except sqlite3.OperationalError:
        conn.close()
        return []
    conn.close()
    return [dict(r) for r in rows]


def search_fts_messages(
    query: str,
    room_id: str,
    exclude_ids: set[int],
    limit: int = 2,
) -> list[dict[str, Any]]:
    """Strictly private per-room FTS5 BM25 search over verbatim messages outside the hot window."""
    if not query.strip():
        return []
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT m.id, m.room_id, m.speaker_name, m.display_text, bm25(messages_fts) AS rank
            FROM messages_fts
            JOIN messages m ON m.id = messages_fts.rowid
            WHERE messages_fts MATCH ? AND m.room_id = ?
            ORDER BY rank ASC
            LIMIT ?
            """,
            (query, room_id, limit + len(exclude_ids) + 4),
        ).fetchall()
    except sqlite3.OperationalError:
        conn.close()
        return []
    conn.close()
    results = []
    for r in rows:
        if r["id"] in exclude_ids:
            continue
        results.append(dict(r))
        if len(results) >= limit:
            break
    return results


# ---- Key-wise & Provider-wise Usage Ledger ----
def record_usage_event(
    *,
    category: str,
    provider: str,
    cost_usd: float,
    savings_usd: float = 0.0,
    profile_id: str = "",
    key_hash: str = "",
    model: str = "",
    room_id: str = "",
    input_tokens: int = 0,
    output_tokens: int = 0,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    audio_seconds: float = 0.0,
    chars: int = 0,
) -> None:
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO usage_events
        (category, provider, profile_id, key_hash, model, room_id,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
         audio_seconds, chars, cost_usd, savings_usd, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            category, provider, profile_id, key_hash, model, room_id,
            int(input_tokens), int(output_tokens), int(cache_read_tokens), int(cache_write_tokens),
            float(audio_seconds), int(chars), float(cost_usd), float(savings_usd), time.time(),
        ),
    )
    conn.commit()
    conn.close()


def _local_today_start_ts() -> float:
    lt = time.localtime()
    midnight = (lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, lt.tm_wday, lt.tm_yday, lt.tm_isdst)
    return time.mktime(midnight)


def get_usage_summary(
    profile_key_hashes: dict[str, str],
    voice_key_hashes: dict[str, str],
) -> dict[str, Any]:
    """Return key-wise (Today + All-Time) spend for every LLM profile and voice provider."""
    today_ts = _local_today_start_ts()
    conn = get_conn()

    # Backfill legacy pre-v5 room spend into active profile if usage_events has zero llm rows
    llm_count = conn.execute("SELECT COUNT(*) FROM usage_events WHERE category = 'llm'").fetchone()[0]
    if llm_count == 0:
        rooms = conn.execute("SELECT id, spend_usd, cache_savings_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, updated_at FROM rooms WHERE spend_usd > 0").fetchall()
        active_p = conn.execute("SELECT id, provider FROM api_profiles WHERE is_active = 1 LIMIT 1").fetchone()
        if rooms and active_p:
            kh = profile_key_hashes.get(active_p["id"], "")
            for r in rooms:
                conn.execute(
                    """
                    INSERT INTO usage_events
                    (category, provider, profile_id, key_hash, model, room_id,
                     input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                     audio_seconds, chars, cost_usd, savings_usd, created_at)
                    VALUES ('llm', ?, ?, ?, 'historical', ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
                    """,
                    (
                        active_p["provider"], active_p["id"], kh, r["id"],
                        r["input_tokens"], r["output_tokens"], r["cache_read_tokens"], r["cache_write_tokens"],
                        r["spend_usd"], r["cache_savings_usd"], r["updated_at"],
                    ),
                )
            conn.commit()

    def _agg(where: str, params: tuple[Any, ...]) -> dict[str, Any]:
        row = conn.execute(
            f"""
            SELECT
                COALESCE(SUM(cost_usd), 0.0) AS total_usd,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN cost_usd ELSE 0.0 END), 0.0) AS today_usd,
                COALESCE(SUM(savings_usd), 0.0) AS total_savings_usd,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN savings_usd ELSE 0.0 END), 0.0) AS today_savings_usd,
                COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens), 0) AS total_tokens,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN input_tokens + output_tokens + cache_read_tokens + cache_write_tokens ELSE 0 END), 0) AS today_tokens,
                COALESCE(SUM(audio_seconds), 0.0) AS total_audio_sec,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN audio_seconds ELSE 0.0 END), 0.0) AS today_audio_sec,
                COALESCE(SUM(chars), 0) AS total_chars,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN chars ELSE 0 END), 0) AS today_chars,
                COUNT(*) AS total_calls,
                COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_calls
            FROM usage_events
            WHERE {where}
            """,
            (today_ts, today_ts, today_ts, today_ts, today_ts, today_ts, *params),
        ).fetchone()
        return {
            "total_usd": round(float(row["total_usd"]), 6),
            "today_usd": round(float(row["today_usd"]), 6),
            "total_savings_usd": round(float(row["total_savings_usd"]), 6),
            "today_savings_usd": round(float(row["today_savings_usd"]), 6),
            "total_tokens": int(row["total_tokens"]),
            "today_tokens": int(row["today_tokens"]),
            "total_audio_sec": round(float(row["total_audio_sec"]), 1),
            "today_audio_sec": round(float(row["today_audio_sec"]), 1),
            "total_chars": int(row["total_chars"]),
            "today_chars": int(row["today_chars"]),
            "total_calls": int(row["total_calls"]),
            "today_calls": int(row["today_calls"]),
        }

    # Per LLM profile (matched to its CURRENT saved key hash, or profile_id if no key hash recorded)
    by_profile: dict[str, Any] = {}
    for pid, kh in profile_key_hashes.items():
        if kh:
            by_profile[pid] = _agg("category = 'llm' AND (key_hash = ? OR (profile_id = ? AND key_hash = ''))", (kh, pid))
        else:
            by_profile[pid] = _agg("category = 'llm' AND profile_id = ?", (pid,))

    # Per voice cloud provider (matched by current key hash when saved)
    by_voice: dict[str, Any] = {}
    for vp in ("groq", "deepgram", "sarvam", "edge_tts"):
        kh = voice_key_hashes.get(vp, "")
        if kh:
            by_voice[vp] = _agg("category IN ('stt', 'tts') AND provider = ? AND (key_hash = ? OR key_hash = '')", (vp, kh))
        else:
            by_voice[vp] = _agg("category IN ('stt', 'tts') AND provider = ?", (vp,))

    # Grand totals across all providers
    totals = _agg("1=1", ())
    llm_totals = _agg("category = 'llm'", ())
    voice_totals = _agg("category IN ('stt', 'tts')", ())
    conn.close()
    return {
        "totals": totals,
        "llm_totals": llm_totals,
        "voice_totals": voice_totals,
        "by_profile": by_profile,
        "by_voice": by_voice,
    }


def reset_usage(category: str = "", profile_id: str = "", provider: str = "") -> None:
    conn = get_conn()
    if profile_id:
        conn.execute("DELETE FROM usage_events WHERE profile_id = ?", (profile_id,))
    elif provider:
        conn.execute("DELETE FROM usage_events WHERE provider = ?", (provider,))
    elif category:
        conn.execute("DELETE FROM usage_events WHERE category = ?", (category,))
    else:
        conn.execute("DELETE FROM usage_events")
    conn.commit()
    conn.close()
