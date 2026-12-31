import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSettingsEditor, useWorkspacePreferences } from './useSettingsEditor'
import {
  BASE_SETTINGS,
  buildSettingsResponse,
  jsonResponse,
} from '../test/settingsFixtures'

describe('useSettingsEditor', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('retries a rejected route preference without overwriting the other routes', async () => {
    const saved = structuredClone(BASE_SETTINGS)
    saved.ui.focus_speed = 'slow'
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse(saved)))
    const { result } = renderHook(() => useWorkspacePreferences('production'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => result.current.save({ ui: { focus_speed: 'slow' } }))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.data?.settings.ui.focus_speed).toBeUndefined()
    await act(async () => result.current.retry())
    expect(result.current.data?.settings.ui.focus_speed).toBe('slow')
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body))).toEqual({ ui: { focus_speed: 'slow' } })
  })

  it('reloads authoritative settings instead of replaying a rejected change', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
      .mockResolvedValueOnce(new Response(null, { status: 422 }))
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const { result } = renderHook(() => useWorkspacePreferences('production'))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => result.current.save({ ui: { focus_speed: 'slow' } }))
    await waitFor(() => expect(result.current.status).toBe('error'))
    await act(async () => result.current.retry())
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.method ?? 'GET').toBe('GET')
    expect(result.current.status).toBe('ready')
  })

  it('loads a fresh editable snapshot when opened', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))

    const { result } = renderHook(() => useSettingsEditor({ open: true }))

    await waitFor(() => expect(result.current.loadStatus).toBe('ready'))
    expect(result.current.baseline).toEqual(BASE_SETTINGS)
    expect(result.current.draft).toEqual(BASE_SETTINGS)
    expect(result.current.draft).not.toBe(result.current.baseline)
  })

  it('aborts an in-progress load when closed', async () => {
    let requestSignal: AbortSignal | undefined
    vi.mocked(fetch).mockImplementationOnce((_input, init) => {
      requestSignal = init?.signal ?? undefined
      return new Promise<Response>(() => undefined)
    })

    const { rerender } = renderHook(
      ({ open }: { open: boolean }) => useSettingsEditor({ open }),
      { initialProps: { open: true } },
    )

    await waitFor(() => expect(requestSignal).toBeDefined())
    rerender({ open: false })

    expect(requestSignal?.aborted).toBe(true)
  })

  it('submits only dirty fields and replaces the baseline after success', async () => {
    const savedSettings = structuredClone(BASE_SETTINGS)
    savedSettings.features.weather = false
    const applied = vi.fn()
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse(savedSettings)))

    const { result } = renderHook(() =>
      useSettingsEditor({ open: true, onApplied: applied }),
    )
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'))

    act(() => {
      result.current.setDraft((previous) => ({
        ...previous,
        features: { ...previous.features, weather: false },
      }))
    })
    await act(async () => {
      expect(await result.current.save()).toBe(true)
    })

    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/api/v1/settings'),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ features: { weather: false } }),
      }),
    )
    expect(result.current.baseline).toEqual(savedSettings)
    expect(result.current.draft).toEqual(savedSettings)
    expect(result.current.isDirty).toBe(false)
    expect(applied).toHaveBeenCalledWith(buildSettingsResponse(savedSettings), BASE_SETTINGS)
  })

  it('preserves the dirty draft and reports an API failure', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
      .mockResolvedValueOnce(
        jsonResponse({ detail: 'Unable to persist settings.' }, { status: 503 }),
      )

    const { result } = renderHook(() => useSettingsEditor({ open: true }))
    await waitFor(() => expect(result.current.loadStatus).toBe('ready'))

    act(() => {
      result.current.setDraft((previous) => ({
        ...previous,
        ask_apex: { ...previous.ask_apex, enabled: false },
      }))
    })
    await act(async () => {
      expect(await result.current.save()).toBe(false)
    })

    expect(result.current.draft?.ask_apex.enabled).toBe(false)
    expect(result.current.baseline?.ask_apex.enabled).toBe(true)
    expect(result.current.isDirty).toBe(true)
    expect(result.current.saveError).toBe('Unable to persist settings.')
  })
})
