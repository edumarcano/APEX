import type {
  AgentKey,
  CloudEffort,
  HostedTool,
  ModelCatalogEntry,
} from '../types/telemetry'

export const AGENT_KEYS = ['apex'] as const satisfies readonly AgentKey[]

export function agentShortName(displayName: string): string {
  return displayName.replace(/^Apex\s+/i, '')
}

/** True for any selectable Cortex Agent key. */
export function isAgentKey(value: unknown): value is AgentKey {
  return value === 'apex'
}

export function providerDisplayName(provider: string | null | undefined): string {
  if (provider === 'openrouter') {
    return 'OpenRouter'
  }
  if (provider === 'gemini') {
    return 'Google AI Studio'
  }
  return provider || 'Provider'
}

export function formatAgentPricing(entry: ModelCatalogEntry | null | undefined): string {
  if (!entry?.pricing) {
    return 'Standard pricing'
  }
  const { input_per_million, output_per_million } = entry.pricing
  return `$${input_per_million.toFixed(2)}/M in · $${output_per_million.toFixed(2)}/M out`
}

/** Compact label for known context-window sizes (e.g. 8192 → 8K, 1048576 → 1M). */
export function formatContextWindowLabel(
  tokens: number | null | undefined,
): string | null {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return null
  }
  if (tokens >= 1_000_000) {
    return '1M'
  }
  if (tokens === 131072) {
    return '132K'
  }
  if (tokens % 1024 === 0) {
    return `${tokens / 1024}K`
  }
  if (tokens % 1000 === 0) {
    return `${tokens / 1000}K`
  }
  return String(tokens)
}

/** Humanize reasoning level without changing its canonical meaning. */
export function formatReasoningLabel(option: string | null | undefined): string {
  if (!option) return ''
  switch (option.trim().toLowerCase()) {
    case 'none':
      return 'None'
    case 'minimal':
      return 'Minimal'
    case 'low':
      return 'Low'
    case 'medium':
      return 'Medium'
    case 'high':
      return 'High'
    case 'xhigh':
    case 'extra_high':
    case 'extra high':
      return 'Extra High'
    case 'max':
      return 'Max'
    default:
      return option.charAt(0).toUpperCase() + option.slice(1)
  }
}

export function findModelCatalogEntry(
  modelId: string,
  catalog: readonly ModelCatalogEntry[],
): ModelCatalogEntry | null {
  return catalog.find((entry) => entry.model_id === modelId) ?? null
}

export function hostedCapabilitiesForModel(
  modelId: string,
  catalog: readonly ModelCatalogEntry[],
): HostedTool[] {
  return findModelCatalogEntry(modelId, catalog)?.hosted_capabilities ?? []
}

export function usesSandboxHistory(
  devModeActive: boolean,
  sandboxMode: boolean,
): boolean {
  return devModeActive && sandboxMode
}

const REASONING_RANK: readonly CloudEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

export function resolveLowestReasoningEffort(
  options: readonly CloudEffort[] | null | undefined,
): CloudEffort | null {
  if (!options || options.length === 0) return null
  for (const candidate of REASONING_RANK) {
    if (options.includes(candidate)) return candidate
  }
  return options[0] ?? null
}
