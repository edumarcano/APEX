"""Shared Agent Family Consolidation helpers for tests."""

from __future__ import annotations

from core.agent.catalog import build_provider_profile, resolve_effort
from core.agent.model_catalog import get_model_profile
from core.settings.models import AgentSettings, CloudHostedToolsSettings, CloudSettings

GEMINI_HELIUM_MODEL = "gemini-helium"


def cloud_settings(
    *,
    model: str = "openai/gpt-6-luna",
    effort: str = "medium",
    google_search: bool = True,
    google_maps: bool = True,
) -> AgentSettings:
    return AgentSettings(
        selected_model=model,
        cloud=CloudSettings(
            last_model=model,
            effort=effort,  # type: ignore[arg-type]
            hosted_tools=CloudHostedToolsSettings(
                google_search=google_search,
                google_maps=google_maps,
            ),
        ),
    )


def build_cloud_profile(
    *,
    model: str = "openai/gpt-6-luna",
    effort: str | None = "medium",
):
    profile = get_model_profile(model)
    assert profile is not None
    native = resolve_effort(profile, effort)  # type: ignore[arg-type]
    return build_provider_profile(
        native_effort=native,
        model_id=model,
    )
