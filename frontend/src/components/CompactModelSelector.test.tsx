import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { ModelCatalogEntry } from '../types/telemetry'
import { CompactModelSelector } from './CompactModelSelector'

const catalog: ModelCatalogEntry[] = [
  { model_id: 'z-ai/glm-5.3-flash', display_name: 'GLM 5.3 Flash', provider: 'openrouter', runtime: 'cloud', reasoning_options: ['none', 'low', 'high', 'max'], default_reasoning: 'high', pricing: { currency: 'USD', pricing_version: 'test', billing_basis: 'standard', input_per_million: 0.2, output_per_million: 0.4, cached_input_per_million: null, long_context_threshold_tokens: null, long_context_input_per_million: null, long_context_output_per_million: null, long_context_cached_input_per_million: null }, hosted_capabilities: [], status: 'configured' },
  { model_id: 'openai/gpt-6-luna', display_name: 'GPT-6 Luna', provider: 'openrouter', runtime: 'cloud', reasoning_options: ['none', 'low', 'high'], default_reasoning: 'low', hosted_capabilities: [], status: 'verified' },
]

describe('CompactModelSelector', () => {
  it('supports keyboard selection of Ember without account notices', async () => {
    const user = userEvent.setup()
    const ember: ModelCatalogEntry = {
      ...catalog[1], model_id: 'meta/muse-ember-1.1', display_name: 'Muse Ember 1.1',
      reasoning_options: ['minimal', 'low', 'high'],
    }
    const select = vi.fn()
    render(<CompactModelSelector selectedModelId={catalog[0].model_id} onModelChange={select} catalog={[catalog[0], ember]} />)
    await user.tab()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(screen.getByRole('option', { name: /GLM/ })).toHaveFocus())
    await user.keyboard('{ArrowDown}')
    const option = screen.getByRole('option', { name: /Muse Ember/ })
    expect(option).toHaveFocus()
    expect(option).not.toHaveAccessibleName(/Safety Retention|BYOK/i)
    await user.keyboard('{Enter}')
    expect(select).toHaveBeenCalledWith(ember.model_id)
  })

  it('shows the selected model and its provider metadata', async () => {
    const user = userEvent.setup()
    render(<CompactModelSelector selectedModelId={catalog[0].model_id} onModelChange={vi.fn()} catalog={catalog} />)
    await user.click(screen.getByRole('button', { name: /model: glm 5\.3 flash/i }))
    const listbox = screen.getByRole('listbox', { name: /select model/i })
    expect(within(listbox).getByText('GLM 5.3 Flash')).toBeInTheDocument()
    expect(within(listbox).getAllByText(/OpenRouter · Reasoning configurable/i)[0]).toBeInTheDocument()
  })

  it.each([null, 'retired'])('requires an explicit choice for %s', async selectedModelId => {
    const onModelChange = vi.fn()
    const user = userEvent.setup()
    render(<CompactModelSelector selectedModelId={selectedModelId} onModelChange={onModelChange} catalog={catalog} presentation="composer" />)
    await user.click(screen.getByRole('button', { name: /Model: Select model/i }))
    expect(screen.queryByRole('option', { selected: true })).toBeNull()
    expect(screen.queryByRole('button', { name: /Reasoning, currently/ })).toBeNull()
    expect(onModelChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('option', { name: /GLM/ }))
    expect(onModelChange).toHaveBeenCalledWith(catalog[0].model_id)
  })

  it('uses per-model availability without treating another runtime as authoritative', async () => {
    const user = userEvent.setup()
    const availabilityCatalog: ModelCatalogEntry[] = [
      { ...catalog[0], credentials_configured: false, status: 'disabled' },
      { ...catalog[1], status: 'configured' },
    ]
    render(<CompactModelSelector selectedModelId={catalog[1].model_id} onModelChange={vi.fn()} catalog={availabilityCatalog} />)
    await user.click(screen.getByRole('button', { name: /model: gpt-6 luna/i }))
    const popover = screen.getByRole('listbox', { name: /select model/i })
    expect(within(popover).getByRole('option', { name: /glm 5\.3 flash/i })).toBeDisabled()
    expect(within(popover).getByText(/OpenRouter · Missing API key/i)).toBeInTheDocument()
    expect(within(popover).getByRole('option', { name: /gpt-6 luna/i })).not.toBeDisabled()
  })

  it('labels the selected cloud LED accessibly and overrides cached green while offline', async () => {
    const user = userEvent.setup()
    render(<CompactModelSelector selectedModelId={catalog[1].model_id} onModelChange={vi.fn()} catalog={catalog} />)

    const led = screen.getByRole('img', { name: 'Availability: Verified' })
    expect(led).toHaveClass('hud-led--live')
    expect(screen.getByRole('button', { name: /availability verified/i })).toBeInTheDocument()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    fireEvent.offline(window)
    expect(screen.getByRole('img', { name: 'Availability: Browser offline' })).toHaveClass('hud-led--error')

    await user.click(screen.getByRole('button', { name: /model: gpt-6 luna/i }))
    expect(screen.getByRole('option', { name: /gpt-6 luna/i })).toBeEnabled()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    fireEvent.online(window)
  })

  it('shows configured credentials as neutral and rate limits as errors', () => {
    const configured = [{ ...catalog[0], credentials_configured: true, status: 'configured' as const }]
    const { rerender } = render(<CompactModelSelector selectedModelId={catalog[0].model_id} onModelChange={vi.fn()} catalog={configured} />)
    expect(screen.getByRole('img', { name: 'Availability: Configured' })).not.toHaveClass('hud-led--live')

    rerender(<CompactModelSelector selectedModelId={catalog[0].model_id} onModelChange={vi.fn()} catalog={[{ ...catalog[0], status: 'rate_limited' }]} />)
    expect(screen.getByRole('img', { name: 'Availability: Rate limited' })).toHaveClass('hud-led--error')
  })

  it('integrates the selected model and reasoning value and exposes supported effort choices separately', async () => {
    const user = userEvent.setup()
    const onEffortChange = vi.fn()
    render(<CompactModelSelector
      selectedModelId={catalog[0].model_id}
      onModelChange={vi.fn()}
      catalog={catalog}
      presentation="composer"
      cloudEffort="high"
      onEffortChange={onEffortChange}
    />)

    const trigger = screen.getByRole('button', { name: /model: glm 5\.3 flash, reasoning high/i })
    expect(trigger).toHaveTextContent('GLM 5.3 Flash')
    expect(trigger).toHaveTextContent('High')
    await user.click(trigger)
    const menu = screen.getByRole('listbox', { name: /select model/i })
    expect(within(menu).getByText(/In .*Out .* \/ 1M/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reasoning, currently High' }))
    expect(screen.getByRole('group', { name: 'Reasoning effort' })).toBeInTheDocument()
    await user.click(trigger)
    await user.click(trigger)
    expect(screen.queryByRole('group', { name: 'Reasoning effort' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reasoning, currently High' }))
    await user.click(screen.getByRole('button', { name: 'Low' }))
    expect(onEffortChange).toHaveBeenCalledWith('low')
  })

  it('scrolls the model menu to the final reasoning choice when reasoning expands', async () => {
    const user = userEvent.setup()
    const geminiCatalog: ModelCatalogEntry[] = [{
      ...catalog[0],
      model_id: 'google/gemini-test',
      display_name: 'Gemini',
      provider: 'gemini',
      reasoning_options: ['low', 'medium', 'high'],
    }]
    render(<CompactModelSelector
      selectedModelId={geminiCatalog[0].model_id}
      onModelChange={vi.fn()}
      catalog={geminiCatalog}
      presentation="composer"
      cloudEffort="low"
    />)

    await user.click(screen.getByRole('button', { name: /model: gemini, reasoning low/i }))
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('option', { name: /gemini/i }))
    })
    const reasoningToggle = screen.getByRole('button', { name: 'Reasoning, currently Low' })
    const menuScrollContainer = screen.getByRole('listbox', { name: /select model/i }).parentElement
    expect(menuScrollContainer).not.toBeNull()
    Object.defineProperty(menuScrollContainer, 'scrollHeight', { configurable: true, value: 360 })

    await user.click(reasoningToggle)

    expect(menuScrollContainer).toHaveProperty('scrollTop', 360)
    const reasoningChoices = screen.getByRole('group', { name: 'Reasoning effort' })
    expect(within(reasoningChoices).getByRole('button', { name: 'High' })).toBeInTheDocument()
    expect(document.activeElement).toBe(reasoningToggle)
  })

  it('disables model changes during a run even when the menu was already open', async () => {
    const props = { selectedModelId: catalog[0].model_id, onModelChange: vi.fn(), catalog }
    const { rerender } = render(<CompactModelSelector {...props} />)
    await userEvent.click(screen.getByRole('button', { name: /model: glm/i }))
    expect(screen.getByRole('listbox')).toBeVisible()
    rerender(<CompactModelSelector {...props} disabled isQuerying />)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByRole('button', { name: /model: glm/i })).toBeDisabled()
  })
})
