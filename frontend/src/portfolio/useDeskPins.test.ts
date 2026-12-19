import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { ProjectLibraryRow } from './projectLibrary'
import type { RepositoryLinks } from './types'
import { useDeskPins } from './useDeskPins'

afterEach(() => vi.unstubAllGlobals())

function pin(id: string, state: 'note' | 'done' | 'next_up' = 'note'): ProjectLibraryRow {
  return {
    key: { kind: 'pin', id }, source: 'pins', title: 'Edited ' + id, reference_id: 'ref-' + id,
    in_focus: false, start_here: false, waiting: false, available: true, state,
    updated_at: '2026-01-01T00:00:00Z', time_kind: 'updated', repository: null,
    item_kind: null, number: null, number_label: null, draft: null, anchor_title: null, anchor_id: null, review_version: null,
  }
}

function page(rows: ProjectLibraryRow[], next_cursor: string | null = null, repository_links: RepositoryLinks = {}) {
  return Response.json({ revision: 1, desk_revision: 2, rows, total: 30, next_cursor, coverage: {}, repository_links })
}

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  const recordRepositoryLinks = vi.fn((_mode, links: RepositoryLinks) => links)
  const render = (ids: string[], links: RepositoryLinks = {}) => renderHook(
    ({ version, links }) => useDeskPins('project', 'sandbox', {
      repositoryLinksByMode: { sandbox: links }, recordRepositoryLinks,
    }, version, [...ids]),
    { initialProps: { version: 'a', links } },
  )
  return { fetch, render, recordRepositoryLinks }
}

it('shows six recent notes and reuses the rest of the active page for focus without rereading', async () => {
  const { fetch, render } = setup()
  const rows = Array.from({ length: 6 }, (_, i) => pin(String(i), 'next_up'))
  rows.splice(1, 0, { ...pin('6'), in_focus: true })
  fetch.mockResolvedValueOnce(page(rows, 'more'))
  const { result, rerender } = render(['6'])
  await waitFor(() => expect(result.current.loading).toBe(false))
  rerender({ version: 'a', links: {} })
  expect(result.current.recent).toEqual(rows.filter(row => !row.in_focus))
  expect(result.current.placed.get('6')).toEqual(rows[1])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ scope: 'pins', sort: 'recent' })
})

it('pages through focus by pin ID including Done and stops once requested pins are found', async () => {
  const { fetch, render } = setup()
  fetch.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([pin('other')], 'more'))
    .mockResolvedValueOnce(page([{ ...pin('target', 'done'), in_focus: true }], 'unused'))
  const { result } = render(['target'])
  await waitFor(() => expect(result.current.placed.get('target')).toMatchObject({ title: 'Edited target', state: 'done' }))
  expect(result.current.placed.size).toBe(1)
  expect(fetch.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { source: 'pins', state: 'in_focus' }, { source: 'pins', state: 'in_focus', cursor: 'more' },
  ])
})

it('aborts superseded reads and ignores late responses even when transport ignores cancellation', async () => {
  const { fetch, render, recordRepositoryLinks } = setup()
  let finish!: (response: Response) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(page([pin('new')]))
  const { result, rerender } = render([])
  rerender({ version: 'b', links: {} })
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(async () => finish(page([pin('old')])))
  expect(result.current.recent).toEqual([pin('new')])
  expect(recordRepositoryLinks).toHaveBeenCalledTimes(1)
})

it('hides stale results immediately and retries with the current link policy', async () => {
  const { fetch, render } = setup()
  const before = { repo: { url: 'https://github.com/example/repo', revision: 1 } }
  const after = { repo: { url: null, revision: 2 } }
  fetch.mockResolvedValueOnce(page([{ ...pin('a'), in_focus: true }], null, before)).mockResolvedValueOnce(page([pin('b')], null, after))
  const { result, rerender } = render(['a'], before)
  await waitFor(() => expect(result.current.placed.has('a')).toBe(true))
  rerender({ version: 'a', links: after })
  expect(result.current.failed).toBe(true)
  expect(result.current.recent).toEqual([])
  expect(result.current.placed.size).toBe(0)
  fetch.mockResolvedValueOnce(page([], null, after))
  act(() => result.current.retry())
  await waitFor(() => expect(result.current.recent).toEqual([pin('b')]))
  expect(result.current.failed).toBe(false)
})
