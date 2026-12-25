"""Built-in and settings-backed tool profiles for Cortex selection."""

from __future__ import annotations

from core.settings import get_settings_store
from core.settings.models import ToolProfile


def _profile(
    profile_id: str,
    name: str,
    description: str,
    tool_names: tuple[str, ...] = (),
    *,
    dynamic: bool = False,
) -> ToolProfile:
    return ToolProfile(
        id=profile_id,
        name=name,
        description=description,
        tool_names=tool_names,
        built_in=True,
        dynamic=dynamic,
    )


BUILT_IN_TOOL_PROFILES: tuple[ToolProfile, ...] = (
    _profile(
        "no_tools",
        "No APEX Tools",
        "Attach no APEX-managed or MCP tool schemas to this turn.",
    ),
    _profile(
        "all_allowed",
        "All APEX Tools",
        "Expose every APEX-managed or MCP tool currently allowed and available to this Agent.",
        dynamic=True,
    ),
    _profile(
        "research",
        "Research",
        "Public web search and read-only GitHub research tools when connected.",
        (
            "brave_brave_web_search",
            "brave_brave_news_search",
            "github_search_repositories",
            "github_get_file_contents",
            "github_search_code",
            "github_list_issues",
            "github_issue_read",
            "github_list_pull_requests",
            "github_pull_request_read",
            "search_apex_docs",
        ),
    ),
)

_BUILT_IN_BY_ID = {profile.id: profile for profile in BUILT_IN_TOOL_PROFILES}


def _custom_profiles() -> tuple[ToolProfile, ...]:
    try:
        snapshot = get_settings_store().get_snapshot()
        profiles = getattr(snapshot, "tool_profiles", None)
        custom = getattr(profiles, "custom_profiles", ())
        return tuple(profile for profile in custom if isinstance(profile, ToolProfile))
    except Exception:
        return ()


def list_tool_profiles() -> list[ToolProfile]:
    """Return built-ins followed by persisted custom profiles."""
    profiles = list(BUILT_IN_TOOL_PROFILES)
    profiles.extend(
        profile
        for profile in _custom_profiles()
        if profile.id not in _BUILT_IN_BY_ID
    )
    # Omit retired or disabled tools from discovery without rewriting saved selections.
    from core.agent.tools import PROJECT_TOOL_NAMES
    from core.project_scope import current_access

    hidden = {
        "get_briefing_history", "search_gmail", "get_gmail_message", "get_active_reminders",
        "get_weather_forecast", "get_f1_driver_standings", "get_f1_season_calendar",
        "search_activity_reports", "get_activity_report", "remember_personal_context",
        "list_microsoft_todo_lists", "list_microsoft_todo_tasks", "create_microsoft_todo_task",
        "update_microsoft_todo_task", "complete_microsoft_todo_task",
        "reopen_microsoft_todo_task", "delete_microsoft_todo_task",
    }
    if current_access() is None:
        hidden.update(PROJECT_TOOL_NAMES)
    if not get_settings_store().get_snapshot().features.calendar:
        hidden.add("get_upcoming_calendar_events")
    return [
        profile.model_copy(update={
            "tool_names": tuple(
                name for name in profile.tool_names
                if name.strip() not in hidden and not name.strip().startswith("alphavantage_")
            )
        })
        for profile in profiles
    ]


def get_tool_profile(profile_id: str | None) -> ToolProfile | None:
    """Resolve a built-in or persisted profile by stable ID."""
    if not profile_id:
        return None
    normalized = profile_id.strip().lower()
    if normalized in _BUILT_IN_BY_ID:
        return _BUILT_IN_BY_ID[normalized]
    return next(
        (profile for profile in _custom_profiles() if profile.id == normalized),
        None,
    )


def default_profile_for_runtime(runtime: str) -> ToolProfile:
    """Return the configured default for a cloud or local model runtime."""
    try:
        snapshot = get_settings_store().get_snapshot()
        defaults = getattr(
            getattr(snapshot, "tool_profiles", None),
            "default_profile_by_runtime",
            {},
        )
        configured_id = defaults.get(runtime) if isinstance(defaults, dict) else None
        configured = get_tool_profile(configured_id)
        if configured is not None:
            return configured
        if configured_id:
            return _BUILT_IN_BY_ID["no_tools"]
    except Exception:
        return _BUILT_IN_BY_ID["no_tools"]
    if runtime == "local":
        return _BUILT_IN_BY_ID["no_tools"]
    return _BUILT_IN_BY_ID["all_allowed"]


def resolve_profile_names(
    profile_id: str,
    *,
    available_names: set[str] | None = None,
) -> list[str]:
    """Return stable names represented by a profile.

    ``All APEX Tools`` is intentionally dynamic.  Custom and other built-in
    profiles retain explicit names so newly discovered MCP tools do not become
    selected implicitly.
    """
    profile = get_tool_profile(profile_id)
    if profile is None:
        return []
    if profile.dynamic:
        names = sorted(available_names if available_names is not None else ())
    else:
        names = list(profile.tool_names)
    return list(dict.fromkeys(name.strip() for name in names if name.strip()))
