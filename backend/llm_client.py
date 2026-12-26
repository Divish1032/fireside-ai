"""Unified LLM client supporting Anthropic Direct (with prompt caching), OpenRouter BYOK, and Custom OpenAI-compatible APIs."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx

import db
from pricing import estimate_cost_usd, estimate_savings_usd
from secrets_store import get_secret, key_fingerprint


@dataclass
class LLMResponse:
    text: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_usd: float = 0.0
    savings_usd: float = 0.0


def profile_secret_key(profile_id: str) -> str:
    return f"llm_profile:{profile_id}"


def get_profile_api_key(profile: dict[str, Any]) -> str:
    return get_secret(profile_secret_key(profile["id"]))


async def fetch_available_models(profile: dict[str, Any], api_key_override: str = "") -> list[str]:
    """Query the provider's /models endpoint using the given profile's API key."""
    api_key = api_key_override or get_profile_api_key(profile)
    provider = profile["provider"]
    base_url = (profile.get("base_url") or "").rstrip("/")

    if provider == "anthropic":
        if not api_key:
            raise ValueError("Enter an Anthropic API key first.")
        url = f"{base_url or 'https://api.anthropic.com'}/v1/models"
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
        async with httpx.AsyncClient(timeout=20.0) as client:
            res = await client.get(url, headers=headers)
            if res.status_code >= 400:
                raise RuntimeError(f"Anthropic /models error {res.status_code}: {res.text[:300]}")
            data = res.json()
            ids = [m["id"] for m in data.get("data", []) if "id" in m]
            return sorted(ids, reverse=True)

    elif provider == "openrouter":
        url = f"{base_url or 'https://openrouter.ai/api/v1'}/models"
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        async with httpx.AsyncClient(timeout=20.0) as client:
            res = await client.get(url, headers=headers)
            if res.status_code >= 400:
                raise RuntimeError(f"OpenRouter /models error {res.status_code}: {res.text[:300]}")
            data = res.json()
            # Keep Anthropic models first, then popular chat models
            all_ids = [m["id"] for m in data.get("data", []) if "id" in m]
            anthropic_ids = sorted([i for i in all_ids if i.startswith("anthropic/")], reverse=True)
            other_ids = sorted([i for i in all_ids if not i.startswith("anthropic/")])
            return anthropic_ids + other_ids[:120]

    else:  # openai_compat
        if not base_url:
            raise ValueError("Base URL is required for custom OpenAI-compatible providers.")
        url = f"{base_url}/models"
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        async with httpx.AsyncClient(timeout=20.0) as client:
            res = await client.get(url, headers=headers)
            if res.status_code >= 400:
                raise RuntimeError(f"Provider /models error {res.status_code}: {res.text[:300]}")
            data = res.json()
            return [m["id"] for m in data.get("data", []) if "id" in m]


async def complete(
    profile: dict[str, Any],
    model: str,
    cached_system: str,
    dynamic_system: str,
    messages: list[dict[str, str]],
    max_tokens: int = 512,
    temperature: float = 0.85,
) -> LLMResponse:
    """Send a completion request with Anthropic prompt caching when available."""
    api_key = get_profile_api_key(profile)
    provider = profile["provider"]
    base_url = (profile.get("base_url") or "").rstrip("/")

    if provider == "anthropic":
        if not api_key:
            raise ValueError("No Anthropic API key configured. Open Settings to add your key.")
        url = f"{base_url or 'https://api.anthropic.com'}/v1/messages"
        system_blocks: list[dict[str, Any]] = []
        if cached_system.strip():
            system_blocks.append({
                "type": "text",
                "text": cached_system,
                "cache_control": {"type": "ephemeral"},
            })
        if dynamic_system.strip():
            system_blocks.append({
                "type": "text",
                "text": dynamic_system,
            })

        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "system": system_blocks,
            "messages": messages,
        }
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        async with httpx.AsyncClient(timeout=60.0) as client:
            res = await client.post(url, headers=headers, json=payload)
            # Defensive fallback if a newer model rejects explicit temperature
            if res.status_code == 400 and "temperature" in res.text.lower():
                payload.pop("temperature", None)
                res = await client.post(url, headers=headers, json=payload)
            if res.status_code >= 400:
                raise RuntimeError(f"Anthropic error {res.status_code}: {res.text[:400]}")
            data = res.json()

        text_parts = [b.get("text", "") for b in data.get("content", []) if b.get("type") == "text"]
        text = "".join(text_parts).strip()
        usage = data.get("usage", {})
        in_tok = int(usage.get("input_tokens", 0))
        out_tok = int(usage.get("output_tokens", 0))
        cr_tok = int(usage.get("cache_read_input_tokens", 0))
        cw_tok = int(usage.get("cache_creation_input_tokens", 0))
        resp = LLMResponse(
            text=text,
            model=data.get("model", model),
            input_tokens=in_tok,
            output_tokens=out_tok,
            cache_read_tokens=cr_tok,
            cache_write_tokens=cw_tok,
            cost_usd=estimate_cost_usd(model, in_tok, out_tok, cr_tok, cw_tok),
            savings_usd=estimate_savings_usd(model, cr_tok),
        )
        db.record_usage_event(
            category="llm",
            provider=provider,
            profile_id=profile.get("id", ""),
            key_hash=key_fingerprint(api_key),
            model=resp.model,
            input_tokens=resp.input_tokens,
            output_tokens=resp.output_tokens,
            cache_read_tokens=resp.cache_read_tokens,
            cache_write_tokens=resp.cache_write_tokens,
            cost_usd=resp.cost_usd,
            savings_usd=resp.savings_usd,
        )
        return resp

    # OpenRouter or OpenAI-compatible
    if provider == "openrouter":
        url = f"{base_url or 'https://openrouter.ai/api/v1'}/chat/completions"
    else:
        if not base_url:
            raise ValueError("Base URL is missing on this API profile.")
        url = f"{base_url}/chat/completions"

    if not api_key and provider == "openrouter":
        raise ValueError("No OpenRouter API key configured. Open Settings to add your key.")

    headers = {"content-type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if provider == "openrouter":
        headers["HTTP-Referer"] = "http://127.0.0.1"
        headers["X-Title"] = "Fireside"

    full_sys = "\n\n".join(s for s in [cached_system.strip(), dynamic_system.strip()] if s)
    oai_messages: list[dict[str, Any]] = []
    if full_sys:
        if provider == "openrouter" and model.startswith("anthropic/"):
            content_blocks: list[dict[str, Any]] = []
            if cached_system.strip():
                content_blocks.append({
                    "type": "text",
                    "text": cached_system,
                    "cache_control": {"type": "ephemeral"},
                })
            if dynamic_system.strip():
                content_blocks.append({"type": "text", "text": dynamic_system})
            oai_messages.append({"role": "system", "content": content_blocks})
        else:
            oai_messages.append({"role": "system", "content": full_sys})
    oai_messages.extend(messages)

    payload = {
        "model": model,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "messages": oai_messages,
    }
    async with httpx.AsyncClient(timeout=60.0) as client:
        res = await client.post(url, headers=headers, json=payload)
        if res.status_code >= 400:
            raise RuntimeError(f"LLM error {res.status_code}: {res.text[:400]}")
        data = res.json()

    choices = data.get("choices") or []
    text = (choices[0].get("message", {}).get("content", "") if choices else "").strip()
    usage = data.get("usage", {})
    in_tok = int(usage.get("prompt_tokens", 0))
    out_tok = int(usage.get("completion_tokens", 0))
    cr_tok = int((usage.get("prompt_tokens_details") or {}).get("cached_tokens", 0))
    resp = LLMResponse(
        text=text,
        model=data.get("model", model),
        input_tokens=in_tok,
        output_tokens=out_tok,
        cache_read_tokens=cr_tok,
        cache_write_tokens=0,
        cost_usd=estimate_cost_usd(model, max(0, in_tok - cr_tok), out_tok, cr_tok, 0),
        savings_usd=estimate_savings_usd(model, cr_tok),
    )
    db.record_usage_event(
        category="llm",
        provider=provider,
        profile_id=profile.get("id", ""),
        key_hash=key_fingerprint(api_key),
        model=resp.model,
        input_tokens=resp.input_tokens,
        output_tokens=resp.output_tokens,
        cache_read_tokens=resp.cache_read_tokens,
        cache_write_tokens=0,
        cost_usd=resp.cost_usd,
        savings_usd=resp.savings_usd,
    )
    return resp


async def stream_complete(
    profile: dict[str, Any],
    model: str,
    cached_system: str,
    dynamic_system: str,
    messages: list[dict[str, str]],
    max_tokens: int = 800,
    temperature: float = 0.82,
):
    """Async generator yielding ('delta', str) chunks and finally ('done', LLMResponse)."""
    import json as _json

    api_key = get_profile_api_key(profile)
    provider = profile["provider"]
    base_url = (profile.get("base_url") or "").rstrip("/")

    if provider == "anthropic":
        if not api_key:
            raise ValueError("No Anthropic API key configured. Open Settings to add your key.")
        url = f"{base_url or 'https://api.anthropic.com'}/v1/messages"
        system_blocks: list[dict[str, Any]] = []
        if cached_system.strip():
            system_blocks.append({
                "type": "text",
                "text": cached_system,
                "cache_control": {"type": "ephemeral"},
            })
        if dynamic_system.strip():
            system_blocks.append({"type": "text", "text": dynamic_system})

        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "stream": True,
            "system": system_blocks,
            "messages": messages,
        }
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        full_text: list[str] = []
        in_tok = out_tok = cr_tok = cw_tok = 0
        used_model = model

        async with httpx.AsyncClient(timeout=60.0) as client:
            async with client.stream("POST", url, headers=headers, json=payload) as res:
                if res.status_code == 400:
                    err_body = (await res.aread()).decode("utf-8", errors="ignore")
                    if "temperature" in err_body.lower():
                        payload.pop("temperature", None)
                        async with client.stream("POST", url, headers=headers, json=payload) as res2:
                            if res2.status_code >= 400:
                                err2 = (await res2.aread()).decode("utf-8", errors="ignore")
                                raise RuntimeError(f"Anthropic error {res2.status_code}: {err2[:400]}")
                            async for line in res2.aiter_lines():
                                if not line.startswith("data: "):
                                    continue
                                raw = line[6:].strip()
                                if not raw or raw == "[DONE]":
                                    continue
                                ev = _json.loads(raw)
                                et = ev.get("type")
                                if et == "message_start":
                                    msg = ev.get("message", {})
                                    used_model = msg.get("model", model)
                                    u = msg.get("usage", {})
                                    in_tok = int(u.get("input_tokens", 0))
                                    cr_tok = int(u.get("cache_read_input_tokens", 0))
                                    cw_tok = int(u.get("cache_creation_input_tokens", 0))
                                elif et == "content_block_delta":
                                    delta = (ev.get("delta") or {}).get("text", "")
                                    if delta:
                                        full_text.append(delta)
                                        yield ("delta", delta)
                                elif et == "message_delta":
                                    u = ev.get("usage", {})
                                    out_tok = int(u.get("output_tokens", out_tok))
                    else:
                        raise RuntimeError(f"Anthropic error 400: {err_body[:400]}")
                elif res.status_code >= 400:
                    err_body = (await res.aread()).decode("utf-8", errors="ignore")
                    raise RuntimeError(f"Anthropic error {res.status_code}: {err_body[:400]}")
                else:
                    async for line in res.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        raw = line[6:].strip()
                        if not raw or raw == "[DONE]":
                            continue
                        ev = _json.loads(raw)
                        et = ev.get("type")
                        if et == "message_start":
                            msg = ev.get("message", {})
                            used_model = msg.get("model", model)
                            u = msg.get("usage", {})
                            in_tok = int(u.get("input_tokens", 0))
                            cr_tok = int(u.get("cache_read_input_tokens", 0))
                            cw_tok = int(u.get("cache_creation_input_tokens", 0))
                        elif et == "content_block_delta":
                            delta = (ev.get("delta") or {}).get("text", "")
                            if delta:
                                full_text.append(delta)
                                yield ("delta", delta)
                        elif et == "message_delta":
                            u = ev.get("usage", {})
                            out_tok = int(u.get("output_tokens", out_tok))

        text = "".join(full_text).strip()
        resp = LLMResponse(
            text=text,
            model=used_model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cache_read_tokens=cr_tok,
            cache_write_tokens=cw_tok,
            cost_usd=estimate_cost_usd(model, in_tok, out_tok, cr_tok, cw_tok),
            savings_usd=estimate_savings_usd(model, cr_tok),
        )
        db.record_usage_event(
            category="llm",
            provider=provider,
            profile_id=profile.get("id", ""),
            key_hash=key_fingerprint(api_key),
            model=resp.model,
            input_tokens=resp.input_tokens,
            output_tokens=resp.output_tokens,
            cache_read_tokens=resp.cache_read_tokens,
            cache_write_tokens=resp.cache_write_tokens,
            cost_usd=resp.cost_usd,
            savings_usd=resp.savings_usd,
        )
        yield ("done", resp)
        return

    # OpenRouter / OpenAI-compatible fallback: single non-stream emit for reliability
    resp = await complete(profile, model, cached_system, dynamic_system, messages, max_tokens, temperature)
    if resp.text:
        yield ("delta", resp.text)
    yield ("done", resp)
