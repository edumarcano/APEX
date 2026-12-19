import { usesSandboxHistory } from './agents'
import type {
  AgentKey,
  AgentInitialSelection,
  CloudEffort,
  TtsEngine,
} from '../types/telemetry'
import type {
  CalendarSettings,
  ContextVaultSettings,
  FeaturesSettings,
  FootballSettings,
  MarketSettings,
  ModulesSettings,
  McpSettings,
  McpStatusResponse,
  ProjectLayout,
  RuntimeSettings,
  SettingsEffectiveTiming,
  SettingsPatch,
  SettingsResponse,
  SettingsTimingFieldGroup,
  SettingsTimingRuntime,
  ToolProfilesSettings,
  ToolProfileSettings,
  LlamaCppServerStatusResponse,
  LocalReasoningMode,
  VoiceGender,
  VoiceMode,
} from '../types/settings'
import { MCP_PROVIDER_IDS } from './mcpProviders'

const VALID_AGENT_KEYS: readonly AgentKey[] = ['apex']

export function resolveInitialAgentSelection(
  alreadyHydrated: boolean,
  selection: { agent: AgentKey; effort: CloudEffort | null; sandboxMode?: boolean } | undefined,
  defaultAgent: AgentKey | undefined,
): { agent: AgentKey; effort: CloudEffort | null; sandboxMode?: boolean } | null {
  if (alreadyHydrated) return null
  if (selection) return selection
  if (defaultAgent) return { agent: defaultAgent, effort: null }
  return null
}

/**
 * Resolve an Agent selection from a settings response without allowing
 * the DEV_MODE startup override to clobber an already-selected session
 * agent. DEV_MODE defaults sandbox mode on during initial hydration;
 * subsequent settings responses preserve the active Cortex selection.
 */
export function resolveAppliedAgentSelection(
  response: SettingsResponse,
  currentAgent: AgentKey,
  selectionHydrated: boolean,
): AgentInitialSelection {
  const { ask_apex: settings } = response.settings
  const agent = currentAgent
  const sandboxMode = response.dev_mode_active
    ? (selectionHydrated ? undefined : defaultSandboxMode(settings.sandbox_mode))
    : false

  return {
    runtime: settings.selected_model === settings.local.last_model ? 'local' : 'cloud',
    agent,
    modelId: settings.selected_model,
    effort: settings.cloud.effort,
    ...(response.dev_mode_active
      ? { sandboxMode: sandboxMode ?? settings.sandbox_mode }
      : {}),
  }
}

export function defaultSandboxMode(storedValue: boolean | undefined): boolean {
  return storedValue ?? true
}

export function resolveHistoryPartition(
  devModeActive: boolean,
  sandboxMode: boolean,
): 'production' | 'sandbox' {
  return usesSandboxHistory(devModeActive, sandboxMode) ? 'sandbox' : 'production'
}

const DEV_MODE_AGENT_SETTINGS_KEYS = new Set(['selected_model', 'cloud', 'local', 'sandbox_mode'])

/**
 * Keep session-only agent selection out of persisted DEV_MODE settings,
 * while allowing nested cloud and local preferences to remain configurable.
 */
export function filterAgentSettingsForDevMode(
  agentSettings: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(agentSettings).filter(([key]) => DEV_MODE_AGENT_SETTINGS_KEYS.has(key)),
  )
}

const VALID_CLOUD_EFFORTS: readonly CloudEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]
const VALID_TTS_ENGINES: readonly TtsEngine[] = ['google', 'kokoro', 'pyttsx3']
const VALID_VOICE_GENDERS: readonly VoiceGender[] = ['male', 'female']
const VALID_VOICE_MODES: readonly VoiceMode[] = ['off', 'manual', 'automatic']
const VALID_LOCAL_REASONING_MODES: readonly LocalReasoningMode[] = ['none', 'focused']
const VALID_MCP_STATUSES = [
  'configured',
  'connected',
  'degraded',
  'disabled',
  'authentication-required',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAgentKey(value: unknown): value is AgentKey {
  return typeof value === 'string' && (VALID_AGENT_KEYS as readonly string[]).includes(value)
}

function isCloudEffort(value: unknown): value is CloudEffort {
  return (
    typeof value === 'string' && (VALID_CLOUD_EFFORTS as readonly string[]).includes(value)
  )
}

function isLocalReasoningMode(value: unknown): value is LocalReasoningMode {
  return (
    typeof value === 'string' &&
    (VALID_LOCAL_REASONING_MODES as readonly string[]).includes(value)
  )
}

function isTtsEngine(value: unknown): value is TtsEngine {
  return typeof value === 'string' && (VALID_TTS_ENGINES as readonly string[]).includes(value)
}

function isVoiceGender(value: unknown): value is VoiceGender {
  return (
    typeof value === 'string' && (VALID_VOICE_GENDERS as readonly string[]).includes(value)
  )
}

function isVoiceMode(value: unknown): value is VoiceMode {
  return (
    typeof value === 'string' && (VALID_VOICE_MODES as readonly string[]).includes(value)
  )
}

function parseHostedTools(value: unknown): RuntimeSettings['ask_apex']['cloud']['hosted_tools'] | null {
  if (!isRecord(value)) {
    return null
  }
  if (
    typeof value.google_search !== 'boolean' ||
    typeof value.google_maps !== 'boolean'
  ) {
    return null
  }
  return {
    google_search: value.google_search,
    google_maps: value.google_maps,
  }
}

function parseCloudSettings(value: unknown): RuntimeSettings['ask_apex']['cloud'] | null {
  if (!isRecord(value)) {
    return null
  }
  if (typeof value.last_model !== 'string' || !value.last_model.trim()) {
    return null
  }
  if (!isCloudEffort(value.effort)) {
    return null
  }
  const hostedTools = parseHostedTools(value.hosted_tools)
  if (!hostedTools) {
    return null
  }
  return {
    last_model: value.last_model.trim(),
    effort: value.effort,
    personal_context_enabled: value.personal_context_enabled === true,
    hosted_tools: hostedTools,
  }
}

function parseLocalSettings(value: unknown): RuntimeSettings['ask_apex']['local'] | null {
  if (!isRecord(value)) {
    return null
  }
  if (
    typeof value.last_model !== 'string' ||
    !value.last_model.trim() ||
    typeof value.context_window !== 'number' ||
    !Number.isInteger(value.context_window) ||
    value.context_window <= 0 ||
    !isLocalReasoningMode(value.reasoning_mode)
  ) {
    return null
  }
  return {
    last_model: value.last_model.trim(),
    context_window: value.context_window,
    reasoning_mode: value.reasoning_mode,
    personal_context_enabled: value.personal_context_enabled === true,
  }
}

function parseFeatures(value: unknown): FeaturesSettings | null {
  if (!isRecord(value)) {
    return null
  }
  if (
    typeof value.weather !== 'boolean' ||
    typeof value.sports !== 'boolean' ||
    typeof value.calendar !== 'boolean' ||
    typeof value.market !== 'boolean'
  ) {
    return null
  }
  return {
    weather: value.weather,
    sports: value.sports,
    calendar: value.calendar,
    market: value.market,
  }
}

function parseModules(value: unknown): ModulesSettings | null {
  if (!isRecord(value)) {
    return null
  }
  if (typeof value.football !== 'boolean' || typeof value.f1 !== 'boolean') {
    return null
  }
  return {
    football: value.football,
    f1: value.f1,
  }
}

function parseLlamaCppSettings(value: unknown): RuntimeSettings['llama_cpp'] | null {
  if (!isRecord(value)) {
    return null
  }
  if (typeof value.enabled !== 'boolean' || typeof value.host !== 'string') {
    return null
  }
  if (!value.host.trim()) {
    return null
  }
  const managed = value.managed === undefined ? false : value.managed
  if (typeof managed !== 'boolean') {
    return null
  }
  const executable_path =
    value.executable_path === undefined ? '' : value.executable_path
  const preset_path = value.preset_path === undefined ? '' : value.preset_path
  if (typeof executable_path !== 'string' || typeof preset_path !== 'string') {
    return null
  }
  return {
    enabled: value.enabled,
    managed,
    host: value.host.trim().replace(/\/$/, ''),
    executable_path,
    preset_path,
  }
}

function parseMicrosoftTodoSettings(value: unknown): RuntimeSettings['microsoft_todo'] | null {
  if (value === undefined) {
    return { reminder_list_id: '' }
  }
  if (!isRecord(value) || typeof value.reminder_list_id !== 'string') {
    return null
  }
  if (value.reminder_list_id.length > 512 || (
    value.reminder_list_id.length > 0 && value.reminder_list_id !== value.reminder_list_id.trim()
  )) {
    return null
  }
  return { reminder_list_id: value.reminder_list_id }
}

function parseActivityReportFolderSettings(
  value: unknown,
): RuntimeSettings['activity_report_folder'] | null {
  if (value === undefined) {
    return { enabled: false, folder_path: '' }
  }
  if (!isRecord(value) || typeof value.enabled !== 'boolean' ||
    typeof value.folder_path !== 'string' ||
    value.folder_path.length > 4096 || value.folder_path.includes('\0') ||
    value.folder_path !== value.folder_path.trim()) {
    return null
  }
  return {
    enabled: value.enabled,
    folder_path: value.folder_path,
  }
}

function parseMcpSettings(value: unknown): McpSettings | null {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || !isRecord(value.servers)) {
    return null
  }
  const parsedServers: Partial<McpSettings['servers']> = {}
  for (const provider of MCP_PROVIDER_IDS) {
    const server = value.servers[provider]
    if (!isRecord(server) || typeof server.enabled !== 'boolean') {
      return null
    }
    parsedServers[provider] = { enabled: server.enabled }
  }
  return {
    enabled: value.enabled,
    servers: parsedServers as McpSettings['servers'],
  }
}

function parseToolProfiles(value: unknown): ToolProfilesSettings {
  if (!isRecord(value)) {
    return { custom_profiles: [], default_profile_by_runtime: {} }
  }
  const custom_profiles = Array.isArray(value.custom_profiles)
    ? value.custom_profiles.flatMap((profile): ToolProfileSettings[] => {
      if (!isRecord(profile)) return []
      if (
        typeof profile.id !== 'string' ||
        typeof profile.name !== 'string' ||
        typeof profile.description !== 'string' ||
        !Array.isArray(profile.tool_names) ||
        !profile.tool_names.every((name) => typeof name === 'string') ||
        typeof profile.built_in !== 'boolean' ||
        typeof profile.dynamic !== 'boolean'
      ) {
        return []
      }
      return [{
        id: profile.id,
        name: profile.name,
        description: profile.description,
        tool_names: profile.tool_names,
        built_in: profile.built_in,
        dynamic: profile.dynamic,
      }]
    })
    : []
  const defaults = isRecord(value.default_profile_by_runtime)
    ? Object.fromEntries(
      Object.entries(value.default_profile_by_runtime).filter(
        ([runtime, profileId]) => typeof runtime === 'string' && typeof profileId === 'string',
      ),
    ) as Record<string, string>
    : {}
  return { custom_profiles, default_profile_by_runtime: defaults }
}

function parseFootballSettings(value: unknown): FootballSettings {
  if (!isRecord(value) || !Array.isArray(value.teams)) {
    return { teams: [] }
  }

  const teams = value.teams.flatMap((team) => {
    if (!isRecord(team)) {
      return []
    }
    if (
      typeof team.id !== 'number' ||
      !Number.isInteger(team.id) ||
      team.id <= 0 ||
      typeof team.name !== 'string' ||
      !team.name.trim()
    ) {
      return []
    }
    return [{ id: team.id, name: team.name.trim() }]
  })

  return { teams: teams.slice(0, 3) }
}

function parseMarketSettings(value: unknown): MarketSettings {
  if (!isRecord(value) || !Array.isArray(value.symbols)) {
    return { symbols: [] }
  }

  const symbols = value.symbols
    .filter((symbol): symbol is string => typeof symbol === 'string' && symbol.trim().length > 0)
    .map((symbol) => symbol.trim().toUpperCase())
    .slice(0, 8)

  return { symbols }
}

function parseCalendarSettings(value: unknown): CalendarSettings | null {
  if (value === undefined) {
    return { selected_calendar_ids: ['primary'], show_calendar_names: true }
  }
  if (!isRecord(value) || !Array.isArray(value.selected_calendar_ids) || typeof value.show_calendar_names !== 'boolean') {
    return null
  }
  const ids = value.selected_calendar_ids
  if (
    ids.length > 25 ||
    !ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 512 && id === id.trim()) ||
    new Set(ids).size !== ids.length
  ) return null
  return { selected_calendar_ids: [...ids], show_calendar_names: value.show_calendar_names }
}

function parseContextVaultSettings(value: unknown): ContextVaultSettings | null {
  if (value === undefined) return { enabled: false, scopes: [] }
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || !Array.isArray(value.scopes)) {
    return null
  }
  const scopes: ContextVaultSettings['scopes'] = []
  for (const scope of value.scopes) {
    if (!isRecord(scope) || typeof scope.id !== 'string' || !scope.id.trim() ||
      typeof scope.name !== 'string' || !scope.name.trim() || scope.name.trim().length > 80 ||
      typeof scope.enabled !== 'boolean' || typeof scope.include_sensitive !== 'boolean' ||
      !Array.isArray(scope.selected_entity_ids) || !Array.isArray(scope.record_ids) ||
      !Array.isArray(scope.excluded_record_ids)) {
      return null
    }
    const selections = [scope.selected_entity_ids, scope.record_ids, scope.excluded_record_ids]
    if (selections.some((ids) => ids.length > 1000 ||
      !ids.every((id) => typeof id === 'string' && id.trim().length > 0) ||
      new Set(ids).size !== ids.length)) {
      return null
    }
    scopes.push({
      id: scope.id,
      name: scope.name.trim(),
      enabled: scope.enabled,
      selected_entity_ids: [...scope.selected_entity_ids],
      record_ids: [...scope.record_ids],
      excluded_record_ids: [...scope.excluded_record_ids],
      include_sensitive: scope.include_sensitive,
    })
  }
  if (scopes.length > 100 || new Set(scopes.map((scope) => scope.id)).size !== scopes.length) {
    return null
  }
  return { enabled: value.enabled, scopes }
}

function footballTeamsEqual(
  left: FootballSettings['teams'],
  right: FootballSettings['teams'],
): boolean {
  return (
    left.length === right.length &&
    left.every((team, index) => team.id === right[index]?.id && team.name === right[index]?.name)
  )
}

function marketSymbolsEqual(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((symbol, index) => symbol === right[index])
}

export function isPanelWidth(value: unknown): value is number {
  return typeof value === 'number' && value >= 10 && value <= 90
}

export function parseProjectLayout(value: unknown): ProjectLayout | undefined {
  if (!isRecord(value)) return
  const { desk_width, library_width, activity_width, desk_collapsed, library_view } = value
  if (isPanelWidth(desk_width) && isPanelWidth(library_width) && isPanelWidth(activity_width) &&
      typeof desk_collapsed === 'boolean' && (library_view === 'list' || library_view === 'table')) {
    return { desk_width, library_width, activity_width, desk_collapsed, library_view }
  }
}

function parseRuntimeSettings(value: unknown): RuntimeSettings | null {
  if (!isRecord(value)) {
    return null
  }

  const ui: RuntimeSettings['ui'] | null = value.ui === undefined
    ? { experience: 'classic' as const }
    : isRecord(value.ui) && (value.ui.experience === 'classic' || value.ui.experience === 'portfolio')
      ? { experience: value.ui.experience, project_layout: parseProjectLayout(value.ui.project_layout),
          reduced_motion: value.ui.reduced_motion === true, show_backdrop: value.ui.show_backdrop !== false }
      : null
  const features = parseFeatures(value.features)
  const modules = parseModules(value.modules)
  const football = parseFootballSettings(value.football)
  const market = parseMarketSettings(value.market)
  const calendar = parseCalendarSettings(value.calendar)
  const context_vault = parseContextVaultSettings(value.context_vault)
  const mcp = parseMcpSettings(value.mcp)
  const hasToolProfiles = isRecord(value.tool_profiles)
  const tool_profiles = parseToolProfiles(value.tool_profiles)
  const llama_cpp = parseLlamaCppSettings(value.llama_cpp)
  const microsoft_todo = parseMicrosoftTodoSettings(value.microsoft_todo)
  const activity_report_folder = parseActivityReportFolderSettings(value.activity_report_folder)
  const desktop = value.desktop === undefined
    ? { launch_on_startup: false, completion_notifications: false }
    : isRecord(value.desktop) &&
        typeof value.desktop.launch_on_startup === 'boolean' &&
        typeof value.desktop.completion_notifications === 'boolean'
      ? {
          launch_on_startup: value.desktop.launch_on_startup,
          completion_notifications: value.desktop.completion_notifications,
        }
      : null
  const device_context = isRecord(value.device_context) &&
      typeof value.device_context.location_enabled === 'boolean' &&
      Object.keys(value.device_context).every((key) => key === 'location_enabled')
    ? { location_enabled: value.device_context.location_enabled }
    : null
  if (
    !ui ||
    !features ||
    !modules ||
    !mcp ||
    !llama_cpp ||
    !microsoft_todo ||
    !activity_report_folder ||
    !desktop ||
    !device_context ||
    !calendar ||
    !context_vault ||
    !isRecord(value.ask_apex) ||
    !isRecord(value.voice)
  ) {
    return null
  }

  if (typeof value.ask_apex.enabled !== 'boolean') {
    return null
  }
  if (!isAgentKey('apex')) {
    return null
  }
  if (typeof value.ask_apex.sandbox_mode !== 'boolean') {
    return null
  }
  if (typeof value.ask_apex.selected_model !== 'string' || !value.ask_apex.selected_model.trim()) {
    return null
  }
  const cloud = parseCloudSettings(value.ask_apex.cloud)
  const local = parseLocalSettings(value.ask_apex.local)
  if (!cloud || !local) {
    return null
  }
  if (
    !isTtsEngine(value.voice.engine) ||
    !isVoiceGender(value.voice.gender) ||
    !isVoiceMode(value.voice.mode)
  ) {
    return null
  }

  return {
    ui,
    user_designation:
      typeof value.user_designation === 'string' ? value.user_designation : '',
    agent_display_name:
      typeof value.agent_display_name === 'string' ? value.agent_display_name : '',
    features,
    modules,
    football,
    market,
    calendar,
    context_vault,
    ask_apex: {
      allow_project_cloud: value.ask_apex.allow_project_cloud === true,
      allow_project_search: value.ask_apex.allow_project_search === true,
      enabled: value.ask_apex.enabled,
      selected_model: value.ask_apex.selected_model.trim(),
      sandbox_mode: value.ask_apex.sandbox_mode,
      cloud,
      local,
    },
    ...(hasToolProfiles ? { tool_profiles } : {}),
    voice: {
      engine: value.voice.engine,
      gender: value.voice.gender,
      mode: value.voice.mode,
    },
    mcp,
    llama_cpp,
    microsoft_todo,
    activity_report_folder,
    desktop,
    device_context,
  }
}

export function resolveAgentKey(settings: RuntimeSettings['ask_apex']): AgentKey {
  void settings
  return 'apex'
}

export function cloneRuntimeSettings(settings: RuntimeSettings): RuntimeSettings {
  return {
    ui: structuredClone(settings.ui),
    user_designation: settings.user_designation,
    agent_display_name: settings.agent_display_name,
    features: { ...settings.features },
    modules: { ...settings.modules },
    football: {
      teams: settings.football.teams.map((team) => ({ ...team })),
    },
    market: {
      symbols: [...settings.market.symbols],
    },
    calendar: {
      selected_calendar_ids: [...settings.calendar.selected_calendar_ids],
      show_calendar_names: settings.calendar.show_calendar_names,
    },
    context_vault: {
      enabled: settings.context_vault.enabled,
      scopes: settings.context_vault.scopes.map((scope) => ({
        ...scope,
        selected_entity_ids: [...scope.selected_entity_ids],
        record_ids: [...scope.record_ids],
        excluded_record_ids: [...scope.excluded_record_ids],
      })),
    },
    ask_apex: {
      ...settings.ask_apex,
      cloud: {
        ...settings.ask_apex.cloud,
        hosted_tools: { ...settings.ask_apex.cloud.hosted_tools },
      },
      local: { ...settings.ask_apex.local },
    },
    ...(settings.tool_profiles
      ? {
          tool_profiles: {
            custom_profiles: settings.tool_profiles.custom_profiles.map((profile) => ({
              ...profile,
              tool_names: [...profile.tool_names],
            })),
            default_profile_by_runtime: {
              ...settings.tool_profiles.default_profile_by_runtime,
            },
          },
        }
      : {}),
    voice: { ...settings.voice },
    mcp: {
      enabled: settings.mcp.enabled,
      servers: {
        github: { ...settings.mcp.servers.github },
        brave: { ...settings.mcp.servers.brave },
        alphavantage: { ...settings.mcp.servers.alphavantage },
      },
    },
    llama_cpp: { ...settings.llama_cpp },
    microsoft_todo: { ...settings.microsoft_todo },
    activity_report_folder: { ...settings.activity_report_folder },
    desktop: { ...settings.desktop },
    device_context: { ...settings.device_context },
  }
}

export function parseSettingsResponse(body: unknown): SettingsResponse | null {
  if (!isRecord(body)) {
    return null
  }

  const settings = parseRuntimeSettings(body.settings)
  if (!settings) {
    return null
  }

  if (typeof body.local_file_present !== 'boolean') {
    return null
  }
  if (typeof body.local_override_active !== 'boolean') {
    return null
  }
  if (body.load_warning !== null && typeof body.load_warning !== 'string') {
    return null
  }
  if (typeof body.dev_mode_active !== 'boolean') {
    return null
  }
  if (typeof body.demo_mode_active !== 'boolean') {
    return null
  }

  return {
    settings,
    github_configured: typeof body.github_configured === 'boolean' ? body.github_configured : undefined,
    notion_configured: typeof body.notion_configured === 'boolean' ? body.notion_configured : undefined,
    local_file_present: body.local_file_present,
    local_override_active: body.local_override_active,
    load_warning: body.load_warning,
    dev_mode_active: body.dev_mode_active,
    demo_mode_active: body.demo_mode_active,
  }
}

function diffSection<T extends object>(
  baseline: T,
  draft: T,
): Partial<T> | undefined {
  const patch: Partial<T> = {}
  let dirty = false

  for (const key of Object.keys(draft) as Array<keyof T>) {
    if (
      draft[key] !== baseline[key] &&
      JSON.stringify(draft[key]) !== JSON.stringify(baseline[key])
    ) {
      patch[key] = draft[key]
      dirty = true
    }
  }

  return dirty ? patch : undefined
}

export function diffSettingsPatch(
  baseline: RuntimeSettings,
  draft: RuntimeSettings,
): SettingsPatch {
  const patch: SettingsPatch = {}

  if (baseline.user_designation !== draft.user_designation) {
    patch.user_designation = draft.user_designation
  }

  if (baseline.agent_display_name !== draft.agent_display_name) {
    patch.agent_display_name = draft.agent_display_name
  }

  const ui = diffSection(baseline.ui, draft.ui)
  if (ui) patch.ui = ui

  const features = diffSection(baseline.features, draft.features)
  if (features) {
    patch.features = features
  }

  const modules = diffSection(baseline.modules, draft.modules)
  if (modules) {
    patch.modules = modules
  }

  if (!footballTeamsEqual(baseline.football.teams, draft.football.teams)) {
    patch.football = {
      teams: draft.football.teams
        .filter((team) => team.id > 0 && team.name.trim().length > 0)
        .map((team) => ({ id: team.id, name: team.name.trim() })),
    }
  }

  if (!marketSymbolsEqual(baseline.market.symbols, draft.market.symbols)) {
    patch.market = {
      symbols: [...draft.market.symbols],
    }
  }

  if (JSON.stringify(baseline.calendar) !== JSON.stringify(draft.calendar)) {
    patch.calendar = {
      selected_calendar_ids: [...draft.calendar.selected_calendar_ids],
      show_calendar_names: draft.calendar.show_calendar_names,
    }
  }

  if (JSON.stringify(baseline.context_vault) !== JSON.stringify(draft.context_vault)) {
    patch.context_vault = {
      enabled: draft.context_vault.enabled,
      scopes: draft.context_vault.scopes.map((scope) => ({
        ...scope,
        selected_entity_ids: [...scope.selected_entity_ids],
        record_ids: [...scope.record_ids],
        excluded_record_ids: [...scope.excluded_record_ids],
      })),
    }
  }

  const agentSettings = diffSection(baseline.ask_apex, draft.ask_apex)
  if (agentSettings) {
    patch.ask_apex = agentSettings
    if (agentSettings.cloud) {
      const before = baseline.ask_apex.cloud
      const after = draft.ask_apex.cloud
      const cloud = diffSection(before, after)
      if (cloud?.hosted_tools) {
        patch.ask_apex.cloud = { ...cloud, hosted_tools: diffSection(before.hosted_tools, after.hosted_tools) }
      } else {
        patch.ask_apex.cloud = cloud
      }
    }
  }

  if (JSON.stringify(baseline.tool_profiles) !== JSON.stringify(draft.tool_profiles)) {
    const draftProfiles = draft.tool_profiles ?? {
      custom_profiles: [],
      default_profile_by_runtime: {},
    }
    patch.tool_profiles = {
      custom_profiles: draftProfiles.custom_profiles.map((profile) => ({
        ...profile,
        tool_names: [...profile.tool_names],
      })),
      default_profile_by_runtime: { ...draftProfiles.default_profile_by_runtime },
    }
  }

  const voice = diffSection(baseline.voice, draft.voice)
  if (voice) {
    patch.voice = voice
  }

  const mcpServers: NonNullable<SettingsPatch['mcp']>['servers'] = {}
  for (const provider of MCP_PROVIDER_IDS) {
    if (baseline.mcp.servers[provider].enabled !== draft.mcp.servers[provider].enabled) {
      mcpServers[provider] = { enabled: draft.mcp.servers[provider].enabled }
    }
  }
  if (
    baseline.mcp.enabled !== draft.mcp.enabled ||
    Object.keys(mcpServers).length > 0
  ) {
    patch.mcp = {}
    if (baseline.mcp.enabled !== draft.mcp.enabled) {
      patch.mcp.enabled = draft.mcp.enabled
    }
    if (Object.keys(mcpServers).length > 0) {
      patch.mcp.servers = mcpServers
    }
  }

  const llamaCpp = diffSection(baseline.llama_cpp, draft.llama_cpp)
  if (llamaCpp) {
    patch.llama_cpp = llamaCpp
  }

  const microsoftTodo = diffSection(baseline.microsoft_todo, draft.microsoft_todo)
  if (microsoftTodo) {
    patch.microsoft_todo = microsoftTodo
  }

  const activityReportFolder = diffSection(baseline.activity_report_folder, draft.activity_report_folder)
  if (activityReportFolder) {
    patch.activity_report_folder = activityReportFolder
  }

  const desktop = diffSection(baseline.desktop, draft.desktop)
  if (desktop) patch.desktop = desktop

  const deviceContext = diffSection(baseline.device_context, draft.device_context)
  if (deviceContext) patch.device_context = deviceContext

  return patch
}

export function isSettingsPatchEmpty(patch: SettingsPatch): boolean {
  return (
    patch.ui === undefined &&
    patch.user_designation === undefined &&
    patch.agent_display_name === undefined &&
    patch.features === undefined &&
    patch.modules === undefined &&
    patch.football === undefined &&
    patch.market === undefined &&
    patch.calendar === undefined &&
    patch.context_vault === undefined &&
    patch.ask_apex === undefined &&
    patch.voice === undefined &&
    patch.mcp === undefined &&
    patch.llama_cpp === undefined &&
    patch.microsoft_todo === undefined &&
    patch.activity_report_folder === undefined &&
    patch.desktop === undefined &&
    patch.device_context === undefined
  )
}

export function settingsAreEqual(a: RuntimeSettings, b: RuntimeSettings): boolean {
  return isSettingsPatchEmpty(diffSettingsPatch(a, b))
}

export function buildSettingsTimingRuntime(input: {
  briefingRunning: boolean
  briefingStep: number | null
  isSpeaking: boolean
  isCortexQuerying: boolean
}): SettingsTimingRuntime {
  const step = input.briefingStep
  const briefingActive = input.briefingRunning

  return {
    briefingActive,
    briefingStep: step,
    isSpeaking: input.isSpeaking,
    isCortexQuerying: input.isCortexQuerying,
  }
}

export function resolveEffectiveTiming(
  group: SettingsTimingFieldGroup,
  runtime: SettingsTimingRuntime,
): SettingsEffectiveTiming {
  if (group === 'features' || group === 'modules' || group === 'football') {
    return runtime.briefingActive ? 'Applies next briefing' : 'Active'
  }

  if (group === 'market') {
    return 'Active'
  }

  if (group === 'calendar') {
    return runtime.briefingActive ? 'Applies next briefing' : 'Active'
  }

  if (group === 'agent_queries') {
    return runtime.isCortexQuerying ? 'Applies next response' : 'Active'
  }

  if (group === 'mcp' || group === 'llama_cpp') {
    return 'Active'
  }

  // voice
  if (runtime.isSpeaking) {
    return 'Applies next delivery'
  }

  const step = runtime.briefingStep
  if (step !== null && step >= 1 && step <= 3) {
    return 'Applies this delivery'
  }

  return 'Active'
}

export function parseMcpStatusResponse(body: unknown): McpStatusResponse | null {
  if (
    !isRecord(body) ||
    typeof body.enabled !== 'boolean' ||
    typeof body.status !== 'string' ||
    !(VALID_MCP_STATUSES as readonly string[]).includes(body.status) ||
    typeof body.reason !== 'string' ||
    !Array.isArray(body.servers)
  ) {
    return null
  }
  const servers = body.servers.map((server) => {
    if (
      !isRecord(server) ||
      typeof server.id !== 'string' ||
      typeof server.enabled !== 'boolean' ||
      (server.transport !== 'http' && server.transport !== 'stdio') ||
      typeof server.status !== 'string' ||
      !(VALID_MCP_STATUSES as readonly string[]).includes(server.status) ||
      typeof server.reason !== 'string' ||
      !Array.isArray(server.registered_tools) ||
      !server.registered_tools.every((tool) => typeof tool === 'string')
    ) {
      return null
    }
    return {
      id: server.id,
      enabled: server.enabled,
      transport: server.transport,
      status: server.status,
      reason: server.reason,
      registered_tools: server.registered_tools,
    }
  })
  if (servers.some((server) => server === null)) {
    return null
  }
  return {
    enabled: body.enabled,
    status: body.status as McpStatusResponse['status'],
    reason: body.reason,
    servers: servers as McpStatusResponse['servers'],
  }
}

const VALID_LLAMA_CPP_SERVER_STATES = [
  'disabled',
  'external_connected',
  'managed_running',
  'starting',
  'managed_stopped',
  'startup_failed',
] as const

const VALID_LLAMA_CPP_OWNERSHIP = ['none', 'external', 'apex'] as const

export function parseLlamaCppServerStatusResponse(
  body: unknown,
): LlamaCppServerStatusResponse | null {
  if (
    !isRecord(body) ||
    typeof body.enabled !== 'boolean' ||
    typeof body.managed !== 'boolean' ||
    typeof body.ownership !== 'string' ||
    !(VALID_LLAMA_CPP_OWNERSHIP as readonly string[]).includes(body.ownership) ||
    typeof body.state !== 'string' ||
    !(VALID_LLAMA_CPP_SERVER_STATES as readonly string[]).includes(body.state) ||
    !(body.last_error === null || typeof body.last_error === 'string')
  ) {
    return null
  }
  return {
    enabled: body.enabled,
    managed: body.managed,
    ownership: body.ownership as LlamaCppServerStatusResponse['ownership'],
    state: body.state as LlamaCppServerStatusResponse['state'],
    last_error: body.last_error,
  }
}

export async function extractSettingsErrorDetail(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && typeof body.detail === 'string' && body.detail.trim()) {
      return body.detail
    }
    if (isRecord(body) && Array.isArray(body.detail)) {
      return `Settings request failed (${response.status})`
    }
  } catch {
    // Fall through to status-based message.
  }
  return `Settings request failed (${response.status})`
}
