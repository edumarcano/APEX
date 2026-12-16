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
  expect(screen.getByRole('region', { name: 'Library' })).not.toHaveTextContent('private=yes')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pla' } })
  expect(screen.queryByText('Review')).toBeNull()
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

it('locates one placement for a pin and its saved reference, including after filtering by status', async () => {
  fetchMock.mockResolvedValueOnce(refs(savedPin)).mockImplementation(async () => Response.json({
    candidates: [{ ...savedPin, title: pin.text, pin_status: pin.status }], coverage: {}, has_more: false,
  }))
  render(<DeskLibrary {...props} open />)
  fireEvent.click(await screen.findByRole('button', { name: 'Locate on Desk' }))
  fireEvent.click(screen.getByRole('button', { name: 'Private pins' }))
  await screen.findByText(pin.text)
  fireEvent.click(screen.getByRole('button', { name: 'Next up' }))
  await waitFor(() => expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
    kind: 'pin', next_up_only: true,
  }))
  await screen.findByText(pin.text)
  fireEvent.click(screen.getByRole('button', { name: 'Locate on Desk' }))
  expect(props.onPlace.mock.calls).toEqual([[{ kind: 'reference', id: savedPin.id }], [{ kind: 'pin', id: pin.id }]])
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
  fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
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
  expect(screen.getByRole('region', { name: 'Library' })).not.toHaveTextContent(stale.title)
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
