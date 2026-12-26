"""Token pricing & cache-savings estimator for LLM calls."""
from __future__ import annotations

# Approximate USD per 1M tokens: (input, output)
# Anthropic prompt caching: write = 1.25x input, read = 0.10x input
MODEL_PRICING: dict[str, tuple[float, float]] = {
    # Anthropic Claude families (latest first)
    "claude-fable-5": (5.0, 25.0),
    "claude-opus-5": (15.0, 75.0),
    "claude-opus-4": (15.0, 75.0),
    "claude-sonnet-5": (3.0, 15.0),
    "claude-sonnet-4": (3.0, 15.0),
    "claude-haiku-5": (1.0, 5.0),
    "claude-haiku-4": (1.0, 5.0),
    "claude-3-7-sonnet": (3.0, 15.0),
    "claude-3-5-sonnet": (3.0, 15.0),
    "claude-3-5-haiku": (0.80, 4.0),
    "claude-3-haiku": (0.25, 1.25),
    "claude-3-opus": (15.0, 75.0),
    # Common OpenAI-compat / OpenRouter models
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4o": (2.50, 10.0),
    "gemini-2.5-flash": (0.15, 0.60),
    "gemini-2.5-pro": (1.25, 10.0),
    "deepseek": (0.27, 1.10),
    "llama": (0.20, 0.40),
}


def get_rates(model: str) -> tuple[float, float]:
    m = (model or "").lower()
    # Strip openrouter prefix like "anthropic/"
    if "/" in m:
        m = m.split("/", 1)[1]
    for prefix, rates in MODEL_PRICING.items():
        if prefix in m:
            return rates
    # Sensible default (Sonnet-class)
    return (3.0, 15.0)


def estimate_cost_usd(
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
) -> float:
    in_rate, out_rate = get_rates(model)
    cost = (
        (input_tokens * in_rate)
        + (output_tokens * out_rate)
        + (cache_read_tokens * in_rate * 0.10)
        + (cache_write_tokens * in_rate * 1.25)
    ) / 1_000_000.0
    return round(cost, 6)


def estimate_savings_usd(model: str, cache_read_tokens: int) -> float:
    in_rate, _ = get_rates(model)
    # Saved 90% of input rate on cached reads
    return round((cache_read_tokens * in_rate * 0.90) / 1_000_000.0, 6)


def estimate_stt_cost_usd(provider: str, audio_seconds: float) -> float:
    """Approximate list-price USD for cloud STT (useful even on free credits to track burn)."""
    mins = max(0.0, audio_seconds) / 60.0
    p = (provider or "").replace("cloud_", "")
    if p == "groq":
        # Groq whisper-large-v3-turbo list price ~$0.04/hour
        return round((mins / 60.0) * 0.04, 6)
    if p == "deepgram":
        # Deepgram Nova-3 ~$0.0043/min
        return round(mins * 0.0043, 6)
    if p == "sarvam":
        # Sarvam STT ~₹30/hr (~$0.36/hr)
        return round((mins / 60.0) * 0.36, 6)
    return 0.0


def estimate_tts_cost_usd(provider: str, chars: int) -> float:
    """Approximate list-price USD for cloud TTS."""
    k = max(0, chars) / 1000.0
    p = (provider or "").replace("cloud_", "")
    if p == "deepgram":
        # Deepgram Aura ~$0.015 per 1k chars
        return round(k * 0.015, 6)
    if p == "sarvam":
        # Sarvam Bulbul ~₹15-30 per 10k chars (~$0.025/1k chars)
        return round(k * 0.025, 6)
    # edge_tts and local models are $0
    return 0.0
