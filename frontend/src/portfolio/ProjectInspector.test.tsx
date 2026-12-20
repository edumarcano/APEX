import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { LibraryWorkspace, type LibraryVisit } from './LibraryWorkspace'
import { LynxContext, type LynxCitation } from './lynxContext'
import { createPinDrafts } from './pinDrafts'
import ProjectDesk from './ProjectDesk'
import { InspectorNavigation, ProjectInspector, type ProjectInspectorProps } from './ProjectInspector'
import type { ProjectLibraryRow } from './projectLibrary'
import { ProjectModeConflict } from './useProjectSnapshot'

const link = { revision: 1, url: 'https://github.com/example/atlas' }
const repository = { id: 'repo', full_name: 'example/atlas', link }
const row: ProjectLibraryRow = {
  key: { kind: 'github', id: 'issue' }, title: 'Fix layout', source: 'github', item_kind: 'issue',
  number: 7, number_label: '#7', draft: null, state: 'open', available: true, repository,
  updated_at: null, time_kind: null, anchor_title: null, anchor_id: null, review_version: null,
  reference_id: null, in_focus: false, start_here: false, waiting: false,
}
const request = vi.fn<typeof fetch>()
function setup(): ProjectInspectorProps {
  return {
    projectId: 'atlas', mode: 'demo', row, version: 'v1', drafts: createPinDrafts(), busy: false,
    captureRequest: { id: 0 }, onCapture: vi.fn(), onMarker: vi.fn(), projectionRevision: 0,
    linkPolicy: { repositoryLinksByMode: { demo: { repo: link } }, recordRepositoryLinks: vi.fn() },
    library: false, onLibrary: vi.fn(), onDesk: vi.fn(), onSearch: vi.fn(), undo: null, setUndo: vi.fn(),
    onPlace: vi.fn(), onStart: vi.fn(), onRefresh: vi.fn(),
  }
}

beforeEach(() => { vi.stubGlobal('fetch', request.mockReset()) })
afterEach(() => vi.unstubAllGlobals())

it('keeps the minimized Sources draft when navigating to a cited item', () => {
  const props = setup()
  const onCollection = vi.fn()
  const search = { section: 'notion' as const, queries: { saved: '', notion: '' },
    resumeManagement: true, notionAddress: 'https://www.notion.so/unfinished' }
  request.mockReturnValue(new Promise(() => {}))
  render(<LynxContext value={{ open: vi.fn(), acknowledge: vi.fn(),
    citation: { project_id: 'atlas', item_kind: 'github', item_id: row.key.id, requestId: 1 } }}>
    <ProjectDesk {...props} library search={search} onCollection={onCollection} searchRequest={0}
      workspace={{ layout: {}, browse: {}, collection: { session: {}, managing: true } }} />
  </LynxContext>)
  expect(props.onSearch).toHaveBeenCalledWith({ ...search, resumeManagement: false })
  expect(onCollection).toHaveBeenCalledWith()
})

it('opens a citation outside the current Library filter and does not substitute a row for missing evidence', async () => {
  const props = setup()
  const visit: LibraryVisit = { session: {}, collapsed: true, query: { source: 'links' } }
  const acknowledge = vi.fn()
  const open = vi.fn()
  const pin = { ...row, source: 'pins', key: { kind: 'pin', id: 'note' }, title: 'Private note',
    repository: null, number: null, number_label: null, item_kind: null, state: 'note' }
  const other = { ...pin, source: 'links', key: { kind: 'reference', id: 'other' }, state: 'saved', title: 'Other link' }
  request.mockImplementation(async (_, init) => {
    const { key } = JSON.parse(String(init?.body))
    const rows = !key ? [other] : key.kind === 'pin' && key.id === pin.key.id ? [pin] : []
    return Response.json({ revision: 1, desk_revision: 1, total: rows.length, rows, next_cursor: null, coverage: {}, repository_links: {} })
  })
  function workspace(citation?: LynxCitation) {
    return <LynxContext value={{ open, acknowledge, citation }}>
      <LibraryWorkspace {...props} managing={false} visit={visit} items={[]} searchRequest={0}
        linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: (_, links) => links }}
        layout={{ width: 35, collapsed: false, libraryWidth: 37, activityWidth: 38, presentation: 'list', save: vi.fn() }}
        onBatch={vi.fn()} onCursorConflict={vi.fn()} renderInspector={row => <ProjectInspector {...props} row={row} />} />
    </LynxContext>
  }
  const citation = { project_id: 'atlas', item_kind: 'pin' as const, item_id: pin.key.id, requestId: 1 }
  const view = render(workspace({ ...citation, project_id: 'elsewhere' }))
  await screen.findByText(other.title)
  expect(acknowledge).not.toHaveBeenCalled()
  view.rerender(workspace(citation))
  expect(acknowledge).toHaveBeenCalledWith(1)
  view.rerender(workspace())
  expect(await screen.findByText(pin.title)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Ask Lynx' }))
  expect(open).toHaveBeenCalledWith({ project_id: 'atlas', item_kind: 'pin', item_id: pin.key.id })
  view.rerender(workspace({ ...citation, requestId: 2, item_kind: 'reference' }))
  expect(await screen.findByText(/item unavailable/i)).toBeVisible()
  expect(screen.queryByText(pin.title)).toBeNull()
  expect(screen.getByText(other.title)).toBeVisible()
  expect(acknowledge).toHaveBeenCalledTimes(2)
})

it('keeps closing the inspector separate from stepping back through related items', () => {
  const onClose = vi.fn()
  const onBack = vi.fn()
  const view = render(<InspectorNavigation focusRef={null} onClose={onClose} />)
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  view.rerender(<InspectorNavigation focusRef={null} onClose={onClose} onBack={onBack} />)
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(onBack).toHaveBeenCalledOnce()
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }))
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps completed pins readable without offering Desk placement', () => {
  render(<ProjectInspector {...setup()} row={{ ...row, key: { kind: 'pin', id: 'done' },
    source: 'pins', state: 'done', title: 'Finished note' }} />)
  expect(screen.getByText('Finished note')).toBeVisible()
  expect(screen.queryByRole('button', { name: /focus|Start here|Waiting/i })).toBeNull()
})

it.each(['9007199254740993', '9007199254740992'])('checks the exact issue number in a live response for %s', async number => {
  const url = link.url + '/issues/9007199254740993'
  const issue = { repository: repository.full_name, number: 7, item_id: 'issue', repository_id: 'repo', link_revision: 1,
    title: 'New title', body: '', state: 'open', labels: [], milestone: null, url }
  request.mockResolvedValueOnce(new Response(JSON.stringify(issue).replace('"number":7', '"number":' + number)))
  render(<ProjectInspector {...setup()} row={{ ...row, number: null, number_label: '#9007199254740993' }} />)
  expect(screen.getByRole('link')).toHaveAttribute('href', url)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /^Read issue/ }))
  if (number === '9007199254740993') expect(await screen.findByText(issue.title)).toBeVisible()
  else expect(await screen.findByRole('alert')).toBeVisible()
})

it('retires pending reads and masks only the blocked anchor of a private pin', () => {
  request.mockReturnValueOnce(new Promise(() => {}))
  const props = setup()
  const view = render(<ProjectInspector {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /^Read issue/ }))
  const linkPolicy = { ...props.linkPolicy, repositoryLinksByMode: { demo: { repo: { revision: 2, url: null } } } }
  view.rerender(<ProjectInspector {...props} linkPolicy={linkPolicy} />)
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(screen.queryByText(row.title)).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  view.rerender(<ProjectInspector {...props} linkPolicy={linkPolicy} row={{ ...row, key: { kind: 'pin', id: 'note' },
    source: 'pins', title: 'Keep this', state: 'note', anchor_title: row.title, anchor_id: row.key.id }} />)
  expect(screen.getByText('Keep this')).toBeVisible()
  expect(screen.queryByText(row.title)).toBeNull()
})

it('uses the selected reference for roles and keeps pull requests out of issue reads', () => {
  const props = setup()
  render(<ProjectInspector {...props} row={{ ...row, item_kind: 'pull_request', reference_id: 'selected', in_focus: true }} />)
  expect(screen.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute('href', link.url + '/pull/7')
  expect(screen.getByRole('button', { name: 'Ask Lynx' })).toBeEnabled()
  expect(request).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: /^Read issue/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Set as Waiting/ }))
  expect(props.onPlace).toHaveBeenCalledWith({ kind: 'reference', id: 'selected' }, 'waiting')
})

function compose() {
  fireEvent.click(screen.getByRole('button', { name: 'Add private pin' }))
  return screen.getByRole('textbox')
}

it('asks about the GitHub item behind a Desk reference and keeps the private draft open', () => {
  const open = vi.fn()
  render(<LynxContext value={{ open, acknowledge: vi.fn() }}>
    <ProjectInspector {...setup()} row={{ ...row, reference_id: 'saved' }} />
  </LynxContext>)
  const draft = compose()
  fireEvent.change(draft, { target: { value: 'Unsaved note' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask Lynx' }))
  expect(open).toHaveBeenCalledWith({ project_id: 'atlas', item_kind: 'github', item_id: row.key.id })
  expect(screen.getByRole('textbox')).toHaveValue('Unsaved note')
  expect(request).not.toHaveBeenCalled()
})

it('restores a cancelled draft and submits it against the inspected anchor', async () => {
  const props = setup()
  request.mockImplementationOnce(async (_, init) => Response.json({
    ...JSON.parse(String(init?.body)), status: 'note', project_id: 'atlas', revision: 1,
    anchor_title: row.title, source_url: null, created_at: '2026-12-12T00:00:00Z', updated_at: '2026-12-12T00:00:00Z',
  }))
  render(<ProjectInspector {...props} />)
  const field = compose()
  fireEvent.change(field, { target: { value: 'Review' } })
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'Add private pin' })).toHaveFocus()
  expect(compose()).toHaveValue('Review')
  fireEvent.click(screen.getByRole('button', { name: 'Save pin' }))
  await waitFor(() => expect(props.onRefresh).toHaveBeenCalled())
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ item_id: 'issue', text: 'Review' })
  expect(props.onMarker).toHaveBeenCalledWith(expect.objectContaining({ item_id: 'issue' }), 'add')
})

it('invalidates the session on an anchored save mode conflict', async () => {
  const invalidate = vi.fn()
  request.mockResolvedValueOnce(new Response(null, { status: 412 }))
  render(<ProjectModeConflict value={invalidate}><ProjectInspector {...setup()} /></ProjectModeConflict>)
  fireEvent.change(compose(), { target: { value: 'Review' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save pin' }))
  await waitFor(() => expect(invalidate).toHaveBeenCalled())
})

it('preserves a minimized reference draft when handing a pending note to Sources', async () => {
  const props = setup()
  const id = 'a'.repeat(32)
  const page = { id, title: 'Private note', url: 'https://www.notion.so/' + id }
  request.mockResolvedValueOnce(Response.json({ source: { ...page, generation: id }, configured: true, status: 'ready',
    last_success_at: null, notes: [{ ...page, preview: 'Private preview', version: 'v1' }], truncated: false }))
  const referenceDraft = { id: 'draft', kind: 'link' as const, title: '', locator: 'https://example.org/draft', collapsed: false }
  render(<ProjectInspector {...props} search={{ section: 'saved', queries: { saved: 'link', notion: 'old' },
    referenceDraft, resumeManagement: true }} row={{ ...row, source: 'notion', key: { kind: 'notion', id },
    title: page.title, review_version: 'v1', state: 'review' }} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Review in Library' }))
  expect(props.onSearch).toHaveBeenCalledWith({ section: 'notion', queries: { saved: 'link', notion: '' },
    referenceDraft, resumeManagement: true })
  expect(props.onLibrary).toHaveBeenCalledOnce()
})

it('keeps a stale Notion title and preview hidden when the saved version changes', async () => {
  const id = 'a'.repeat(32)
  const page = { id, title: 'Private note', url: 'https://www.notion.so/' + id }
  request.mockResolvedValueOnce(Response.json({ source: { ...page, generation: id }, configured: true, status: 'ready',
    last_success_at: null, notes: [{ ...page, preview: 'Private preview', version: 'changed' }], truncated: false }))
  render(<ProjectInspector {...setup()} row={{ ...row, source: 'notion', key: { kind: 'notion', id },
    title: page.title, review_version: 'old', state: 'review' }} />)
  await screen.findByText(/Note unavailable/)
  expect(screen.queryByText(/Private/)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it('keeps a saved thread copy-only and does not expose its locator as a link', async () => {
  const locator = 'https://example.org/private'
  const ref = { id: 'ref', project_id: 'atlas', title: 'Discuss', source: { kind: 'link', locator },
    url: null, available: true, repository: null }
  request.mockResolvedValueOnce(Response.json({ revision: 1, start_here_id: null, references: [ref] }))
  render(<ProjectInspector {...setup()} row={{ ...row, source: 'threads', key: { kind: 'reference', id: ref.id },
    title: ref.title, reference_id: ref.id, state: 'saved' }} />)
  expect(await screen.findByRole('button', { name: 'Copy locator' })).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.queryByText(locator)).toBeNull()
})
