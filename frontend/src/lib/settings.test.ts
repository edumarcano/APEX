import { describe, expect, it } from 'vitest'

import {
  buildSettingsTimingRuntime,
  cloneRuntimeSettings,
  defaultSandboxMode,
  diffSettingsPatch,
  filterAgentSettingsForDevMode,
  isSettingsPatchEmpty,
  parseMcpStatusResponse,
  parseSettingsResponse,
  resolveAppliedAgentSelection,
  resolveAgentKey,
  resolveHistoryPartition,
  resolveInitialAgentSelection,
  resolveEffectiveTiming,
  settingsAreEqual,
} from './settings'
import {
  BASE_SETTINGS,
  buildMcpStatusResponse,
  buildSettingsResponse,
} from '../test/settingsFixtures'

describe('assistant boot hydration', () => {
  it('does not reapply the saved selection after initial hydration', () => {
    const saved = { agent: 'apex' as const, effort: 'medium' as const }

    expect(resolveInitialAgentSelection(false, saved, 'apex')).toEqual(saved)
    expect(resolveInitialAgentSelection(true, saved, 'apex')).toBeNull()
  })

  it('preserves a selected session agent after a DEV_MODE settings response', () => {
    const response = buildSettingsResponse()
    response.dev_mode_active = true
    response.settings.ask_apex.sandbox_mode = true

    expect(resolveAppliedAgentSelection(response, 'apex', true)).toEqual({
      runtime: 'cloud',
      agent: 'apex',
      modelId: 'z-ai/glm-5.3-flash',
      effort: 'low',
      sandboxMode: true,
    })
  })

  it('defaults sandbox mode on during initial DEV_MODE hydration', () => {
    const response = buildSettingsResponse(undefined, { dev_mode_active: true })
    response.settings.ask_apex.sandbox_mode = false

    expect(resolveAppliedAgentSelection(response, 'apex', false)).toEqual({
      runtime: 'cloud',
      agent: 'apex',
      modelId: 'z-ai/glm-5.3-flash',
      effort: 'low',
      sandboxMode: false,
    })
    expect(defaultSandboxMode(undefined)).toBe(true)
  })

  it('keeps nested cloud and local preferences while filtering DEV_MODE selection fields', () => {
    expect(filterAgentSettingsForDevMode({
      selected_model: 'gemma-4-E2B-Q4_K_M.gguf',
      sandbox_mode: true,
      cloud: { effort: 'high', hosted_tools: { google_search: false } },
      local: { context_window: 32768, reasoning_mode: 'focused' },
    })).toEqual({
      selected_model: 'gemma-4-E2B-Q4_K_M.gguf',
      sandbox_mode: true,
      cloud: { effort: 'high', hosted_tools: { google_search: false } },
      local: { context_window: 32768, reasoning_mode: 'focused' },
    })
  })

  it('resolves history partitions from sandbox mode', () => {
    expect(resolveHistoryPartition(false, true)).toBe('production')
    expect(resolveHistoryPartition(true, false)).toBe('production')
    expect(resolveHistoryPartition(true, true)).toBe('sandbox')
  })
})

describe('settings response parsing', () => {
  it('accepts a complete valid response', () => {
    expect(parseSettingsResponse(buildSettingsResponse())).toEqual(
      buildSettingsResponse(),
    )
  })

  it('defaults an older settings response to Classic and preserves Portfolio edits', () => {
    const body = buildSettingsResponse()
    const olderSettings = { ...body.settings }
    Reflect.deleteProperty(olderSettings, 'ui')
    expect(parseSettingsResponse({ ...body, settings: olderSettings })?.settings.ui.experience).toBe('classic')
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.ui.experience = 'portfolio'
    expect(BASE_SETTINGS.ui.experience).toBe('classic')
    const patch = diffSettingsPatch(BASE_SETTINGS, draft)
    expect(patch).toEqual({ ui: { experience: 'portfolio' } })
    expect(isSettingsPatchEmpty(patch)).toBe(false)
  })

  it('ignores legacy email and defaults missing project permissions to off even with tools enabled', () => {
    const legacy = structuredClone(buildSettingsResponse())
    Reflect.deleteProperty(legacy.settings.ask_apex, 'allow_project_search')
    Reflect.deleteProperty(legacy.settings.ask_apex, 'allow_project_cloud')
    Object.assign(legacy.settings.features, { email: true })
    legacy.settings.mcp.enabled = true
    legacy.settings.mcp.servers.brave.enabled = true
    const parsed = parseSettingsResponse(legacy)
    expect(parsed?.settings.ask_apex).toMatchObject({ allow_project_cloud: false, allow_project_search: false })
    expect(parsed?.settings.features).not.toHaveProperty('email')
  })

  it('ignores the retired News feature in older settings responses', () => {
    const response = buildSettingsResponse()
    const legacyResponse = {
      ...response,
      settings: { ...response.settings, features: { ...response.settings.features, news: true } },
    }

    const parsedFeatures = parseSettingsResponse(legacyResponse)?.settings.features
    expect(parsedFeatures).toEqual(BASE_SETTINGS.features)
    expect(parsedFeatures).not.toHaveProperty('news')
  })

  it.each([
    ['experience', ['settings', 'ui', 'experience'], 'unknown'],
    ['feature boolean', ['settings', 'features', 'weather'], 'yes'],
    ['device location preference', ['settings', 'device_context', 'location_enabled'], 'yes'],
    ['market boolean', ['settings', 'features', 'market'], 'yes'],
    ['module boolean', ['settings', 'modules', 'f1'], 1],
    ['Agent queries enabled', ['settings', 'ask_apex', 'enabled'], null],
    ['selected model', ['settings', 'ask_apex', 'selected_model'], ''],
    ['sandbox mode', ['settings', 'ask_apex', 'sandbox_mode'], 'yes'],
    ['cloud model', ['settings', 'ask_apex', 'cloud', 'last_model'], ''],
    ['cloud effort', ['settings', 'ask_apex', 'cloud', 'effort'], 'invalid'],
    ['local model', ['settings', 'ask_apex', 'local', 'last_model'], ''],
    ['local context window', ['settings', 'ask_apex', 'local', 'context_window'], 0],
    ['local reasoning mode', ['settings', 'ask_apex', 'local', 'reasoning_mode'], 'invalid'],
    ['voice engine', ['settings', 'voice', 'engine'], 'invalid'],
    ['voice gender', ['settings', 'voice', 'gender'], 'invalid'],
    ['voice mode', ['settings', 'voice', 'mode'], 'invalid'],
    ['MCP master boolean', ['settings', 'mcp', 'enabled'], 'yes'],
    ['MCP provider boolean', ['settings', 'mcp', 'servers', 'github', 'enabled'], 1],
    ['local file flag', ['local_file_present'], 'false'],
    ['local override flag', ['local_override_active'], 0],
    ['load warning', ['load_warning'], 42],
    ['development mode flag', ['dev_mode_active'], 'false'],
    ['demo mode flag', ['demo_mode_active'], undefined],
  ])('rejects a malformed %s', (_label, path, replacement) => {
    const body = structuredClone(buildSettingsResponse()) as unknown as Record<
      string,
      unknown
    >
    let target = body
    for (const segment of path.slice(0, -1)) {
      target = target[segment] as Record<string, unknown>
    }
    target[path[path.length - 1]] = replacement

    expect(parseSettingsResponse(body)).toBeNull()
  })

  it('rejects missing settings sections', () => {
    const body = structuredClone(buildSettingsResponse()) as unknown as Record<
      string,
      unknown
    >
    delete (body.settings as Record<string, unknown>).voice

    expect(parseSettingsResponse(body)).toBeNull()
  })

  it('requires the new device context section and rejects extra location fields', () => {
    const missing = structuredClone(buildSettingsResponse()) as unknown as Record<string, unknown>
    delete (missing.settings as Record<string, unknown>).device_context
    expect(parseSettingsResponse(missing)).toBeNull()

    const extra = structuredClone(buildSettingsResponse()) as unknown as Record<string, unknown>
    ;((extra.settings as Record<string, unknown>).device_context as Record<string, unknown>).latitude = 47.6
    expect(parseSettingsResponse(extra)).toBeNull()
  })
})

describe('settings cloning and mutations', () => {
  it('deep clones settings values to isolate draft mutations', () => {
    const clone = cloneRuntimeSettings(BASE_SETTINGS)

    expect(clone).toEqual(BASE_SETTINGS)
    expect(clone).not.toBe(BASE_SETTINGS)
    expect(clone.features).not.toBe(BASE_SETTINGS.features)
    expect(clone.modules).not.toBe(BASE_SETTINGS.modules)
    expect(clone.ask_apex).not.toBe(BASE_SETTINGS.ask_apex)
    expect(clone.ask_apex.cloud).not.toBe(BASE_SETTINGS.ask_apex.cloud)
    expect(clone.ask_apex.local).not.toBe(BASE_SETTINGS.ask_apex.local)
    expect(clone.voice).not.toBe(BASE_SETTINGS.voice)
    expect(clone.mcp).not.toBe(BASE_SETTINGS.mcp)
    expect(clone.mcp.servers.github).not.toBe(BASE_SETTINGS.mcp.servers.github)
  })

  it('preserves Context vault selections through parse, clone, and patch', () => {
    const vaultSettings = {
      ...BASE_SETTINGS,
      context_vault: {
        enabled: true,
        scopes: [{
          id: '2b3f6110-4c85-4f4f-950a-8aefba30c120',
          name: 'Planning',
          enabled: true,
          selected_entity_ids: ['ac907b7a-c7a4-441c-ad2c-b044d1247cbc'],
          record_ids: [],
          excluded_record_ids: [],
          include_sensitive: false,
        }],
      },
    }
    const parsed = parseSettingsResponse(buildSettingsResponse(vaultSettings))
    expect(parsed?.settings.context_vault).toEqual(vaultSettings.context_vault)

    const clone = cloneRuntimeSettings(vaultSettings)
    expect(clone.context_vault).not.toBe(vaultSettings.context_vault)
    expect(clone.context_vault.scopes[0]).not.toBe(vaultSettings.context_vault.scopes[0])
    expect(clone.context_vault.scopes[0]?.selected_entity_ids)
      .not.toBe(vaultSettings.context_vault.scopes[0]?.selected_entity_ids)

    expect(diffSettingsPatch(BASE_SETTINGS, clone)).toEqual({
      context_vault: vaultSettings.context_vault,
    })
  })

  it('resolves the singular APEX Agent from settings', () => {
    expect(resolveAgentKey(BASE_SETTINGS.ask_apex)).toBe('apex')
  })

  it('includes football teams and market symbols in settings patches', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.football.teams = [{ id: 81, name: 'Barcelona' }]
    draft.market.symbols = ['SPY', 'AAPL']

    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({
      football: { teams: [{ id: 81, name: 'Barcelona' }] },
      market: { symbols: ['SPY', 'AAPL'] },
    })
  })

  it('includes explicit empty calendar selection and attribution changes in settings patches', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.calendar.selected_calendar_ids = []
    draft.calendar.show_calendar_names = false

    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toMatchObject({
      calendar: { selected_calendar_ids: [], show_calendar_names: false },
    })
  })

  it('preserves agent_display_name in parse, clone, and diff', () => {
    const withName = {
      ...BASE_SETTINGS,
      agent_display_name: 'Nova',
    }
    const parsed = parseSettingsResponse(
      buildSettingsResponse(withName, { local_override_active: true }),
    )
    expect(parsed?.settings.agent_display_name).toBe('Nova')
    expect(cloneRuntimeSettings(withName).agent_display_name).toBe('Nova')

    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.features.weather = false
    expect(diffSettingsPatch(BASE_SETTINGS, draft).agent_display_name).toBeUndefined()

    draft.agent_display_name = 'Nova'
    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toMatchObject({
      agent_display_name: 'Nova',
      features: { weather: false },
    })
  })

  it('generates a patch containing only dirty fields', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.user_designation = 'Chief'
    draft.features.weather = false
    draft.features.market = false
    draft.ask_apex.selected_model = 'gemma-4-E2B-Q4_K_M.gguf'
    draft.ask_apex.local.context_window = 32768
    draft.voice.gender = 'male'
    draft.voice.mode = 'manual'
    draft.mcp.enabled = true
    draft.mcp.servers.github.enabled = true

    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({
      user_designation: 'Chief',
      features: { weather: false, market: false },
      ask_apex: {
        selected_model: 'gemma-4-E2B-Q4_K_M.gguf',
        local: {
          ...BASE_SETTINGS.ask_apex.local,
          context_window: 32768,
        },
      },
      voice: { gender: 'male', mode: 'manual' },
      mcp: {
        enabled: true,
        servers: { github: { enabled: true } },
      },
    })
  })

  it('does not resubmit model, reasoning or provider choices when changing one Gemini tool', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.ask_apex.cloud.hosted_tools.google_maps = false
    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({
      ask_apex: { cloud: { hosted_tools: { google_maps: false } } },
    })
  })

  it('includes llama_cpp changes in settings patches', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.llama_cpp.enabled = true
    draft.llama_cpp.managed = true
    draft.llama_cpp.host = 'http://localhost:8181'
    draft.llama_cpp.executable_path = 'C:\\Tools\\llama-server.exe'
    draft.llama_cpp.preset_path = 'C:\\Tools\\preset.ini'
    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({
      llama_cpp: {
        enabled: true,
        managed: true,
        host: 'http://localhost:8181',
        executable_path: 'C:\\Tools\\llama-server.exe',
        preset_path: 'C:\\Tools\\preset.ini',
      },
    })
    expect(isSettingsPatchEmpty(diffSettingsPatch(BASE_SETTINGS, draft))).toBe(false)
  })

  it('clones, parses, and patches desktop preferences', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.desktop.launch_on_startup = true
    draft.desktop.completion_notifications = true
    expect(cloneRuntimeSettings(draft).desktop).toEqual(draft.desktop)
    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({
      desktop: { launch_on_startup: true, completion_notifications: true },
    })
    expect(parseSettingsResponse(buildSettingsResponse(draft))?.settings.desktop).toEqual(draft.desktop)
  })

  it('round-trips and patches only the device location preference', () => {
    const draft = cloneRuntimeSettings(BASE_SETTINGS)
    draft.device_context.location_enabled = true
    expect(parseSettingsResponse(buildSettingsResponse(draft))?.settings.device_context).toEqual({ location_enabled: true })
    expect(diffSettingsPatch(BASE_SETTINGS, draft)).toEqual({ device_context: { location_enabled: true } })
  })

  it('reports no patch when settings are equal', () => {
    expect(settingsAreEqual(BASE_SETTINGS, cloneRuntimeSettings(BASE_SETTINGS))).toBe(true)
    expect(isSettingsPatchEmpty(diffSettingsPatch(BASE_SETTINGS, BASE_SETTINGS))).toBe(true)
  })

  it('parses MCP status responses', () => {
    expect(parseMcpStatusResponse(buildMcpStatusResponse())).toEqual(buildMcpStatusResponse())
  })

  it('resolves effective timing for settings groups', () => {
    const runtime = buildSettingsTimingRuntime({
      briefingRunning: true,
      briefingStep: 2,
      isSpeaking: false,
      isCortexQuerying: false,
    })
    expect(resolveEffectiveTiming('features', runtime)).toBe('Applies next briefing')
    expect(resolveEffectiveTiming('agent_queries', {
      ...runtime,
      isCortexQuerying: true,
    })).toBe('Applies next response')
  })
})
