import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture, stubPortfolioFetch } from '../test/portfolioFixture'
import { StandalonePortfolioActivity as PortfolioApp } from './PortfolioActivity'
import { ProjectModeConflict } from './useProjectSnapshot'
import { portfolioResumeUrl, projectPinsUrl } from './requests'
import type { OpenWorkItem, OpenWorkPreview, PortfolioPin } from './types'

const portfolioUrl = API_ENDPOINTS.portfolio
const workUrl = `${portfolioUrl}/projects/project-a/open-work?kind=pull_request`
const issuesUrl = `${portfolioUrl}/projects/project-a/open-work?kind=issue`
const refreshUrl = `${portfolioUrl}/repositories/repo-a/refresh`
const repoUrl = 'https://github.com/example/project-a'
const modeHeaders = { 'X-APEX-Portfolio-Mode': 'demo' }
const observed = '2026-11-26T00:00:00Z'

beforeEach(installDialogStub)
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function preview(items: OpenWorkItem[], overrides: Partial<OpenWorkPreview['coverage']> = {}): OpenWorkPreview {
  return { items, coverage: {
    status: 'complete', reason_code: 'observed', last_attempt_at: observed, last_usable_at: observed,
    last_complete_at: observed, cached_count: items.length, confirmed_count: items.length, ...overrides,
  } }
}

const draft: OpenWorkItem = {
  id: 'old-draft', repository_id: 'repo-a', kind: 'pull_request', number: 14,
  title: 'Resume editing after a connection drops', url: 'https://github.com/example/project-a/pull/14',
  updated_at: '2026-08-28T13:00:00Z', draft: true, confirmed: false,
}
const newer = { ...draft, id: 'newer', number: 15, title: 'Add keyboard shortcuts', url: null, updated_at: '2026-11-24T12:00:00Z', draft: false, confirmed: true }
const issue: OpenWorkItem = { ...newer, id: 'issue-a', kind: 'issue', title: 'Record export feedback', draft: null,
  url: 'https://github.com/example/project-a/issues/15' }

function openWorkFixture() {
  const portfolio = portfolioFixture()
  portfolio.projects[0].repositories[0].open_work = {
    pull_request: preview([newer, draft], { status: 'partial', cached_count: 4, confirmed_count: 1, last_complete_at: null }),
    issue: preview([issue]),
  }
  return portfolio
}

it('reads only a selected issue with the displayed mode and renders inert Markdown', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(openWorkFixture()))
    .mockResolvedValueOnce(Response.json({
      item_id: issue.id, repository_id: issue.repository_id, link_revision: 0, number: issue.number,
      repository: 'example/project-a', title: 'Updated feedback', state: 'open', url: issue.url,
      labels: ['customer', 'bug'], milestone: 'Launch',
      body: '## Steps\n\n[unsafe](javascript:alert(1)) ![remote](https://fixture.invalid/i)\n\n<img src="https://fixture.invalid/raw">\n\n' +
        'a'.repeat(15000) + '\n\nLast paragraph',
    }))
  stubPortfolioFetch(fetch)
  render(<PortfolioApp />)
  const button = await screen.findByRole('button', { name: /Read issue/ })
  expect(fetch).toHaveBeenCalledTimes(1)
  button.focus()
  await userEvent.keyboard('{Enter}')
  const dialog = await screen.findByRole('dialog', { name: 'Updated feedback' })
  expect(fetch).toHaveBeenLastCalledWith(`${portfolioUrl}/projects/project-a/issues/issue-a`,
    expect.objectContaining({ cache: 'no-store', headers: modeHeaders }))
  const panel = within(dialog)
  await act(async () => vi.dynamicImportSettled())
  expect(await panel.findByRole('heading', { name: 'Steps' })).toBeVisible()
  expect(panel.getByText('Last paragraph')).toBeVisible()
  expect(panel.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['customer', 'bug'])
  expect(dialog).toHaveTextContent('Launch')
  expect(dialog.querySelector('img, script, iframe')).toBeNull()
  expect(panel.getByRole('link')).toHaveAttribute('href', issue.url)
  expect(fetch).toHaveBeenCalledTimes(2)
  await userEvent.click(panel.getByRole('button', { name: 'Back' }))
  expect(button).toHaveFocus()
  expect(screen.queryByRole('dialog')).toBeNull()
})

function issuePages() {
  const issues = Array.from({ length: 29 }, (_, index) => ({
    ...issue, id: `issue-${index}`, title: `Cached discussion ${index + 1}`,
    number: 29 - index, url: `https://github.com/example/project-a/issues/${29 - index}`,
  }))
  const feed = preview(issues)
  const portfolio = openWorkFixture()
  portfolio.projects[0].repositories[0].open_work!.issue = { ...feed, items: issues.slice(0, 2) }
  return { portfolio, first: issues.slice(0, 25), next: issues.slice(25), coverage: feed.coverage }
}

function openWorkPage(items: OpenWorkItem[], coverage: OpenWorkPreview['coverage'], nextCursor: string | null = null,
  url: string | null = repoUrl, revision = 0) {
  return Response.json({ items, coverage: { 'repo-a': coverage }, next_cursor: nextCursor, repository_links: { 'repo-a': { url, revision } } })
}

it('honors a second link block with unchanged coverage despite older projection and page replies', async () => {
  const { portfolio, first, next, coverage } = issuePages()
  portfolio.mode = 'production'
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(observed))
  const [project, quiet] = portfolio.projects
  const repository = project.repositories[0]
  const recoveredUrl = 'https://github.com/example/recovered'
  const itemsAt = (items: OpenWorkItem[], url: string | null) => items.map((item) => ({ ...item, url: url && `${url}/issues/${item.number}` }))
  const repoAt = (url: string | null, revision: number) => ({
    ...repository, url, link_revision: revision, last_usable_at: observed,
    open_work: { ...repository.open_work!, issue: { coverage, items: itemsAt(first.slice(0, 2), url) } },
  })
  const projectionAt = (url: string | null, revision: number) => ({
    ...portfolio, projects: [{ ...project, repositories: [repoAt(url, revision)] }, quiet],
  })
  const pageAt = (items: OpenWorkItem[], url: string | null, revision: number, nextCursor: string | null = null) =>
    openWorkPage(itemsAt(items, url), coverage, nextCursor, url, revision)
  const staleNext = deferredResponse()
  const confirmedRefresh = deferredResponse()
  const olderProjection = deferredResponse()
  const reread = deferredResponse()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(projectionAt(null, 1)))
    .mockResolvedValueOnce(pageAt(first, recoveredUrl, 2, 'recovered-next'))
    .mockReturnValueOnce(staleNext.promise)
    .mockReturnValueOnce(confirmedRefresh.promise)
    .mockReturnValueOnce(olderProjection.promise)
    .mockReturnValueOnce(reread.promise)
    .mockResolvedValueOnce(pageAt(first, null, 3, 'blocked-next'))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  const opener = await screen.findByRole('button', { name: 'Show more issues' })
  fireEvent.click(opener)
  const feed = within(screen.getByRole('group', { name: 'Issues' }))
  const more = await feed.findByRole('button', { name: 'Load more issues' })
  expect(feed.getAllByRole('link')).toHaveLength(25)
  fireEvent.click(more)
  fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
  const manage = within(screen.getByRole('dialog', { name: 'Manage projects' }))
  fireEvent.click(manage.getByRole('button', { name: 'Refresh example/project-a' }))
  fireEvent.click(manage.getByRole('button', { name: 'Close' }))
  more.focus()

  await act(async () => confirmedRefresh.resolve(Response.json(repoAt(null, 3))))
  expect(feed.queryAllByRole('link')).toHaveLength(0)
  expect(more).toHaveFocus()
  expect(opener).toHaveAccessibleName('Show fewer issues')
  expect(fetchMock.mock.calls[2][1].signal.aborted).toBe(true)
  await act(async () => {
    olderProjection.resolve(Response.json(projectionAt(recoveredUrl, 2)))
    staleNext.resolve(pageAt(next, recoveredUrl, 2))
  })
  expect(feed.queryAllByRole('link')).toHaveLength(0)
  expect(feed.queryByText(next[0].title)).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'example/project-a' })).not.toBeInTheDocument()

  // A request made after the block can still receive an old response, without an abort.
  await act(async () => reread.resolve(pageAt(first, recoveredUrl, 2, 'stale-next')))
  expect(feed.queryAllByRole('link')).toHaveLength(0)
  expect(feed.getByRole('button', { name: 'Reload saved issues' })).toBe(more)
  fireEvent.click(more)
  expect(await feed.findByText(first[24].title)).toBeVisible()
  expect(feed.queryAllByRole('link')).toHaveLength(0)
  expect(more).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    portfolioUrl, issuesUrl, `${issuesUrl}&cursor=recovered-next`, refreshUrl, portfolioUrl, issuesUrl, issuesUrl,
  ])
})

it('discards earlier issue pages when a later page blocks links without advancing the feed timestamp', async () => {
  const { portfolio, first, next, coverage } = issuePages()
  const blocked = first.map((item) => ({ ...item, url: null }))
  const failed = deferredResponse()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockResolvedValueOnce(openWorkPage(first, coverage, 'next'))
    .mockResolvedValueOnce(openWorkPage(next.map((item) => ({ ...item, url: null })), coverage, null, null, 1))
    .mockReturnValueOnce(failed.promise)
    .mockResolvedValueOnce(openWorkPage(blocked, coverage, 'blocked-next', null, 1))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  const opener = await screen.findByRole('button', { name: 'Show more issues' })
  fireEvent.click(opener)
  const more = await screen.findByRole('button', { name: 'Load more issues' })
  expect(screen.getByRole('link', { name: first[24].title })).toHaveAttribute('href', first[24].url)
  more.focus()
  fireEvent.click(more)
  const restart = await screen.findByRole('button', { name: 'Reload saved issues' })
  expect(restart).toBe(more)
  expect(more).toHaveFocus()
  expect(opener).toHaveAccessibleName('Show fewer issues')
  expect(screen.queryByText(first[24].title)).not.toBeInTheDocument()
  const issues = within(screen.getByRole('group', { name: 'Issues' }))
  expect(issues.getByText(first[0].title)).toBeVisible()
  expect(issues.queryAllByRole('link')).toHaveLength(0)
  expect(screen.queryByRole('link', { name: 'example/project-a' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: draft.title })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Editor release' })).not.toBeInTheDocument()

  fireEvent.click(restart)
  expect(issues.queryAllByRole('link')).toHaveLength(0)
  await act(async () => failed.resolve(new Response(null, { status: 503 })))
  expect(issues.getByRole('alert')).toHaveTextContent('Saved issues could not be loaded')
  expect(issues.queryAllByRole('link')).toHaveLength(0)
  fireEvent.click(issues.getByRole('button', { name: 'Retry issues' }))
  expect(await issues.findByText(first[24].title)).toBeVisible()
  expect(issues.queryAllByRole('link')).toHaveLength(0)
  expect(more).toHaveFocus()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    portfolioUrl, issuesUrl, `${issuesUrl}&cursor=next`, issuesUrl, issuesUrl,
  ])
})

it('uses link status from an empty first page while keeping the project inspectable', async () => {
  const { portfolio, first, coverage } = issuePages()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockResolvedValueOnce(openWorkPage([], { ...coverage, cached_count: 0, confirmed_count: 0 }, null, null, 1))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  const opener = await screen.findByRole('button', { name: 'Show more issues' })
  expect(screen.getByRole('link', { name: first[0].title })).toBeVisible()
  fireEvent.click(opener)
  await screen.findByRole('button', { name: 'All saved issues shown' })
  expect(screen.queryByRole('link', { name: 'example/project-a' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: draft.title })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer issues' }))
  expect(opener).toHaveFocus()
  expect(opener).toHaveAttribute('aria-disabled', 'true')
  expect(screen.queryByRole('link', { name: first[0].title })).not.toBeInTheDocument()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, issuesUrl])
})

it('fences a pending pull-request page when the issue feed observes a repository link block', async () => {
  const { portfolio, coverage } = issuePages()
  const pullCoverage = portfolio.projects[0].repositories[0].open_work!.pull_request.coverage
  const issueRead = deferredResponse()
  const stalePulls = deferredResponse()
  const recoveredPulls = deferredResponse()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockReturnValueOnce(stalePulls.promise)
    .mockReturnValueOnce(issueRead.promise)
    .mockReturnValueOnce(recoveredPulls.promise)
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  fireEvent.click(await screen.findByRole('button', { name: 'Show more pull requests' }))
  fireEvent.click(screen.getByRole('button', { name: 'Show more issues' }))
  await act(async () => issueRead.resolve(openWorkPage([], coverage, null, null, 1)))
  const pulls = within(screen.getByRole('group', { name: 'Pull requests' }))
  expect(pulls.getByRole('button', { name: 'Loading pull requests…' })).toBeVisible()
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true)
  expect(pulls.queryAllByRole('link')).toHaveLength(0)
  await act(async () => stalePulls.resolve(openWorkPage([{ ...draft, title: 'Obsolete pending result' }], pullCoverage)))
  expect(pulls.queryByText('Obsolete pending result')).not.toBeInTheDocument()
  await act(async () => recoveredPulls.resolve(openWorkPage([{ ...draft, url: null }], pullCoverage, null, null, 1)))
  expect(pulls.getByText(draft.title)).toBeVisible()
  expect(pulls.queryAllByRole('link')).toHaveLength(0)
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, workUrl, issuesUrl, workUrl])
})

it('trusts verified links in a recovery page and restores shared links through the existing reload owner', async () => {
  const { portfolio, first, coverage } = issuePages()
  const [project, quiet] = portfolio.projects
  const repo = project.repositories[0]
  const openWork = repo.open_work!
  const recoveredUrl = 'https://github.com/example/recovered'
  const renamedUrl = 'https://github.com/example/renamed'
  const issueLink = (base: string | null, item: OpenWorkItem) => ({ ...item, url: base && `${base}/issues/${item.number}` })
  const projected = (url: string | null) => ({
    ...portfolio, projects: [{ ...project,
      repositories: [{ ...repo, url, link_revision: url === null ? 1 : 3,
        full_name: url ? url.slice('https://github.com/'.length) : repo.full_name,
        open_work: {
          pull_request: { ...openWork.pull_request, items: openWork.pull_request.items.map((item) =>
            ({ ...item, url: url && item.url ? item.url.replace(repoUrl, url) : null })) },
          issue: { ...openWork.issue, items: first.slice(0, 2).map((item) => issueLink(url, item)) },
        },
      }],
      items: project.items.map((item) => ({ ...item, url: url && item.url ? item.url.replace(repoUrl, url) : null })),
    }, quiet],
  })
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(projected(null)))
    .mockResolvedValueOnce(openWorkPage(first.map((item) => issueLink(recoveredUrl, item)), coverage, 'recovered-next', recoveredUrl, 2))
    .mockResolvedValueOnce(Response.json(projected(renamedUrl)))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  fireEvent.click(await screen.findByRole('button', { name: 'Show more issues' }))
  expect(await screen.findByRole('link', { name: first[0].title })).toHaveAttribute('href', `${recoveredUrl}/issues/${first[0].number}`)
  expect(screen.queryByRole('link', { name: 'example/project-a' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Editor release' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer issues' }))

  const reload = screen.getByRole('button', { name: 'Reload project links' })
  reload.focus()
  fireEvent.click(reload)
  expect(await screen.findByRole('link', { name: 'example/renamed' })).toHaveAttribute('href', renamedUrl)
  expect(screen.getByRole('link', { name: first[0].title })).toHaveAttribute('href', `${renamedUrl}/issues/${first[0].number}`)
  expect(screen.getByRole('link', { name: 'Editor release' })).toHaveAttribute('href', `${renamedUrl}/releases/tag/v1`)
  expect(screen.getByRole('heading', { name: project.name })).toHaveFocus()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, issuesUrl, portfolioUrl])
})

it('collapses a paged list after a failed read and during a retry, keeping the same keyboard opener', async () => {
  const user = userEvent.setup()
  const { portfolio, first, next, coverage } = issuePages()
  const failed = deferredResponse()
  const late = deferredResponse()
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockResolvedValueOnce(openWorkPage(first, coverage, 'next'))
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(openWorkPage(next, coverage))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  const opener = await screen.findByRole('button', { name: 'Show more issues' })
  opener.focus()
  await user.keyboard('{Enter}')
  await screen.findByRole('link', { name: first[24].title })
  fireEvent.click(screen.getByRole('button', { name: 'Load more issues' }))
  await act(async () => failed.resolve(new Response(null, { status: 503 })))
  expect(screen.getByRole('alert')).toHaveTextContent('Saved issues could not be loaded')

  const collapse = screen.getByRole('button', { name: 'Show fewer issues' })
  collapse.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: 'Show more issues' })).toBe(opener)
  expect(opener).toHaveFocus()
  expect(screen.queryByRole('link', { name: first[24].title })).not.toBeInTheDocument()

  await user.keyboard('{Enter}')
  fireEvent.click(screen.getByRole('button', { name: 'Load more issues' }))
  expect(screen.getByRole('button', { name: 'Loading issues…' })).toHaveAttribute('aria-disabled', 'true')
  screen.getByRole('button', { name: 'Show fewer issues' }).focus()
  await user.keyboard('{Enter}')
  expect(opener).toHaveFocus()
  expect(fetchMock.mock.calls[3][1].signal.aborted).toBe(true)
  await user.keyboard('{Enter}')
  fireEvent.click(screen.getByRole('button', { name: 'Load more issues' }))
  await screen.findByRole('link', { name: next[0].title })
  await act(async () => late.resolve(openWorkPage([{ ...next[0], title: 'Cancelled response' }], coverage)))
  expect(screen.queryByText('Cancelled response')).not.toBeInTheDocument()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    portfolioUrl, issuesUrl, `${issuesUrl}&cursor=next`, `${issuesUrl}&cursor=next`, `${issuesUrl}&cursor=next`,
  ])
})

it.each([false, true])('keeps the focused paging control on opening refresh (links blocked: %s)', async (linksBlocked) => {
  const { portfolio, first, next, coverage } = issuePages()
  portfolio.mode = 'production'
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(observed))
  const project = portfolio.projects[0]
  const repository = project.repositories[0]
  repository.last_usable_at = '2026-11-24T00:00:00Z'
  const initialRead = deferredResponse()
  const latePage = deferredResponse()
  const renewedPage = deferredResponse()
  const newCoverage = linksBlocked ? coverage : { ...coverage, last_attempt_at: '2026-11-26T00:01:00Z' }
  const newFirst = linksBlocked ? first.map((entry) => ({ ...entry, url: null })) : first
  const updatedRepository = {
    ...repository,
    url: linksBlocked ? null : repository.url,
    link_revision: linksBlocked ? 1 : repository.link_revision,
    open_work: { ...repository.open_work!, issue: { items: newFirst.slice(0, 2), coverage: newCoverage } },
  }
  const currentPortfolio = { ...portfolio, projects: [{ ...project, repositories: [updatedRepository] }, portfolio.projects[1]] }
  const newestNext = linksBlocked ? next.map((entry) => ({ ...entry, url: null })) : next
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
  fetchMock.mockImplementation((url) => {
    if (url === refreshUrl) return initialRead.promise
    if (url === `${issuesUrl}&cursor=next`) return latePage.promise
    if (url === `${issuesUrl}&cursor=fresh`) return Promise.resolve(openWorkPage(newestNext, newCoverage, null,
      updatedRepository.url, updatedRepository.link_revision))
    const calls = fetchMock.mock.calls.filter(([called]) => called === url).length
    if (url === portfolioUrl) return Promise.resolve(Response.json(calls === 1 ? portfolio : currentPortfolio))
    if (url === issuesUrl) return calls === 1 ? Promise.resolve(openWorkPage(first, coverage, 'next')) : renewedPage.promise
    throw new Error(`Unexpected fixture request ${url}`)
  })
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  await userEvent.click(await screen.findByRole('button', { name: 'Show more issues' }))
  const more = await screen.findByRole('button', { name: 'Load more issues' })
  more.focus()
  if (linksBlocked) await userEvent.keyboard('{Enter}')
  await act(async () => initialRead.resolve(Response.json(updatedRepository)))

  expect(more).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Loading issues…' })).toBe(more)
  expect(screen.getByRole('button', { name: 'Show fewer issues' })).toBeEnabled()
  expect(screen.queryByText(first[24].title)).not.toBeInTheDocument()
  if (linksBlocked) {
    expect(screen.queryByRole('link', { name: first[0].title })).not.toBeInTheDocument()
    const staleCall = fetchMock.mock.calls.find(([url]) => url === `${issuesUrl}&cursor=next`)
    expect(staleCall?.[1]?.signal?.aborted).toBe(true)
  }
  expect(fetchMock.mock.calls.filter(([url]) => url === issuesUrl)).toHaveLength(2)
  if (linksBlocked) await act(async () => latePage.resolve(openWorkPage(next, coverage)))
  expect(screen.queryByText(next[0].title)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Loading issues…' })).toHaveFocus()
  await act(async () => renewedPage.resolve(openWorkPage(newFirst, newCoverage, 'fresh', updatedRepository.url, updatedRepository.link_revision)))
  expect(more).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Load more issues' })).toBe(more)
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByText(next[0].title)).toBeVisible()
  expect(fetchMock.mock.calls.filter(([url]) => url === refreshUrl)).toHaveLength(1)
  expect(fetchMock.mock.calls.filter(([url]) => url === portfolioUrl)).toHaveLength(2)
  expect(fetchMock.mock.calls.filter(([url]) => url.startsWith(issuesUrl)).map(([url]) => url)).toEqual([
    issuesUrl, ...(linksBlocked ? [`${issuesUrl}&cursor=next`] : []), issuesUrl, `${issuesUrl}&cursor=fresh`,
  ])
})

it('opens Workspace with old drafts and separate feed coverage, and paginates saved work without switching reads', async () => {
  const portfolio = openWorkFixture()
  const [active, quiet] = portfolio.projects
  const activeRepo = active.repositories[0]
  const partial = activeRepo.open_work!.pull_request.coverage
  quiet.focus = 'paused'
  quiet.repositories = [{ ...activeRepo, id: 'repo-b', full_name: 'example/project-b', url: null, status: 'complete', open_work: {
    pull_request: preview([]),
    issue: preview([], { status: 'failed', reason_code: 'forbidden', last_usable_at: null, last_complete_at: null }),
  } }]
  portfolio.projects.push({ ...quiet, id: 'project-c', name: 'Stale cache', order: 2, focus: 'active', repositories: [{
    ...quiet.repositories[0], id: 'repo-c', full_name: 'example/project-c', open_work: {
      pull_request: preview([], { last_usable_at: '2026-11-20T00:00:00Z' }),
      issue: preview([], { status: 'never_checked', last_attempt_at: null, last_complete_at: null, last_usable_at: null }),
    },
  }] })
  const third = { ...draft, id: 'third', number: 13, title: 'Third cached PR', url: null }
  const fourth = { ...draft, id: 'fourth', number: 12, title: 'Fourth cached PR', url: null }
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockResolvedValueOnce(openWorkPage([newer, draft, third], partial, 'more+/='))
    .mockResolvedValueOnce(openWorkPage([fourth], partial))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)

  expect(await screen.findByRole('button', { name: 'Workspace' })).toHaveAttribute('aria-pressed', 'true')
  const rows = screen.getAllByRole('article')
  expect(rows.map((row) => within(row).getByRole('heading', { level: 2 }).textContent))
    .toEqual([active.name, 'Stale cache', quiet.name])
  const flight = within(within(rows[0]).getByRole('region', { name: 'In flight' }))
  expect(flight.getByRole('link', { name: draft.title })).toHaveAttribute('href', draft.url)
  expect(flight.getByText('Draft PR #14').closest('li')).toHaveTextContent('Previously seen')
  expect(flight.getByText(/1 confirmed, 3 previously seen/i)).toBeInTheDocument()
  expect(flight.getByRole('link', { name: issue.title })).toHaveAttribute('href', issue.url)
  expect(flight.queryByRole('link', { name: newer.title })).not.toBeInTheDocument()
  expect(rows[1]).toHaveTextContent('Stale check found no open items')
  expect(rows[1]).toHaveTextContent('Never checked. Open work is unknown.')
  expect(rows[2]).toHaveTextContent('Confirmed no open items.')
  expect(rows[2]).toHaveTextContent('Check failed. Open work is unknown.')
  expect(within(rows[2]).queryByRole('region', { name: 'In flight' })).not.toBeInTheDocument()
  const paused = within(rows[2]).getByRole('button', { name: `Expand paused project ${quiet.name}` })
  paused.focus()
  await userEvent.keyboard('{Enter}')
  expect(paused).toHaveAttribute('aria-expanded', 'true')
  expect(paused).toHaveFocus()
  expect(within(rows[2]).getByRole('region', { name: 'In flight' })).toBeVisible()
  expect(rows[2]).toHaveTextContent('No observed releases or merges')
  expect(fetchMock).toHaveBeenCalledTimes(1)

  fireEvent.click(flight.getByRole('button', { name: 'Show more pull requests' }))
  expect(await flight.findByText(third.title)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(flight.getByText(third.title)).toBeVisible()
  fireEvent.click(flight.getByRole('button', { name: 'Load more pull requests' }))
  expect(await flight.findByText(fourth.title)).toBeVisible()
  await userEvent.click(flight.getByRole('button', { name: 'Show fewer pull requests' }))
  expect(flight.queryByText(third.title)).not.toBeInTheDocument()
  expect(flight.getByRole('button', { name: 'Show more pull requests' })).toHaveFocus()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, workUrl, `${workUrl}&cursor=more%2B%2F%3D`])
  expect(fetchMock.mock.calls[2][1].headers).toEqual(modeHeaders)
})

it('rejects an unsafe later source link and keeps the safe cached preview available for retry', async () => {
  const portfolio = openWorkFixture()
  const coverage = portfolio.projects[0].repositories[0].open_work!.pull_request.coverage
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockResolvedValueOnce(openWorkPage([{ ...draft, title: 'Disputed link', url: 'https://evil.example/pull/14' }], coverage))
    .mockResolvedValueOnce(openWorkPage([draft], coverage))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Show more pull requests' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Saved pull requests could not be loaded')
  expect(screen.queryByText('Disputed link')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: draft.title })).toHaveAttribute('href', draft.url)
  fireEvent.click(screen.getByRole('button', { name: 'Retry pull requests' }))
  expect(await screen.findByRole('button', { name: 'All saved pull requests shown' })).toHaveAttribute('aria-disabled', 'true')
})

it('shows the latest release and individual merges by source date ahead of expandable routine merges', async () => {
  const portfolio = portfolioFixture()
  const project = portfolio.projects[0]
  const [merge, release] = project.items
  const latest = { ...release, id: 'latest', title: 'Editor beta release', published_at: '2026-11-16T14:00:00Z', prerelease: true }
  const routine = { ...merge, id: 'routine', title: 'Update dependencies', created_at: '2026-11-11T06:00:00Z', merged_at: '2026-11-14T15:00:00Z', routine: true }
  project.items.push(latest, routine, { ...release, id: 'older', title: 'Out of window release', published_at: '2026-09-30T23:59:59Z' })
  stubPortfolioFetch(vi.fn(async () => Response.json(portfolio)))
  render(<PortfolioApp />)
  const row = within(await screen.findByRole('article', { name: project.name }))
  const shipped = within(row.getByRole('region', { name: 'Shipped' }))
  const latestLine = shipped.getByRole('link', { name: latest.title }).closest('li')!
  expect(latestLine).toHaveTextContent('Prerelease')
  expect(latestLine.querySelector('time')).toHaveAttribute('datetime', latest.published_at)
  const mergeLine = shipped.getByRole('link', { name: merge.title }).closest('li')!
  expect(mergeLine.querySelector('time')).toHaveAttribute('datetime', merge.merged_at)
  const group = shipped.getByText('1 maintenance merge')
  expect(mergeLine.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(shipped.queryByText('Out of window release')).not.toBeInTheDocument()
  expect(group.parentElement).not.toHaveAttribute('open')
  fireEvent.click(group)
  expect(within(group.parentElement!).getByRole('link', { name: routine.title }).closest('li')!.querySelector('time'))
    .toHaveAttribute('datetime', routine.merged_at)

  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  const week = row.getByLabelText(/week of .*Editor release/)
  fireEvent.click(week)
  const timelineGroup = within(week.parentElement!).getByText('1 maintenance merge')
  fireEvent.click(timelineGroup)
  expect(within(timelineGroup.parentElement!).getAllByRole('link', { name: routine.title })).toHaveLength(2)
})

it('keeps a pending pause and management draft across views, then restores the same project to active', async () => {
  const portfolio = openWorkFixture()
  const [active, quiet] = portfolio.projects
  const paused = { ...active, focus: 'paused' as const }
  let resolvePause!: (response: Response) => void
  const pauseWrite = new Promise<Response>((resolve) => { resolvePause = resolve })
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(portfolio))
    .mockReturnValueOnce(pauseWrite)
    .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [paused, quiet] }))
    .mockResolvedValueOnce(Response.json(active))
    .mockResolvedValueOnce(Response.json(portfolio))
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)
  const manage = await screen.findByRole('button', { name: 'Manage projects' })
  fireEvent.click(manage)
  const dialog = () => within(screen.getByRole('dialog', { name: 'Manage projects' }))
  const enrollment = () => within(dialog().getByRole('region', { name: 'Enroll a project' }))
  fireEvent.change(enrollment().getByLabelText('Display name'), { target: { value: 'Unsaved enrollment' } })
  const activeControls = within(dialog().getByRole('region', { name: active.name }))
  fireEvent.click(activeControls.getByRole('button', { name: 'Pause' }))
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }))
  expect(manage).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  fireEvent.click(manage)
  expect(enrollment().getByLabelText('Display name')).toHaveValue('Unsaved enrollment')
  expect(dialog().getByText('Saving project…')).toBeInTheDocument()
  expect((fetchMock.mock.calls[1][1].signal as AbortSignal).aborted).toBe(false)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await act(async () => resolvePause(Response.json(paused)))
  expect(await dialog().findByText('Project paused.')).toBeInTheDocument()
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
  const row = screen.getByRole('article', { name: active.name })
  expect(within(row).queryByRole('region', { name: 'In flight' })).not.toBeInTheDocument()
  expect(row).toHaveTextContent('Partial coverage')
  expect(screen.getAllByRole('article')[1]).toBe(row)

  fireEvent.click(manage)
  fireEvent.click(within(dialog().getByRole('region', { name: active.name })).getByRole('button', { name: 'Set active' }))
  expect(await dialog().findByText('Project set to active.')).toBeInTheDocument()
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }))
  expect(screen.getAllByRole('article')[0]).toBe(row)
  expect(within(row).getByRole('link', { name: draft.title })).toBeVisible()
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    portfolioUrl, `${portfolioUrl}/projects/${active.id}`, portfolioUrl, `${portfolioUrl}/projects/${active.id}`, portfolioUrl,
  ])
  for (const [call, focus] of [[1, 'paused'], [3, 'active']] as const) {
    expect(fetchMock.mock.calls[call][1]).toMatchObject({ method: 'PATCH', headers: modeHeaders, body: JSON.stringify({ focus }) })
  }
})

it('keeps an issue pin write and its selection alive while switching to Timeline', async () => {
  let resolvePin!: (response: Response) => void
  const write = new Promise<Response>((resolve) => { resolvePin = resolve })
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(openWorkFixture()))
    .mockResolvedValueOnce(Response.json({ pins: [], next_cursor: null }))
    .mockReturnValueOnce(write)
  stubPortfolioFetch(fetchMock)
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: `Add pin for ${issue.title} (Issue #15)` }))
  const pinsHeading = `Private pins for Example project`
  const panel = within(screen.getByRole('region', { name: pinsHeading }))
  const text = 'Private example draft'
  fireEvent.change(panel.getByRole('textbox', { name: 'Pin text' }), { target: { value: text } })
  const status = panel.getByRole('combobox', { name: 'Pin status' })
  await waitFor(() => expect(status).toBeEnabled())
  fireEvent.change(status, { target: { value: 'next_up' } })
  fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
  expect(await panel.findByText('Saving pin…')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  expect(panel.getByRole('textbox')).toHaveValue(text)
  expect(panel.getByRole('textbox')).toHaveAttribute('readonly')
  const [, , [url, init]] = fetchMock.mock.calls
  const body = JSON.parse(init.body)
  expect(body).toMatchObject({ item_id: issue.id, text, status: 'next_up' })
  expect(init.signal.aborted).toBe(false)
  const saved: PortfolioPin = {
    ...body, project_id: 'project-a', anchor_title: issue.title, created_at: observed, updated_at: observed,
    revision: 1, status: 'next_up', source_url: issue.url,
  }
  await act(async () => resolvePin(Response.json(saved)))
  expect(panel.getByText(text)).toBeVisible()
  expect(panel.getByRole('heading', { name: pinsHeading })).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(screen.getByRole('button', { name: 'Private pins (2)' })).toBeVisible()
  expect(fetchMock.mock.calls.map(([requestUrl]) => requestUrl)).toEqual([portfolioUrl, url, url])
  expect(url).toBe(`${portfolioUrl}/projects/project-a/pins`)
})

it.each(['Resume', 'Private pins', 'Open work'])('reports a mode rejection from standalone %s to the session owner', async surface => {
  const projection = openWorkFixture()
  projection.projects[0].repositories[0].open_work!.issue = preview([issue], { cached_count: 3 })
  const invalidate = vi.fn()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === portfolioUrl) return Response.json(projection)
    if (url === portfolioResumeUrl && surface !== 'Resume') return Response.json({ projects: [] })
    if (url === portfolioResumeUrl || url === projectPinsUrl('project-a') || url === issuesUrl) {
      return new Response(null, { status: 412 })
    }
    throw new Error('Unexpected request')
  }))
  render(<ProjectModeConflict value={invalidate}><PortfolioApp /></ProjectModeConflict>)
  if (surface !== 'Resume') fireEvent.click(await screen.findByRole('button', {
    name: surface === 'Private pins' ? 'Private pins (1)' : 'Show more issues',
  }))
  await waitFor(() => expect(invalidate).toHaveBeenCalled())
})
