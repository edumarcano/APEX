import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture, stubPortfolioFetch } from '../test/portfolioFixture'
import { StandalonePortfolioActivity as PortfolioApp } from './PortfolioActivity'
import type { Portfolio, PortfolioRepository } from './types'

const portfolioUrl = API_ENDPOINTS.portfolio
const projectsUrl = `${portfolioUrl}/projects`
const refreshUrl = (id: string) => `${portfolioUrl}/repositories/${encodeURIComponent(id)}/refresh`
const now = '2026-11-26T00:00:00.000Z'
const tomorrow = '2026-11-27T00:00:00.000Z'

beforeEach(() => {
  installDialogStub()
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function productionPortfolio(first: Partial<PortfolioRepository> = {}, ...others: Partial<PortfolioRepository>[]): Portfolio {
  const portfolio = portfolioFixture()
  const base = portfolio.projects[0].repositories[0]
  portfolio.projects[0].repositories = [{ ...base, ...first }]
  portfolio.projects[1].repositories = others.map((repo, index) => ({
    ...base, id: `repo-${index}`, full_name: `example/repo-${index}`, url: `https://github.com/example/repo-${index}`, ...repo,
  }))
  return { ...portfolio, mode: 'production' }
}

function pendingResponse() {
  let resolve!: (response: Response) => void
  const response = new Promise<Response>((done) => { resolve = done })
  return { response, resolve }
}

function visibility(initial: DocumentVisibilityState) {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(initial)
  return (next: DocumentVisibilityState) => act(() => {
    visible.mockReturnValue(next)
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

async function openManagement() {
  fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
  return within(screen.getByRole('dialog', { name: 'Settings' }))
}

describe('Portfolio repository refresh', () => {
  it('renders cache when hidden and completes a single sequential pass when visible', async () => {
    const setVisibility = visibility('hidden')
    const portfolio = productionPortfolio(
      { last_usable_at: '2026-11-24T00:00:00Z' },
      { status: 'never_checked', reason_code: 'never_checked', last_attempt_at: null, last_usable_at: null },
      {}, // Exactly 24 hours since usable. It is still fresh.
      { last_usable_at: null, retry_at: tomorrow },
    )
    portfolio.projects.push({ ...portfolio.projects[1], id: 'inactive', tracked: false, repositories: [{
      ...portfolio.projects[1].repositories[0], id: 'untracked',
    }] })
    portfolio.projects[1].focus = 'paused'
    const first = pendingResponse()
    const second = pendingResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(first.response)
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(second.response)
      .mockResolvedValueOnce(Response.json(portfolio))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    expect(await screen.findByRole('article', { name: 'Example project' })).toHaveTextContent('Improve the editor')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl])
    setVisibility('visible')
    expect(fetchMock.mock.calls[1]).toEqual([refreshUrl('repo-a'), expect.objectContaining({
      method: 'POST', headers: { 'X-APEX-Portfolio-Mode': 'production' },
    })])
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    expect(screen.getByRole('button', { name: 'Expand paused project Quiet project' })).toHaveAttribute('aria-expanded', 'false')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    setVisibility('hidden')
    await act(async () => first.resolve(Response.json(portfolio.projects[0].repositories[0])))
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl('repo-a'), portfolioUrl])
    setVisibility('visible')
    expect(fetchMock.mock.calls[3][0]).toBe(refreshUrl('repo-0'))
    await act(async () => second.resolve(Response.json(portfolio.projects[1].repositories[0])))
    setVisibility('hidden')
    setVisibility('visible')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      portfolioUrl, refreshUrl('repo-a'), portfolioUrl, refreshUrl('repo-0'), portfolioUrl,
    ])
  })

  it('runs the opening refresh after an initial load succeeds on Retry', async () => {
    const setVisibility = visibility('visible')
    const portfolio = productionPortfolio({ last_usable_at: null }, { last_usable_at: now })
    const refresh = pendingResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(refresh.response)
      .mockResolvedValueOnce(Response.json(portfolio))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('article', { name: portfolio.projects[0].name })).toHaveTextContent('Improve the editor')
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, portfolioUrl, refreshUrl('repo-a')]))
    await act(async () => refresh.resolve(Response.json(portfolio.projects[0].repositories[0])))
    setVisibility('hidden')
    setVisibility('visible')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, portfolioUrl, refreshUrl('repo-a'), portfolioUrl])
  })

  it('queues a fresh historical repository once for unchecked open feeds and respects feed cooldown', async () => {
    const setVisibility = visibility('hidden')
    const unchecked = {
      status: 'never_checked', reason_code: 'never_checked', last_attempt_at: null, last_usable_at: null,
      last_complete_at: null, cached_count: 0, confirmed_count: 0,
    } as const
    const due = { coverage: unchecked, items: [] }
    const fresh = {
      coverage: { ...unchecked, status: 'complete', reason_code: 'observed', last_usable_at: now },
      items: [],
    } as const
    const waiting = {
      coverage: { ...unchecked, status: 'failed', reason_code: 'forbidden', retry_at: tomorrow },
      items: [],
    } as const
    const portfolio = productionPortfolio(
      { last_usable_at: now, open_work: { pull_request: due, issue: due } },
      { last_usable_at: now, open_work: { pull_request: { ...fresh, items: [] }, issue: { ...waiting, items: [] } } },
    )
    const refresh = pendingResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(refresh.response)
      .mockResolvedValueOnce(Response.json(portfolio))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    await screen.findByRole('article', { name: portfolio.projects[0].name })
    setVisibility('visible')
    expect(fetchMock.mock.calls[1][0]).toBe(refreshUrl('repo-a'))
    await act(async () => refresh.resolve(Response.json(portfolio.projects[0].repositories[0])))
    setVisibility('hidden')
    setVisibility('visible')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl('repo-a'), portfolioUrl])
  })

  it('keeps cached events and drafts if the refreshed projection fails to load, then retries only the read', async () => {
    const portfolio = productionPortfolio()
    const updated: PortfolioRepository = { ...portfolio.projects[0].repositories[0], status: 'failed', reason_code: 'timeout', last_attempt_at: now }
    const reread = productionPortfolio(updated)
    reread.projects[0].items[1].prerelease = true
    const refresh = pendingResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockReturnValueOnce(refresh.response)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(reread))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const row = await screen.findByRole('article', { name: 'Example project' })
    const management = await openManagement()
    const projectControls = within(management.getByRole('region', { name: 'Example project' }))
    fireEvent.click(projectControls.getByRole('button', { name: 'Rename' }))
    const rename = projectControls.getByLabelText('Display name')
    fireEvent.change(rename, { target: { value: 'Editor draft' } })
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    expect(rename).toBeEnabled()
    fireEvent.submit(projectControls.getByRole('button', { name: 'Save name' }).closest('form')!)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    await act(async () => refresh.resolve(Response.json(updated)))
    expect(await screen.findByRole('alert')).toHaveTextContent(/saved.*portfolio could not be reloaded/i)
    expect(row).toHaveTextContent('Check failed')
    expect(row).toHaveTextContent('Improve the editor')
    const coverage = within(row).getByRole('button', { name: /check failed.*view coverage/i })
    fireEvent.click(coverage)
    expect(management.getByText('The GitHub check timed out.')).toBeVisible()
    fireEvent.click(management.getByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByText('Projects reloaded.')).toBeInTheDocument()
    expect(rename).toHaveValue('Editor draft')
    expect(within(row).getAllByText('Prerelease', { exact: true }).length).toBeGreaterThan(0)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl('repo-a'), portfolioUrl, portfolioUrl])
  })

  it.each(['provider cooldown', 'unscoped cooldown', 'recorded rate limit'])('stops the rest of the opening pass on %s', async (result) => {
    const portfolio = productionPortfolio({ last_usable_at: null }, { last_usable_at: null })
    const retry = '2026-11-26T00:01:00.000Z'
    const limited: PortfolioRepository = {
      ...portfolio.projects[0].repositories[0], status: 'failed', reason_code: 'rate_limited', last_attempt_at: now, retry_at: retry,
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(result === 'recorded rate limit' ? Response.json(limited) : Response.json(
        result === 'provider cooldown' ? { scope: 'provider' } : {}, { status: 429, headers: { 'Retry-After': '60' } },
      ))
      .mockResolvedValueOnce(Response.json(productionPortfolio(limited, { last_usable_at: null })))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const management = await openManagement()
    expect((await management.findByText('Retry after')).querySelector('time')).toHaveAttribute('dateTime', retry)
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl('repo-a'), portfolioUrl])
  })

  it('continues the opening pass when the first repository alone is on cooldown', async () => {
    const unchecked = { status: 'never_checked', last_usable_at: null } as const
    const portfolio = productionPortfolio({ last_usable_at: null }, unchecked)
    const current = productionPortfolio({ status: 'failed', reason_code: 'not_found' }, unchecked)
    const healthy: PortfolioRepository = { ...current.projects[1].repositories[0], status: 'complete', last_usable_at: now }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json({ scope: 'repository' }, { status: 429, headers: { 'Retry-After': '120' } }))
      .mockResolvedValueOnce(Response.json(current))
      .mockResolvedValueOnce(Response.json(healthy))
      .mockResolvedValueOnce(Response.json(productionPortfolio(current.projects[0].repositories[0], healthy)))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const row = await screen.findByRole('article', { name: portfolio.projects[1].name })
    expect(await within(row).findByText('Collected')).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      portfolioUrl, refreshUrl('repo-a'), portfolioUrl, refreshUrl('repo-0'), portfolioUrl,
    ])
  })

  it('refreshes a confirmed enrollment once and keeps its row when APEX cannot confirm the refresh', async () => {
    const portfolio = productionPortfolio()
    const repo = { ...portfolio.projects[0].repositories[0], id: 'new/repo', status: 'never_checked', reason_code: 'never_checked',
      last_attempt_at: null, last_usable_at: null } satisfies PortfolioRepository
    const project = { ...portfolio.projects[0], repositories: [repo], items: [] }
    const enrollment = pendingResponse()
    const refresh = pendingResponse()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [] }))
      .mockReturnValueOnce(enrollment.response)
      .mockReturnValueOnce(refresh.response)
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Enroll a project' }))
    const form = within(screen.getByRole('region', { name: 'Enroll a project' }))
    fireEvent.change(form.getByLabelText('Display name'), { target: { value: project.name } })
    fireEvent.change(form.getByLabelText('GitHub repository'), { target: { value: repo.full_name } })
    fireEvent.submit(form.getByRole('button', { name: 'Enroll project' }).closest('form')!)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, projectsUrl])
    await act(async () => enrollment.resolve(Response.json(project)))
    const row = screen.getByRole('article', { name: project.name })
    expect(row).toHaveTextContent('Never checked')
    expect(form.getByLabelText('Display name')).toHaveValue('')
    expect(fetchMock.mock.calls[2][0]).toBe(refreshUrl('new/repo'))

    await act(async () => refresh.resolve(new Response(null, { status: 503 })))
    expect(row).toHaveTextContent('Never checked')
    expect(screen.getByRole('dialog')).toHaveTextContent(/backend is available/i)
    expect(screen.getByText('Project enrollment saved.')).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, projectsUrl, refreshUrl('new/repo')])
  })

  it('moves a re-enrolled project out of the open inactive list even if refresh fails', async () => {
    const portfolio = productionPortfolio()
    const project = portfolio.projects[0]
    const repository = project.repositories[0]
    const inactiveUrl = `${portfolioUrl}?include_inactive=true`
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [] }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [{ ...project, tracked: false }] }))
      .mockResolvedValueOnce(Response.json(project))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const management = await openManagement()
    fireEvent.click(management.getByRole('button', { name: 'Restore untracked projects' }))
    expect(await screen.findByRole('button', { name: `Restore ${project.name}` })).toBeInTheDocument()
    const form = within(screen.getByRole('region', { name: 'Enroll a project' }))
    fireEvent.change(form.getByLabelText('Display name'), { target: { value: project.name } })
    fireEvent.change(form.getByLabelText('GitHub repository'), { target: { value: repository.full_name } })
    fireEvent.click(form.getByRole('button', { name: 'Enroll project' }))

    const row = await screen.findByRole('article', { name: project.name })
    expect(row).toHaveTextContent('Improve the editor')
    expect(await management.findByText(/could not confirm the refresh/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: `Restore ${project.name}` })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, inactiveUrl, projectsUrl, refreshUrl(repository.id)])
  })

  it('rejects writes from a stale refresh view until projects are reloaded', async () => {
    const portfolio = productionPortfolio()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, mode: 'sandbox' }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const management = await openManagement()
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/mode changed.*reload projects/i)
    expect(screen.getByRole('button', { name: 'Enroll project' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByText('Sandbox data')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Refresh / })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, refreshUrl('repo-a'), portfolioUrl])
  })

  it('links last known activity for incomplete coverage when no activity falls in the window', async () => {
    const latestUrl = 'https://github.com/example/project-a/releases/tag/v0'
    const lastEvent = '2026-09-30T00:00:00Z'
    const portfolio = productionPortfolio({
      status: 'partial', last_complete_at: '2026-11-24T00:00:00Z',
      latest_event_at: lastEvent, latest_event_title: 'Earlier release', latest_event_url: latestUrl,
    })
    portfolio.projects[0].items = []
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ...portfolio, mode: 'demo' }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const row = within(await screen.findByRole('article', { name: 'Example project' }))
    expect(row.getByRole('link', { name: 'Earlier release' })).toHaveAttribute('href', latestUrl)
    expect(row.getByText('Last known activity').parentElement?.querySelector('time')).toHaveAttribute('dateTime', lastEvent)
    expect(row.queryByRole('button', { name: /^Refresh / })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl])
  })

  it('keeps the last known event when a refresh is saved but the projection read fails', async () => {
    const portfolio = productionPortfolio({
      status: 'partial', latest_event_at: '2026-09-30T00:00:00Z',
      latest_event_title: 'Earlier release', latest_event_url: 'https://github.com/example/project-a/releases/tag/v0',
    })
    const repository = portfolio.projects[0].repositories[0]
    portfolio.projects[0].items = []
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json({
        ...repository, status: 'failed', reason_code: 'network_error',
        latest_event_at: null, latest_event_title: null, latest_event_url: null,
      }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const management = await openManagement()
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/portfolio could not be reloaded/i)
    expect(screen.getByRole('link', { name: 'Earlier release' })).toHaveAttribute('href', repository.latest_event_url)
  })

  it('withholds disputed links from the displayed cache even if the projection read fails', async () => {
    const portfolio = productionPortfolio({
      latest_event_at: '2026-09-30T00:00:00Z', latest_event_title: 'Earlier release',
      latest_event_url: 'https://github.com/example/project-a/releases/tag/v0',
    })
    const repository = portfolio.projects[0].repositories[0]
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json({ ...repository, url: null, link_revision: 1, status: 'failed', reason_code: 'identity_conflict' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const row = await screen.findByRole('article', { name: 'Example project' })
    const management = await openManagement()
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/portfolio could not be reloaded/i)
    expect(row).toHaveTextContent('example/project-a')
    expect(row).toHaveTextContent('Improve the editor')
    expect(row.querySelector('a[href^="https://github.com/example/project-a"]')).toBeNull()
    expect(within(row).getAllByRole('button', { name: /Add pin for Improve the editor/, hidden: true }).length).toBeGreaterThan(0)
  })
})
