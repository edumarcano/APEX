import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CrestContext, useCrestActivity, useCrestSignal } from './crest'
import { workspaceClient } from './workspaceData'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function setup() {
  const { result: activity } = renderHook(useCrestActivity)
  const signal = renderHook((feedback?: { kind: 'saved' | 'error' }) => useCrestSignal(feedback), {
    wrapper: ({ children }) => <CrestContext value={activity.current}>{children}</CrestContext>,
  })
  return { activity, ...signal }
}

it('resumes pending work after save, failure, Lynx cancellation and overlapping refreshes', () => {
  vi.useFakeTimers()
  const { activity, result, rerender } = setup()
  let first!: () => void
  let second!: () => void
  act(() => {
    first = activity.current.beginSync()
    second = activity.current.beginSync()
    activity.current.setLynx('lynx')
  })
  const saved = { kind: 'saved' } as const
  rerender(saved)
  expect(result.current).toBe('saved')
  act(() => vi.advanceTimersByTime(1400))
  expect(result.current).toBe('lynx')
  act(() => {
    first()
    activity.current.setLynx('stopping')
  })
  rerender(saved)
  expect(result.current).toBe('stopping')
  act(() => activity.current.setLynx(undefined))
  rerender({ kind: 'error' })
  expect(result.current).toBe('error')
  act(() => vi.advanceTimersByTime(2600))
  expect(result.current).toBe('sync')
  act(second)
  rerender()
  expect(result.current).toBeUndefined()
})

it('reports a failed GitHub response but releases an aborted refresh without a failure', async () => {
  const { activity, result, rerender } = setup()
  const client = workspaceClient('production', vi.fn(), activity.current.beginSync)
  const controller = new AbortController()
  vi.stubGlobal('fetch', vi.fn()
    .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
    }))
    .mockResolvedValueOnce(new Response(null, { status: 503 })))
  let pending!: Promise<void>
  act(() => { pending = client.sources.refreshRepository('a', controller.signal) })
  rerender()
  expect(result.current).toBe('sync')
  await act(async () => {
    controller.abort()
    await expect(pending).rejects.toBeDefined()
  })
  rerender()
  expect(result.current).toBeUndefined()
  await act(async () => {
    await expect(client.sources.refreshRepository('a')).rejects.toBeDefined()
  })
  rerender()
  expect(result.current).toBe('syncError')
})
