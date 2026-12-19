import type {
  CloudEffort,
  LocalReasoningMode,
  TtsEngine,
} from './telemetry'

export type { LocalReasoningMode } from './telemetry'
import type { McpProviderId } from '../lib/mcpProviders'

export type { McpProviderId } from '../lib/mcpProviders'

export type UiExperience = 'classic' | 'portfolio'

export interface ProjectLayout {
  desk_width: number
  library_width: number
  activity_width: number
  desk_collapsed: boolean
  library_view: 'list' | 'table'
}

export interface UiSettings {
  reduced_motion?: boolean
  show_backdrop?: boolean
  project_layout?: ProjectLayout
  experience: UiExperience
}

export type VoiceGender = 'male' | 'female'
export type VoiceMode = 'off' | 'manual' | 'automatic'

export interface LlamaCppSettings {
  enabled: boolean
  managed: boolean
  host: string
  executable_path: string
  preset_path: string
}

export interface MicrosoftTodoSettings {
  reminder_list_id: string
}

export interface ActivityReportFolderSettings {
  enabled: boolean
  folder_path: string
}

export interface DesktopSettings {
  launch_on_startup: boolean
  completion_notifications: boolean
}

export interface DeviceContextSettings {
  location_enabled: boolean
}

export type ActivityReportFolderState =
  | 'disabled'
  | 'demo_mode'
  | 'not_configured'
  | 'folder_unavailable'
  | 'ready'
  | 'scan_error'

export interface ActivityReportFolderStatusResponse {
  enabled: boolean
  state: ActivityReportFolderState
  folder_available: boolean | null
  last_scan_at: string | null
  last_imported_count: number
  last_error: string | null
}


export interface FeaturesSettings {
  weather: boolean
  sports: boolean
  calendar: boolean
  market: boolean
}

export interface ModulesSettings {
  football: boolean
  f1: boolean
}

export interface FootballTeamSettings {
  id: number
  name: string
}

export interface FootballSettings {
  teams: FootballTeamSettings[]
}

export interface MarketSettings {
  symbols: string[]
}

export interface CalendarSettings {
  selected_calendar_ids: string[]
  show_calendar_names: boolean
}

export interface ContextVaultScopeSettings {
  id: string
  name: string
  enabled: boolean
  selected_entity_ids: string[]
  record_ids: string[]
  excluded_record_ids: string[]
  include_sensitive: boolean
}

export interface ContextVaultSettings {
  enabled: boolean
  scopes: ContextVaultScopeSettings[]
}

export interface CloudHostedToolsSettings {
  google_search: boolean
  google_maps: boolean
}

export interface CloudSettings {
  last_model: string
  effort: CloudEffort
  personal_context_enabled: boolean
  hosted_tools: CloudHostedToolsSettings
}

export interface LocalSettings {
  last_model: string
  context_window: number
  reasoning_mode: LocalReasoningMode
  personal_context_enabled: boolean
}

export interface AgentSettings {
  allow_project_cloud: boolean
  allow_project_search: boolean
  enabled: boolean
  selected_model: string
  sandbox_mode: boolean
  cloud: CloudSettings
  local: LocalSettings
}

export interface ToolProfileSettings {
  id: string
  name: string
  description: string
  tool_names: string[]
  built_in: boolean
  dynamic: boolean
}

export interface ToolProfilesSettings {
  custom_profiles: ToolProfileSettings[]
  default_profile_by_runtime: Record<string, string>
}

export interface VoiceSettings {
  engine: TtsEngine
  gender: VoiceGender
  mode: VoiceMode
}

export interface McpServerEnablementSettings {
  enabled: boolean
}

export interface McpSettings {
  enabled: boolean
  servers: Record<McpProviderId, McpServerEnablementSettings>
}

export interface RuntimeSettings {
  ui: UiSettings
  user_designation: string
  agent_display_name: string
  features: FeaturesSettings
  modules: ModulesSettings
  football: FootballSettings
  market: MarketSettings
  calendar: CalendarSettings
  context_vault: ContextVaultSettings
  ask_apex: AgentSettings
  tool_profiles?: ToolProfilesSettings
  voice: VoiceSettings
  mcp: McpSettings
  llama_cpp: LlamaCppSettings
  microsoft_todo: MicrosoftTodoSettings
  activity_report_folder: ActivityReportFolderSettings
  desktop: DesktopSettings
  device_context: DeviceContextSettings
}

export interface FeaturesPatch {
  weather?: boolean
  sports?: boolean
  calendar?: boolean
  market?: boolean
}

export interface ModulesPatch {
  football?: boolean
  f1?: boolean
}

export interface FootballTeamPatch {
  id: number
  name: string
}

export interface FootballPatch {
  teams?: FootballTeamPatch[]
}

export interface MarketPatch {
  symbols?: string[]
}

export interface CalendarPatch {
  selected_calendar_ids?: string[]
  show_calendar_names?: boolean
}

export interface ContextVaultPatch {
  enabled?: boolean
  scopes?: ContextVaultScopeSettings[]
}

export interface CloudHostedToolsPatch {
  google_search?: boolean
  google_maps?: boolean
}

export interface CloudSettingsPatch {
  last_model?: string
  effort?: CloudEffort
  personal_context_enabled?: boolean
  hosted_tools?: CloudHostedToolsPatch
}

export interface LocalSettingsPatch {
  last_model?: string
  context_window?: number
  reasoning_mode?: LocalReasoningMode
  personal_context_enabled?: boolean
}

export interface AgentSettingsPatch {
  allow_project_cloud?: boolean
  allow_project_search?: boolean
  enabled?: boolean
  selected_model?: string
  sandbox_mode?: boolean
  cloud?: CloudSettingsPatch
  local?: LocalSettingsPatch
}

export interface ToolProfilesPatch {
  custom_profiles?: ToolProfileSettings[]
  default_profile_by_runtime?: Record<string, string>
}

export interface VoicePatch {
  engine?: TtsEngine
  gender?: VoiceGender
  mode?: VoiceMode
}

export interface McpPatch {
  enabled?: boolean
  servers?: Partial<Record<McpProviderId, McpServerEnablementPatch>>
}

export interface McpServerEnablementPatch {
  enabled?: boolean
}

export interface LlamaCppPatch {
  enabled?: boolean
  managed?: boolean
  host?: string
  executable_path?: string
  preset_path?: string
}

export interface MicrosoftTodoPatch {
  reminder_list_id?: string
}

export interface ActivityReportFolderPatch {
  enabled?: boolean
  folder_path?: string
}

export interface DesktopPatch {
  launch_on_startup?: boolean
  completion_notifications?: boolean
}

export interface DeviceContextPatch {
  location_enabled?: boolean
}

export type LlamaCppServerState =
  | 'disabled'
  | 'external_connected'
  | 'managed_running'
  | 'starting'
  | 'managed_stopped'
  | 'startup_failed'

export type LlamaCppServerOwnership = 'none' | 'external' | 'apex'

export interface LlamaCppServerStatusResponse {
  enabled: boolean
  managed: boolean
  ownership: LlamaCppServerOwnership
  state: LlamaCppServerState
  last_error: string | null
}


export interface SettingsPatch {
  ui?: {
    reduced_motion?: boolean
    show_backdrop?: boolean
    experience?: UiExperience
    project_layout?: Partial<ProjectLayout>
  }
  user_designation?: string
  agent_display_name?: string
  features?: FeaturesPatch
  modules?: ModulesPatch
  football?: FootballPatch
  market?: MarketPatch
  calendar?: CalendarPatch
  context_vault?: ContextVaultPatch
  ask_apex?: AgentSettingsPatch
  tool_profiles?: ToolProfilesPatch
  voice?: VoicePatch
  mcp?: McpPatch
  llama_cpp?: LlamaCppPatch
  microsoft_todo?: MicrosoftTodoPatch
  activity_report_folder?: ActivityReportFolderPatch
  desktop?: DesktopPatch
  device_context?: DeviceContextPatch
}

export interface SettingsResponse {
  github_configured?: boolean
  notion_configured?: boolean
  settings: RuntimeSettings
  local_file_present: boolean
  local_override_active: boolean
  load_warning: string | null
  dev_mode_active: boolean
  demo_mode_active: boolean
}

export type SettingsEffectiveTiming =
  | 'Active'
  | 'Applies this delivery'
  | 'Applies next briefing'
  | 'Applies next response'
  | 'Applies next delivery'

export type SettingsTimingFieldGroup =
  | 'features'
  | 'market'
  | 'calendar'
  | 'football'
  | 'modules'
  | 'agent_queries'
  | 'voice'
  | 'mcp'
  | 'llama_cpp'

export type McpRuntimeStatus =
  | 'configured'
  | 'connected'
  | 'degraded'
  | 'disabled'
  | 'authentication-required'

export interface McpServerStatus {
  id: string
  enabled: boolean
  transport: 'http' | 'stdio'
  status: McpRuntimeStatus
  reason: string
  registered_tools: string[]
}

export interface McpStatusResponse {
  enabled: boolean
  status: McpRuntimeStatus
  reason: string
  servers: McpServerStatus[]
}

export interface SettingsTimingRuntime {
  briefingActive: boolean
  briefingStep: number | null
  isSpeaking: boolean
  isCortexQuerying: boolean
}
