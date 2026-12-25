"""Registered model profiles for the native APEX Agent."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from core.agent.providers.contract import InferenceProvider
from core.config import (
    CORTEX_RUNS_MAX_TOOL_CALLS,
    CORTEX_RUNS_MAX_MODEL_TURNS,
)

CloudProvider = Literal["gemini", "openrouter"]
HostedTool = Literal["google_search", "google_maps"]

@dataclass(frozen=True, slots=True)
class ModelProfile:
    """Replaceable provider/runtime model configuration."""

    model_id: str
    display_name: str
    provider: InferenceProvider
    runtime: Literal["cloud"]
    credential_env: str | None
    max_tool_turns: int
    max_tool_calls: int
    supports_encrypted_reasoning: bool
    hosted_capabilities: frozenset[HostedTool]
    reasoning_options: tuple[str, ...] = ()
    default_reasoning: str | None = None
    maximum_context_window: int | None = None
    openrouter_endpoint: str | None = None

# Cloud models available to APEX Agent.
CLOUD_MODEL_PROFILES: dict[str, ModelProfile] = {
    "z-ai/glm-5.3-flash": ModelProfile(
        model_id="z-ai/glm-5.3-flash",
        display_name="GLM 5.3 Flash",
        provider="openrouter",
        runtime="cloud",
        credential_env="OPENROUTER_API_KEY",
        max_tool_turns=min(6, CORTEX_RUNS_MAX_MODEL_TURNS),
        max_tool_calls=min(10, CORTEX_RUNS_MAX_TOOL_CALLS),
        reasoning_options=("low", "high", "max"),
        default_reasoning="low",
        supports_encrypted_reasoning=False,
        hosted_capabilities=frozenset(),
        maximum_context_window=1_048_576,
    ),
    "meta/muse-ember-1.1": ModelProfile(
        model_id="meta/muse-ember-1.1",
        display_name="Muse Ember 1.1",
        provider="openrouter",
        openrouter_endpoint="google-vertex/global",
        runtime="cloud",
        credential_env="OPENROUTER_API_KEY",
        max_tool_turns=min(6, CORTEX_RUNS_MAX_MODEL_TURNS),
        max_tool_calls=min(10, CORTEX_RUNS_MAX_TOOL_CALLS),
        reasoning_options=("minimal", "low", "medium", "high", "xhigh", "max"),
        default_reasoning="low",
        supports_encrypted_reasoning=False,
        hosted_capabilities=frozenset(),
        maximum_context_window=1_048_576,
    ),
    "openai/gpt-6-luna": ModelProfile(
        model_id="openai/gpt-6-luna",
        display_name="GPT-6 Luna",
        provider="openrouter",
        runtime="cloud",
        credential_env="OPENROUTER_API_KEY",
        max_tool_turns=min(6, CORTEX_RUNS_MAX_MODEL_TURNS),
        max_tool_calls=min(10, CORTEX_RUNS_MAX_TOOL_CALLS),
        reasoning_options=("none", "low", "medium", "high", "xhigh", "max"),
        default_reasoning="medium",
        supports_encrypted_reasoning=False,
        hosted_capabilities=frozenset(),
        maximum_context_window=1_048_576,
    ),
    "gemini-helium": ModelProfile(
        model_id="gemini-helium",
        display_name="Gemini Helium",
        provider="gemini",
        runtime="cloud",
        credential_env="GEMINI_API_KEY",
        max_tool_turns=min(4, CORTEX_RUNS_MAX_MODEL_TURNS),
        max_tool_calls=min(6, CORTEX_RUNS_MAX_TOOL_CALLS),
        reasoning_options=("minimal", "low", "medium", "high"),
        default_reasoning="medium",
        supports_encrypted_reasoning=True,
        hosted_capabilities=frozenset({"google_search", "google_maps"}),
        maximum_context_window=1_048_576,
    ),
}


ALL_MODEL_PROFILES = CLOUD_MODEL_PROFILES
DEFAULT_APEX_MODEL = "meta/muse-ember-1.1"
DEFAULT_CLOUD_MODEL = DEFAULT_APEX_MODEL


def get_model_profile(model_id: str | None) -> ModelProfile | None:
    return CLOUD_MODEL_PROFILES.get(model_id) if model_id is not None else None


def visible_cloud_models() -> tuple[ModelProfile, ...]:
    return tuple(CLOUD_MODEL_PROFILES.values())


def model_has_credentials(profile: ModelProfile) -> bool:
    if profile.credential_env is None:
        return True
    import os

    return bool(os.getenv(profile.credential_env))


def model_display_label(model_id: str) -> str:
    profile = CLOUD_MODEL_PROFILES.get(model_id)
    return profile.display_name if profile is not None else model_id


def reconcile_cloud_model(model: str) -> str:
    """Return a supported cloud model, falling back to the default cloud model."""
    profile = get_model_profile(model)
    if profile is not None and profile.runtime == "cloud":
        return model
    return DEFAULT_CLOUD_MODEL


def reconcile_model_reasoning(
    model: str,
    reasoning: str | None,
) -> str | None:
    """Keep the reasoning level when supported by the model; otherwise use model default."""
    profile = get_model_profile(model)
    if profile is None or not profile.reasoning_options:
        return None
    if reasoning in profile.reasoning_options:
        return reasoning
    return profile.default_reasoning
