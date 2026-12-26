import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { useCortex } from './useCortex'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('reads the unselected catalog on demand without polling or probing a provider', async () => {
  vi.useFakeTimers()
  const catalog = [{ model_id: 'gemini-helium', provider: 'gemini', runtime: 'cloud' }]
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    key: 'apex', display_name: 'Lynx', description: '', selected_model: null, model_catalog: catalog,
  }))
  const { result, rerender } = renderHook(enabled => useCortex(enabled), { initialProps: false })
  expect(fetch).not.toHaveBeenCalled()
  rerender(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
  expect(result.current.cortexAgent?.selected_model).toBeNull()
  expect(result.current.modelCatalog).toEqual(catalog)
  expect(fetch.mock.calls).toEqual([[API_ENDPOINTS.cortexAgent]])
  await act(() => result.current.refreshAgentsStatus())
  expect(fetch).toHaveBeenCalledTimes(2)
})
