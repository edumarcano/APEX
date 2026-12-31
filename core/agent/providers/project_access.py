"""Recheck project authority when preparing and sending model requests."""

from collections.abc import Callable

from core.agent.capabilities import CapabilityDescriptor, list_agent_capabilities
from core.project_scope import current_access


def model_tools(
    runtime: str,
    tools: list[CapabilityDescriptor],
    hosted: frozenset[str] = frozenset(),
) -> tuple[list[CapabilityDescriptor], frozenset[str]]:
    access = current_access()
    if access is None:
        return [], frozenset()
    access.require_model(runtime, verify_sources=False)
    if not tools:
        return [], frozenset()
    return [tool for tool in list_agent_capabilities() if tool in tools], frozenset()


def require_model_attempt(
    runtime: str,
    tools: list[CapabilityDescriptor],
    hosted: frozenset[str] = frozenset(),
) -> None:
    # A retry reuses an already serialized payload. Reject stale declarations.
    allowed, grounding = model_tools(runtime, tools, hosted)
    if allowed != tools or grounding != hosted:
        raise PermissionError("Project tool access changed.")


def bind_model_attempt(runtime: str, tools: list[CapabilityDescriptor]) -> Callable[[], None]:
    """Pin even tool-free serialized requests to the access that produced them."""
    admitted = current_access()

    def check() -> None:
        if current_access() is not admitted:
            raise PermissionError("Project scope changed.")
        if admitted is not None:
            admitted.require_model(runtime)
        require_model_attempt(runtime, tools)

    return check
