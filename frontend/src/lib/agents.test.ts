import { describe, expect, it } from 'vitest'

import {
  AGENT_KEYS,
  formatContextWindowLabel,
  formatReasoningLabel,
  isAgentKey,
  providerDisplayName,
  resolveLowestReasoningEffort,
  usesSandboxHistory,
} from './agents'

describe('agents helpers', () => {
  it('exposes only the singular APEX Agent key', () => {
    expect(AGENT_KEYS).toEqual(['apex'])
    expect(isAgentKey('apex')).toBe(true)
    expect(isAgentKey('unknown')).toBe(false)
  })

  it('labels providers for display without changing their technical IDs', () => {
    expect(providerDisplayName('gemini')).toBe('Google AI Studio')
    expect(providerDisplayName('openrouter')).toBe('OpenRouter')
  })

  it('formats known context windows compactly', () => {
    expect(formatContextWindowLabel(8192)).toBe('8K')
    expect(formatContextWindowLabel(32768)).toBe('32K')
    expect(formatContextWindowLabel(131072)).toBe('132K')
    expect(formatContextWindowLabel(1048576)).toBe('1M')
    expect(formatContextWindowLabel(1310720)).toBe('1M')
    expect(formatContextWindowLabel(null)).toBeNull()
  })

  it('humanizes model reasoning options without changing canonical value meaning', () => {
    expect(formatReasoningLabel('none')).toBe('None')
    expect(formatReasoningLabel('minimal')).toBe('Minimal')
    expect(formatReasoningLabel('low')).toBe('Low')
    expect(formatReasoningLabel('medium')).toBe('Medium')
    expect(formatReasoningLabel('high')).toBe('High')
    expect(formatReasoningLabel('xhigh')).toBe('Extra High')
    expect(formatReasoningLabel('max')).toBe('Max')
    expect(formatReasoningLabel(null)).toBe('')
  })

  it('uses sandbox history only in DEV_MODE with sandbox enabled', () => {
    expect(usesSandboxHistory(false, true)).toBe(false)
    expect(usesSandboxHistory(true, false)).toBe(false)
    expect(usesSandboxHistory(true, true)).toBe(true)
  })

  it('resolves lowest reasoning effort preference correctly', () => {
    expect(resolveLowestReasoningEffort(['none', 'low', 'high', 'max'])).toBe('none')
    expect(resolveLowestReasoningEffort(['minimal', 'low', 'medium', 'high'])).toBe('minimal')
    expect(resolveLowestReasoningEffort(['low', 'medium', 'high'])).toBe('low')
    expect(resolveLowestReasoningEffort(['medium', 'high'])).toBe('medium')
    expect(resolveLowestReasoningEffort(['high', 'max'])).toBe('high')
    expect(resolveLowestReasoningEffort(null)).toBeNull()
    expect(resolveLowestReasoningEffort([])).toBeNull()
  })
})
