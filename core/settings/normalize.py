"""Legacy-key normalization, overlay merge, and on-disk mapping helpers."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from core.config_documents import deep_merge
from urllib.parse import urlparse

from core.agent.model_catalog import (
    DEFAULT_APEX_MODEL,
    DEFAULT_LOCAL_MODEL,
    DEFAULT_LOCAL_RUNTIME,
    get_model_profile,
    reconcile_cloud_model,
    reconcile_local_context_window,
    reconcile_local_model,
    reconcile_local_reasoning_mode,
    reconcile_model_reasoning,
)
from core.config import is_dev_mode
from core.settings.models import (
    ActivityReportFolderSettings,
    VALID_AGENT_KEYS,
    VALID_VOICE_ENGINES,
    VALID_VOICE_GENDERS,
    VALID_VOICE_MODES,
    AgentSettings,
    CalendarSettings,
    ContextVaultSettings,
    DesktopSettings,
    DeviceContextSettings,
    FeaturesSettings,
    LocalSettings,
    FootballSettings,
    FootballTeamSettings,
    LlamaCppSettings,
    MicrosoftTodoSettings,
    MarketSettings,
    McpServerEnablementSettings,
    CloudHostedToolsSettings,
    CloudSettings,
    McpServersSettings,
    McpSettings,
    MCP_PROVIDER_IDS,
    ModulesSettings,
    RuntimeSettingsSnapshot,
    SettingsPatch,
    ToolProfile,
    ToolProfilesSettings,
    VoiceSettings,
    ProjectLayout,
    UiSettings,
)

_LOGGER = logging.getLogger(__name__)

_FEATURE_KEYS: frozenset[str] = frozenset(
    {"weather", "sports", "calendar", "market"}
)
_MODULE_KEYS: frozenset[str] = frozenset({"football", "f1"})
EDITABLE_ROOT_KEYS: frozenset[str] = frozenset(
    {
        "user_designation",
        "agent_display_name",
        "features",
        "ui",
        "modules",
        "football",
        "market",
        "calendar",
        "context_vault",
        "ask_apex",
        "tool_profiles",
        "tts_settings",
        "mcp",
        "llama_cpp",
        "microsoft_todo",
        "activity_report_folder",
        "desktop",
        "device_context",
    }
)
_DEFAULT_LLAMA_CPP_HOST = "http://127.0.0.1:8080"
_LLAMA_CPP_FILE_ONLY_KEYS: frozenset[str] = frozenset(
    {
        "idle_unload_timeout_minutes",
        "manual_unload_enabled",
        "request_timeout_seconds",
        "resource_gates",
    }
)
_LOOPBACK_HOSTNAMES: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
_TOOL_PROFILE_ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,79}$", re.IGNORECASE)


@dataclass
class NormalizationIssues:
    """Structured validation diagnostics collected while normalizing a layer."""

    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def recursive_overlay(base: dict[str, Any], overlay: dict[str, Any]) -> dict[str, Any]:
    """Deep-merge ``overlay`` onto ``base``; overlay wins for non-dict values."""
    return deep_merge(base, overlay)


def normalize_layer(
    raw: dict[str, Any],
    *,
    layer_name: str,
    issues: NormalizationIssues | None = None,
) -> dict[str, Any]:
    """
    Normalize one config layer for editable runtime settings.

    Reject retired Agent/provider/runtime fields and warn before dropping
    unknown keys from editable sections.
    """
    if not isinstance(raw, dict):
        _LOGGER.warning("%s root must be a JSON object; ignoring layer.", layer_name)
        return {}

    normalized: dict[str, Any] = {}

    for key, value in raw.items():
        if key not in EDITABLE_ROOT_KEYS:
            if key not in (
                "synthesis",
                "agent_system_prompt",
                "local_agent_system_prompt",
                "cortex_runs",
                "cortex_conversations",
                "gemini",
                "llama_cpp",
            ):
                _LOGGER.warning(
                    "Ignoring unknown config key %r in %s.",
                    key,
                    layer_name,
                )
            continue

        if key == "user_designation":
            if layer_name == "config.json":
                _LOGGER.warning(
                    "Ignoring user_designation in tracked config.json; configure it in config.local.json."
                )
                continue
            designation = _normalize_user_designation(value, layer_name, issues)
            if designation is not None:
                normalized["user_designation"] = designation
        elif key == "agent_display_name":
            if layer_name == "config.json":
                _LOGGER.warning(
                    "Ignoring agent_display_name in tracked config.json; configure it in config.local.json."
                )
                continue
            display_name = _normalize_agent_display_name(value, layer_name, issues)
            if display_name is not None:
                normalized["agent_display_name"] = display_name
        elif key == "ui":
            ui = _normalize_ui(value, issues)
            if ui is not None:
                normalized["ui"] = ui
        elif key == "features":
            normalized["features"] = _normalize_features(
                value, layer_name, issues
            )
        elif key == "modules":
            normalized["modules"] = _normalize_modules(
                value, layer_name, issues
            )
        elif key == "football":
            football = _normalize_football(value, layer_name, issues)
            if football is not None:
                normalized["football"] = football
        elif key == "market":
            market = _normalize_market(value, layer_name, issues)
            if market is not None:
                normalized["market"] = market
        elif key == "calendar":
            calendar = _normalize_calendar(value, layer_name, issues)
            if calendar is not None:
                normalized["calendar"] = calendar
        elif key == "context_vault":
            context_vault = _normalize_context_vault(value, layer_name, issues)
            if context_vault is not None:
                normalized["context_vault"] = context_vault
        elif key == "ask_apex":
            agent_settings = _normalize_agent_settings(value, layer_name, issues)
            if agent_settings:
                normalized["ask_apex"] = agent_settings
        elif key == "tool_profiles":
            tool_profiles = _normalize_tool_profiles(value, layer_name, issues)
            if tool_profiles:
                normalized["tool_profiles"] = tool_profiles
        elif key == "tts_settings":
            tts = _normalize_tts_settings(value, layer_name, issues)
            if tts:
                normalized["tts_settings"] = tts
        elif key == "mcp":
            mcp = _normalize_mcp_settings(value, layer_name, issues)
            if mcp:
                normalized["mcp"] = mcp
        elif key == "llama_cpp":
            llama_cpp = _normalize_llama_cpp(value, layer_name, issues)
            if llama_cpp:
                normalized["llama_cpp"] = llama_cpp
        elif key == "microsoft_todo":
            microsoft_todo = _normalize_microsoft_todo(value, layer_name, issues)
            if microsoft_todo is not None:
                normalized["microsoft_todo"] = microsoft_todo
        elif key == "activity_report_folder":
            report_folder = _normalize_activity_report_folder(value, layer_name, issues)
            if report_folder is not None:
                normalized["activity_report_folder"] = report_folder
        elif key == "desktop":
            desktop = _normalize_desktop(value, issues)
            if desktop is not None:
                normalized["desktop"] = desktop
        elif key == "device_context":
            device_context = _normalize_device_context(value, issues)
            if device_context is not None:
                normalized["device_context"] = device_context

    return normalized


def _normalize_microsoft_todo(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Normalize the intentionally small reminder-list selection setting."""
    if not isinstance(value, dict):
        _record_error(issues, "microsoft_todo must be an object")
        _LOGGER.warning("microsoft_todo in %s must be an object; ignoring.", layer_name)
        return None
    unknown = set(value) - {"reminder_list_id"}
    if unknown:
        _record_warning(issues, "microsoft_todo contains unknown fields")
        _LOGGER.warning("Ignoring unknown microsoft_todo fields in %s.", layer_name)
    if "reminder_list_id" not in value:
        return {}
    list_id = value["reminder_list_id"]
    if not isinstance(list_id, str) or len(list_id) > 512 or (
        list_id and list_id != list_id.strip()
    ):
        _record_error(issues, "microsoft_todo.reminder_list_id is invalid")
        _LOGGER.warning("microsoft_todo.reminder_list_id in %s is invalid; ignoring.", layer_name)
        return {}
    return {"reminder_list_id": list_id}


def _normalize_activity_report_folder(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Normalize the optional activity folder, which is always machine-local."""
    if layer_name != "config.local.json":
        _record_warning(
            issues,
            "activity_report_folder is machine-local and must be configured in config.local.json",
        )
        _LOGGER.warning(
            "Ignoring activity_report_folder in %s; configure it in config.local.json.",
            layer_name,
        )
        return None
    if not isinstance(value, dict):
        _record_error(issues, "activity_report_folder must be an object")
        _LOGGER.warning("activity_report_folder in %s must be an object; ignoring.", layer_name)
        return None

    allowed = {"enabled", "folder_path"}
    for key in value:
        if key not in allowed:
            _record_warning(issues, "activity_report_folder contains unknown fields")
            _LOGGER.warning("Ignoring unknown activity_report_folder field %r in %s.", key, layer_name)

    normalized: dict[str, Any] = {}
    if "enabled" in value:
        enabled = value["enabled"]
        if isinstance(enabled, bool):
            normalized["enabled"] = enabled
        else:
            _record_error(issues, "activity_report_folder.enabled must be a boolean")

    if "folder_path" in value:
        folder_path = value["folder_path"]
        if not isinstance(folder_path, str):
            _record_error(issues, "activity_report_folder.folder_path must be a string")
        else:
            folder_path = folder_path.strip()
            if "\x00" in folder_path:
                _record_error(issues, "activity_report_folder.folder_path must not contain null bytes")
            elif folder_path and not Path(folder_path).is_absolute():
                _record_error(issues, "activity_report_folder.folder_path must be an absolute path")
            elif len(folder_path) > 4096:
                _record_error(issues, "activity_report_folder.folder_path exceeds the maximum length")
            else:
                normalized["folder_path"] = folder_path

    return normalized


def _normalize_ui(
    value: Any, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Validate UI preferences without inserting defaults into overlay layers."""
    if not isinstance(value, dict):
        _record_error(issues, "ui must be an object")
        return None
    normalized = {}
    for key, item in value.items():
        if key == "experience":
            if item in ("classic", "portfolio"):
                normalized[key] = item
            else:
                _record_error(issues, "ui.experience must be classic or portfolio")
        elif key in ("reduced_motion", "show_backdrop"):
            if isinstance(item, bool):
                normalized[key] = item
            else:
                _record_error(issues, f"ui.{key} must be a boolean")
        elif key == "project_layout":
            try:
                layout = ProjectLayout.model_validate(item)
                normalized[key] = layout.model_dump(exclude_unset=True)
            except ValueError:
                _record_error(issues, "ui.project_layout contains invalid preferences")
        else:
            _record_error(issues, f"ui contains unsupported field {key!r}")
    return normalized


def _normalize_desktop(
    value: Any, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Normalize native desktop preferences shared with the shell."""
    if not isinstance(value, dict):
        _record_error(issues, "desktop must be an object")
        return None
    allowed = {"launch_on_startup", "completion_notifications"}
    for key in value:
        if key not in allowed:
            _record_error(issues, f"desktop contains unsupported field {key!r}")
    result: dict[str, Any] = {}
    for key in allowed:
        if key not in value:
            continue
        setting = value[key]
        if type(setting) is not bool:
            _record_error(issues, f"desktop.{key} must be a boolean")
        else:
            result[key] = setting
    return result


def _normalize_device_context(
    value: Any, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Normalize the small, local-only native device-context preference."""
    if not isinstance(value, dict):
        _record_error(issues, "device_context must be an object")
        return None
    allowed = {"location_enabled"}
    for key in value:
        if key not in allowed:
            _record_error(issues, f"device_context contains unsupported field {key!r}")
    result: dict[str, Any] = {}
    if "location_enabled" in value:
        setting = value["location_enabled"]
        if type(setting) is not bool:
            _record_error(issues, "device_context.location_enabled must be a boolean")
        else:
            result["location_enabled"] = setting
    return result


def _normalize_calendar(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Normalize bounded selected calendar identifiers without resolving them."""
    if not isinstance(value, dict):
        _record_error(issues, "calendar must be an object")
        _LOGGER.warning("calendar in %s must be an object; ignoring.", layer_name)
        return None
    unknown = set(value) - {"selected_calendar_ids", "show_calendar_names"}
    if unknown:
        _record_warning(issues, "calendar contains unknown fields")
        _LOGGER.warning("Ignoring unknown calendar fields in %s.", layer_name)
    result: dict[str, Any] = {}
    if "selected_calendar_ids" in value:
        ids = value["selected_calendar_ids"]
        if not isinstance(ids, list) or len(ids) > 25:
            _record_error(issues, "calendar.selected_calendar_ids must contain zero to 25 identifiers")
            return None
        if any(not isinstance(calendar_id, str) or not calendar_id or len(calendar_id) > 512 or calendar_id != calendar_id.strip() for calendar_id in ids):
            _record_error(issues, "calendar.selected_calendar_ids contains an invalid identifier")
            return None
        if len(set(ids)) != len(ids):
            _record_error(issues, "calendar.selected_calendar_ids must be unique")
            return None
        result["selected_calendar_ids"] = ids
    if "show_calendar_names" in value:
        if not isinstance(value["show_calendar_names"], bool):
            _record_error(issues, "calendar.show_calendar_names must be a boolean")
            return None
        result["show_calendar_names"] = value["show_calendar_names"]
    return result


def _normalize_context_vault(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Validate the complete bounded scope selection without resolving records."""
    if not isinstance(value, dict):
        _record_error(issues, "context_vault must be an object")
        return None
    try:
        settings = ContextVaultSettings.model_validate(value)
    except Exception:
        _record_error(issues, "context_vault contains invalid settings")
        _LOGGER.warning("Invalid context_vault settings in %s; ignoring the section.", layer_name)
        return None
    return settings.model_dump(mode="json")


def _normalize_user_designation(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> str | None:
    """Normalize the optional local user designation without exposing its value."""
    if not isinstance(value, str):
        _record_error(issues, "user_designation must be a string")
        _LOGGER.warning(
            "user_designation in %s must be a string; ignoring.", layer_name
        )
        return None

    normalized = " ".join(value.split())
    if len(normalized) > 80:
        _record_error(issues, "user_designation must be at most 80 characters")
        _LOGGER.warning(
            "user_designation in %s exceeds the maximum length; ignoring.",
            layer_name,
        )
        return None
    return normalized


def _normalize_agent_display_name(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> str | None:
    """Normalize the optional local agent display name without exposing its value."""
    if not isinstance(value, str):
        _record_error(issues, "agent_display_name must be a string")
        _LOGGER.warning(
            "agent_display_name in %s must be a string; ignoring.", layer_name
        )
        return None

    normalized = " ".join(value.split())
    if len(normalized) > 80:
        _record_error(issues, "agent_display_name must be at most 80 characters")
        _LOGGER.warning(
            "agent_display_name in %s exceeds the maximum length; ignoring.",
            layer_name,
        )
        return None
    return normalized


def _normalize_football(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Validate the followed-team list as one replaceable value (zero to three teams)."""
    if not isinstance(value, dict):
        _record_error(issues, "football must be a JSON object")
        return None
    teams = value.get("teams")
    if not isinstance(teams, list) or not 0 <= len(teams) <= 3:
        _record_error(issues, "football.teams must contain zero to three teams")
        return None
    if not teams:
        return {"teams": []}
    normalized_teams: list[dict[str, Any]] = []
    team_ids: set[int] = set()
    for team in teams:
        if not isinstance(team, dict):
            _record_error(issues, "football.teams entries must be objects")
            return None
        team_id = team.get("id")
        name = team.get("name")
        if isinstance(team_id, bool) or not isinstance(team_id, int) or team_id <= 0:
            _record_error(issues, "football team id must be a positive integer")
            return None
        if team_id in team_ids:
            _record_error(issues, "football team ids must be unique")
            return None
        if not isinstance(name, str) or not (clean_name := name.strip()) or len(clean_name) > 100:
            _record_error(issues, "football team name must be a non-empty string up to 100 characters")
            return None
        team_ids.add(team_id)
        normalized_teams.append({"id": team_id, "name": clean_name})
    return {"teams": normalized_teams}


_TICKER_SYMBOL_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,9}$")
_MAX_MARKET_SYMBOLS = 8


def _normalize_market(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any] | None:
    """Validate the market ticker list as one replaceable value (zero to eight symbols)."""
    if not isinstance(value, dict):
        _record_error(issues, "market must be a JSON object")
        return None
    symbols = value.get("symbols")
    if not isinstance(symbols, list) or not 0 <= len(symbols) <= _MAX_MARKET_SYMBOLS:
        _record_error(
            issues,
            f"market.symbols must contain zero to {_MAX_MARKET_SYMBOLS} symbols",
        )
        return None
    if not symbols:
        return {"symbols": []}
    normalized_symbols: list[str] = []
    seen: set[str] = set()
    for symbol in symbols:
        if not isinstance(symbol, str):
            _record_error(issues, "market.symbols entries must be strings")
            return None
        candidate = symbol.strip().upper()
        if not candidate:
            _record_error(issues, "market symbol must be a non-empty string")
            return None
        if not _TICKER_SYMBOL_PATTERN.match(candidate):
            _record_error(issues, "market symbol contains invalid characters")
            return None
        if candidate in seen:
            _record_error(issues, "market symbols must be unique")
            return None
        seen.add(candidate)
        normalized_symbols.append(candidate)
    return {"symbols": normalized_symbols}


def _normalize_llama_cpp_host(
    value: Any,
    *,
    layer_name: str,
    issues: NormalizationIssues | None,
) -> str | None:
    """Validate and normalize a loopback llama.cpp router URL."""
    if not isinstance(value, str):
        _record_error(issues, "llama_cpp.host must be a string")
        _LOGGER.warning("llama_cpp.host in %s must be a string; ignoring.", layer_name)
        return None

    candidate = value.strip().rstrip("/")
    if not candidate:
        _record_error(issues, "llama_cpp.host must be a non-empty loopback HTTP URL")
        return None

    try:
        parsed = urlparse(candidate)
        if parsed.scheme != "http":
            _record_error(issues, "llama_cpp.host must use HTTP")
            return None
        if parsed.username or parsed.password:
            _record_error(issues, "llama_cpp.host must not include credentials")
            return None
        if parsed.query or parsed.fragment:
            _record_error(issues, "llama_cpp.host must not include query strings or fragments")
            return None
        if parsed.path not in {"", "/"}:
            _record_error(issues, "llama_cpp.host must not include a path")
            return None

        hostname = (parsed.hostname or "").lower()
        port = parsed.port
    except ValueError:
        _record_error(issues, "llama_cpp.host must be a valid loopback HTTP URL")
        return None

    if hostname not in _LOOPBACK_HOSTNAMES:
        _record_error(
            issues,
            "llama_cpp.host must target a loopback address (127.0.0.1, localhost, or [::1])",
        )
        return None

    if port is None or port < 1 or port > 65535:
        _record_error(issues, "llama_cpp.host must include a valid port")
        return None

    if hostname == "::1":
        return f"http://[::1]:{port}"
    return f"http://{hostname}:{port}"


def _normalize_llama_cpp_path(
    value: Any,
    *,
    field_name: str,
    issues: NormalizationIssues | None,
) -> str | None:
    """Normalize a machine-local filesystem path string without existence checks."""
    if not isinstance(value, str):
        _record_error(issues, f"llama_cpp.{field_name} must be a string")
        return None
    candidate = value.strip()
    if "\x00" in candidate:
        _record_error(issues, f"llama_cpp.{field_name} must not contain null bytes")
        return None
    return candidate


def _normalize_llama_cpp(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any]:
    """Extract editable llama.cpp fields while leaving advanced config file-only."""
    result: dict[str, Any] = {}
    if not isinstance(value, dict):
        if value is not None:
            _record_error(issues, "llama_cpp must be a JSON object")
            _LOGGER.warning('Config key "llama_cpp" in %s must be a JSON object.', layer_name)
        return result

    editable_keys = {
        "enabled",
        "managed",
        "host",
        "executable_path",
        "preset_path",
    }
    for key in value:
        if key not in editable_keys and not (
            layer_name == "config.json" and key in _LLAMA_CPP_FILE_ONLY_KEYS
        ):
            _LOGGER.warning(
                "Ignoring non-editable llama_cpp key %r in %s.",
                key,
                layer_name,
            )

    enabled = value.get("enabled")
    if isinstance(enabled, bool):
        result["enabled"] = enabled
    elif enabled is not None:
        _record_error(issues, "llama_cpp.enabled must be a boolean")

    managed = value.get("managed")
    if isinstance(managed, bool):
        result["managed"] = managed
    elif managed is not None:
        _record_error(issues, "llama_cpp.managed must be a boolean")

    if "host" in value:
        host = _normalize_llama_cpp_host(
            value.get("host"),
            layer_name=layer_name,
            issues=issues,
        )
        if host is not None:
            result["host"] = host

    if "executable_path" in value:
        executable_path = _normalize_llama_cpp_path(
            value.get("executable_path"),
            field_name="executable_path",
            issues=issues,
        )
        if executable_path is not None:
            result["executable_path"] = executable_path

    if "preset_path" in value:
        preset_path = _normalize_llama_cpp_path(
            value.get("preset_path"),
            field_name="preset_path",
            issues=issues,
        )
        if preset_path is not None:
            result["preset_path"] = preset_path

    managed_effective = result.get("managed")
    if managed_effective is True:
        executable = result.get("executable_path")
        preset = result.get("preset_path")
        # When only toggling managed, require both path keys in this layer or
        # leave validation to the merged snapshot below.
        if "executable_path" in value and not (isinstance(executable, str) and executable):
            _record_error(
                issues,
                "llama_cpp.managed requires a non-empty executable_path",
            )
        if "preset_path" in value and not (isinstance(preset, str) and preset):
            _record_error(
                issues,
                "llama_cpp.managed requires a non-empty preset_path",
            )

    return result


def _normalize_mcp_settings(
    value: Any, layer_name: str, issues: NormalizationIssues | None
) -> dict[str, Any]:
    """Extract editable MCP booleans while leaving advanced config file-only."""
    result: dict[str, Any] = {}
    if not isinstance(value, dict):
        if value is not None:
            _record_warning(issues, "mcp must be a JSON object; disabling MCP")
            _LOGGER.warning('Config key "mcp" in %s must be a JSON object.', layer_name)
        return result

    enabled = value.get("enabled")
    if isinstance(enabled, bool):
        result["enabled"] = enabled
    elif enabled is not None:
        _record_warning(issues, "mcp.enabled must be a boolean; disabling MCP")
        _LOGGER.warning("mcp.enabled in %s must be a boolean; disabling.", layer_name)

    servers_raw = value.get("servers")
    if servers_raw is None:
        return result
    if not isinstance(servers_raw, dict):
        _record_warning(
            issues, "mcp.servers must be a JSON object; disabling providers"
        )
        _LOGGER.warning("mcp.servers in %s must be a JSON object.", layer_name)
        return result

    servers: dict[str, dict[str, bool]] = {}
    for provider in MCP_PROVIDER_IDS:
        provider_raw = servers_raw.get(provider)
        if provider_raw is None:
            continue
        if not isinstance(provider_raw, dict):
            _record_warning(
                issues, f"mcp.servers.{provider} must be a JSON object; disabling"
            )
            _LOGGER.warning(
                "mcp.servers.%s in %s must be a JSON object; disabling.",
                provider,
                layer_name,
            )
            continue
        provider_enabled = provider_raw.get("enabled")
        if isinstance(provider_enabled, bool):
            servers[provider] = {"enabled": provider_enabled}
        elif provider_enabled is not None:
            _record_warning(
                issues,
                f"mcp.servers.{provider}.enabled must be a boolean; disabling",
            )
            _LOGGER.warning(
                "mcp.servers.%s.enabled in %s must be a boolean; disabling.",
                provider,
                layer_name,
            )
    if servers:
        result["servers"] = servers
    return result


def _record_error(issues: NormalizationIssues | None, message: str) -> None:
    if issues is not None:
        issues.errors.append(message)


def _record_warning(issues: NormalizationIssues | None, message: str) -> None:
    if issues is not None:
        issues.warnings.append(message)


def _normalize_features(
    value: Any, layer_name: str, errors: NormalizationIssues | None
) -> dict[str, bool]:
    result: dict[str, bool] = {}
    if not isinstance(value, dict):
        if value is not None:
            _record_error(errors, "features must be a JSON object")
            _LOGGER.warning(
                'Config key "features" in %s must be a JSON object.', layer_name
            )
        return result

    for key, raw in value.items():
        if key not in _FEATURE_KEYS:
            _LOGGER.warning(
                "Ignoring unknown feature key %r in %s.", key, layer_name
            )
            continue
        if isinstance(raw, bool):
            result[key] = raw
        elif raw is not None:
            _record_error(errors, f"features.{key} must be a boolean")
            _LOGGER.warning(
                "Feature %r in %s must be a boolean; ignoring invalid value.",
                key,
                layer_name,
            )
    return result


def _normalize_modules(
    value: Any, layer_name: str, errors: NormalizationIssues | None
) -> dict[str, bool]:
    result: dict[str, bool] = {}
    if not isinstance(value, dict):
        if value is not None:
            _record_error(errors, "modules must be a JSON object")
            _LOGGER.warning(
                'Config key "modules" in %s must be a JSON object.', layer_name
            )
        return result

    for key, raw in value.items():
        if key not in _MODULE_KEYS:
            _LOGGER.warning(
                "Ignoring unknown module key %r in %s.", key, layer_name
            )
            continue
        if isinstance(raw, bool):
            result[key] = raw
        elif raw is not None:
            _record_error(errors, f"modules.{key} must be a boolean")
            _LOGGER.warning(
                "Module %r in %s must be a boolean; ignoring invalid value.",
                key,
                layer_name,
            )
    return result


def _saved_model_id(model: str) -> str:
    """Keep saved Gemini selections on Google AI Studio when Flash retires."""
    return "gemini-helium" if model == "gemini-3.7-flash" else model


def _normalize_agent_settings(
    value: Any, layer_name: str, errors: NormalizationIssues | None
) -> dict[str, Any]:
    """Normalize the current v20 APEX Agent settings shape."""
    if not isinstance(value, dict):
        if value is not None:
            _record_error(errors, "ask_apex must be a JSON object")
            _LOGGER.warning(
                'Config key "ask_apex" in %s must be a JSON object.', layer_name
            )
        return {}

    toggles = ("enabled", "sandbox_mode", "allow_project_cloud", "allow_project_search")
    allowed = {*toggles, "selected_model", "cloud", "local"}
    _record_unsupported_agent_fields(value, allowed=allowed, path="ask_apex", layer_name=layer_name, errors=errors)
    result: dict[str, Any] = {}
    for key in toggles:
        if isinstance(value.get(key), bool):
            result[key] = value[key]
        elif value.get(key) is not None:
            _record_error(errors, f"ask_apex.{key} must be a boolean")

    cloud_raw = value.get("cloud")
    local_raw = value.get("local")
    cloud: dict[str, Any] = {}
    if isinstance(cloud_raw, dict):
        raw_model = cloud_raw.get("last_model")
        if isinstance(raw_model, str):
            cloud["last_model"] = reconcile_cloud_model(_saved_model_id(raw_model.strip()))
        raw_effort = cloud_raw.get("effort")
        if isinstance(raw_effort, str):
            effort = reconcile_model_reasoning(cloud.get("last_model", DEFAULT_APEX_MODEL), raw_effort)
            if effort is not None:
                cloud["effort"] = effort
        if isinstance(cloud_raw.get("personal_context_enabled"), bool):
            cloud["personal_context_enabled"] = cloud_raw["personal_context_enabled"]
        hosted = cloud_raw.get("hosted_tools")
        if isinstance(hosted, dict):
            cloud["hosted_tools"] = {key: hosted[key] for key in ("google_search", "google_maps") if isinstance(hosted.get(key), bool)}
    elif cloud_raw is not None:
        _record_error(errors, "ask_apex.cloud must be an object")
    if cloud:
        result["cloud"] = cloud

    local: dict[str, Any] = {}
    if isinstance(local_raw, dict):
        raw_model = local_raw.get("last_model")
        if isinstance(raw_model, str):
            local["last_model"] = reconcile_local_model(raw_model.strip())
        model = local.get("last_model", DEFAULT_LOCAL_MODEL)
        window = local_raw.get("context_window")
        profile = get_model_profile(model)
        if isinstance(window, int) and not isinstance(window, bool):
            local["context_window"] = reconcile_local_context_window(profile.provider if profile else DEFAULT_LOCAL_RUNTIME, model, window)
        reasoning = local_raw.get("reasoning_mode")
        if isinstance(reasoning, str):
            local["reasoning_mode"] = reconcile_local_reasoning_mode(model, reasoning)
        if isinstance(local_raw.get("personal_context_enabled"), bool):
            local["personal_context_enabled"] = local_raw["personal_context_enabled"]
    elif local_raw is not None:
        _record_error(errors, "ask_apex.local must be an object")
    if local:
        result["local"] = local

    selected = value.get("selected_model")
    if isinstance(selected, str):
        selected = _saved_model_id(selected)
        if get_model_profile(selected):
            result["selected_model"] = selected
    return result


def _record_unsupported_agent_fields(
    value: dict[str, Any],
    *,
    allowed: set[str],
    path: str,
    layer_name: str,
    errors: NormalizationIssues | None,
) -> None:
    """Reject stale Agent/provider/runtime keys instead of silently dropping them."""
    local_override = layer_name == "config.local.json"
    for key in sorted(set(value) - allowed):
        if local_override:
            _record_error(
                errors,
                f"unsupported Agent settings format; reset local settings ({path}.{key})",
            )
            _LOGGER.warning(
                "Unsupported Agent settings field %r in %s; reset local settings.",
                f"{path}.{key}",
                layer_name,
            )


def _normalize_tool_profiles(
    value: Any, layer_name: str, errors: NormalizationIssues | None
) -> dict[str, Any]:
    """Normalize saved tool selections and runtime defaults."""
    if not isinstance(value, dict):
        _record_error(errors, "tool_profiles must be a JSON object")
        _LOGGER.warning(
            'Config key "tool_profiles" in %s must be a JSON object.',
            layer_name,
        )
        return {}

    result: dict[str, Any] = {}
    profiles_raw = value.get("custom_profiles", [])
    if profiles_raw is not None:
        if not isinstance(profiles_raw, list):
            _record_error(errors, "tool_profiles.custom_profiles must be a list")
        else:
            profiles: list[dict[str, Any]] = []
            seen_ids: set[str] = set()
            for raw_profile in profiles_raw:
                if not isinstance(raw_profile, dict):
                    _record_error(errors, "tool profile entries must be objects")
                    continue
                profile_id = raw_profile.get("id")
                name = raw_profile.get("name")
                description = raw_profile.get("description", "")
                tool_names = raw_profile.get("tool_names", [])
                if (
                    not isinstance(profile_id, str)
                    or not profile_id.strip()
                    or len(profile_id.strip()) > 80
                    or not _TOOL_PROFILE_ID_PATTERN.fullmatch(profile_id.strip())
                    or not isinstance(name, str)
                    or not name.strip()
                    or len(name.strip()) > 80
                    or not isinstance(description, str)
                    or len(description) > 240
                    or not isinstance(tool_names, list)
                    or not all(isinstance(tool_name, str) for tool_name in tool_names)
                ):
                    _record_error(errors, "tool profile contains invalid fields")
                    continue
                normalized_id = profile_id.strip().lower()
                if normalized_id in seen_ids:
                    _record_error(errors, "tool profile ids must be unique")
                    continue
                seen_ids.add(normalized_id)
                deduped_names = list(
                    dict.fromkeys(
                        tool_name.strip()
                        for tool_name in tool_names
                        if tool_name.strip()
                    )
                )
                profiles.append(
                    ToolProfile(
                        id=normalized_id,
                        name=" ".join(name.split()),
                        description=description.strip(),
                        tool_names=tuple(deduped_names),
                        built_in=False,
                        dynamic=False,
                    ).model_dump()
                )
            result["custom_profiles"] = profiles

    defaults_raw = value.get("default_profile_by_runtime", {})
    if defaults_raw is not None:
        if not isinstance(defaults_raw, dict):
            _record_error(
                errors, "tool_profiles.default_profile_by_runtime must be an object"
            )
        else:
            defaults: dict[str, str] = {}
            for runtime, profile_id in defaults_raw.items():
                if (
                    isinstance(runtime, str)
                    and runtime.strip().lower() in {"cloud", "local"}
                    and isinstance(profile_id, str)
                    and profile_id.strip()
                ):
                    defaults[runtime.strip().lower()] = profile_id.strip().lower()
                else:
                    _record_error(
                        errors,
                        "tool profile defaults must map runtime names to profile IDs",
                    )
            result["default_profile_by_runtime"] = defaults
    return result


def _normalize_tts_settings(
    value: Any, layer_name: str, errors: NormalizationIssues | None
) -> dict[str, Any]:
    result: dict[str, Any] = {}
    if not isinstance(value, dict):
        if value is not None:
            _record_error(errors, "tts_settings must be a JSON object")
            _LOGGER.warning(
                'Config key "tts_settings" in %s must be a JSON object.',
                layer_name,
            )
        return result

    for key, raw in value.items():
        if key == "primary_tts":
            engine = _coerce_engine(raw, layer_name=layer_name, errors=errors)
            if engine is not None:
                result["primary_tts"] = engine
        elif key == "voice_gender":
            gender = _coerce_gender(raw, layer_name=layer_name, errors=errors)
            if gender is not None:
                result["voice_gender"] = gender
        elif key == "voice_mode":
            mode = _coerce_voice_mode(raw, layer_name=layer_name, errors=errors)
            if mode is not None:
                result["voice_mode"] = mode
        else:
            _LOGGER.warning(
                "Ignoring unknown tts_settings key %r in %s.", key, layer_name
            )
    return result


def _coerce_voice_mode(
    raw: Any, *, layer_name: str, errors: NormalizationIssues | None
) -> str | None:
    if not isinstance(raw, str):
        if raw is not None:
            _record_error(errors, "tts_settings.voice_mode must be a string")
            _LOGGER.warning(
                "tts_settings.voice_mode in %s must be a string; ignoring.",
                layer_name,
            )
        return None
    normalized = raw.strip().lower()
    if normalized in VALID_VOICE_MODES:
        return normalized
    _record_error(errors, "tts_settings.voice_mode is not a valid mode")
    _LOGGER.warning(
        "tts_settings.voice_mode=%r in %s is not a valid mode; ignoring.",
        raw,
        layer_name,
    )
    return None


def _coerce_engine(
    raw: Any, *, layer_name: str, errors: NormalizationIssues | None
) -> str | None:
    if not isinstance(raw, str):
        if raw is not None:
            _record_error(errors, "tts_settings.primary_tts must be a string")
            _LOGGER.warning(
                "tts_settings.primary_tts in %s must be a string; ignoring.",
                layer_name,
            )
        return None
    normalized = raw.strip().lower()
    if normalized in VALID_VOICE_ENGINES:
        return normalized
    _record_error(errors, "tts_settings.primary_tts is not a valid engine")
    _LOGGER.warning(
        "tts_settings.primary_tts=%r in %s is not a valid engine; ignoring.",
        raw,
        layer_name,
    )
    return None


def _coerce_gender(
    raw: Any, *, layer_name: str, errors: NormalizationIssues | None
) -> str | None:
    if not isinstance(raw, str):
        if raw is not None:
            _record_error(errors, "tts_settings.voice_gender must be a string")
            _LOGGER.warning(
                "tts_settings.voice_gender in %s must be a string; ignoring.",
                layer_name,
            )
        return None
    normalized = raw.strip().lower()
    if normalized in VALID_VOICE_GENDERS:
        return normalized
    _record_error(errors, "tts_settings.voice_gender is not valid")
    _LOGGER.warning(
        "tts_settings.voice_gender=%r in %s is not valid; ignoring.",
        raw,
        layer_name,
    )
    return None


def snapshot_from_merged(merged: dict[str, Any]) -> RuntimeSettingsSnapshot:
    """Build a validated immutable snapshot from a merged on-disk dict."""
    features_raw = merged.get("features") if isinstance(merged.get("features"), dict) else {}
    modules_raw = merged.get("modules") if isinstance(merged.get("modules"), dict) else {}
    football_raw = merged.get("football") if isinstance(merged.get("football"), dict) else {}
    market_raw = merged.get("market") if isinstance(merged.get("market"), dict) else {}
    calendar_raw = merged.get("calendar") if isinstance(merged.get("calendar"), dict) else {}
    context_vault_raw = merged.get("context_vault") if isinstance(merged.get("context_vault"), dict) else {}
    agent_settings_raw = merged.get("ask_apex") if isinstance(merged.get("ask_apex"), dict) else {}
    tool_profiles_raw = (
        merged.get("tool_profiles")
        if isinstance(merged.get("tool_profiles"), dict)
        else {}
    )
    agent_settings = _normalize_agent_settings(agent_settings_raw, layer_name="snapshot", errors=None)
    tts = merged.get("tts_settings") if isinstance(merged.get("tts_settings"), dict) else {}
    mcp_raw = merged.get("mcp") if isinstance(merged.get("mcp"), dict) else {}
    mcp_servers_raw = (
        mcp_raw.get("servers") if isinstance(mcp_raw.get("servers"), dict) else {}
    )

    features = FeaturesSettings(
        weather=bool(features_raw.get("weather", False)),
        sports=bool(features_raw.get("sports", False)),
        calendar=bool(features_raw.get("calendar", False)),
        market=bool(features_raw.get("market", False)),
    )
    modules = ModulesSettings(
        football=bool(modules_raw.get("football", False)),
        f1=bool(modules_raw.get("f1", False)),
    )
    football = FootballSettings(
        teams=tuple(
            FootballTeamSettings.model_validate(team)
            for team in football_raw.get("teams", [])
            if isinstance(team, dict)
        )
    )
    market = MarketSettings(
        symbols=tuple(
            symbol.strip().upper()
            for symbol in market_raw.get("symbols", [])
            if isinstance(symbol, str) and symbol.strip()
        )
    )
    selected_calendar_ids = calendar_raw.get("selected_calendar_ids", ["primary"])
    if not isinstance(selected_calendar_ids, list):
        selected_calendar_ids = ["primary"]
    try:
        calendar = CalendarSettings(
            selected_calendar_ids=tuple(selected_calendar_ids),
            show_calendar_names=calendar_raw.get("show_calendar_names", True),
        )
    except ValueError:
        calendar = CalendarSettings()
    try:
        context_vault = ContextVaultSettings.model_validate(context_vault_raw)
    except Exception:
        context_vault = ContextVaultSettings()
    agent_settings_snapshot = AgentSettings.model_validate(agent_settings)
    custom_profiles: list[ToolProfile] = []
    for raw_profile in tool_profiles_raw.get("custom_profiles", []):
        if not isinstance(raw_profile, dict):
            continue
        try:
            profile = ToolProfile.model_validate(raw_profile)
        except Exception:
            continue
        if profile.built_in:
            profile = profile.model_copy(update={"built_in": False, "dynamic": False})
        custom_profiles.append(
            profile.model_copy(
                update={
                    "tool_names": tuple(
                        dict.fromkeys(
                            name.strip()
                            for name in profile.tool_names
                            if name.strip()
                        )
                    )
                }
            )
        )
    defaults_raw = tool_profiles_raw.get("default_profile_by_runtime", {})
    default_profile_by_runtime = (
        {
            str(runtime).strip().lower(): str(profile_id).strip().lower()
            for runtime, profile_id in defaults_raw.items()
            if str(runtime).strip().lower() in {"cloud", "local"} and str(profile_id).strip()
        }
        if isinstance(defaults_raw, dict)
        else {}
    )
    tool_profiles = ToolProfilesSettings(
        custom_profiles=tuple(custom_profiles),
        default_profile_by_runtime=default_profile_by_runtime,
    )
    engine = tts.get("primary_tts", "pyttsx3")
    if engine not in VALID_VOICE_ENGINES:
        engine = "pyttsx3"
    gender = tts.get("voice_gender", "female")
    if gender not in VALID_VOICE_GENDERS:
        gender = "female"
    voice_mode = tts.get("voice_mode", "automatic")
    if voice_mode not in VALID_VOICE_MODES:
        voice_mode = "automatic"
    voice = VoiceSettings(
        engine=engine,  # type: ignore[arg-type]
        gender=gender,  # type: ignore[arg-type]
        mode=voice_mode,  # type: ignore[arg-type]
    )
    mcp = McpSettings(
        enabled=bool(mcp_raw.get("enabled", False)),
        servers=McpServersSettings(
            **{
                provider: McpServerEnablementSettings(
                    enabled=bool(
                        mcp_servers_raw.get(provider, {}).get("enabled", False)
                    )
                )
                for provider in MCP_PROVIDER_IDS
                if isinstance(mcp_servers_raw.get(provider, {}), dict)
            }
        ),
    )
    llama_cpp_raw = (
        merged.get("llama_cpp") if isinstance(merged.get("llama_cpp"), dict) else {}
    )
    llama_host = llama_cpp_raw.get("host", _DEFAULT_LLAMA_CPP_HOST)
    if not isinstance(llama_host, str) or not llama_host.strip():
        llama_host = _DEFAULT_LLAMA_CPP_HOST
    else:
        llama_host = llama_host.strip().rstrip("/")
    executable_path = llama_cpp_raw.get("executable_path", "")
    if not isinstance(executable_path, str):
        executable_path = ""
    else:
        executable_path = executable_path.strip()
    preset_path = llama_cpp_raw.get("preset_path", "")
    if not isinstance(preset_path, str):
        preset_path = ""
    else:
        preset_path = preset_path.strip()
    managed = bool(llama_cpp_raw.get("managed", False))
    if managed and (not executable_path or not preset_path):
        _LOGGER.warning(
            "llama_cpp.managed requires executable_path and preset_path; "
            "treating managed as false."
        )
        managed = False
    llama_cpp = LlamaCppSettings(
        enabled=bool(llama_cpp_raw.get("enabled", False)),
        managed=managed,
        host=llama_host,
        executable_path=executable_path,
        preset_path=preset_path,
    )
    microsoft_todo_raw = (
        merged.get("microsoft_todo")
        if isinstance(merged.get("microsoft_todo"), dict)
        else {}
    )
    reminder_list_id = microsoft_todo_raw.get("reminder_list_id", "")
    if (
        not isinstance(reminder_list_id, str)
        or len(reminder_list_id) > 512
        or (reminder_list_id and reminder_list_id != reminder_list_id.strip())
    ):
        reminder_list_id = ""
    microsoft_todo = MicrosoftTodoSettings(reminder_list_id=reminder_list_id)
    activity_report_folder_raw = (
        merged.get("activity_report_folder")
        if isinstance(merged.get("activity_report_folder"), dict)
        else {}
    )
    activity_report_folder = ActivityReportFolderSettings(
        enabled=bool(activity_report_folder_raw.get("enabled", False)),
        folder_path=(
            activity_report_folder_raw.get("folder_path", "")
            if isinstance(activity_report_folder_raw.get("folder_path", ""), str)
            else ""
        ),
    )
    desktop_raw = merged.get("desktop") if isinstance(merged.get("desktop"), dict) else {}
    desktop = DesktopSettings.model_validate(desktop_raw)
    device_context_raw = merged.get("device_context") if isinstance(merged.get("device_context"), dict) else {}
    device_context = DeviceContextSettings.model_validate(device_context_raw)
    return RuntimeSettingsSnapshot(
        ui=UiSettings.model_validate(merged.get("ui", {})),
        user_designation=(
            merged.get("user_designation", "")
            if isinstance(merged.get("user_designation", ""), str)
            else ""
        ),
        agent_display_name=(
            merged.get("agent_display_name", "")
            if isinstance(merged.get("agent_display_name", ""), str)
            else ""
        ),
        features=features,
        modules=modules,
        football=football,
        market=market,
        calendar=calendar,
        context_vault=context_vault,
        ask_apex=agent_settings_snapshot,
        tool_profiles=tool_profiles,
        voice=voice,
        mcp=mcp,
        llama_cpp=llama_cpp,
        microsoft_todo=microsoft_todo,
        activity_report_folder=activity_report_folder,
        desktop=desktop,
        device_context=device_context,
    )


def patch_to_ondisk(patch: SettingsPatch) -> dict[str, Any]:
    """Map a logical SettingsPatch onto on-disk key structure (dirty fields only)."""
    ondisk: dict[str, Any] = {}
    if patch.ui is not None:
        ui = patch.ui.model_dump(exclude_none=True, exclude_unset=True)
        if ui.get("project_layout") == {}:
            del ui["project_layout"]
        if ui:
            ondisk["ui"] = ui
    if patch.user_designation is not None:
        ondisk["user_designation"] = " ".join(patch.user_designation.split())
    if patch.agent_display_name is not None:
        ondisk["agent_display_name"] = " ".join(patch.agent_display_name.split())
    if patch.features is not None:
        features = {
            key: value
            for key, value in patch.features.model_dump(exclude_none=True).items()
        }
        if features:
            ondisk["features"] = features
    if patch.modules is not None:
        modules = {
            key: value
            for key, value in patch.modules.model_dump(exclude_none=True).items()
        }
        if modules:
            ondisk["modules"] = modules
    if patch.football is not None and patch.football.teams is not None:
        ondisk["football"] = {
            "teams": [
                {"id": team.id, "name": team.name}
                for team in patch.football.teams
            ]
        }
    if patch.market is not None and patch.market.symbols is not None:
        ondisk["market"] = {
            "symbols": [symbol.strip().upper() for symbol in patch.market.symbols if symbol.strip()]
        }
    if patch.calendar is not None:
        calendar: dict[str, Any] = {}
        if patch.calendar.selected_calendar_ids is not None:
            calendar["selected_calendar_ids"] = list(patch.calendar.selected_calendar_ids)
        if patch.calendar.show_calendar_names is not None:
            calendar["show_calendar_names"] = patch.calendar.show_calendar_names
        if calendar:
            ondisk["calendar"] = calendar
    if patch.context_vault is not None:
        context_vault = patch.context_vault.model_dump(exclude_none=True, mode="json")
        if context_vault:
            ondisk["context_vault"] = context_vault
    if patch.ask_apex is not None:
        agent_settings_payload: dict[str, Any] = {}
        agent_settings_patch = patch.ask_apex.model_dump(exclude_none=True)
        agent_settings_payload.update(agent_settings_patch)
        if agent_settings_payload:
            ondisk["ask_apex"] = agent_settings_payload
    if patch.tool_profiles is not None:
        tool_profiles: dict[str, Any] = {}
        if patch.tool_profiles.custom_profiles is not None:
            serialized_profiles: list[dict[str, Any]] = []
            for profile in patch.tool_profiles.custom_profiles:
                serialized = profile.model_dump()
                serialized["tool_names"] = list(profile.tool_names)
                serialized_profiles.append(serialized)
            tool_profiles["custom_profiles"] = serialized_profiles
        if patch.tool_profiles.default_profile_by_runtime is not None:
            tool_profiles["default_profile_by_runtime"] = {
                runtime.strip().lower(): profile_id.strip().lower()
                for runtime, profile_id in patch.tool_profiles.default_profile_by_runtime.items()
            }
        if tool_profiles:
            ondisk["tool_profiles"] = tool_profiles
    if patch.voice is not None:
        tts: dict[str, Any] = {}
        if patch.voice.engine is not None:
            tts["primary_tts"] = patch.voice.engine
        if patch.voice.gender is not None:
            tts["voice_gender"] = patch.voice.gender
        if patch.voice.mode is not None:
            tts["voice_mode"] = patch.voice.mode
        if tts:
            ondisk["tts_settings"] = tts
    if patch.mcp is not None:
        mcp: dict[str, Any] = {}
        if patch.mcp.enabled is not None:
            mcp["enabled"] = patch.mcp.enabled
        if patch.mcp.servers is not None:
            servers: dict[str, Any] = {}
            for provider, provider_patch in patch.mcp.servers:
                if provider_patch is not None and provider_patch.enabled is not None:
                    servers[provider] = {"enabled": provider_patch.enabled}
            if servers:
                mcp["servers"] = servers
        if mcp:
            ondisk["mcp"] = mcp
    if patch.llama_cpp is not None:
        llama_cpp: dict[str, Any] = {}
        if patch.llama_cpp.enabled is not None:
            llama_cpp["enabled"] = patch.llama_cpp.enabled
        if patch.llama_cpp.managed is not None:
            llama_cpp["managed"] = patch.llama_cpp.managed
        if patch.llama_cpp.host is not None:
            llama_cpp["host"] = patch.llama_cpp.host
        if patch.llama_cpp.executable_path is not None:
            llama_cpp["executable_path"] = patch.llama_cpp.executable_path
        if patch.llama_cpp.preset_path is not None:
            llama_cpp["preset_path"] = patch.llama_cpp.preset_path
        if llama_cpp:
            ondisk["llama_cpp"] = llama_cpp
    if patch.microsoft_todo is not None and patch.microsoft_todo.reminder_list_id is not None:
        ondisk["microsoft_todo"] = {
            "reminder_list_id": patch.microsoft_todo.reminder_list_id,
        }
    if patch.activity_report_folder is not None:
        activity_report_folder = patch.activity_report_folder.model_dump(exclude_none=True)
        if activity_report_folder:
            ondisk["activity_report_folder"] = activity_report_folder
    if patch.desktop is not None:
        desktop = patch.desktop.model_dump(exclude_none=True)
        if desktop:
            ondisk["desktop"] = desktop
    if patch.device_context is not None:
        device_context = patch.device_context.model_dump(exclude_none=True)
        if device_context:
            ondisk["device_context"] = device_context
    return ondisk
