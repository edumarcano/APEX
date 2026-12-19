import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture, stubPortfolioFetch } from '../test/portfolioFixture'
import { parsePortfolio, projectMarks } from './data'
import UnifiedApp from './PortfolioApp'
import { projectsHomeUrl } from './projectChoices'
import { StandalonePortfolioActivity as PortfolioApp } from './PortfolioActivity'

beforeEach(installDialogStub)
afterEach(() => vi.unstubAllGlobals())

const portfolioUrl = API_ENDPOINTS.portfolio
const projectsUrl = `${portfolioUrl}/projects`
const inactiveUrl = `${portfolioUrl}?include_inactive=true`
const emptyPortfolio = { ...portfolioFixture(), projects: [] }

function enroll(name: string, repository: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Enroll a project' }))
  const enrollment = within(screen.getByRole('region', { name: 'Enroll a project' }))
  fireEvent.change(enrollment.getByLabelText('Display name'), { target: { value: name } })
  fireEvent.change(enrollment.getByLabelText('GitHub repository'), { target: { value: repository } })
  const form = enrollment.getByRole('button', { name: 'Enroll project' }).closest('form')!
  fireEvent.submit(form)
  return form
}

describe('Portfolio', () => {
  it('shows partial coverage, retains quiet rows, and expands grouped source events', async () => {
    stubPortfolioFetch(vi.fn(async () => new Response(JSON.stringify(portfolioFixture()))))
    render(<PortfolioApp />)
    const project = await screen.findByRole('article', { name: 'Example project' })
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    expect(within(project).getByText('Partial coverage')).toBeInTheDocument()
    expect(screen.getByRole('article', { name: 'Quiet project' })).toHaveTextContent('No observed activity')
    const summary = within(project).getByLabelText(/week of .*Editor release/)
    fireEvent.click(summary)
    expect(summary.parentElement).toHaveAttribute('open')
    const detail = within(summary.parentElement!)
    expect(detail.getByRole('list')).toHaveTextContent('Improve the editor')
    expect(detail.getByRole('link', { name: 'Editor release' })).toHaveAttribute('href', 'https://github.com/example/project-a/releases/tag/v1')
    expect(detail.getByText('PR merged')).toBeInTheDocument()
  })

  it.each([false, true])('opens all three source links through the appropriate path (native: %s)', async (native) => {
    const portfolio = portfolioFixture()
    const [active, quiet] = portfolio.projects
    active.items[1].published_at = active.items[1].created_at
    quiet.repositories = [{
      ...active.repositories[0], id: 'repo-b', full_name: 'example/project-b',
      url: 'https://github.com/example/project-b', status: 'failed', reason_code: 'upstream_error',
      latest_event_at: '2026-09-10T00:00:00Z', latest_event_title: 'Earlier release',
      latest_event_url: 'https://github.com/example/project-b/releases/tag/v1',
    }]
    stubPortfolioFetch(vi.fn(async () => Response.json(portfolio)))
    render(<PortfolioApp />)

    const row = await screen.findByRole('article', { name: active.name })
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    const summary = within(row).getByLabelText(/Example project, week of/)
    fireEvent.click(summary)
    const week = within(summary.parentElement!)
    const links = [
      [within(row).getByRole('link', { name: 'example/project-a' }), 'https://github.com/example/project-a'],
      [week.getByRole('link', { name: 'Editor release' }), 'https://github.com/example/project-a/releases/tag/v1'],
      [screen.getByRole('link', { name: 'Earlier release' }), 'https://github.com/example/project-b/releases/tag/v1'],
    ] as const

    const invoke = vi.fn().mockResolvedValue(undefined)
    if (native) vi.stubGlobal('__TAURI_INTERNALS__', { invoke })
    for (const [link, url] of links) {
      expect(link).toHaveAttribute('href', url)
      expect(link).toHaveAttribute('target', '_blank')
      let preventedByApp = false
      window.addEventListener('click', (event) => {
        preventedByApp = event.defaultPrevented
        event.preventDefault()
      }, { once: true })
      fireEvent.click(link)
      expect(preventedByApp).toBe(native)
    }

    if (native) {
      await waitFor(() => expect(invoke.mock.calls.map(([command, args]) => [command, args])).toEqual(
        links.map(([, url]) => ['desktop_open_external', { url }]),
      ))
    } else {
      expect(invoke).not.toHaveBeenCalled()
    }
  })

  it('shows the activity types in a mixed week before expansion', async () => {
    const portfolio = portfolioFixture()
    const release = portfolio.projects[0].items[1]
    release.published_at = release.created_at
    stubPortfolioFetch(vi.fn(async () => Response.json(portfolio)))
    render(<PortfolioApp />)

    fireEvent.click(await screen.findByRole('button', { name: 'Timeline' }))
    const summary = await screen.findByLabelText(/Example project, week of .*, 1 release · 2 PR events/)
    expect(summary).toHaveTextContent('1 release · 2 PR events')
    expect(summary.parentElement).not.toHaveAttribute('open')
  })

  it('distinguishes an empty production portfolio from a failed request and supports retry', async () => {
    stubPortfolioFetch(vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...portfolioFixture(), mode: 'production', projects: [] }))))
    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Your portfolio is empty' })).toBeInTheDocument()
    expect(screen.queryByText('Synthetic demo data')).not.toBeInTheDocument()
  })

  it('opens management at the affected repository and returns focus without losing an enrollment draft', async () => {
    stubPortfolioFetch(vi.fn(async () => Response.json(portfolioFixture())))
    render(<PortfolioApp />)
    const coverage = await screen.findByRole('button', { name: /partial coverage for example\/project-a/i })
    expect(screen.queryByRole('region', { name: 'Enroll a project' })).not.toBeInTheDocument()
    fireEvent.click(coverage)

    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(dialog).getByRole('heading', { name: 'example/project-a' })).toHaveFocus()
    const enrollment = within(screen.getByRole('region', { name: 'Enroll a project' }))
    fireEvent.change(enrollment.getByLabelText('Display name'), { target: { value: 'Draft project' } })
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(coverage).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
    expect(enrollment.getByLabelText('Display name')).toHaveValue('Draft project')
  })

  it('sends a single trimmed enrollment and retries only the read after a confirmed save', async () => {
    const portfolio = portfolioFixture()
    const project = portfolio.projects[0]
    let resolveWrite!: (response: Response) => void
    const write = new Promise<Response>((resolve) => { resolveWrite = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(emptyPortfolio))
      .mockReturnValueOnce(write)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [project] }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    await screen.findByRole('heading', { name: 'Your portfolio is empty' })
    const form = enroll(' Example project ', ' Example/Project-A ')
    fireEvent.submit(form)
    expect(fetchMock.mock.calls).toHaveLength(2)
    expect(fetchMock.mock.calls[1]).toEqual([projectsUrl, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ name: 'Example project', repository: 'Example/Project-A' }),
    })])
    expect(screen.getByRole('button', { name: 'Enroll project' })).toBeDisabled()

    await act(async () => resolveWrite(Response.json(project)))
    expect(await screen.findByRole('alert')).toHaveTextContent(/saved.*could not be fully reloaded/i)
    expect(within(screen.getByRole('region', { name: 'Enroll a project' })).getByLabelText('Display name')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByRole('article', { name: project.name })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('button', { name: 'Manage projects' })).toHaveFocus()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, projectsUrl, portfolioUrl, portfolioUrl])
  })

  it('renames, untracks, then explicitly restores the same timeline row', async () => {
    const portfolio = portfolioFixture()
    const project = portfolio.projects[0]
    const renamed = { ...project, name: 'Editor' }
    const inactive = { ...renamed, tracked: false }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(renamed))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [renamed, portfolio.projects[1]] }))
      .mockResolvedValueOnce(Response.json(inactive))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [portfolio.projects[1]] }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [inactive, portfolio.projects[1]] }))
      .mockResolvedValueOnce(Response.json(renamed))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [renamed, portfolio.projects[1]] }))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [renamed, portfolio.projects[1]] }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
    const projectControls = within(screen.getByRole('region', { name: project.name }))
    fireEvent.click(projectControls.getByRole('button', { name: 'Rename' }))
    fireEvent.change(projectControls.getByLabelText('Display name'), { target: { value: ' Editor ' } })
    fireEvent.submit(projectControls.getByRole('button', { name: 'Save name' }).closest('form')!)
    const renamedControls = within(await screen.findByRole('region', { name: renamed.name }))
    fireEvent.click(renamedControls.getByRole('button', { name: 'Rename' }))
    expect(renamedControls.getByLabelText('Display name')).toHaveValue('Editor')
    fireEvent.click(renamedControls.getByRole('button', { name: 'Untrack' }))
    await screen.findByText('Project untracked.')
    expect(screen.queryByRole('article', { name: renamed.name })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(inactiveUrl)

    fireEvent.click(screen.getByRole('button', { name: 'Restore untracked projects' }))
    const restore = await screen.findByRole('button', { name: 'Restore Editor' })
    expect(screen.queryByRole('article', { name: renamed.name })).not.toBeInTheDocument()
    fireEvent.click(restore)
    expect(await screen.findByRole('article', { name: renamed.name })).toBeInTheDocument()
    expect(await screen.findByText('No inactive projects.')).toBeInTheDocument()
    const projectUrl = `${projectsUrl}/${project.id}`
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      portfolioUrl, projectUrl, portfolioUrl, projectUrl, portfolioUrl, inactiveUrl, projectUrl, portfolioUrl, inactiveUrl,
    ])
    expect(fetchMock.mock.calls.filter(([url]) => url === projectUrl).map(([, init]) => [
      init.method, JSON.parse(init.body),
    ])).toEqual([['PATCH', { name: 'Editor' }], ['PATCH', { tracked: false }], ['PATCH', { tracked: true }]])
  })

  it('leaves an inactive enrollment inactive when the server returns it on retry', async () => {
    const inactive = { ...portfolioFixture().projects[0], tracked: false }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(emptyPortfolio))
      .mockResolvedValueOnce(Response.json(inactive))
      .mockResolvedValueOnce(Response.json(emptyPortfolio))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    await screen.findByRole('heading', { name: 'Your portfolio is empty' })
    enroll(inactive.name, inactive.repositories[0].full_name)
    expect(await screen.findByText(/project is inactive.*restore/i)).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: inactive.name })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, projectsUrl, portfolioUrl])
  })

  it.each([
    [409, /already enrolled.*Restore untracked projects/i],
    [422, /display name.*owner\/repo/i],
  ])('explains an enrollment rejection (%i) and keeps the draft', async (status, message) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(emptyPortfolio))
      .mockResolvedValueOnce(new Response(null, { status }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    await screen.findByRole('heading', { name: 'Your portfolio is empty' })
    enroll('My editor', 'example/editor')
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Display name')).toHaveValue('My editor')
    expect(screen.getByLabelText('GitHub repository')).toHaveValue('example/editor')
    expect(screen.getByRole('button', { name: 'Enroll project' })).toBeEnabled()
    expect(fetchMock.mock.calls).toHaveLength(2)
  })

  it('offers a read-only recovery when a project is no longer in scope', async () => {
    const portfolio = portfolioFixture()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...emptyPortfolio, mode: 'sandbox' }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
    fireEvent.click(within(screen.getByRole('region', { name: portfolio.projects[0].name })).getByRole('button', { name: 'Untrack' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available.*reload projects/i)
    fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByText('Sandbox data')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your portfolio is empty' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      portfolioUrl, `${projectsUrl}/${portfolio.projects[0].id}`, portfolioUrl,
    ])
  })

  it('guards a write with the displayed mode and keeps a stale sandbox draft through reload', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ ...emptyPortfolio, mode: 'sandbox' }))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...emptyPortfolio, mode: 'production' }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    await screen.findByText('Sandbox data')
    enroll('Sandbox editor', 'example/editor')
    expect(fetchMock.mock.calls[1][1].headers['X-APEX-Portfolio-Mode']).toBe('sandbox')
    expect(await screen.findByRole('alert')).toHaveTextContent(/mode changed.*reload projects/i)
    expect(screen.getByRole('button', { name: 'Enroll project' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
    await screen.findByText('Projects reloaded.')
    expect(screen.queryByText('Sandbox data')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Display name')).toHaveValue('Sandbox editor')
    expect(screen.getByLabelText('GitHub repository')).toHaveValue('example/editor')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, projectsUrl, portfolioUrl])
  })

  it('aborts an in-flight enrollment on unmount and skips its follow-up read', async () => {
    let resolveWrite!: (response: Response) => void
    const write = new Promise<Response>((resolve) => { resolveWrite = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(emptyPortfolio))
      .mockReturnValueOnce(write)
    stubPortfolioFetch(fetchMock)

    const view = render(<PortfolioApp />)
    await screen.findByRole('heading', { name: 'Your portfolio is empty' })
    enroll('My editor', 'example/editor')
    const signal = fetchMock.mock.calls[1][1].signal as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => resolveWrite(Response.json(portfolioFixture().projects[0])))
    expect(fetchMock.mock.calls).toHaveLength(2)
  })

  it('makes one terminal mark for a merged PR and filters dates outside the displayed window', () => {
    const portfolio = portfolioFixture()
    const marks = projectMarks(portfolio.projects[0], portfolio.window_start, '2026-11-11T12:00:00Z')
    expect(marks.map((mark) => mark.label)).toEqual(['PR opened', 'PR merged'])
  })

  it('rejects an unsafe source link and a broken repository anchor', () => {
    const portfolio = portfolioFixture()
    portfolio.projects[0].items[0].url = 'javascript:alert(1)'
    expect(parsePortfolio(portfolio)).toBeNull()
    portfolio.projects[0].items[0].url = 'https://github.com/example/project-a/pull/1'
    portfolio.projects[0].items[0].repository_id = 'unrelated'
    expect(parsePortfolio(portfolio)).toBeNull()
  })
})

it('offers first enrollment directly and management through All projects on an empty Home', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ mode: 'demo', revision: 0, projects: [] })
    if (url === portfolioUrl) return Response.json(emptyPortfolio)
    throw new Error('Unexpected request')
  }))
  render(<UnifiedApp />)
  expect(await screen.findByRole('button', { name: 'Enroll your first project' })).toBeEnabled()
  const header = screen.getByRole('banner')
  expect(within(header).getByRole('button', { name: 'Lynx' })).toBeDisabled()
  expect(within(header).getByRole('button', { name: 'Settings' })).toBeEnabled()
  expect(within(header).getByRole('img', { name: /Sync/ })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Manage projects' })).toBeNull()
  fireEvent.click(within(header).getByRole('button', { name: 'All projects' }))
  fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
  expect(await screen.findByRole('region', { name: 'Enroll a project' })).toBeVisible()
  const settings = within(screen.getByRole('dialog', { name: 'Settings' }))
  expect(settings.getByRole('tab', { name: /^Projects/, selected: true })).toBeVisible()
  expect(settings.getAllByRole('tab')).toHaveLength(5)
})
