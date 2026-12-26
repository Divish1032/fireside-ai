"""Durable local secret storage for Fireside.

Stores secrets in ~/.fireside/.secrets.json (chmod 0600, lives outside Fireside.app so
app updates/rebuilds NEVER lose your API keys or trigger repeated Keychain ACL prompts)
and also mirrors to macOS Keychain best-effort. Existing Keychain keys auto-migrate
into the local file on first read.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

SERVICE_NAME = "com.fireside.macapp"
DATA_DIR = Path(os.environ.get("FIRESIDE_DATA_DIR", str(Path.home() / ".fireside")))
SECRETS_FILE = DATA_DIR / ".secrets.json"


def _try_keyring():
    try:
        import keyring
        return keyring
    except Exception:
        return None


def _load_file() -> dict[str, str]:
    if not SECRETS_FILE.exists():
        return {}
    try:
        raw = json.loads(SECRETS_FILE.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _save_file(data: dict[str, str]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SECRETS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except Exception:
        pass
    tmp.replace(SECRETS_FILE)
    try:
        os.chmod(SECRETS_FILE, 0o600)
    except Exception:
        pass


def set_secret(key: str, value: str) -> None:
    if not value:
        delete_secret(key)
        return
    # Always write durable owner-only file first (survives every app rebuild/update!)
    data = _load_file()
    data[key] = value
    _save_file(data)
    # Best-effort mirror to macOS Keychain
    kr = _try_keyring()
    if kr is not None:
        try:
            kr.set_password(SERVICE_NAME, key, value)
        except Exception:
            pass


def get_secret(key: str) -> str:
    data = _load_file()
    if key in data and data[key]:
        return data[key]
    # Migrate transparently if previously saved only in macOS Keychain
    kr = _try_keyring()
    if kr is not None:
        try:
            val = kr.get_password(SERVICE_NAME, key)
            if val:
                data[key] = val
                _save_file(data)
                return val
        except Exception:
            pass
    return ""


def delete_secret(key: str) -> None:
    data = _load_file()
    if key in data:
        del data[key]
        _save_file(data)
    kr = _try_keyring()
    if kr is not None:
        try:
            kr.delete_password(SERVICE_NAME, key)
        except Exception:
            pass


def mask_secret(val: str) -> str:
    if not val:
        return ""
    if len(val) <= 10:
        return "•" * len(val)
    return f"{val[:6]}…{val[-4:]}"


def key_fingerprint(val: str) -> str:
    """Non-reversible short hash to group spend per exact API key without storing the key in SQLite."""
    if not val:
        return ""
    return hashlib.sha256(val.encode("utf-8")).hexdigest()[:12]
