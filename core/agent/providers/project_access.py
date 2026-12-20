"""Recheck project authority when preparing and sending model requests."""

from core.agent.capabilities import CapabilityDescriptor
from core.project_scope import current_access
from core.settings import get_settings_store


def model_tools(
    runtime: str,
    tools: list[CapabilityDescriptor],
    hosted: frozenset[str] = frozenset(),
) -> tuple[list[CapabilityDescriptor], frozenset[str]]:
    access = current_access()
    if access is None:
        return tools, hosted
    access.require_model(runtime)
    search = (bool(hosted) or any(t.origin == "mcp" for t in tools)) and access.search_allowed()
    if hosted and search:
        enabled = get_settings_store().get_snapshot().ask_apex.cloud.hosted_tools
        hosted = frozenset(name for name in hosted if getattr(enabled, name, False))
    return [
        tool for tool in tools
        if tool.risk == "read" and (tool.origin != "mcp" or search)
    ], hosted if search else frozenset()


def require_model_attempt(
    runtime: str,
    tools: list[CapabilityDescriptor],
    hosted: frozenset[str] = frozenset(),
) -> None:
    # A retry reuses an already serialized payload. Reject stale declarations.
    allowed, grounding = model_tools(runtime, tools, hosted)
    if len(allowed) != len(tools) or grounding != hosted:
        raise PermissionError("Project tool access changed.")
