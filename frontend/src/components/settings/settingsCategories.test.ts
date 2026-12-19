import { describe, expect, it } from 'vitest'

import { BASE_SETTINGS } from '../../test/settingsFixtures'
import { getCategoryDirtyMap, resolveConnectorStatus, SETTINGS_CATEGORIES } from './settingsCategories'

describe('Sports runtime connector status', () => {
  it('recognizes only canonical independent sport connector names', () => {
    expect(resolveConnectorStatus('sports', true, ['f1'], true).tone).toBe('error')
    expect(resolveConnectorStatus('sports', true, ['football'], true).tone).toBe('error')
  })

  it('keeps disabled and unchecked Sports status neutral', () => {
    expect(resolveConnectorStatus('sports', false, ['f1'], true).tone).toBe('neutral')
    expect(resolveConnectorStatus('sports', true, ['f1'], false).tone).toBe('neutral')
  })
})

it('groups editable preferences under the five shared tabs', () => {
  expect(SETTINGS_CATEGORIES.map(item => item.label)).toEqual([
    'Projects', 'Lynx & Models', 'Sources & MCP', 'App & Display', 'System & Diagnostics',
  ])
  const draft = structuredClone(BASE_SETTINGS)
  draft.ask_apex.allow_project_search = true
  draft.features.calendar = true
  draft.ui.reduced_motion = true
  expect(getCategoryDirtyMap(BASE_SETTINGS, draft)).toEqual({
    projects: false, intelligence: true, integrations: true, desktop: true, system_status: false,
  })
})
