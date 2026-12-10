import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture } from '../test/portfolioFixture'
import PortfolioApp from './PortfolioApp'
import type { PortfolioPin } from './types'

const portfolioUrl = API_ENDPOINTS.portfolio
const listUrl = `${portfolioUrl}/projects/project-a/pins`
const pinUrl = `${portfolioUrl}/pins/pin-a`
const demoHeaders = { 'X-APEX-Portfolio-Mode': 'demo' }
const pin: PortfolioPin = {
  id: 'pin-a', project_id: 'project-a', item_id: 'pr-a', anchor_title: 'Improve the editor',
  text: 'Saved note', created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', revision: 1,
}

afterEach(() => vi.unstubAllGlobals())

function page(pins: PortfolioPin[], next_cursor: string | null = null) {
  return Response.json({ pins, next_cursor })
}

async function openPins() {
  fireEvent.click(await screen.findByRole('button', { name: 'Private pins (1)' }))
  return within(screen.getByRole('region', { name: 'Private pins for Example project' }))
}

describe('Portfolio private pins', () => {
  it('retries a project pin with the same trimmed payload and renders the saved text literally', async () => {
    const text = '<a href="https://github.com/example">local draft</a>'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementationOnce(async (_url: string, init: RequestInit) => Response.json({
        ...pin, ...JSON.parse(init.body as string), anchor_title: null,
      }))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    await panel.findByText(pin.text)
    fireEvent.click(panel.getByRole('button', { name: 'Add project pin' }))
    const input = panel.getByRole('textbox', { name: 'Pin text' })
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(panel.getByRole('alert')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'a'.repeat(2001) } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    fireEvent.change(input, { target: { value: `  ${text}\n` } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(await panel.findByRole('button', { name: 'Retry save' })).toBeEnabled()
    expect(input).toHaveValue(`  ${text}\n`)
    fireEvent.click(panel.getByRole('button', { name: 'Retry save' }))
    expect(await panel.findByText(text, { selector: 'p' })).toBeInTheDocument()
    expect(panel.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Private pins (2)' })).toBeInTheDocument()
    const [, firstWrite, retry] = fetchMock.mock.calls.slice(1)
    expect(firstWrite).toEqual([listUrl, expect.objectContaining({
      method: 'POST', headers: { ...demoHeaders, 'Content-Type': 'application/json' },
    })])
    expect(JSON.parse(firstWrite[1].body)).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/), text, item_id: null })
    expect(retry[1].body).toBe(firstWrite[1].body)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('loads an older pin and keeps a stale draft until the saved revision has been reviewed', async () => {
    const old = { ...pin, id: 'old-pin', item_id: 'old-pr', anchor_title: 'Archived activity', text: 'Older note', created_at: '2026-09-01T00:00:00Z' }
    const latest = { ...old, text: 'Changed in another tab', revision: 2 }
    const olderUrl = `${listUrl}?cursor=older%3D%2B%2F`
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin], 'older=+/'))
      .mockResolvedValueOnce(page([old]))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(page([pin], 'older=+/'))
      .mockResolvedValueOnce(page([latest]))
      .mockResolvedValueOnce(Response.json({ ...latest, text: 'My draft', revision: 3 }))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Load older pins' }))
    const older = (await panel.findByText(old.text)).closest('li')!
    expect(within(older).getByText(old.anchor_title)).toBeInTheDocument()
    fireEvent.click(within(older).getByRole('button', { name: 'Edit pin' }))
    fireEvent.change(panel.getByRole('textbox'), { target: { value: 'My draft' } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(await panel.findByRole('button', { name: 'Check current pin' })).toBeEnabled()
    expect(panel.getByRole('button', { name: 'Save pin' })).toBeDisabled()
    expect(panel.getByRole('textbox')).toHaveValue('My draft')
    fireEvent.click(panel.getByRole('button', { name: 'Check current pin' }))
    expect(await panel.findByText(latest.text)).toBeInTheDocument()
    expect(panel.getByRole('textbox')).toHaveValue('My draft')
    fireEvent.click(panel.getByRole('button', { name: 'Save my draft' }))
    expect(await panel.findByText('My draft', { selector: 'p' })).toBeInTheDocument()
    const oldPinUrl = `${portfolioUrl}/pins/${old.id}`
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, listUrl, olderUrl, oldPinUrl, listUrl, olderUrl, oldPinUrl])
    expect(fetchMock.mock.calls[2][1].headers).toEqual(demoHeaders)
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ text: 'My draft', expected_revision: 1 }),
    })
    expect(fetchMock.mock.calls[6][1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ text: 'My draft', expected_revision: 2 }),
    })
  })

  it('confirms removal after a stale revision and retains linked GitHub activity', async () => {
    const updated = { ...pin, text: 'Updated elsewhere', revision: 2 }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(page([updated]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Remove pin' }))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    fireEvent.click(panel.getByRole('button', { name: 'Confirm removal' }))
    fireEvent.click(await panel.findByRole('button', { name: 'Check current pin' }))
    expect(await panel.findByText(updated.text)).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: 'Remove current pin' }))
    expect(await panel.findByText('No private pins.')).toBeInTheDocument()
    expect(within(screen.getByRole('article', { name: 'Example project' })).getByRole('button', { name: 'Private pins (0)' })).toBeInTheDocument()
    for (const link of screen.getAllByText('Improve the editor', { selector: 'a' })) {
      expect(link).toHaveAttribute('href', 'https://github.com/example/project-a/pull/1')
    }
    expect(fetchMock.mock.calls[2]).toEqual([`${pinUrl}?expected_revision=1`, expect.objectContaining({ method: 'DELETE', headers: demoHeaders })])
    expect(fetchMock.mock.calls[4]).toEqual([`${pinUrl}?expected_revision=2`, expect.objectContaining({ method: 'DELETE', headers: demoHeaders })])
  })

  it('combines a confirmed item pin with other pins returned by an overlapping refresh', async () => {
    installDialogStub()
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    portfolio.projects[0].repositories[0].last_usable_at = new Date().toISOString()
    const refreshed = { ...portfolio.projects[0].repositories[0], status: 'failed', reason_code: 'network_error' }
    const peer = { id: 'other-tab-pin', item_id: 'pr-a', created_at: pin.created_at }
    const snapshot = { ...portfolio, projects: [{
      ...portfolio.projects[0], repositories: [refreshed], pin_count: 2,
      pin_markers: [...portfolio.projects[0].pin_markers, peer],
    }, portfolio.projects[1]] }
    let resolveProjection!: (response: Response) => void
    const projection = new Promise<Response>((resolve) => { resolveProjection = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(refreshed))
      .mockReturnValueOnce(projection)
      .mockResolvedValueOnce(page([pin]))
      .mockImplementationOnce(async (_url: string, init: RequestInit) => Response.json({ ...pin, ...JSON.parse(init.body as string) }))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    const refresh = management.getByRole('button', { name: 'Refresh example/project-a' })
    await act(async () => fireEvent.click(refresh))
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, `${portfolioUrl}/repositories/repo-a/refresh`, portfolioUrl])
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    const row = screen.getByRole('article', { name: 'Example project' })
    const week = within(row).getByLabelText(/1 pin$/)
    fireEvent.click(week)
    const add = within(week.parentElement!).getByRole('button', { name: 'Add pin for Improve the editor (PR merged)' })
    await act(async () => fireEvent.click(add))
    const panel = within(screen.getByRole('region', { name: 'Private pins for Example project' }))
    fireEvent.change(panel.getByRole('textbox'), { target: { value: 'Local note' } })
    fireEvent.click(await panel.findByRole('button', { name: 'Save pin' }))
    expect(await panel.findByText('Local note', { selector: 'p' })).toBeInTheDocument()
    await act(async () => resolveProjection(Response.json(snapshot)))

    expect(within(row).getByRole('button', { name: 'Private pins (3)' })).toBeInTheDocument()
    expect(within(row).getByLabelText(/3 pins$/)).toBeInTheDocument()
    expect(within(row).getByText('Check failed')).toBeInTheDocument()
    expect(fetchMock.mock.calls[4][1].headers['X-APEX-Portfolio-Mode']).toBe('production')
    expect(JSON.parse(fetchMock.mock.calls[4][1].body).item_id).toBe(pin.item_id)
  })

  it('retains an edit after a mode rejection and clears it when projects reload into a different mode', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...portfolioFixture(), mode: 'sandbox' }))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Edit pin' }))
    fireEvent.change(panel.getByRole('textbox'), { target: { value: 'Private draft' } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(await panel.findByRole('alert')).toHaveTextContent(/mode changed/i)
    expect(panel.getByRole('textbox')).toHaveValue('Private draft')
    expect(panel.getByRole('button', { name: 'Save pin' })).toBeDisabled()
    fireEvent.click(panel.getByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByText('Sandbox data')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Pin text' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, listUrl, pinUrl, portfolioUrl])
  })

  it('fetches the current pin list each time the panel reopens', async () => {
    const newer = { ...pin, id: 'another-pin', text: 'Saved in a second tab' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(page([newer, pin]))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    await panel.findByText(pin.text)
    const toggle = screen.getByRole('button', { name: 'Private pins (1)' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(await panel.findByText(newer.text)).toBeInTheDocument()
  })

  it('replaces a pending older page when the pin panel reopens', async () => {
    const peer = { ...pin, id: 'peer-pin', text: 'Newer note from another tab' }
    const older = { ...pin, id: 'older-pin', text: 'Previous page result' }
    let finishOlderPage!: (response: Response) => void
    const olderPage = new Promise<Response>((resolve) => { finishOlderPage = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin], 'older'))
      .mockReturnValueOnce(olderPage)
      .mockResolvedValueOnce(page([peer, pin], 'older'))
    vi.stubGlobal('fetch', fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Load older pins' }))
    const toggle = screen.getByRole('button', { name: 'Private pins (1)' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    await act(async () => finishOlderPage(page([older])))
    expect(await panel.findByText(peer.text)).toBeInTheDocument()
    expect(panel.queryByText(older.text)).not.toBeInTheDocument()
    expect(fetchMock.mock.calls[2][1].signal.aborted).toBe(true)
  })
})
