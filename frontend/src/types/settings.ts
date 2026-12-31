import type {
  CloudEffort,
  TtsEngine,
} from './telemetry'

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

export type FlightSpeed = 'cinematic' | 'slow'
export type FlightRoute = 'focus_speed' | 'deck_speed' | 'switch_speed' | 'return_speed'
export interface WorkspacePreferences extends Partial<Record<FlightRoute, FlightSpeed>> {
  remember_spotlight?: boolean
  use_last_model?: boolean
}

export interface UiSettings extends WorkspacePreferences {
  reduced_motion?: boolean
  show_backdrop?: boolean
  project_layout?: ProjectLayout
  experience: UiExperience
}

export type VoiceGender = 'male' | 'female'
export type VoiceMode = 'off' | 'manual' | 'automatic'

export interface MicrosoftTodoSettings {
  reminder_list_id: string
}

export interface DesktopSettings {
  launch_on_startup: boolean
  completion_notifications: boolean
  scheduled_notifications?: boolean
}

export interface DeviceContextSettings {
  location_enabled: boolean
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

export interface CloudSettings {
  last_model: string
  effort: CloudEffort
  personal_context_enabled: boolean
}

export interface AgentSettings {
  notion_memory?: {root: string; allow_read: boolean}
  allow_project_cloud: boolean
  enabled: boolean
  selected_model: string | null
  sandbox_mode: boolean
  cloud: CloudSettings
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
  voice: VoiceSettings
  mcp: McpSettings
  microsoft_todo: MicrosoftTodoSettings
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

export interface CloudSettingsPatch {
  last_model?: string
  effort?: CloudEffort
  personal_context_enabled?: boolean
}

export interface AgentSettingsPatch {
  notion_memory?: {root: string; allow_read: boolean}
  allow_project_cloud?: boolean
  enabled?: boolean
  selected_model?: string
  sandbox_mode?: boolean
  cloud?: CloudSettingsPatch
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

export interface MicrosoftTodoPatch {
  reminder_list_id?: string
}

export interface DesktopPatch {
  launch_on_startup?: boolean
  completion_notifications?: boolean
  scheduled_notifications?: boolean
}

export interface DeviceContextPatch {
  location_enabled?: boolean
}

export interface SettingsPatch {
  ui?: WorkspacePreferences & {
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
  voice?: VoicePatch
  mcp?: McpPatch
  microsoft_todo?: MicrosoftTodoPatch
  desktop?: DesktopPatch
  device_context?: DeviceContextPatch
}

export interface SettingsResponse {
  archived_retention_days?: number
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
  isSpeaking: boolean
  isCortexQuerying: boolean
}
