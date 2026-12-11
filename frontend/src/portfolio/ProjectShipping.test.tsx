import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture, stubPortfolioFetch } from '../test/portfolioFixture'
import { StandalonePortfolioActivity as PortfolioApp } from './PortfolioActivity'

beforeEach(installDialogStub)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const portfolioUrl = API_ENDPOINTS.portfolio
const refreshUrl = `${portfolioUrl}/repositories/repo-a/refresh`
const catchUpUrl = `${portfolioUrl}/projects/project-a/catch-up`

function delayedResponse() {
  let resolve!: (response: Response) => void
  let reject!: (error: Error) => void
  const response = new Promise<Response>((complete, fail) => { resolve = complete; reject = fail })
  return { response, resolve, reject }
}

function receipt(ids: string[]) {
  return Response.json({ acknowledged_item_ids: ids })
}

function submitted(init: RequestInit | undefined): string[] {
  return JSON.parse(String(init?.body)).item_ids
}

async function withRefreshPending() {
  fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
  const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
  fireEvent.click(management.getByRole('button', { name: /^Refresh example/ }))
  fireEvent.click(management.getByRole('button', { name: 'Close' }))
}

async function shipping() {
  const row = within(await screen.findByRole('article', { name: 'Example project' }))
  return within(row.getByRole('region', { name: 'Shipped' }))
}

describe('Portfolio shipping catch-up', () => {
  it('retains confirmed shipping over a stale refresh read and highlights an older late arrival', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    const [merge, release] = project.items
    const late = { ...merge, id: 'late', title: 'Cache rendering fix', merged_at: '2026-10-12T00:00:00Z' }
    const routine = { ...merge, id: 'routine', title: 'Refresh dependencies', routine: true }
    const olderRelease = { ...release, id: 'old-release', title: 'Earlier editor release', published_at: '2026-10-20T00:00:00Z' }
    project.items.push(routine, olderRelease, { ...merge, id: 'closed', merged_at: null },
      { ...release, id: 'expired', published_at: '2026-09-30T23:59:59Z' })
    const refreshed = delayedResponse()
    const write = delayedResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockReturnValueOnce(refreshed.response)
      .mockReturnValueOnce(write.response)
    stubPortfolioFetch(fetchMock)
    const user = userEvent.setup()
    render(<PortfolioApp />)

    const shipped = await shipping()
    expect(shipped.getByText('Recent shipping')).toBeVisible()
    expect(shipped.queryByText('New')).not.toBeInTheDocument()
    expect(shipped.getByText('1 maintenance merge').parentElement).not.toHaveAttribute('open')
    expect(shipped.getByText('More releases and merges (1)').parentElement).not.toHaveAttribute('open')
    await withRefreshPending()
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl, portfolioUrl]))

    const button = shipped.getByRole('button', { name: 'Catch up on 4 items' })
    button.focus()
    await user.keyboard('{Enter}{Enter}')
    expect(fetchMock.mock.calls).toHaveLength(4)
    const [url, init] = fetchMock.mock.calls[3]
    expect(url).toBe(catchUpUrl)
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-APEX-Portfolio-Mode': 'production' } })
    expect(new Set(submitted(init))).toEqual(new Set([merge.id, release.id, routine.id, olderRelease.id]))
    await act(async () => write.resolve(receipt(submitted(init))))
    expect(await shipped.findByText('4 items acknowledged.')).toBeVisible()
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-disabled', 'true')

    await act(async () => refreshed.resolve(Response.json({ ...portfolio, projects: [{ ...project, items: [...project.items, late] }] })))
    expect(await shipped.findByRole('link', { name: late.title })).toBeVisible()
    expect(shipped.getByText('New').closest('li')).toHaveTextContent(late.title)
    expect(shipped.getByRole('link', { name: release.title })).toBeVisible()
    expect(button).toHaveAccessibleName('Catch up on 1 item')
    expect(button).toHaveFocus()
    fireEvent.click(shipped.getByText('Acknowledged shipping (3)'))
    expect(shipped.getByRole('link', { name: olderRelease.title })).toBeVisible()
    expect(fetchMock.mock.calls).toHaveLength(4)
  })

  it('retries only unconfirmed IDs after a partial receipt and a failed batch', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    const [merge] = project.items
    const late = { ...merge, id: 'late', title: 'Delayed worktree fix' }
    project.items.push(...Array.from({ length: 99 }, (_, index) => ({ ...merge, id: `merge-${index}`, routine: true })))
    const refresh = delayedResponse()
    const firstBatch = delayedResponse()
    const writes: string[][] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === refreshUrl) return Response.json(project.repositories[0])
      if (url === portfolioUrl) return fetchMock.mock.calls.length === 1 ? Response.json(portfolio) : refresh.response
      expect(url).toBe(catchUpUrl)
      writes.push(submitted(init))
      if (writes.length === 1) return firstBatch.response
      if (writes.length === 2) return new Response(null, { status: 503 })
      return receipt(writes.at(-1)!)
    })
    stubPortfolioFetch(fetchMock)
    render(<PortfolioApp />)

    const shipped = await shipping()
    const catchUp = shipped.getByRole('button', { name: 'Catch up on 101 items' })
    await withRefreshPending()
    await waitFor(() => expect(fetchMock.mock.calls).toHaveLength(3))
    fireEvent.click(catchUp)
    expect(writes[0]).toHaveLength(100)
    await act(async () => refresh.resolve(Response.json({ ...portfolio, projects: [{ ...project, items: [...project.items, late] }] })))
    await act(async () => firstBatch.resolve(receipt(writes[0].slice(1))))
    expect(await shipped.findByRole('alert')).toHaveTextContent('99 of 101 items acknowledged.')
    expect(writes[1]).toHaveLength(1)
    expect(new Set(writes.flat()).size).toBe(101)
    expect(writes.flat()).not.toContain(late.id)

    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(writes).toHaveLength(2)
    fireEvent.click(shipped.getByRole('button', { name: 'Retry catch-up on 2 items' }))
    expect(await shipped.findByText('2 items acknowledged.')).toBeVisible()
    expect(new Set(writes[2])).toEqual(new Set([writes[0][0], writes[1][0]]))
    expect(shipped.getByText('New').closest('li')).toHaveTextContent(late.title)
    expect(catchUp).toHaveAccessibleName('Catch up on 1 item')
  })

  it.each(['mode switch', 'unmount'])('aborts an in-flight batch on %s and skips the remaining batch', async (scenario) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    project.items.push(...Array.from({ length: 99 }, (_, index) => ({ ...project.items[0], id: `merge-${index}`, routine: true })))
    const write = delayedResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(write.response)
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, mode: 'sandbox' }))
    stubPortfolioFetch(fetchMock)
    const { unmount } = render(<PortfolioApp />)

    const shipped = await shipping()
    fireEvent.click(shipped.getByRole('button', { name: 'Catch up on 101 items' }))
    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe(catchUpUrl)
    if (scenario === 'mode switch') {
      await withRefreshPending()
      fireEvent.click(await screen.findByRole('button', { name: 'Reload projects' }))
      expect(await screen.findByText('Sandbox data')).toBeVisible()
    } else {
      unmount()
    }
    expect(init.signal.aborted).toBe(true)
    await act(async () => write.resolve(receipt(submitted(init))))
    if (scenario === 'mode switch') expect((await shipping()).getByText('Recent shipping')).toBeVisible()
    expect(fetchMock.mock.calls.filter(([endpoint]) => endpoint === catchUpUrl)).toHaveLength(1)
  })

  it('offers a keyboard-accessible reload after the displayed mode is rejected', async () => {
    const demo = portfolioFixture()
    const sandbox = { ...demo, mode: 'sandbox' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(demo))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json(sandbox))
      .mockResolvedValueOnce(receipt(demo.projects[0].items.map(({ id }) => id)))
    stubPortfolioFetch(fetchMock)
    const user = userEvent.setup()
    render(<PortfolioApp />)

    const shipped = await shipping()
    const button = shipped.getByRole('button', { name: 'Catch up on 2 items' })
    button.focus()
    await user.keyboard('{Enter}')
    expect(await shipped.findByRole('alert')).toHaveTextContent('The portfolio mode changed.')
    expect(button).toHaveAccessibleName('Reload projects')
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Sandbox data')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Manage projects' })).toHaveFocus()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, catchUpUrl, portfolioUrl])
    fireEvent.click((await shipping()).getByRole('button', { name: 'Catch up on 2 items' }))
    expect(await screen.findByText('2 items acknowledged.')).toBeVisible()
    expect(fetchMock.mock.calls[3][1].headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'sandbox' })
  })

  it.each(['refresh', 'reload'])('requires a fresh reload when a pre-rejection %s returns the old production projection', async (operation) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const staleRead = delayedResponse()
    const recoveredMode = operation === 'refresh' ? 'sandbox' : 'production'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(operation === 'refresh' ? Response.json(portfolio.projects[0].repositories[0]) : new Response(null, { status: 412 }))
      .mockReturnValueOnce(staleRead.response)
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, mode: recoveredMode }))
    stubPortfolioFetch(fetchMock)
    const user = userEvent.setup()
    render(<PortfolioApp />)

    const shipped = await shipping()
    await withRefreshPending()
    if (operation === 'reload') fireEvent.click(await screen.findByRole('button', { name: 'Reload projects' }))
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl, portfolioUrl]))
    const button = shipped.getByRole('button', { name: 'Catch up on 2 items' })
    button.focus()
    await user.keyboard('{Enter}')
    expect(await shipped.findByRole('alert')).toHaveTextContent('The portfolio mode changed.')
    expect(button).toHaveAccessibleName('Reload projects')
    expect(button).toHaveAttribute('aria-disabled', 'true')

    await act(async () => staleRead.resolve(Response.json(portfolio)))
    expect(button).toHaveAccessibleName('Reload projects')
    expect(button).toHaveAttribute('aria-disabled', 'false')
    expect(button).toHaveFocus()
    expect(fetchMock.mock.calls).toHaveLength(4)
    await user.keyboard('{Enter}')
    if (recoveredMode === 'sandbox') expect(await screen.findByText('Sandbox data')).toBeVisible()
    else expect(await shipped.findByRole('button', { name: 'Retry catch-up on 2 items' })).toBeVisible()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl, portfolioUrl, catchUpUrl, portfolioUrl])
  })

  it('replaces an unconfirmed write alert when a projection confirms every submitted item', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    const confirmed = { ...project, has_caught_up: true, items: project.items.map((item) => ({ ...item, acknowledged: true })) }
    const read = delayedResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockReturnValueOnce(read.response)
    stubPortfolioFetch(fetchMock)
    const user = userEvent.setup()
    render(<PortfolioApp />)

    const shipped = await shipping()
    const button = shipped.getByRole('button', { name: 'Catch up on 2 items' })
    fireEvent.click(button)
    expect(await shipped.findByRole('alert')).toHaveTextContent('0 of 2 items acknowledged.')
    await withRefreshPending()
    await waitFor(() => expect(fetchMock.mock.calls).toHaveLength(4))
    button.focus()
    await act(async () => read.resolve(Response.json({ ...portfolio, projects: [confirmed] })))

    expect(shipped.getByRole('status')).toHaveTextContent('2 items acknowledged.')
    expect(shipped.queryByRole('alert')).not.toBeInTheDocument()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, catchUpUrl, refreshUrl, portfolioUrl])
  })

  it('keeps projection-confirmed progress after it ages out without counting an absent item as saved', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    const [merge, release] = project.items
    const late = { ...merge, id: 'late', title: 'New editor shortcut', merged_at: '2026-11-27T19:00:00Z' }
    const refreshed = { ...project, has_caught_up: true, items: [merge, { ...release, acknowledged: true }] }
    const later = { ...portfolio, window_start: '2026-11-13T00:00:00Z', window_end: '2027-01-08T00:00:00Z',
      projects: [{ ...refreshed, items: [late] }] }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [refreshed] }))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockResolvedValueOnce(Response.json(later))
    stubPortfolioFetch(fetchMock)
    render(<PortfolioApp />)

    const shipped = await shipping()
    fireEvent.click(shipped.getByRole('button', { name: 'Catch up on 2 items' }))
    expect(await shipped.findByRole('alert')).toHaveTextContent('0 of 2 items acknowledged.')
    await withRefreshPending()
    expect(await shipped.findByRole('button', { name: 'Retry catch-up on 1 item' })).toBeVisible()
    await withRefreshPending()
    expect(await shipped.findByRole('link', { name: late.title })).toBeVisible()
    expect(shipped.getByText('New').closest('li')).toHaveTextContent(late.title)
    expect(shipped.getByRole('alert')).toHaveTextContent('1 of 2 items acknowledged.')
    expect(shipped.getByRole('alert')).toHaveTextContent(/unconfirmed items are no longer shown/i)
    expect(shipped.getByRole('button', { name: 'Catch up on 1 item' })).toBeVisible()
    expect(fetchMock.mock.calls.filter(([url]) => url === catchUpUrl)).toHaveLength(1)
  })

  it.each([
    { outcome: 'a lost response', confirmRelease: true, confirmMerge: true, status: 0, acknowledged: 2 },
    { outcome: 'a partial receipt', confirmRelease: true, confirmMerge: false, status: 200, acknowledged: 2 },
    { outcome: 'a partial receipt with an absent item', confirmRelease: false, confirmMerge: false, status: 200, acknowledged: 1 },
    { outcome: 'a rejected mode', confirmRelease: true, confirmMerge: true, status: 412, acknowledged: 2 },
  ])('keeps evidence published while saving after $outcome', async ({ confirmRelease, confirmMerge, status, acknowledged }) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const project = portfolio.projects[0]
    const [merge, release] = project.items
    release.published_at = '2026-10-01T00:00:01Z'
    const late = { ...merge, id: 'late', title: 'New editor keyboard command' }
    const observed = { ...project, has_caught_up: confirmRelease || confirmMerge,
      items: [{ ...merge, acknowledged: confirmMerge }, { ...release, acknowledged: confirmRelease }, late] }
    const aged = { ...portfolio, window_start: '2026-10-01T00:00:02Z', window_end: '2026-11-26T00:00:02Z',
      projects: [{ ...observed, items: observed.items.filter(({ id }) => id !== release.id) }] }
    const write = delayedResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(write.response)
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [observed] }))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockResolvedValueOnce(Response.json(aged))
    stubPortfolioFetch(fetchMock)
    render(<PortfolioApp />)

    const shipped = await shipping()
    const button = shipped.getByRole('button', { name: 'Catch up on 2 items' })
    fireEvent.click(button)
    expect(new Set(submitted(fetchMock.mock.calls[1][1]))).toEqual(new Set([release.id, merge.id]))
    await withRefreshPending()
    expect(await shipped.findByRole('link', { name: late.title })).toBeVisible()
    expect(shipped.getByRole('link', { name: release.title })).toBeVisible()
    expect(button).toHaveAccessibleName(/Saving catch-up/)
    await withRefreshPending()
    await waitFor(() => expect(shipped.queryByRole('link', { name: release.title })).not.toBeInTheDocument())
    expect(button).toHaveAccessibleName(/Saving catch-up/)
    button.focus()

    await act(async () => {
      if (status === 0) write.reject(new TypeError('Connection lost'))
      else write.resolve(status === 412 ? new Response(null, { status }) : receipt([merge.id]))
    })

    const requiresAttention = status === 412 || acknowledged === 1
    const report = shipped.getByRole(requiresAttention ? 'alert' : 'status')
    expect(report).toHaveTextContent(acknowledged === 2 ? /^2 items acknowledged\./ : /^1 of 2 items acknowledged\./)
    if (acknowledged === 1) expect(report).toHaveTextContent('Unconfirmed items are no longer shown.')
    if (status === 412) expect(report).toHaveTextContent('The portfolio mode changed.')
    expect(button).toHaveAccessibleName(status === 412 ? 'Reload projects' : 'Catch up on 1 item')
    expect(button).toHaveFocus()
    expect(shipped.getByText('New').closest('li')).toHaveTextContent(late.title)
    expect(fetchMock.mock.calls.filter(([url]) => url === catchUpUrl)).toHaveLength(1)
  })

  it('uses the cached cutoff and labels stale coverage on a long return', async () => {
    const portfolio = portfolioFixture()
    const project = portfolio.projects[0]
    project.has_caught_up = true
    project.items[1].acknowledged = true
    portfolio.window_start = '2026-12-08T15:30:00Z'
    portfolio.window_end = '2027-02-02T15:30:00Z'
    const fetchMock = vi.fn().mockResolvedValue(Response.json(portfolio))
    stubPortfolioFetch(fetchMock)
    render(<PortfolioApp />)

    const shipped = await shipping()
    const window = screen.getByText(/Shipping window \(eight weeks\)/)
    expect([...window.querySelectorAll('time')].map(({ dateTime }) => dateTime)).toEqual([portfolio.window_start, portfolio.window_end])
    expect(screen.getByText('Saved coverage is stale.')).toBeVisible()
    expect(shipped.queryByRole('link', { name: 'Editor release' })).not.toBeInTheDocument()
    expect(shipped.queryByRole('button', { name: 'Catch up' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([endpoint]) => endpoint)).toEqual([portfolioUrl])
  })
})
