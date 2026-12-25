"""APEX Agent catalog, effort resolution, and provider model factories."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, TypeAlias

from core.agent.model_catalog import (
    DEFAULT_APEX_MODEL,
    ModelProfile,
    get_model_profile,
)
from core.agent.providers.contract import InferenceProvider
from core.agent.providers.gemini_models import GeminiModelProfile, GeminiThinkingLevel
from core.agent.providers.openrouter import OpenRouterModelProfile
from core.agent.tool_policies import hosted_tools_for_model
from core.config import (
    AGENT_SYSTEM_PROMPT,
    is_dev_mode,
)

AgentKey: TypeAlias = Literal["apex"]
AgentRuntime: TypeAlias = Literal["cloud"]
NativeEffort: TypeAlias = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]

VALID_AGENT_KEYS: frozenset[str] = frozenset({"apex"})

_PROVIDER_DISPLAY_NAMES: dict[InferenceProvider, str] = {
    "gemini": "Google AI Studio",
    "openrouter": "OpenRouter",
}

ProviderModelProfile = GeminiModelProfile | OpenRouterModelProfile


@dataclass(frozen=True, slots=True)
class AgentSpec:
    """Static metadata for one durable APEX Agent identity."""

    key: AgentKey
    display_name: str
    description: str
    identity_instruction: str
    capability_tags: tuple[str, ...]
    canonical_name: str = "APEX Agent"


def agent_identity_instruction(display_name: str) -> str:
    """Format the APEX Agent identity sentence for a resolved display name."""
    return (
        f"You are {display_name}, the APEX Agent and APEX's built-in personal "
        "operations assistant."
    )


AGENT_SPECS: dict[str, AgentSpec] = {
    "apex": AgentSpec(
        key="apex",
        display_name="Lynx",
        description="APEX's built-in personal operations assistant for trusted context, connected services, and APEX actions.",
        identity_instruction=agent_identity_instruction("Lynx"),
        capability_tags=("APEX", "Personal operations"),
        canonical_name="APEX Agent",
    ),
}


def resolve_agent_display_name(saved: str = "") -> str:
    """Return the saved display name when set, otherwise the catalog default."""
    normalized = " ".join(saved.split())
    return normalized if normalized else AGENT_SPECS["apex"].display_name


def is_agent_visible(key: str) -> bool:
    return key in AGENT_SPECS


def resolve_effort_for_model(
    model_id: str,
    requested: str | None,
) -> str | None:
    """Resolve effort for a selected model."""
    profile = get_model_profile(model_id)
    if profile is None:
        raise ValueError(f"Unknown model {model_id!r}")
    return resolve_effort(profile, requested)


def resolve_effort(
    model_profile: ModelProfile,
    requested: str | None,
) -> str | None:
    """Resolve model-native reasoning effort for a model."""
    if not model_profile.reasoning_options:
        return None
    if requested:
        cleaned = requested.strip().lower()
        if cleaned in model_profile.reasoning_options:
            return cleaned
    return model_profile.default_reasoning


def compose_agent_system_instruction(
    agent_key: str,
    base_instruction: str,
    *,
    model_profile: ModelProfile | None = None,
    user_designation: str = "",
    agent_display_name: str = "",
) -> str:
    """Compose identity, behavior, and optional user-addressing instructions."""
    if agent_key != "apex":
        raise ValueError(f"Unknown Agent key: {agent_key!r}")
    resolved_name = resolve_agent_display_name(agent_display_name)
    identity = agent_identity_instruction(resolved_name)
    if model_profile is not None:
        identity = (
            f"{identity} You are currently powered by {model_profile.display_name}."
        )
    normalized_base = base_instruction.strip()
    normalized_designation = " ".join(user_designation.split())[:80]
    designation_instruction = (
        f'Address the user as "{normalized_designation}" when natural.'
        if normalized_designation
        else ""
    )
    body = "\n\n".join(
        part for part in (normalized_base, designation_instruction) if part
    )
    return f"{identity}\n\n{body}" if body else identity


def credential_missing_message(
    model_id: str, profile: ModelProfile | None = None
) -> str:
    if profile is None:
        profile = get_model_profile(model_id)
    if profile is None:
        raise ValueError(f"Unknown model {model_id!r}")
    env_key = profile.credential_env or "API_KEY"
    provider_label = _PROVIDER_DISPLAY_NAMES[profile.provider]
    return (
        f"APEX is currently unavailable because the {provider_label} "
        f"API key is not configured. Please set {env_key} in your "
        "environment and restart the API server."
    )


def credential_missing_error(
    model_id: str, profile: ModelProfile | None = None
) -> str:
    if profile is None:
        profile = get_model_profile(model_id)
    if profile is None:
        raise ValueError(f"Unknown model {model_id!r}")
    return f"{profile.credential_env} is missing from environment variables."


def resolve_selected_model_profile(*, demo: bool = False) -> ModelProfile:
    """Return the authoritative selected model profile."""
    from core.settings import get_settings_store

    settings = get_settings_store().get_snapshot().ask_apex
    model_id = settings.selected_model
    if demo and model_id is None:
        # Fixture metadata only. Leave the saved selection untouched.
        model_id = DEFAULT_APEX_MODEL
    profile = get_model_profile(model_id)
    if profile is None:
        raise ValueError("Choose a supported cloud model before asking Lynx.")
    return profile


def build_provider_profile(
    *,
    native_effort: NativeEffort | None,
    google_search_enabled: bool = True,
    google_maps_enabled: bool = True,
    model_id: str | None = None,
    agent_display_name: str = "",
) -> ProviderModelProfile:
    """Materialize a provider-specific configuration for the selected model."""
    resolved_display_name = resolve_agent_display_name(agent_display_name)
    if model_id is None:
        model_profile = resolve_selected_model_profile()
    else:
        resolved = get_model_profile(model_id)
        if resolved is None:
            raise ValueError(f"Unknown model {model_id!r}")
        model_profile = resolved

    system_instruction = compose_agent_system_instruction(
        "apex",
        AGENT_SYSTEM_PROMPT,
        model_profile=model_profile,
        agent_display_name=agent_display_name,
    )

    if model_profile.provider == "gemini":
        thinking: GeminiThinkingLevel = (
            native_effort
            or model_profile.default_reasoning
            or "medium"  # type: ignore[assignment]
        )
        return GeminiModelProfile(
            display_name=resolved_display_name,
            api_model=model_profile.model_id,
            thinking_level=thinking,
            max_tool_turns=model_profile.max_tool_turns,
            max_tool_calls=model_profile.max_tool_calls,
            system_instruction=system_instruction,
            hosted_tools=hosted_tools_for_model(
                model_profile,
                google_search_enabled=google_search_enabled,
                google_maps_enabled=google_maps_enabled,
            ),
        )
    if model_profile.provider == "openrouter":
        effective_effort = (
            native_effort
            if native_effort is not None
            else model_profile.default_reasoning
        )
        return OpenRouterModelProfile(
            display_name=resolved_display_name,
            api_model=model_profile.model_id,
            max_tool_turns=model_profile.max_tool_turns,
            max_tool_calls=model_profile.max_tool_calls,
            system_instruction=system_instruction,
            reasoning_effort=effective_effort,
            endpoint=model_profile.openrouter_endpoint,
        )
    raise ValueError(f"Unsupported provider: {model_profile.provider!r}")


def build_agent_used_metadata(
    agent_key: str,
    *,
    provider: InferenceProvider,
    configured_model: str,
    resolved_model: str | None,
    requested_effort: NativeEffort | None,
    resolved_effort: NativeEffort | None,
    runtime: AgentRuntime,
    hosted_tools: frozenset[str] | None = None,
) -> dict[str, Any]:
    if agent_key not in AGENT_SPECS:
        raise ValueError(f"Unknown Agent key: {agent_key!r}")
    metadata: dict[str, Any] = {
        "key": agent_key,
        "provider": provider,
        "configured_model": configured_model,
        "resolved_model": resolved_model or configured_model,
        "requested_effort": requested_effort,
        "resolved_effort": resolved_effort,
        "runtime": runtime,
    }
    if hosted_tools is not None:
        metadata["hosted_tools"] = sorted(hosted_tools)
    return metadata


def is_sandbox_query(*, sandbox_mode: bool, dev_mode: bool | None = None) -> bool:
    from core.agent.sandbox_policy import is_sandbox_active

    dev_active = is_dev_mode() if dev_mode is None else dev_mode
    return is_sandbox_active(sandbox_mode=sandbox_mode, dev_mode=dev_active)


def resolve_model_selection(
    agent_settings: Any,
) -> tuple[AgentRuntime | None, str | None, str | None]:
    """Expose the saved selection without choosing a replacement model."""
    profile = get_model_profile(agent_settings.selected_model)
    if profile is None:
        return None, None, None
    return profile.runtime, profile.model_id, resolve_effort(profile, agent_settings.cloud.effort)


def default_cloud_settings() -> dict[str, Any]:
    return {
        "last_model": DEFAULT_APEX_MODEL,
        "effort": "low",
        "hosted_tools": {
            "google_search": True,
            "google_maps": True,
        },
    }
