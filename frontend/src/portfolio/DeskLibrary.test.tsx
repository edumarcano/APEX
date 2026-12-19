import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { DeskLibrary, DeskOpen } from './DeskLibrary'
import { projectChoiceUrls, type ProjectReference } from './projectChoices'
import { pinUrl } from './requests'

const link: ProjectReference = {
  project_id: 'alpha', id: 'source', source: { kind: 'link', locator: 'https://example.org/?private=yes' },
  title: 'Plan', url: 'https://example.org/?private=yes', repository: null, available: true,
}
const savedPin: ProjectReference = { ...link, id: 'saved', title: 'Review', url: null, source: { kind: 'pin', pin_id: 'p' } }
const pin = {
  id: 'p', project_id: 'alpha', text: 'Review draft', status: 'next_up', item_id: null,
  anchor_title: null, source_url: null, created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', revision: 1,
}
const props = {
  projectId: 'alpha', mode: 'demo' as const, linkPolicy: { repositoryLinksByMode: {}, recordRepositoryLinks: () => ({}) },
  onPlace: vi.fn(), onStart: vi.fn(), onClose: vi.fn(), onRefresh: vi.fn(), items: [savedPin], busy: false, repairId: null,
}
const refs = (...references: ProjectReference[]) => Response.json({ references, revision: 2, start_here_id: null })
const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  installDialogStub()
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock.mockReset())
})
afterEach(() => vi.unstubAllGlobals())

it('reads only requested sections and retains the filtered placement list for this visit', async () => {
  fetchMock.mockImplementation(async () => refs(link, savedPin))
  const view = render(<DeskLibrary {...props} open={false} />)
  expect(fetchMock).not.toHaveBeenCalled()
  view.rerender(<DeskLibrary {...props} open />)
  expect(await screen.findByRole('link', { name: 'Plan' })).toHaveAttribute('href', link.url)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toBe(projectChoiceUrls('alpha').references)
  expect(screen.getByRole('dialog', { name: 'Sources' })).not.toHaveTextContent('private=yes')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pla' } })
  expect(screen.queryByText('Review')).toBeNull()
  fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: '/' })
  expect(screen.getByRole('searchbox')).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: 'Place on Desk' }))
  expect(props.onPlace).toHaveBeenCalledWith({ kind: 'reference', id: link.id })
  expect(props.onClose).not.toHaveBeenCalled()
  view.rerender(<DeskLibrary {...props} open={false} />)
  view.rerender(<DeskLibrary {...props} open busy />)
  expect(screen.getByRole('searchbox')).toHaveValue('pla')
  expect(await screen.findByRole('button', { name: 'Place on Desk' })).toBeDisabled()
  fetchMock.mockResolvedValueOnce(refs())
  view.rerender(<DeskLibrary {...props} open projectId="beta" />)
  expect(screen.getByRole('searchbox')).toHaveValue('')
  await screen.findByText(/No references/)
})

it('locates the placed pin alias and returns to the collection without a second picker', async () => {
  fetchMock.mockResolvedValueOnce(refs({ ...savedPin, id: 'alias' }))
  render(<DeskLibrary {...props} open />)
  fireEvent.click(await screen.findByRole('button', { name: 'Locate on Desk' }))
  expect(props.onPlace).toHaveBeenCalledWith({ kind: 'reference', id: savedPin.id })
  expect(screen.queryByRole('button', { name: /Private pins|GitHub/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close Sources' }))
  expect(props.onClose).toHaveBeenCalledOnce()
})

it('distinguishes oversized historical numbers without rounding or offering numeric detail reads', async () => {
  const repository = { id: 'repo', full_name: 'example/atlas', link: { url: 'https://github.com/example/atlas', revision: 1 } }
  const numbers = ['9007199254740992', '9007199254740993']
  fetchMock.mockResolvedValueOnce(refs()).mockResolvedValueOnce(Response.json({
    candidates: numbers.map(id => ({ title: 'Review', source: { kind: 'github', item_id: id },
      available: true, repository, url: repository.link.url + '/issues/' + id, item_kind: 'issue', number: null })),
    has_more: false, coverage: {},
  }))
  render(<DeskLibrary {...props} open linkPolicy={{ ...props.linkPolicy,
    repositoryLinksByMode: { demo: { repo: repository.link } } }} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Add reference' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), { target: { value: 'github' } })
  await screen.findAllByRole('link', { name: 'Review' })
  for (const id of numbers) expect(screen.getByText(new RegExp('#' + id))).toBeVisible()
  expect(screen.queryByRole('button', { name: /Read issue/ })).toBeNull()
})

it('never displays a stale GitHub title or destination and refreshes the Desk after repair', async () => {
  const stale: ProjectReference = { ...link, source: { kind: 'github', item_id: 'old' }, title: 'Restricted' }
  const repair = vi.fn()
  const view = render(<DeskOpen {...props} reference={stale} onRepair={repair} />)
  expect(screen.queryByRole('link')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Repair source' }))
  expect(repair).toHaveBeenCalled()
  fetchMock.mockResolvedValueOnce(refs(stale)).mockResolvedValueOnce(new Response()).mockResolvedValueOnce(refs(link))
  view.rerender(<DeskLibrary {...props} open repairId={stale.id} />)
  fireEvent.change(await screen.findByLabelText('Address'), { target: { value: link.url } })
  expect(screen.getByRole('dialog', { name: 'Sources' })).not.toHaveTextContent(stale.title)
  expect(screen.getByLabelText(/Title/)).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Save reference' }))
  await waitFor(() => expect(props.onRefresh).toHaveBeenCalledTimes(1))
  expect(fetchMock.mock.calls[1][0]).toBe(projectChoiceUrls('alpha').reference(stale.id))
  expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ expected_revision: 2, source: link.source })
})

it('keeps the Library open when Escape dismisses a nested pin preview', async () => {
  fetchMock.mockResolvedValueOnce(refs(savedPin)).mockResolvedValueOnce(Response.json(pin))
  render(<DeskLibrary {...props} open />)
  fireEvent.click(await screen.findByRole('button', { name: savedPin.title }))
  await screen.findByText(pin.text)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Close preview' }), { key: 'Escape' })
  expect(props.onClose).not.toHaveBeenCalled()
  fireEvent(screen.getByRole('dialog', { name: 'Private pin' }), new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog', { name: 'Private pin' })).toBeNull()
  expect(props.onClose).not.toHaveBeenCalled()
})

it('opens the exact private pin on demand and rejects a cross-project preview', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...pin, project_id: 'other' })).mockResolvedValueOnce(Response.json(pin))
  render(<DeskOpen {...props} reference={savedPin} onRepair={vi.fn()} />)
  expect(fetchMock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: savedPin.title }))
  await screen.findByRole('alert')
  expect(screen.queryByText(pin.text)).toBeNull()
  expect(fetchMock).toHaveBeenCalledWith(pinUrl(pin.id), expect.objectContaining({ headers: { 'X-APEX-Portfolio-Mode': 'demo' } }))
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByText(pin.text)
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('minimizes a draft before leaving management and restores its input', async () => {
  fetchMock.mockResolvedValueOnce(refs())
  render(<DeskLibrary {...props} open />)
  fireEvent.click(await screen.findByRole('button', { name: 'Add reference' }))
  const address = screen.getByLabelText('Address')
  fireEvent.change(address, { target: { value: link.url } })
  fireEvent.keyDown(address, { key: 'Escape' })
  expect(props.onClose).not.toHaveBeenCalled()
  expect(address).not.toBeVisible()
  const resume = screen.getByRole('button', { name: 'Resume editing' })
  expect(resume).toHaveFocus()
  fireEvent.keyDown(resume, { key: 'Escape' })
  expect(props.onClose).not.toHaveBeenCalled()
  fireEvent.click(resume)
  expect(screen.getByLabelText('Address')).toHaveValue(link.url)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
  expect(props.onClose).toHaveBeenCalledOnce()
})

it('places a kept Notion link by saved ID and rejects a stale dismissal', async () => {
  const source = { generation: 'a'.repeat(32), id: 'b'.repeat(32), title: 'Research', url: 'https://www.notion.so/' + 'b'.repeat(32) }
  const note = { id: 'c'.repeat(32), title: 'Plan', url: 'https://www.notion.so/' + 'c'.repeat(32), preview: 'Draft', version: 'first' }
  const other = { ...note, id: 'd'.repeat(32), url: 'https://www.notion.so/' + 'd'.repeat(32), version: 'second' }
  const ready = { configured: true, source, status: 'ready', last_success_at: '2026-11-03T13:00:00Z', truncated: false }
  const kept = { ...link, id: 'kept', url: note.url, source: { kind: 'link' as const, locator: note.url } }
  fetchMock.mockResolvedValueOnce(Response.json({ ...ready, notes: [note, other] }))
    .mockResolvedValueOnce(Response.json({ ...ready, notes: [other] }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(refs(kept))
  render(<DeskLibrary {...props} open search={{ section: 'notion', queries: { saved: '', notion: '' } }} />)
  fireEvent.click((await screen.findAllByRole('button', { name: 'Keep' }))[0])
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1))
  expect(props.onPlace).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  await screen.findByRole('alert')
  expect(screen.queryByText(other.preview)).toBeNull()
  expect(fetchMock).toHaveBeenCalledWith(projectChoiceUrls('alpha').notion + '/notes/' + other.id + '/dismiss',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: other.version }) }))
  fireEvent.click(screen.getByRole('tab', { name: 'Saved References' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Place on Desk' }))
  expect(props.onPlace).toHaveBeenCalledExactlyOnceWith({ kind: 'reference', id: kept.id })
})

it('protects an unfinished Notion address until explicitly canceled', async () => {
  fetchMock.mockResolvedValueOnce(refs()).mockResolvedValueOnce(Response.json({
    configured: true, source: null, status: 'unlinked', last_success_at: null, notes: [], truncated: false,
  }))
  render(<DeskLibrary {...props} open />)
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Saved References', selected: true }), { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: 'Notion Notes', selected: true })).toHaveFocus()
  const input = await screen.findByLabelText('Parent page URL')
  fireEvent.change(input, { target: { value: 'https://www.notion.so/partial' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  fireEvent(screen.getByRole('dialog', { name: 'Sources' }), new Event('cancel', { cancelable: true }))
  expect(input).toHaveValue('https://www.notion.so/partial')
  expect(props.onClose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(props.onClose).toHaveBeenCalledOnce()
})
