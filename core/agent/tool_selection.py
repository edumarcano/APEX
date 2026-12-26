"""Intersect inherited conversation restrictions with server-admitted project reads."""

from dataclasses import dataclass

from core.agent.capabilities import CapabilityDescriptor, list_agent_capabilities
from core.agent.tool_schemas import descriptor_to_openai_schema, estimate_json_tokens
from core.agent.types import ToolSelectionDiagnostics, ToolSelectionFailure
from core.conversations.models import ConversationDetail, saved_tool_names
from core.settings import get_settings_store

_ALIASES = {
    "list_portfolio_projects": "list_projects",
    "get_project_desk": "read_desk",
    "search_project_library": "search_library",
    "get_project_item": "read_item",
    "get_project_activity": "read_activity",
}


@dataclass(frozen=True, slots=True)
class ResolvedToolSelection:
    descriptors: tuple[CapabilityDescriptor, ...]
    diagnostics: ToolSelectionDiagnostics


def _profile_names(profile_id: str) -> set[str] | None:
    profile_id = profile_id.strip().lower()
    if profile_id == "all_allowed":
        return None
    if profile_id in ("", "no_tools", "research"):
        return set()
    profiles = get_settings_store().get_snapshot().tool_profiles.custom_profiles
    matches = [profile for profile in profiles if profile.id == profile_id]
    if len(matches) != 1:
        return set()
    return {_ALIASES.get(name, name) for name in matches[0].tool_names}


def _intersect(selected: list[str] | None, allowed: set[str]) -> list[str]:
    if selected is None:
        return sorted(allowed)
    return [name for name in selected if _ALIASES.get(name, name) in allowed]


def inherited_tool_restrictions(detail: ConversationDetail) -> tuple[list[str] | None, str | None]:
    """Apply every saved restriction, even when the caller starts another root."""
    selected = detail.selected_tool_names
    primary = detail.tool_profile_id
    others = set()
    for message in detail.messages:
        metadata = message.request_metadata or {}
        names = metadata.get("selected_tool_names")
        if names is not None:
            names = saved_tool_names(names)
            if selected is None:
                selected = names
            else:
                selected = _intersect(selected, {_ALIASES.get(name, name) for name in names})
        profile = metadata.get("tool_profile_id")
        if profile is not None:
            if not isinstance(profile, str):
                return [], None
            if primary is None:
                primary = profile
            elif profile != primary:
                others.add(profile)

    # The query carries one profile. Fold the others into its explicit selection.
    for profile in others:
        allowed = _profile_names(profile)
        if allowed is not None:
            selected = _intersect(selected, allowed)
    return selected, primary


def resolve_selected_tools(
    agent_key: str = "apex",
    selected_tool_names: list[str] | None = None,
    *,
    tool_profile_id: str | None = None,
) -> ResolvedToolSelection:
    available = list_agent_capabilities() if agent_key == "apex" else []
    if available and tool_profile_id is not None:
        permitted = _profile_names(tool_profile_id)
        if permitted is not None:
            available = [tool for tool in available if tool.name in permitted]
    if selected_tool_names is not None:
        inherited = {_ALIASES.get(name, name) for name in selected_tool_names}
        available = [tool for tool in available if tool.name in inherited]
    names = [tool.name for tool in available]
    rejected = [
        name for name in selected_tool_names or [] if _ALIASES.get(name, name) not in names
    ]
    schemas = [descriptor_to_openai_schema(tool) for tool in available]
    return ResolvedToolSelection(
        descriptors=tuple(available),
        diagnostics=ToolSelectionDiagnostics(
            requested_tool_names=names if selected_tool_names is None else selected_tool_names,
            offered_tool_names=names,
            rejected_tool_names=rejected,
            rejected_tools=[
                ToolSelectionFailure(name=name, code="policy", reason="Outside the permitted project reads.")
                for name in rejected
            ],
            selected_schema_tokens=estimate_json_tokens(schemas) if schemas else 0,
            active_profile_id=tool_profile_id,
        ),
    )
