import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectBrowse, type BrowseSession } from './ProjectBrowse'
import type { ProjectLibraryQuery, ProjectLibraryRow } from './projectLibrary'
import { ProjectModeConflict } from './useProjectSnapshot'

afterEach(() => vi.unstubAllGlobals())

function issue(id: string): ProjectLibraryRow {
  return {
    key: { kind: 'github', id }, source: 'github', title: id, reference_id: null, in_focus: false,
    start_here: false, waiting: false, available: true, state: 'open', updated_at: null, time_kind: null,
    repository: null, item_kind: 'issue', number: null, number_label: '#9007199254740993', draft: null,
    anchor_title: null, anchor_id: null, review_version: null,
  }
}

function page(rows: ProjectLibraryRow[], next_cursor: string | null = null) {
  return Response.json({ revision: 3, desk_revision: 1, total: 2, rows, next_cursor, coverage: {}, repository_links: {} })
}

function setup(read: (query: ProjectLibraryQuery) => Response | Promise<Response>, pinRequest?: { id: string }) {
  const session: BrowseSession = {}
  const onPlace = vi.fn()
  const onLibrary = vi.fn()
  const conflict = vi.fn()
  vi.stubGlobal('fetch', vi.fn((_url, init) => read(JSON.parse(init.body))))
  const view = (version = '1') => <ProjectModeConflict.Provider value={conflict}>
    <ProjectBrowse pinRequest={pinRequest} session={session} projectId="one" mode="sandbox" version={version} busy={false}
      items={[]} onPlace={onPlace} onLibrary={onLibrary} visible searchRequest={0}
      linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: (_, links) => links }}
      renderInspector={row => <h2>{row.title}</h2>} />
  </ProjectModeConflict.Provider>
  const { rerender } = render(view())
  return { session, onPlace, onLibrary, conflict, refresh: () => rerender(view('2')) }
}

it('restores the originating result and advances inspection through a cursor boundary', async () => {
  const user = userEvent.setup()
  setup(query => query.source === 'pins' ? page([]) :
    query.cursor === 'more' ? page([issue('Second')]) : page([issue('First')], 'more'))
  await user.click(await screen.findByRole('button', { name: /^First/ }))
  await user.click(screen.getByRole('button', { name: 'Next' }))
  expect(await screen.findByRole('heading', { name: 'Second' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByRole('button', { name: /^Second/ })).toHaveFocus()
  await user.keyboard('{ArrowUp}{Enter}')
  expect(screen.getByRole('heading', { name: 'First' })).toBeVisible()
})

it('keeps per-collection filters and rejects late responses when the scope changes', async () => {
  let resolve!: (response: Response) => void
  const slow = new Promise<Response>(done => { resolve = done })
  const { onLibrary } = setup(query => query.scope === 'issues' ? slow : page([issue(query.query || 'Branch')]))
  fireEvent.click(screen.getByRole('button', { name: 'PRs' }))
  expect(await screen.findByText('Branch')).toBeVisible()
  resolve(page([issue('Wrong scope')]))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'topic' } })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'title' } })
  expect(await screen.findByText('topic')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Saved' }))
  fireEvent.click(screen.getByRole('button', { name: 'PRs' }))
  expect(screen.getByRole('searchbox')).toHaveValue('topic')
  fireEvent.click(screen.getByRole('button', { name: 'Full Library' }))
  expect(onLibrary).toHaveBeenCalledWith({ scope: 'pull_requests', query: 'topic', sort: 'title' })
  expect(screen.queryByText('Wrong scope')).toBeNull()
})

it('adds once and restores keyboard focus on the following result after the Desk revision changes', async () => {
  const { onPlace, refresh } = setup(() => page([issue('A'), issue('B')]))
  fireEvent.click(await screen.findByRole('button', { name: /Add to focus · A/ }))
  expect(onPlace).toHaveBeenCalledExactlyOnceWith({ kind: 'github', id: 'A' }, undefined, undefined)
  refresh()
  await waitFor(() => expect(screen.getByText('B').closest('button')).toHaveFocus())
})

it('keeps a completed pin inspectable without offering placement', async () => {
  const finished: ProjectLibraryRow = { ...issue('Finished'), key: { kind: 'pin', id: 'completed' },
    source: 'pins', state: 'done', item_kind: null, number_label: null }
  setup(() => page([finished]))
  fireEvent.click(await screen.findByRole('button', { name: 'Pins' }))
  const inspect = await screen.findByRole('button', { name: /Finished/ })
  expect(screen.queryByRole('button', { name: /Add to focus/ })).toBeNull()
  fireEvent.click(inspect)
  expect(await screen.findByRole('heading', { name: 'Finished' })).toBeVisible()
})

it('propagates a mode conflict without displaying stale results', async () => {
  const { conflict } = setup(() => new Response(null, { status: 412 }))
  await waitFor(() => expect(conflict).toHaveBeenCalledOnce())
  expect(screen.queryByRole('list')).toBeNull()
})

it('requests an off-page pin directly without paging the collection', async () => {
  const key = { kind: 'pin', id: 'later' } as const
  const requests: ProjectLibraryQuery[] = []
  setup(query => {
    requests.push(query)
    if (!query.key) return page([], query.cursor ? null : 'more')
    const pin = { ...issue('Later'), key, source: 'pins', state: 'note', item_kind: null, number_label: null }
    return Response.json({ revision: 3, desk_revision: 1, total: 1, rows: [pin], next_cursor: null,
      coverage: {}, repository_links: {} })
  }, { id: key.id })
  expect(await screen.findByRole('heading', { name: 'Later' })).toBeVisible()
  expect(requests.filter(query => query.source === 'pins')).toEqual([{ source: 'pins', key }])
  expect(requests.some(query => query.cursor)).toBe(false)
})
