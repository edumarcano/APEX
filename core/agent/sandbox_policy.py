"""DEV_MODE sandbox policy overlay for APEX Agent."""

from __future__ import annotations

from collections.abc import Iterable

from core.agent.capabilities import CapabilityDescriptor
from core.agent.tools import PROJECT_TOOL_NAMES
from core.project_scope import current_access

_SCOPED_TOOLS = frozenset({"get_briefing_history", *PROJECT_TOOL_NAMES})
_SANDBOX_MCP_PREFIXES = ("brave_",)


def is_sandbox_active(*, sandbox_mode: bool, dev_mode: bool) -> bool:
    """Return whether sandbox restrictions apply to the current query."""
    return dev_mode and sandbox_mode


def filter_sandbox_capabilities(
    capabilities: Iterable[CapabilityDescriptor],
) -> list[CapabilityDescriptor]:
    """Return the capability allowlist for sandbox-mode queries."""
    return [
        descriptor
        for descriptor in capabilities
        if is_sandbox_capability_allowed(descriptor.name)
    ]


def is_sandbox_capability_allowed(name: str) -> bool:
    """Return whether a capability name is safe for sandbox-mode queries."""
    if name in _SCOPED_TOOLS:
        return current_access() is not None
    return name == "search_apex_docs" or name.startswith(_SANDBOX_MCP_PREFIXES)
