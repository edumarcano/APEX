"""Intersect inherited conversation restrictions with server-admitted project reads."""

from dataclasses import dataclass

from core.agent.capabilities import CapabilityDescriptor, list_agent_capabilities
from core.agent.tool_schemas import descriptor_to_openai_schema, estimate_json_tokens
from core.agent.types import ToolSelectionDiagnostics, ToolSelectionFailure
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


def resolve_selected_tools(
    agent_key: str = "apex",
    selected_tool_names: list[str] | None = None,
    *,
    tool_profile_id: str | None = None,
) -> ResolvedToolSelection:
    available = list_agent_capabilities() if agent_key == "apex" else []
    profile_id = tool_profile_id.strip().lower() if tool_profile_id is not None else None
    if available and profile_id not in (None, "all_allowed"):
        permitted: set[str] = set()
        if profile_id not in ("", "no_tools", "research"):
            profiles = get_settings_store().get_snapshot().tool_profiles.custom_profiles
            matches = [profile for profile in profiles if profile.id == profile_id]
            if len(matches) == 1:
                permitted = {_ALIASES.get(name, name) for name in matches[0].tool_names}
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
