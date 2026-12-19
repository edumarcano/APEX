import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import type { ReferenceLinkPolicy } from './projectChoices'
import { LibraryCollection, type LibrarySession } from './LibraryCollection'
import type { ProjectLibraryQuery, ProjectLibraryRow } from './projectLibrary'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function pin(id: string, patch?: Partial<ProjectLibraryRow>): ProjectLibraryRow {
  return {
    key: { kind: 'pin', id }, source: 'pins', title: id, reference_id: null, in_focus: false,
    start_here: false, waiting: false, available: true, state: 'note', updated_at: null, time_kind: null,
    repository: null, item_kind: null, number: null, number_label: null, draft: null,
    anchor_title: null, anchor_id: null, review_version: null, ...patch,
  }
}

function page(rows: ProjectLibraryRow[], next_cursor: string | null = null) {
  return Response.json({ revision: 3, desk_revision: 1, total: 101, rows, next_cursor, coverage: {}, repository_links: {} })
}

function setup(read: (query: ProjectLibraryQuery) => Response | Promise<Response>, initialQuery?: ProjectLibraryQuery) {
  const session: LibrarySession = {}
  const props = {
    session, projectId: 'one', mode: 'sandbox' as const, version: '1', busy: false, initialQuery,
    items: [], onBatch: vi.fn().mockResolvedValue(false), onInspect: vi.fn(), searchRequest: 0,
    onManage: vi.fn(), onCursorConflict: vi.fn(), presentation: 'list' as const, onPresentation: vi.fn(), onResults: vi.fn(),
    linkPolicy: { repositoryLinksByMode: {}, recordRepositoryLinks: (_, links) => links } satisfies ReferenceLinkPolicy,
  }
  vi.stubGlobal('fetch', vi.fn((_url, init) => read(JSON.parse(init.body))))
  const view = render(<LibraryCollection {...props} />)
  return { props, ...view }
}

it('selects only eligible rows per page and submits mixed identities in result order, retaining failed choices', async () => {
  const link = pin('Same', { source: 'links', key: { kind: 'reference', id: 'one' }, state: 'saved' })
  const { props } = setup(query => query.cursor ? page([link]) : page([
    pin('one', { title: 'Same' }), pin('Placed', { in_focus: true }), pin('Missing', { available: false }),
    pin('Review', { key: { kind: 'notion', id: 'note' }, source: 'notion', state: 'review', review_version: '1' }),
  ], 'next'))
  for (const name of ['Placed', 'Missing', 'Review']) {
    expect(await screen.findByRole('checkbox', { name: 'Select ' + name })).toBeDisabled()
  }
  expect(screen.queryByText('Select page')).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Same' }))
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
  await screen.findByRole('checkbox', { name: /Select Same · Link 2/ })
  fireEvent.click(screen.getByRole('button', { name: 'Select page' }))
  const first = screen.getByRole('checkbox', { name: 'Select Same · Pin 1' })
  expect(first).toBeChecked()
  const add = screen.getByRole('button', { name: 'Add to focus' })
  fireEvent.click(add)
  expect(props.onBatch).toHaveBeenCalledExactlyOnceWith([{ kind: 'pin', id: 'one' }, link.key])
  expect(first).toBeChecked()
  props.onBatch.mockResolvedValueOnce(true)
  fireEvent.click(add)
  await waitFor(() => expect(first).not.toBeChecked())
  expect(screen.queryByText('Select page')).toBeNull()
})

it('carries Browse scope, clears filters independently of search, and invalidates stale inspection and selection', async () => {
  const read = vi.fn(() => page([pin('Found')]))
  const { props } = setup(read, { scope: 'pins', query: 'needle', sort: 'title' })
  const box = await screen.findByRole('checkbox', { name: 'Select Found' })
  fireEvent.click(box)
  fireEvent.click(screen.getByRole('button', { name: 'Search everything' }))
  expect(props.onResults).toHaveBeenLastCalledWith(null)
  expect(await screen.findByRole('checkbox', { name: 'Select Found' })).not.toBeChecked()
  fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), { target: { value: 'github' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'State or kind' }), { target: { value: 'history' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Group by source' }))
  await waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({
    scope: 'all', source: 'github', state: 'history', group_by_source: true, query: 'needle', sort: 'title',
  })))
})

it('moves across a cursor with arrows, inspects without selecting and preserves selection across presentations and visits', async () => {
  const user = userEvent.setup()
  const a = pin('First')
  const b = pin('Second')
  const { props, rerender, unmount } = setup(query => query.cursor ? page([b]) : page([a], 'next'))
  const first = await screen.findByRole('button', { name: 'First' })
  first.focus()
  await user.keyboard('{ArrowDown}')
  expect(await screen.findByRole('button', { name: 'Second' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(props.onInspect).toHaveBeenCalledWith(b, [a, b])
  expect(screen.queryByRole('button', { name: 'Add to focus' })).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select First' }))
  const calls = props.onResults.mock.calls.length
  rerender(<LibraryCollection {...props} presentation="table" selectedKey="pin:Second" searchRequest={1} />)
  expect(screen.getByRole('searchbox')).toHaveFocus()
  expect(screen.getByRole('columnheader', { name: 'Updated' })).toBeVisible()
  expect(screen.getByRole('button', { current: true })).toHaveTextContent('Second')
  expect(props.onResults).toHaveBeenCalledTimes(calls)
  unmount()
  render(<LibraryCollection {...props} />)
  expect(await screen.findByRole('checkbox', { name: 'Select First' })).toBeChecked()
  expect(screen.getByText('Second')).toBeVisible()
})

it('blocks the 101st choice before submission', async () => {
  setup(query => {
    const offset = Number(query.cursor ?? 0)
    return page(Array.from({ length: offset === 100 ? 1 : 25 }, (_, index) => pin(String(offset + index))),
      offset === 100 ? null : String(offset + 25))
  })
  for (let index = 0; index < 4; index++) {
    await screen.findByText(String(index * 25))
    if (!index) fireEvent.click(screen.getByLabelText('Select 0'))
    fireEvent.click(screen.getByText('Select page'))
    fireEvent.click(screen.getByText('Load more'))
  }
  expect(await screen.findByLabelText('Select 100')).toBeDisabled()
  expect(screen.getByText('Select page')).toBeDisabled()
  fireEvent.click(screen.getByLabelText('Select 0'))
  expect(screen.getByLabelText('Select 100')).toBeEnabled()
})

it('temporarily compacts the table without saving a layout change or losing scroll and selection', async () => {
  let measure!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  const { props, rerender } = setup(() => page([pin('Keep')]))
  fireEvent.click(await screen.findByLabelText('Select Keep'))
  rerender(<LibraryCollection {...props} presentation="table" />)
  const scroll = screen.getByRole('table').parentElement!
  fireEvent.scroll(scroll, { target: { scrollTop: 150 } })
  scroll.scrollTop = 0
  width.mockReturnValue(340)
  act(measure)
  expect(screen.getByRole('list')).toBeVisible()
  expect(scroll.scrollTop).toBe(150)
  width.mockReturnValue(800)
  act(measure)
  expect(screen.getByRole('table')).toBeVisible()
  expect(screen.getByLabelText('Select Keep')).toBeChecked()
  expect(props.onPresentation).not.toHaveBeenCalled()
})

it('retains inspection while a requested page loads and releases the paging callback on unmount', async () => {
  let finish!: (response: Response) => void
  const next = new Promise<Response>(resolve => { finish = resolve })
  const first = pin('Current')
  const { props, unmount } = setup(query => query.cursor ? next : page([first], 'next'))
  await screen.findByText('Current')
  const { session, onResults } = props
  expect(session.hasMore).toBe(true)
  act(() => session.more!())
  expect(session.hasMore).toBe(false)
  expect(session.more).toBeUndefined()
  expect(onResults).toHaveBeenLastCalledWith([first])
  const second = pin('Following')
  finish(page([second], 'later'))
  await screen.findByText('Following')
  expect(onResults).toHaveBeenLastCalledWith([first, second])
  expect(session.hasMore).toBe(true)
  unmount()
  expect(session.more).toBeUndefined()
})

it('discards selection before replaying a changed cursor with the same item ID', async () => {
  let changed = false
  const { props } = setup(query => {
    if (!query.cursor) return page([pin('same', { title: changed ? 'Revised' : 'Original' })], 'next')
    if (changed) return page([pin('Another')])
    changed = true
    return new Response(null, { status: 409 })
  })
  fireEvent.click(await screen.findByLabelText('Select Original'))
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
  expect(await screen.findByLabelText('Select Revised')).not.toBeChecked()
  expect(props.onCursorConflict).toHaveBeenCalledOnce()
  expect(props.onBatch).not.toHaveBeenCalled()
})

it('switches quick filters without carrying incompatible constraints or losing the search', async () => {
  const read = vi.fn(() => page([pin('Plan', { waiting: true, in_focus: true })]))
  setup(read, { query: 'plan', scope: 'issues', sort: 'oldest' })
  expect(await screen.findByText('Waiting')).toBeVisible()
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(screen.getByRole('button', { name: 'No repository coverage' }))
  expect(screen.getByRole('tooltip')).toBeVisible()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  for (const [name, source, state] of [['Notion', 'notion', null], ['PRs', null, 'pull_request']] as const) {
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({
      query: 'plan', sort: 'oldest', scope: 'all', source, state,
    })))
  }
})

it('rechecks eligibility when Sources closes without losing the search or unaffected selections', async () => {
  let placed = false
  const { props, rerender } = setup(() => page([pin('One', { in_focus: placed }), pin('Two')]), { query: 'work' })
  fireEvent.click(await screen.findByLabelText('Select One'))
  fireEvent.click(screen.getByLabelText('Select Two'))
  fireEvent.click(screen.getByRole('button', { name: '+ Sources' }))
  expect(props.onManage).toHaveBeenCalledOnce()
  rerender(<LibraryCollection {...props} managing />)
  placed = true
  rerender(<LibraryCollection {...props} managing={false} />)
  expect(await screen.findByLabelText('Select One')).toBeDisabled()
  expect(screen.getByLabelText('Select One')).not.toBeChecked()
  expect(screen.getByLabelText('Select Two')).toBeChecked()
  expect(screen.getByRole('searchbox')).toHaveValue('work')
})
