import logging
from typing import Any

from core.portfolio.lynx import PROJECT_TOOLS, cited_content
from core.project_scope import current_access
from core.agent.capabilities import (
    CapabilityDescriptor,
    CapabilityError,
    CapabilityErrorCategory,
    register_capability,
)

_LOGGER = logging.getLogger(__name__)

_NATIVE_TIMEOUT_SECONDS = 30.0
_NATIVE_MAX_OUTPUT_CHARS = 8_000


PROJECT_TOOL_NAMES = tuple(PROJECT_TOOLS)


def allowed_read(access, name: str) -> bool:
    if name == "notion_memory":
        return bool(access.memory_root())
    if access.scope.kind == "general":
        return name == "search_thoughts"
    return name != ("read_desk" if access.workspace else "search_thoughts")


def _project_handler(name: str):
    handler = PROJECT_TOOLS[name].handler

    def read(**arguments: str) -> Any:
        access = current_access()
        if access is None:
            raise CapabilityError(CapabilityErrorCategory.UNAVAILABLE, "Project scope required.")
        try:
            access.require_model("cloud", verify_sources=False)
            if not allowed_read(access, name):
                raise PermissionError
            target = arguments.get("project_id")
            if target is not None and access.scope.project_id not in (None, target):
                raise PermissionError
            root = access.memory_root() if name == "notion_memory" else None
            result = handler(access, **arguments)
            if name == "notion_memory" and result.get("items"):
                if not root or access.memory_root() != root:
                    raise PermissionError
                def verify_memory():
                    if access.memory_root() != root:
                        return False
                    if arguments.get("page_id"):
                        return handler(access, **arguments) == result
                    import os
                    from core.portfolio.notion_client import NotionClient
                    client = NotionClient(os.getenv("APEX_NOTION_TOKEN", ""))
                    return client.verify_titles(root, result["items"]) and access.memory_root() == root

                access.guard(verify_memory)
            elif access.workspace and name != "notion_memory":
                expected = cited_content(result)
                access.guard(lambda: cited_content(handler(access, **arguments)) == expected)
            if name == "list_projects":
                access.record_contributors(row["project_id"] for row in result.get("projects", []))
            elif target is not None:
                access.record_contributors([target])
            access.require_model("cloud", verify_sources=False)
            return result
        except PermissionError as exc:
            raise CapabilityError(CapabilityErrorCategory.UNAVAILABLE, "Project unavailable.") from exc

    return read


_PROJECT_HANDLERS = {name: _project_handler(name) for name in PROJECT_TOOLS}


def project_descriptor(name: str) -> CapabilityDescriptor:
    tool = PROJECT_TOOLS[name]
    return CapabilityDescriptor(
        name=name, title=tool.title, description=tool.description, input_schema=tool.input_schema,
        origin="native", risk="read", expose_to_agent=True, expose_to_mcp_server=False,
        expose_to_client_display=False, timeout_seconds=_NATIVE_TIMEOUT_SECONDS,
        max_output_chars=_NATIVE_MAX_OUTPUT_CHARS,
    ).model_copy(deep=True)


def is_project_read(descriptor: CapabilityDescriptor, handler: Any) -> bool:
    return (
        descriptor.name in _PROJECT_HANDLERS
        and handler is _PROJECT_HANDLERS[descriptor.name]
        and descriptor == project_descriptor(descriptor.name)
    )


def search_apex_docs(query: str) -> dict[str, Any]:
    """Search the bounded local APEX documentation corpus."""
    try:
        from core.retrieval import get_retrieval_service
        from core.retrieval.docs import search_documentation

        return search_documentation(query, get_retrieval_service())
    except Exception:
        _LOGGER.warning("Agent tool unavailable: tool=search_apex_docs")
        return {"error": "APEX documentation search unavailable."}


def get_upcoming_calendar_events(days: int = 14) -> dict[str, Any]:
    """Retrieve upcoming Google Calendar events for Agent requests.

    Queries the Runtime Settings-selected Google calendars through the same
    bounded path used by telemetry collection.

    Args:
        days: Number of days into the future to query. Must be between 1 and
            14 inclusive. Values outside this range are clamped. Defaults to 14.

    Returns:
        dict: On success, a payload with ``days_queried`` (int) and ``events``
            (list of dicts, each containing ``summary`` and ``start``). On
            authentication failure, ``{"error": "Calendar authentication failed
            or Google Workspace service is offline."}``. On other failures,
            ``{"error": "Calendar data unavailable."}``.
    """
    days = max(1, min(14, days))
    from core.config import DEMO_MODE
    from core.settings import get_settings_store

    snapshot = get_settings_store().get_snapshot()
    if not snapshot.features.calendar:
        raise CapabilityError(CapabilityErrorCategory.UNAVAILABLE, "Calendar is disabled.")
    settings = snapshot.calendar
    if not settings.selected_calendar_ids:
        return {"days_queried": days, "events": [], "selected_calendar_count": 0}

    try:
        from clients.google_auth import get_service

        service = object() if DEMO_MODE else get_service("calendar", "v3")
        if not service:
            return {
                "error": (
                    "Calendar authentication failed or Google Workspace "
                    "service is offline."
                )
            }
    except Exception:
        return {
            "error": (
                "Calendar authentication failed or Google Workspace "
                "service is offline."
            )
        }

    try:
        from clients.calendar_client import fetch_selected_calendar_events

        fetched = fetch_selected_calendar_events(
            service,
            calendar_ids=settings.selected_calendar_ids,
            days=days,
            show_calendar_names=settings.show_calendar_names,
        )
        if fetched.successful_calendar_count == 0 and fetched.failed_calendar_count:
            return {"error": "Calendar data unavailable."}
        return {
            "days_queried": days,
            "events": fetched.events[:100],
            "selected_calendar_count": fetched.selected_calendar_count,
            "successful_calendar_count": fetched.successful_calendar_count,
            "failed_calendar_count": fetched.failed_calendar_count,
        }
    except Exception as exc:
        _LOGGER.warning(
            "Agent tool unavailable: tool=get_upcoming_calendar_events error_type=%s",
            type(exc).__name__,
        )
        return {"error": "Calendar data unavailable."}


def register_native_capabilities() -> None:
    """Register the built-in read-only Agent capabilities when absent."""
    from core.agent.capabilities import _ensure_native_capabilities_loaded

    _ensure_native_capabilities_loaded()


def _register_native_capabilities() -> None:
    for name, handler in _PROJECT_HANDLERS.items():
        register_capability(project_descriptor(name), handler)
