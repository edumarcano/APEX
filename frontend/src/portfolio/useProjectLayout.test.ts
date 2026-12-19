import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useProjectLayout, type ProjectLayoutSession } from './useProjectLayout'

afterEach(() => vi.unstubAllGlobals())

function settings(width: number, collapsed = true) {
  return Response.json({ settings: { ui: { project_layout: {
    desk_width: width, desk_collapsed: collapsed, library_width: 37, activity_width: 38, library_view: 'list',
  } } } })
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

it('renders immediately, merges late defaults around a gesture and restores the project on return', async () => {
  const read = deferredResponse()
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(read.promise).mockRejectedValueOnce(Error())
  vi.stubGlobal('fetch', fetch)
  const session = {}
  const { result, unmount } = renderHook(() => useProjectLayout(session))
  expect(result.current).toMatchObject({ width: 35, collapsed: true })
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  act(() => result.current.save({ width: 57.5 }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  const request = fetch.mock.calls[1][1]
  expect(request?.method).toBe('PATCH')
  expect(JSON.parse(String(request?.body))).toEqual({ ui: { project_layout: { desk_width: 57.5 } } })
  await act(async () => read.resolve(settings(33, false)))
  expect(result.current).toMatchObject({ width: 57.5, collapsed: false })
  unmount()
  const other = renderHook(() => useProjectLayout(session))
  expect(other.result.current).toMatchObject({ width: 57.5, collapsed: false })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('discards a superseded project read and tolerates an unavailable profile', async () => {
  const read = deferredResponse()
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(read.promise).mockRejectedValueOnce(Error())
  vi.stubGlobal('fetch', fetch)
  const first = {}
  const { result, rerender } = renderHook((session: ProjectLayoutSession) => useProjectLayout(session), {
    initialProps: first,
  })
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  rerender({})
  await act(async () => read.resolve(settings(55)))
  expect(first).toEqual({})
  expect(result.current).toMatchObject({ width: 35, collapsed: true })
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
})

it('orders committed changes without blocking local interaction or saving invalid widths', async () => {
  const write = deferredResponse()
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(write.promise).mockResolvedValueOnce(Response.json({}))
  vi.stubGlobal('fetch', fetch)
  const session: ProjectLayoutSession = { width: 52, collapsed: false, libraryWidth: 37, activityWidth: 38, presentation: 'list' }
  const { result } = renderHook(() => useProjectLayout(session))
  act(() => {
    result.current.save({ width: 99 })
    result.current.save({ collapsed: true })
    result.current.save({ collapsed: false })
  })
  expect(result.current).toMatchObject({ width: 52, collapsed: false })
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  write.resolve(new Response(null, { status: 503 }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).ui.project_layout))
    .toEqual([{ desk_collapsed: true }, { desk_collapsed: false }])
})

it('saves Library presentation and width independently of Desk defaults', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(settings(55)).mockResolvedValueOnce(Response.json({}))
  vi.stubGlobal('fetch', fetch)
  const session = {}
  const { result } = renderHook(() => useProjectLayout(session))
  await waitFor(() => expect(result.current.width).toBe(55))
  act(() => result.current.save({ libraryWidth: 43, presentation: 'table' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    ui: { project_layout: { library_width: 43, library_view: 'table' } },
  })
  expect(result.current).toMatchObject({ width: 55, collapsed: true, libraryWidth: 43, presentation: 'table' })
})
