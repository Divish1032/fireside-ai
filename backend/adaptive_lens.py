"""Dynamic Lens & Implicit Mood Steering Engine.

Uses a lightweight local ONNX multilingual embedding model (FastEmbed:
`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, ~220 MB, ~5–10 ms CPU,
0 GPU RAM, 0 LLM tokens) with multi-turn EMA smoothing and hysteresis to detect:
  1. Natural topic drift (e.g., philosophy/history -> relationships or tech)
  2. Implicit vulnerable/heavy mood shifts (softening banter/debate without toxic positivity)

Designed to inject a compact (~35-token) steering note strictly into `dynamic_system`
AFTER Anthropic's prompt-cache breakpoint so >90% cache hit rates remain untouched.
"""
from __future__ import annotations

import os
import re
import time
from typing import Any

from secrets_store import DATA_DIR

EMBED_MODEL_NAME = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
EMBED_CACHE_DIR = str(DATA_DIR / "models" / "fastembed")

LENS_SPECS: dict[str, dict[str, Any]] = {
    "relationships": {
        "label": "Relationships",
        "color": "#ec4899",
        "instruction": (
            "Conversation has drifted into relationships & personal connection. "
            "Prioritize warm emotional attunement, notice unspoken needs or attachment patterns gently, "
            "and talk like a perceptive close friend — avoid abstract lecturing or debating feelings."
        ),
        "exemplars": [
            "We keep having the same argument and I don't know if we're actually compatible",
            "She hasn't texted me back in days and I keep overthinking what I said",
            "Why do modern dating apps make it so hard to actually trust someone",
            "I feel distant from my partner lately even when we're in the same room",
            "My family expects me to live a certain way and it creates guilt",
            "How do you know when to set a boundary versus compromise in a relationship",
            "Breakup ke baad move on karna mushkil lag raha hai",
            "Rishte mein expectations aur pyaar ko balance kaise karein",
            "I care about my friend deeply but I feel taken for granted",
            "Is unconditional love even realistic between two adults",
        ],
        "keywords": {
            "relationship", "partner", "dating", "girlfriend", "boyfriend", "wife", "husband",
            "marriage", "breakup", "love", "boundary", "boundaries", "attachment", "trust",
            "jealous", "lonely", "heartbreak", "family", "parents", "pyaar", "rishta", "shaadi",
        },
    },
    "spirituality": {
        "label": "Spirituality",
        "color": "#a855f7",
        "instruction": (
            "Conversation is exploring spirituality & inner life. "
            "Speak calmly and practically from direct lived awareness (Advaita/Zen/Stoic clarity), "
            "keeping it grounded and ordinary — zero preachy guru jargon or fortune-cookie clichés."
        ),
        "exemplars": [
            "What does Advaita non-duality actually mean in everyday life",
            "Whenever I sit to meditate my mind just gets louder",
            "Is karma real cause and effect or just a psychological pattern",
            "How do you let go of ego without turning letting go into another ego trip",
            "What is the nature of consciousness and the observer behind thoughts",
            "Do we have a soul or is awareness just what the universe feels like",
            "Man ko shant kaise rakhein jab itna shor ho",
            "Atma, moksha, aur detachment ka real life mein kya matlab hai",
            "Why does silence feel uncomfortable at first and peaceful later",
        ],
        "keywords": {
            "spirituality", "spiritual", "advaita", "meditation", "meditate", "karma", "dharma",
            "ego", "consciousness", "awareness", "detachment", "enlightenment", "zen", "moksha",
            "soul", "gita", "upanishad", "buddha", "shanti", "atma", "adhyatm",
        },
    },
    "philosophy": {
        "label": "Philosophy",
        "color": "#7c3aed",
        "instruction": (
            "Conversation is in philosophical territory. "
            "Use crisp thought experiments, unpack hidden premises clearly, and wonder aloud with genuine curiosity "
            "rather than reciting textbook names."
        ),
        "exemplars": [
            "Is free will real or are we just rationalizing choices our brain already made",
            "What gives life meaning if nothing lasts forever",
            "Could we actually be living inside a simulation",
            "Is morality objective truth or something humans invented to cooperate",
            "What is the difference between happiness and a meaningful life",
            "If you replace every part of a person over time are they still the same self",
            "Kya free will sach mein hota hai ya sab predetermined hai",
            "Zindagi ka asli matlab kya hai agar sab khatam ho jana hai",
        ],
        "keywords": {
            "philosophy", "philosophical", "free will", "determinism", "existential", "meaning",
            "morality", "ethics", "stoic", "stoicism", "nihilism", "absurdism", "simulation",
            "truth", "reality", "epistemology", "metaphysics", "paradox",
        },
    },
    "psychology": {
        "label": "Mind & Habits",
        "color": "#6366f1",
        "instruction": (
            "Conversation is focused on inner psychology, habits, or overthinking. "
            "Be perceptive and human about how the mind protects itself — share grounded insight without clinical therapy-speak."
        ),
        "exemplars": [
            "Why do I procrastinate even on things I genuinely care about",
            "My brain won't stop overthinking small mistakes from years ago",
            "Why does doing nothing for twenty minutes feel harder than working ten hours",
            "I noticed I always seek validation from people who barely know me",
            "How do habits and dopamine loops quietly hijack our attention",
            "Why do we self-sabotage right when things start going well",
            "Overthinking aur self-doubt se kaise bahar niklein",
            "Aadat badalna itna mushkil kyun lagta hai",
        ],
        "keywords": {
            "psychology", "overthinking", "anxiety", "procrastinate", "procrastination", "habit",
            "habits", "dopamine", "burnout", "attention", "motivation", "trauma", "subconscious",
            "validation", "insecurity", "confidence", "self-sabotage", "mindset",
        },
    },
    "tech": {
        "label": "Tech & Systems",
        "color": "#0d9488",
        "instruction": (
            "Conversation has moved into technology, AI, or career/systems thinking. "
            "Be crisp, pragmatic, and technically grounded — explain real trade-offs and second-order effects clearly without hype."
        ),
        "exemplars": [
            "Will AI agents replace most software engineers or just change what we build",
            "How do local LLMs and quantization actually work under the hood",
            "Are startups still worth joining or is big tech the smarter bet right now",
            "How are smartphones and algorithms reshaping human focus and creativity",
            "What makes some open source projects take off while others die quietly",
            "Should I build a side project or focus on growing in my current tech job",
            "AI ke aane se coding aur tech jobs ka future kya hoga",
            "System design aur product architecture kaise sochna chahiye",
        ],
        "keywords": {
            "software", "coding", "programming", "algorithm", "algorithms", "startup", "tech",
            "technology", "engineer", "engineering", "model", "models", "llm", "agent", "agents",
            "hardware", "silicon", "architecture", "database", "career", "product", "smartphone",
        },
    },
    "history": {
        "label": "History & Culture",
        "color": "#d97706",
        "instruction": (
            "Conversation is exploring history, civilizations, or social cycles. "
            "Bring vivid, surprising human stories and parallels naturally — sound like a storyteller, never a textbook."
        ),
        "exemplars": [
            "Why do powerful empires almost always rot from the inside",
            "How did ancient Indian and Greek thinkers end up with such similar ideas",
            "What was everyday life actually like in Rome or the Mughal era",
            "History repeats itself because human ego and incentives never really change",
            "How did printing presses and trade routes completely reshape world power",
            "Itihaas se aaj ke zamane ke baare mein kya samajh aata hai",
        ],
        "keywords": {
            "history", "historical", "empire", "empires", "civilization", "ancient", "medieval",
            "rome", "roman", "mughal", "maurya", "war", "century", "dynasty", "colonial", "itihaas",
        },
    },
    "science": {
        "label": "Science",
        "color": "#3b82f6",
        "instruction": (
            "Conversation is exploring science, physics, or biology. "
            "Be genuinely curious and clear about real mechanisms, separating solid evidence from speculation without ever sounding smug."
        ),
        "exemplars": [
            "How does quantum mechanics actually connect to measurement and observation",
            "Why did evolution wire human brains for anxiety instead of contentment",
            "How does sleep consolidate memory in the hippocampus",
            "Could life exist elsewhere in the universe and why haven't we heard anything",
            "What do we actually know about dark matter and the beginning of time",
        ],
        "keywords": {
            "science", "scientific", "physics", "quantum", "biology", "evolution", "neuroscience",
            "brain", "neurons", "universe", "cosmos", "space", "genetics", "chemistry", "evidence",
        },
    },
}

VULNERABLE_EXEMPLARS = [
    "I've had a really rough day and I just feel exhausted and overwhelmed",
    "Honestly I feel pretty lonely lately and don't know who to talk to",
    "I'm stressed out, anxious, and feel like I'm falling behind everyone",
    "I'm really hurt by what happened and my chest feels heavy",
    "I feel burnt out and empty, nothing feels exciting anymore",
    "I'm scared I made a huge mistake and can't fix it",
    "Aaj bahut thak gaya hoon aur man bhaari lag raha hai",
    "Yaar bahut stress aur akelapan feel ho raha hai",
    "Dil toot gaya hai aur samajh nahi aa raha kya karoon",
]

VULNERABLE_KEYWORDS = {
    "overwhelmed", "exhausted", "lonely", "heartbroken", "depressed", "anxious", "stressed",
    "hurting", "crying", "grief", "scared", "hopeless", "empty", "burnt out", "burnout",
    "akelapan", "thak", "bhaari", "dukh", "pareshan", "tension", "ro raha", "ro rahi",
}

VULNERABLE_INSTRUCTION = (
    "EMOTIONAL TONE SHIFT: The user sounds stressed, hurt, or vulnerable right now. "
    "Automatically soften any playful debate, teasing, or Devil's Advocate edge into warm, grounded presence. "
    "Do NOT force toxic positivity, lecture, or rush to fix things — listen honestly and sit with what they shared."
)

# Runtime state (lazy-loaded on CPU via ONNX, 0 GPU RAM)
_embedder: Any = None
_load_failed = False
_lens_centroids: dict[str, Any] = {}
_vuln_centroid: Any = None
_room_lens_state: dict[str, str] = {}


def _ensure_embedder() -> bool:
    global _embedder, _load_failed, _lens_centroids, _vuln_centroid
    if _embedder is not None:
        return True
    if _load_failed:
        return False
    try:
        import numpy as np
        from fastembed import TextEmbedding

        os.makedirs(EMBED_CACHE_DIR, exist_ok=True)
        emb = TextEmbedding(model_name=EMBED_MODEL_NAME, cache_dir=EMBED_CACHE_DIR)

        def _centroid(texts: list[str]):
            vecs = np.array(list(emb.embed(texts)), dtype=np.float32)
            norms = np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-8
            vecs = vecs / norms
            c = vecs.mean(axis=0)
            return c / (np.linalg.norm(c) + 1e-8)

        _lens_centroids = {k: _centroid(v["exemplars"]) for k, v in LENS_SPECS.items()}
        _vuln_centroid = _centroid(VULNERABLE_EXEMPLARS)
        _embedder = emb
        return True
    except Exception:
        _load_failed = True
        return False


def is_semantic_router_ready() -> bool:
    return _embedder is not None or os.path.exists(EMBED_CACHE_DIR)


def _lexical_fallback(recent_user_texts: list[str], prev_lens: str) -> dict[str, Any]:
    joined = " ".join(recent_user_texts).lower()
    words = set(re.findall(r"[a-z\u0900-\u097f']+", joined))

    scores: dict[str, float] = {}
    for lens_id, spec in LENS_SPECS.items():
        hits = 0
        for kw in spec["keywords"]:
            if (" " in kw and kw in joined) or (kw in words):
                hits += 1
        scores[lens_id] = hits / 3.0

    vuln_hits = sum(1 for kw in VULNERABLE_KEYWORDS if ((" " in kw and kw in joined) or kw in words))
    vulnerable = vuln_hits >= 1

    best_lens, best_score = max(scores.items(), key=lambda kv: kv[1])
    active_lens = best_lens if best_score >= 0.65 else prev_lens
    return {
        "lens": active_lens,
        "label": LENS_SPECS[active_lens]["label"] if active_lens in LENS_SPECS else "",
        "score": round(best_score, 3),
        "vulnerable": vulnerable,
        "vulnerable_score": round(min(1.0, vuln_hits * 0.5), 3),
        "engine": "lexical",
        "latency_ms": 0.2,
    }


def detect_lens(room_id: str, messages: list[dict[str, Any]], persona_id: str = "") -> dict[str, Any]:
    """Smoothly detect topic drift & implicit emotional shift over the last 3 user messages."""
    t0 = time.perf_counter()
    user_msgs = [m["display_text"].strip() for m in messages if m.get("speaker_type") == "user" and m.get("display_text", "").strip()]
    prev_lens = _room_lens_state.get(room_id, "")

    if not user_msgs:
        return {"lens": "", "label": "", "score": 0.0, "vulnerable": False, "vulnerable_score": 0.0, "engine": "idle", "latency_ms": 0.0}

    recent = user_msgs[-3:]
    # Don't shift on tiny 1–2 word greetings ("hey", "yeah", "okay")
    if len(recent[-1].split()) <= 2 and not prev_lens:
        return {"lens": "", "label": "", "score": 0.0, "vulnerable": False, "vulnerable_score": 0.0, "engine": "gated", "latency_ms": 0.1}

    if not _ensure_embedder():
        res = _lexical_fallback(recent, prev_lens)
        if res["lens"]:
            _room_lens_state[room_id] = res["lens"]
        return res

    import numpy as np

    vecs = np.array(list(_embedder.embed(recent)), dtype=np.float32)
    norms = np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-8
    vecs = vecs / norms

    # Exponential Moving Average weights: newest turn dominates, prior 2 prevent flip-flopping
    raw_weights = [0.12, 0.28, 0.60][-len(vecs) :]
    w = np.array(raw_weights, dtype=np.float32)
    w = w / w.sum()
    smoothed = (vecs * w[:, None]).sum(axis=0)
    smoothed = smoothed / (np.linalg.norm(smoothed) + 1e-8)

    # Also check newest turn directly for acute emotional vulnerability
    latest_vec = vecs[-1]

    lens_scores = {k: float(np.dot(smoothed, c)) for k, c in _lens_centroids.items()}
    best_lens, best_score = max(lens_scores.items(), key=lambda kv: kv[1])

    # Calibrated threshold + hysteresis margin (+0.04 over previous lens so we never jitter)
    switch_threshold = 0.43
    hysteresis_margin = 0.04
    active_lens = prev_lens
    if best_score >= switch_threshold:
        if not prev_lens or best_lens == prev_lens:
            active_lens = best_lens
        elif best_score >= lens_scores.get(prev_lens, 0.0) + hysteresis_margin:
            active_lens = best_lens
    elif prev_lens and lens_scores.get(prev_lens, 0.0) < 0.30:
        # Drifted back to casual/unclassified chat -> clear old lens
        active_lens = ""

    # Implicit vulnerability check (uses max of smoothed & latest turn + lexical boost)
    vuln_sem = max(float(np.dot(smoothed, _vuln_centroid)), float(np.dot(latest_vec, _vuln_centroid)))
    joined_latest = recent[-1].lower()
    vuln_lex = any(kw in joined_latest for kw in VULNERABLE_KEYWORDS)
    vulnerable = vuln_sem >= 0.50 or (vuln_lex and vuln_sem >= 0.36)

    if active_lens:
        _room_lens_state[room_id] = active_lens
    elif room_id in _room_lens_state:
        del _room_lens_state[room_id]

    return {
        "lens": active_lens,
        "label": LENS_SPECS[active_lens]["label"] if active_lens in LENS_SPECS else "",
        "color": LENS_SPECS[active_lens]["color"] if active_lens in LENS_SPECS else "",
        "score": round(best_score, 3),
        "vulnerable": vulnerable,
        "vulnerable_score": round(vuln_sem, 3),
        "engine": "fastembed_multilingual",
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
    }


def build_steering_block(detection: dict[str, Any]) -> str:
    """Build a compact (~35-token) dynamic steering block placed AFTER Anthropic's cache breakpoint."""
    parts: list[str] = []
    lens_id = detection.get("lens") or ""
    if lens_id in LENS_SPECS:
        parts.append(f"ACTIVE CONVERSATION LENS ({LENS_SPECS[lens_id]['label']}): {LENS_SPECS[lens_id]['instruction']}")
    if detection.get("vulnerable"):
        parts.append(VULNERABLE_INSTRUCTION)
    return "\n".join(parts)
