import type { ApexDataState, AgentInitialSelection, CloudEffort } from '../types/telemetry'
import type { UiExperience } from '../types/settings'
import { isAgentKey } from './agents'

export type ClassicBootSettings = Partial<Pick<ApexDataState,
  'agentInitialSelection' | 'defaultAgent' | 'agentQueriesEnabled' | 'marketEnabled' |
  'demoModeActive' | 'devModeActive' | 'voiceMode'>>

export type BootConfig = { experience: UiExperience; classic: ClassicBootSettings }

export function parseBootConfig(value: unknown): BootConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const body = value as Record<string, unknown>
  if (body.ui_experience !== undefined && body.ui_experience !== 'classic' && body.ui_experience !== 'portfolio') return null
  const classic = parseClassicBootSettings(body)
  if (body.ui_experience === undefined && Object.keys(classic).length === 0) return null
  return { experience: body.ui_experience ?? 'classic', classic }
}

export function parseClassicBootSettings(body: Record<string, unknown>): ClassicBootSettings {
  const agentInitialSelection = parseAgentInitialSelection(body.cortex_initial_selection)
  const voiceMode = parseEnum(body.voice_mode, ['off', 'manual', 'automatic'] as const)
  return {
    ...(agentInitialSelection ? { agentInitialSelection, defaultAgent: agentInitialSelection.agent } : {}),
    ...(typeof body.ask_apex_enabled === 'boolean' ? { agentQueriesEnabled: body.ask_apex_enabled } : {}),
    ...(typeof body.market_enabled === 'boolean' ? { marketEnabled: body.market_enabled } : {}),
    ...(typeof body.demo_mode_active === 'boolean' ? { demoModeActive: body.demo_mode_active } : {}),
    ...(typeof body.dev_mode_active === 'boolean' ? { devModeActive: body.dev_mode_active } : {}),
    ...(voiceMode ? { voiceMode } : {}),
  }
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

function parseEnum<T extends string>(value: unknown, values: readonly T[]): T | null {
  return typeof value === 'string' && values.includes(value as T) ? value as T : null
}

function parseAgentInitialSelection(value: unknown): AgentInitialSelection | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const record = value as Record<string, unknown>
  const runtime = record.runtime
  const agent = record.agent
  const modelId = record.model_id
  if (runtime !== 'cloud' && runtime !== 'local') {
    return undefined
  }
  if (!isAgentKey(agent) || typeof modelId !== 'string' || modelId.length === 0) {
    return undefined
  }
  const effort =
    record.effort === null || record.effort === undefined
      ? null
      : parseEnum(record.effort, VALID_CLOUD_EFFORTS)
  if (record.effort !== null && record.effort !== undefined && effort === null) {
    return undefined
  }
  return {
    runtime,
    agent,
    modelId,
    effort,
  }
}
