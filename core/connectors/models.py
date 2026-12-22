"""Typed connector results for briefing trust evaluation."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, Field

ConnectorStatus = Literal["healthy", "degraded", "unavailable", "disabled"]
ConnectorFreshness = Literal["live", "none"]

def utc_now_iso() -> str:
    """Return a timezone-aware UTC ISO-8601 timestamp."""
    return datetime.now(timezone.utc).isoformat()


class ConnectorResult(BaseModel):
    """Structured outcome from a single briefing connector collection."""

    name: Literal["calendar"]
    status: ConnectorStatus
    freshness: ConnectorFreshness = "none"
    reason_code: str = "ok"
    observed_at: str = Field(default_factory=utc_now_iso)
    data: dict[str, Any] = Field(default_factory=dict)
