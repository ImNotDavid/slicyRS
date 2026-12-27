"""Parts of the app an admin can switch off for the whole site (Manage, Features)."""
import time
from typing import Any

from . import store

KEY = "features"
DEFAULTS = {"filament_tracking": True}      # the spool inventory: spools, their weights, and taking each print's grams off


def get() -> dict[str, bool]:
    return {k: bool((store.settings.get(KEY) or {}).get(k, v)) for k, v in DEFAULTS.items()}


def on(name: str) -> bool:
    return get()[name]


def put(name: str, value: bool, user: dict[str, Any]) -> dict[str, bool]:
    if name not in DEFAULTS:
        raise ValueError("Unknown feature")
    if value != on(name):
        store.settings.put(KEY, {**(store.settings.get(KEY) or {}), name: bool(value)})
        from .auth import audit
        audit(user, "feature", f"{name.replace('_', ' ')} switched {'on' if value else 'off'}")
    return get()
