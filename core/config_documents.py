"""File-only readers and merge helpers for APEX configuration documents.

This module intentionally has no dependency on application configuration or
Runtime Settings normalization, so early import paths can use it safely.
"""

from __future__ import annotations

import json
import copy
import logging
from pathlib import Path
from typing import Any

_LOGGER = logging.getLogger(__name__)


def read_json_object(path: Path, *, missing_ok: bool = True) -> dict[str, Any]:
    """Read one JSON object, optionally treating an absent layer as empty."""
    try:
        with path.open("r", encoding="utf-8") as handle:
            payload = json.load(handle)
    except FileNotFoundError:
        if missing_ok:
            return {}
        raise
    if not isinstance(payload, dict):
        raise ValueError(f"Configuration root in {path} must be a JSON object")
    return payload


def deep_merge(base: dict[str, Any], overlay: dict[str, Any]) -> dict[str, Any]:
    """Return a recursive JSON-object merge without mutating either input."""
    result = copy.deepcopy(base)
    for key, value in overlay.items():
        existing = result.get(key)
        if isinstance(existing, dict) and isinstance(value, dict):
            result[key] = deep_merge(existing, value)
        else:
            result[key] = copy.deepcopy(value)
    return result


_TELEMETRY_PROMPT = (
    "Use your registered tools dynamically to resolve telemetry, calendar, and historical "
    "data queries. Speak with confidence, precision, and operational clarity. Avoid "
    "speculation, conversational formatting bloat, and redundant polite filler."
)


def discard_legacy_agent_prompt(layer: dict[str, Any]) -> None:
    """Let bundled instructions win only over exact copies of retired defaults."""
    value = layer.get("agent_system_prompt")
    if isinstance(value, str) and value.strip() in (
        _TELEMETRY_PROMPT,
        "You are APEX (Automated Personal Environment Xylem), an authoritative "
        "cloud-powered agent assisting Chief with operations. " + _TELEMETRY_PROMPT,
    ):
        del layer["agent_system_prompt"]


def load_config_documents(
    defaults_path: Path,
    operator_path: Path | None = None,
    local_path: Path | None = None,
) -> dict[str, Any]:
    """Load defaults, separate operator config, then local runtime overrides."""
    merged = _read_layer(defaults_path)
    for path in (operator_path, local_path):
        if path is not None and path != defaults_path:
            layer = _read_layer(path)
            discard_legacy_agent_prompt(layer)
            merged = deep_merge(merged, layer)
    return merged


def _read_layer(path: Path) -> dict[str, Any]:
    try:
        return read_json_object(path)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        _LOGGER.warning("Unable to load configuration from %s: %s; ignoring layer.", path, exc)
        return {}


__all__ = ["deep_merge", "discard_legacy_agent_prompt", "load_config_documents", "read_json_object"]
