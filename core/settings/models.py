"""Typed models for editable runtime settings."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from core.agent.model_catalog import (
    DEFAULT_APEX_MODEL,
    DEFAULT_LOCAL_MODEL,
    get_model_profile,
)
from core.agent.providers.llama_cpp_models import LLAMA_CPP_RUNTIME_CONFIGS
from core.agent.types import LocalReasoningMode

AgentKey = Literal["apex"]
CloudProvider = Literal["gemini", "openrouter"]
LocalRuntime = Literal["llama_cpp"]
AgentRuntime = Literal["cloud", "local"]
CloudEffort = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]
VoiceEngine = Literal["google", "pyttsx3", "kokoro"]
VoiceGender = Literal["male", "female"]
VoiceMode = Literal["off", "manual", "automatic"]
UiExperience = Literal["classic", "portfolio"]

VALID_AGENT_KEYS: frozenset[str] = frozenset({"apex"})
VALID_CLOUD_PROVIDERS: frozenset[str] = frozenset({"openrouter", "gemini"})
VALID_LOCAL_RUNTIMES: frozenset[str] = frozenset({"llama_cpp"})
VALID_LOCAL_REASONING_MODES: frozenset[str] = frozenset({"none", "focused"})
VALID_CLOUD_EFFORTS: frozenset[str] = frozenset(
    {"none", "minimal", "low", "medium", "high", "xhigh", "max"}
)
VALID_VOICE_ENGINES: frozenset[str] = frozenset({"google", "pyttsx3", "kokoro"})
VALID_VOICE_GENDERS: frozenset[str] = frozenset({"male", "female"})
VALID_VOICE_MODES: frozenset[str] = frozenset({"off", "manual", "automatic"})

MCP_PROVIDER_IDS: tuple[str, ...] = ("github", "brave", "alphavantage")

LlamaCppServerState = Literal[
    "disabled",
    "external_connected",
    "managed_running",
    "starting",
    "managed_stopped",
    "startup_failed",
]
LlamaCppServerOwnership = Literal["none", "external", "apex"]


def _default_local_context_window() -> int:
    return LLAMA_CPP_RUNTIME_CONFIGS[DEFAULT_LOCAL_MODEL].default_context_window


def _validate_local_context_window(value: int, model: str) -> int:
    profile = get_model_profile(model)
    llama_runtime = LLAMA_CPP_RUNTIME_CONFIGS.get(model)
    if profile is None or profile.provider != "llama_cpp":
        return value
    if llama_runtime is None or value not in llama_runtime.allowed_context_windows:
        raise ValueError(
            f"Unsupported local context preset for model {model!r}: {value!r}"
        )
    return value


def _validate_local_reasoning_mode(
    value: LocalReasoningMode, model: str
) -> LocalReasoningMode:
    from core.agent.catalog import local_reasoning_modes_for_model

    supported = local_reasoning_modes_for_model(model)
    if value not in supported:
        raise ValueError(
            f"Unsupported local reasoning mode for model {model!r}: {value!r}"
        )
    return value


class CloudHostedToolsSettings(BaseModel):
    """Provider-hosted grounding toggles for the selected cloud model."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    google_search: bool = True
    google_maps: bool = True


class CloudSettings(BaseModel):
    """Cloud model, effort, and hosted-tool preferences."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    last_model: str = DEFAULT_APEX_MODEL
    effort: CloudEffort = "low"
    personal_context_enabled: bool = False
    hosted_tools: CloudHostedToolsSettings = Field(
        default_factory=CloudHostedToolsSettings
    )

    @field_validator("last_model")
    @classmethod
    def _validate_model(cls, value: str) -> str:
        profile = get_model_profile(value)
        if profile is None or profile.runtime != "cloud":
            raise ValueError(f"Unsupported cloud model: {value!r}")
        return value

    @model_validator(mode="after")
    def _validate_cloud_model(self) -> CloudSettings:
        profile = get_model_profile(self.last_model)
        if profile is None or profile.runtime != "cloud":
            raise ValueError(f"Unsupported cloud model: {self.last_model!r}")
        return self


class LocalSettings(BaseModel):
    """Local model, context, and reasoning preferences."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    last_model: str = DEFAULT_LOCAL_MODEL
    context_window: StrictInt = Field(default_factory=_default_local_context_window)
    reasoning_mode: LocalReasoningMode = "none"
    personal_context_enabled: bool = False

    @field_validator("last_model")
    @classmethod
    def _validate_model(cls, value: str) -> str:
        profile = get_model_profile(value)
        if profile is None or profile.runtime != "local":
            raise ValueError(f"Unsupported local model: {value!r}")
        return value

    @field_validator("context_window")
    @classmethod
    def _validate_context(cls, value: int, info) -> int:
        data = info.data
        model = data.get("last_model", DEFAULT_LOCAL_MODEL)
        return _validate_local_context_window(value, model)

    @field_validator("reasoning_mode")
    @classmethod
    def _validate_reasoning(cls, value: LocalReasoningMode, info) -> LocalReasoningMode:
        data = info.data
        model = data.get("last_model", DEFAULT_LOCAL_MODEL)
        return _validate_local_reasoning_mode(value, model)

    @model_validator(mode="after")
    def _validate_local_model(self) -> LocalSettings:
        profile = get_model_profile(self.last_model)
        if profile is None or profile.runtime != "local":
            raise ValueError(f"Unsupported local model: {self.last_model!r}")
        return self


class AgentSettings(BaseModel):
    """APEX Agent query enablement, selected model, and runtime preferences."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = True
    selected_model: str = DEFAULT_APEX_MODEL
    sandbox_mode: bool = False
    allow_project_cloud: StrictBool = False
    allow_project_search: StrictBool = False
    cloud: CloudSettings = Field(default_factory=CloudSettings)
    local: LocalSettings = Field(default_factory=LocalSettings)

    @field_validator("selected_model")
    @classmethod
    def _validate_agent(cls, value: str) -> str:
        if get_model_profile(value) is None:
            raise ValueError(f"Unsupported model: {value!r}")
        return value


class FeaturesSettings(BaseModel):
    """Connector feature toggles."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    weather: bool = False
    sports: bool = False
    calendar: bool = False
    market: bool = False


class ModulesSettings(BaseModel):
    """Sports sub-module toggles."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    football: bool = False
    f1: bool = False


class FootballTeamSettings(BaseModel):
    """One followed football-data.org team."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=100)


class FootballSettings(BaseModel):
    """Football connector preferences (up to three followed teams)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    teams: tuple[FootballTeamSettings, ...] = ()


class MarketSettings(BaseModel):
    """Market ticker symbols for the HUD monitor."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    symbols: tuple[str, ...] = ()


class CalendarSettings(BaseModel):
    """Selected readable Google calendars and event-attribution preference."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    selected_calendar_ids: tuple[StrictStr, ...] = Field(default=("primary",), max_length=25)
    show_calendar_names: bool = True

    @field_validator("selected_calendar_ids")
    @classmethod
    def _validate_calendar_ids(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        if len(set(value)) != len(value):
            raise ValueError("selected_calendar_ids must be unique")
        for calendar_id in value:
            if not calendar_id or len(calendar_id) > 512 or calendar_id != calendar_id.strip():
                raise ValueError("selected_calendar_ids must contain trimmed identifiers up to 512 characters")
        return value


class ContextVaultScopeSettings(BaseModel):
    """One stable, operator-selected set of canonical context records."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    name: StrictStr = Field(min_length=1, max_length=80)
    enabled: bool = False
    selected_entity_ids: tuple[UUID, ...] = Field(default=(), max_length=500)
    record_ids: tuple[UUID, ...] = Field(default=(), max_length=1000)
    excluded_record_ids: tuple[UUID, ...] = Field(default=(), max_length=1000)
    include_sensitive: bool = False

    @field_validator("name")
    @classmethod
    def _normalize_scope_name(cls, value: str) -> str:
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("scope name must not be empty")
        return normalized

    @field_validator("selected_entity_ids", "record_ids", "excluded_record_ids")
    @classmethod
    def _validate_unique_scope_ids(cls, value: tuple[UUID, ...]) -> tuple[UUID, ...]:
        if len(set(value)) != len(value):
            raise ValueError("context vault selection IDs must be unique")
        return value


class ContextVaultSettings(BaseModel):
    """One disabled-by-default local Context vault and its named scopes."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = False
    scopes: tuple[ContextVaultScopeSettings, ...] = Field(default=(), max_length=100)

    @field_validator("scopes")
    @classmethod
    def _validate_unique_scope_ids(cls, value: tuple[ContextVaultScopeSettings, ...]) -> tuple[ContextVaultScopeSettings, ...]:
        identifiers = [scope.id for scope in value]
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("context vault scope IDs must be unique")
        return value


class ToolProfile(BaseModel):
    """One persisted or built-in stable tool selection."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=240)
    tool_names: tuple[str, ...] = ()
    built_in: bool = False
    dynamic: bool = False


class ToolProfilesSettings(BaseModel):
    """Backend-persisted custom profiles and per-runtime defaults."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    custom_profiles: tuple[ToolProfile, ...] = ()
    default_profile_by_runtime: dict[str, str] = Field(default_factory=dict)


class VoiceSettings(BaseModel):
    """TTS engine, voice gender, and delivery mode."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    engine: VoiceEngine = "pyttsx3"
    gender: VoiceGender = "female"
    mode: VoiceMode = "automatic"


class McpServerEnablementSettings(BaseModel):
    """Editable enablement for one tracked MCP provider preset."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = False


class McpServersSettings(BaseModel):
    """Fixed MCP provider presets exposed through Runtime Settings."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    github: McpServerEnablementSettings = Field(
        default_factory=McpServerEnablementSettings
    )
    brave: McpServerEnablementSettings = Field(
        default_factory=McpServerEnablementSettings
    )
    alphavantage: McpServerEnablementSettings = Field(
        default_factory=McpServerEnablementSettings
    )


class McpSettings(BaseModel):
    """Editable MCP client and tracked-provider enablement."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = False
    servers: McpServersSettings = Field(default_factory=McpServersSettings)


class LlamaCppSettings(BaseModel):
    """Editable llama.cpp router enablement, host, and optional managed server."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = False
    managed: bool = False
    host: str = "http://127.0.0.1:8080"
    executable_path: str = ""
    preset_path: str = ""


class MicrosoftTodoSettings(BaseModel):
    """One explicitly selected Microsoft To Do list for APEX reminders."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    reminder_list_id: str = Field(default="", max_length=512)

    @field_validator("reminder_list_id")
    @classmethod
    def _validate_reminder_list_id(cls, value: str) -> str:
        if value and value != value.strip():
            raise ValueError("reminder_list_id must be an opaque trimmed identifier")
        return value


def _normalize_report_folder_path(value: str) -> str:
    normalized = value.strip()
    if "\x00" in normalized:
        raise ValueError("folder_path must not contain null bytes")
    if normalized and not Path(normalized).is_absolute():
        raise ValueError("folder_path must be an absolute path")
    return normalized


class ActivityReportFolderSettings(BaseModel):
    """Machine-local folder used for optional external activity delivery."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    enabled: bool = False
    folder_path: StrictStr = Field(default="", max_length=4096)

    @field_validator("folder_path")
    @classmethod
    def validate_folder_path(cls, value: str) -> str:
        return _normalize_report_folder_path(value)


class DesktopSettings(BaseModel):
    """Local desktop integration preferences owned by the native shell."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    launch_on_startup: StrictBool = False
    completion_notifications: StrictBool = False


class DesktopPatch(BaseModel):
    """Partial update for desktop integration preferences."""

    model_config = ConfigDict(extra="forbid")

    launch_on_startup: StrictBool | None = None
    completion_notifications: StrictBool | None = None


class DeviceContextSettings(BaseModel):
    """Persisted request to use the permissioned native device context."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    location_enabled: StrictBool = False


class DeviceContextPatch(BaseModel):
    """Partial update for native device-context preferences."""

    model_config = ConfigDict(extra="forbid")

    location_enabled: StrictBool | None = None


PanelWidth = Annotated[float, Field(strict=True, ge=10, le=90)]


class ProjectLayout(BaseModel):
    """Profile defaults for desktop context panels, with widths in percent."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    desk_width: PanelWidth = 35
    library_width: PanelWidth = 37
    activity_width: PanelWidth = 38
    desk_collapsed: StrictBool = True
    library_view: Literal["list", "table"] = "list"


class UiSettings(BaseModel):
    """Preferred HUD experience."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    experience: UiExperience = "portfolio"
    reduced_motion: StrictBool = False
    show_backdrop: StrictBool = True
    project_layout: ProjectLayout = Field(default_factory=ProjectLayout)


class UiPatch(BaseModel):
    """Partial update for the preferred HUD experience."""

    model_config = ConfigDict(extra="forbid")

    experience: UiExperience | None = None
    reduced_motion: StrictBool | None = None
    show_backdrop: StrictBool | None = None
    project_layout: ProjectLayout | None = None


class RuntimeSettingsSnapshot(BaseModel):
    """Immutable published view of resolved editable settings."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    user_designation: str = Field(
        default="",
        max_length=80,
        description="Optional local designation used when addressing the user.",
    )
    agent_display_name: str = Field(
        default="",
        max_length=80,
        description="Optional local display name for the APEX Agent.",
    )
    features: FeaturesSettings = Field(default_factory=FeaturesSettings)
    ui: UiSettings = Field(default_factory=UiSettings)
    modules: ModulesSettings = Field(default_factory=ModulesSettings)
    football: FootballSettings = Field(default_factory=FootballSettings)
    market: MarketSettings = Field(default_factory=MarketSettings)
    calendar: CalendarSettings = Field(default_factory=CalendarSettings)
    context_vault: ContextVaultSettings = Field(default_factory=ContextVaultSettings)
    ask_apex: AgentSettings = Field(default_factory=AgentSettings)
    tool_profiles: ToolProfilesSettings = Field(default_factory=ToolProfilesSettings)
    voice: VoiceSettings = Field(default_factory=VoiceSettings)
    mcp: McpSettings = Field(default_factory=McpSettings)
    llama_cpp: LlamaCppSettings = Field(default_factory=LlamaCppSettings)
    microsoft_todo: MicrosoftTodoSettings = Field(default_factory=MicrosoftTodoSettings)
    activity_report_folder: ActivityReportFolderSettings = Field(default_factory=ActivityReportFolderSettings)
    desktop: DesktopSettings = Field(default_factory=DesktopSettings)
    device_context: DeviceContextSettings = Field(default_factory=DeviceContextSettings)


class FeaturesPatch(BaseModel):
    """Partial features patch; unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    weather: bool | None = None
    sports: bool | None = None
    calendar: StrictBool | None = None
    market: bool | None = None


class ModulesPatch(BaseModel):
    """Partial modules patch; unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    football: bool | None = None
    f1: bool | None = None


class FootballTeamPatch(BaseModel):
    """One followed team in a replaceable football teams patch."""

    model_config = ConfigDict(extra="forbid")

    id: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=100)


class FootballPatch(BaseModel):
    """Partial football patch; teams replaces the full followed-team list."""

    model_config = ConfigDict(extra="forbid")

    teams: list[FootballTeamPatch] | None = None


class MarketPatch(BaseModel):
    """Partial market patch; symbols replaces the full ticker list."""

    model_config = ConfigDict(extra="forbid")

    symbols: list[str] | None = None


class CalendarPatch(BaseModel):
    """Partial selected-calendar update."""

    model_config = ConfigDict(extra="forbid")

    selected_calendar_ids: list[StrictStr] | None = Field(default=None, max_length=25)
    show_calendar_names: bool | None = None

    @field_validator("selected_calendar_ids")
    @classmethod
    def _validate_calendar_ids(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return value
        if len(set(value)) != len(value):
            raise ValueError("selected_calendar_ids must be unique")
        for calendar_id in value:
            if not calendar_id or len(calendar_id) > 512 or calendar_id != calendar_id.strip():
                raise ValueError("selected_calendar_ids must contain trimmed identifiers up to 512 characters")
        return value


class ContextVaultPatch(BaseModel):
    """Partial global enablement and a replaceable collection of scopes."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    scopes: tuple[ContextVaultScopeSettings, ...] | None = Field(default=None, max_length=100)


class CloudHostedToolsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    google_search: bool | None = None
    google_maps: bool | None = None


class CloudSettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    last_model: str | None = None
    effort: CloudEffort | None = None
    personal_context_enabled: bool | None = None
    hosted_tools: CloudHostedToolsPatch | None = None

    @field_validator("last_model")
    @classmethod
    def _validate_model(cls, value: str | None) -> str | None:
        if value is None:
            return value
        profile = get_model_profile(value)
        if profile is None or profile.runtime != "cloud":
            raise ValueError(f"Unsupported cloud model: {value!r}")
        return value


class LocalSettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    last_model: str | None = None
    context_window: StrictInt | None = None
    reasoning_mode: LocalReasoningMode | None = None
    personal_context_enabled: bool | None = None

    @field_validator("last_model")
    @classmethod
    def _validate_model(cls, value: str | None) -> str | None:
        if value is None:
            return value
        profile = get_model_profile(value)
        if profile is None or profile.runtime != "local":
            raise ValueError(f"Unsupported local model: {value!r}")
        return value


class AgentSettingsPatch(BaseModel):
    """Partial Agent query settings patch; unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    selected_model: str | None = None
    sandbox_mode: bool | None = None
    allow_project_cloud: StrictBool | None = None
    allow_project_search: StrictBool | None = None
    cloud: CloudSettingsPatch | None = None
    local: LocalSettingsPatch | None = None

    @field_validator("selected_model")
    @classmethod
    def _validate_model(cls, value: str | None) -> str | None:
        if value is not None and get_model_profile(value) is None:
            raise ValueError(f"Unsupported model: {value!r}")
        return value


class ToolProfilesPatch(BaseModel):
    """Replaceable persisted tool-profile collections."""

    model_config = ConfigDict(extra="forbid")

    custom_profiles: list[ToolProfile] | None = None
    default_profile_by_runtime: dict[str, str] | None = None


class VoicePatch(BaseModel):
    """Partial voice patch; unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    engine: VoiceEngine | None = None
    gender: VoiceGender | None = None
    mode: VoiceMode | None = None


class McpServerEnablementPatch(BaseModel):
    """Partial enablement update for one tracked MCP provider."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None


class McpServersPatch(BaseModel):
    """Partial updates for the fixed MCP provider presets."""

    model_config = ConfigDict(extra="forbid")

    github: McpServerEnablementPatch | None = None
    brave: McpServerEnablementPatch | None = None
    alphavantage: McpServerEnablementPatch | None = None


class McpPatch(BaseModel):
    """Partial MCP runtime enablement update."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    servers: McpServersPatch | None = None


class LlamaCppPatch(BaseModel):
    """Partial llama.cpp runtime patch; unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    managed: bool | None = None
    host: str | None = None
    executable_path: str | None = None
    preset_path: str | None = None


class MicrosoftTodoPatch(BaseModel):
    """Partial selected-list update for the Microsoft To Do reminder source."""

    model_config = ConfigDict(extra="forbid")

    reminder_list_id: str | None = Field(default=None, max_length=512)

    @field_validator("reminder_list_id")
    @classmethod
    def _validate_reminder_list_id(cls, value: str | None) -> str | None:
        if value is not None and value and value != value.strip():
            raise ValueError("reminder_list_id must be an opaque trimmed identifier")
        return value


class ActivityReportFolderPatch(BaseModel):
    """Partial machine-local report folder settings patch."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    folder_path: StrictStr | None = Field(default=None, max_length=4096)

    @field_validator("folder_path")
    @classmethod
    def validate_folder_path(cls, value: str | None) -> str | None:
        return _normalize_report_folder_path(value) if value is not None else None

class LlamaCppServerStatusResponse(BaseModel):
    """Sanitized llama.cpp server ownership status for the Settings UI."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool
    managed: bool
    ownership: LlamaCppServerOwnership
    state: LlamaCppServerState
    last_error: str | None = None


class SettingsPatch(BaseModel):
    """Strict dirty-field patch for transactional settings updates."""

    model_config = ConfigDict(extra="forbid")

    user_designation: str | None = Field(default=None, max_length=80)
    agent_display_name: str | None = Field(default=None, max_length=80)
    features: FeaturesPatch | None = None
    ui: UiPatch | None = None
    modules: ModulesPatch | None = None
    football: FootballPatch | None = None
    market: MarketPatch | None = None
    calendar: CalendarPatch | None = None
    context_vault: ContextVaultPatch | None = None
    ask_apex: AgentSettingsPatch | None = None
    tool_profiles: ToolProfilesPatch | None = None
    voice: VoicePatch | None = None
    mcp: McpPatch | None = None
    llama_cpp: LlamaCppPatch | None = None
    microsoft_todo: MicrosoftTodoPatch | None = None
    activity_report_folder: ActivityReportFolderPatch | None = None
    desktop: DesktopPatch | None = None
    device_context: DeviceContextPatch | None = None


class SettingsResponse(BaseModel):
    """Public settings API envelope for GET and successful PATCH."""

    model_config = ConfigDict(extra="forbid")

    settings: RuntimeSettingsSnapshot
    local_file_present: bool
    local_override_active: bool
    load_warning: str | None = None
    dev_mode_active: bool
    demo_mode_active: bool
    github_configured: bool
    notion_configured: bool
