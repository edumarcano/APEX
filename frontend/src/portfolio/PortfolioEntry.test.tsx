import { Profiler } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture } from '../test/portfolioFixture'
import type { ProjectLibraryRow } from './projectLibrary'
import ProjectDesk, { type DeskProps } from './ProjectDesk'
import { createPinDrafts } from './pinDrafts'
import { ProjectModeConflict } from './useProjectSnapshot'
import PortfolioApp from './PortfolioApp'
import { pinUrl, portfolioResumeUrl, projectPinsUrl } from './requests'
import { projectChoiceUrls, projectsHomeUrl } from './projectChoices'

afterEach(() => vi.unstubAllGlobals())

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => { resolve = accept })
  return { promise, resolve }
}

const cached = { ...portfolioFixture(), mode: 'production' as const }
const repo = cached.projects[0].repositories[0]
const refreshUrl = `${API_ENDPOINTS.portfolio}/repositories/${repo.id}/refresh`
const urls = projectChoiceUrls(cached.projects[0].id)
const issueUrl = `${repo.url}/issues/5`
const reference = {
  id: 'ref-issue', project_id: cached.projects[0].id, title: 'Review the saved issue',
  source: { kind: 'github', item_id: 'issue-a' }, url: issueUrl, available: true,
  repository: { id: repo.id, link: { url: repo.url, revision: repo.link_revision } },
}

const noteRow: ProjectLibraryRow = {
  key: { kind: 'pin', id: 'note' }, source: 'pins', title: 'Review note', reference_id: null,
  in_focus: false, start_here: false, waiting: false, available: true, state: 'note', updated_at: null,
  time_kind: null, repository: null, item_kind: null, number: null, number_label: null, draft: null,
  anchor_title: null, anchor_id: null, review_version: null,
}
const issueRow: ProjectLibraryRow = {
  ...noteRow, key: { kind: 'github', id: reference.source.item_id }, source: 'github', title: reference.title,
  state: 'open', item_kind: 'issue', number: 5, number_label: '#5',
  repository: { ...reference.repository, full_name: repo.full_name },
}
const feed = { ...repo, cached_count: 1, confirmed_count: 1 }
const issuePage = {
  revision: 0, desk_revision: 0, rows: [issueRow], total: 1, next_cursor: null,
  coverage: { [repo.id]: { issue: feed, pull_request: feed } },
  repository_links: { [repo.id]: reference.repository.link },
}

async function clickButton(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function home(referenceResponse: typeof reference | null = null) {
  return Response.json({
    mode: 'production', revision: 0, projects: cached.projects.map(({ id, name, focus }, index) => ({
      id, name, focus, shortlist_position: index, start_here: index === 0 ? referenceResponse : null,
      waiting: index === 0 && referenceResponse ? { reference_id: referenceResponse.id, reason: null } : null,
      waiting_reference: index === 0 ? referenceResponse : null, next_up: null,
    })),
  })
}

it.each(['demo', 'sandbox'])('loads local %s Home counts without refreshing repositories', async mode => {
  const projection = portfolioFixture()
  const repository = projection.projects[0].repositories[0]
  repository.open_work = {
    issue: { items: [], coverage: { ...repository, status: 'complete', cached_count: 3, confirmed_count: 3 } },
    pull_request: { items: [], coverage: { ...repository, status: 'complete', cached_count: 0, confirmed_count: 0 } },
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode })
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...projection, mode })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  fireEvent.mouseEnter(await screen.findByRole('button', { name: 'Example project' }))
  expect(await screen.findByText('Issues 3')).toBeVisible()
  expect(screen.getByText('PRs 0')).toBeVisible()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([projectsHomeUrl, API_ENDPOINTS.portfolio])
})

async function openManagement(deskRevision?: number) {
  installDialogStub()
  let revision = 0
  const writes: RequestInit[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url === urls.notion) return Response.json({
      configured: true, source: null, status: 'unlinked', last_success_at: null, notes: [], truncated: false,
    })
    const locator = revision ? 'https://example.org/b' : 'https://example.org/a'
    const item = { ...reference, repository: null, title: revision ? 'Plan B' : 'Plan A',
      source: { kind: 'link', locator }, url: locator }
    const start_here_id = revision ? null : item.id
    const desk = { ...emptyDesk, revision: deskRevision ?? revision, desk_revision: revision, start_here_id, items: [item] }
    if (init?.method && init.method !== 'GET') {
      writes.push(init)
      if (url === urls.placements && revision === 1) return Response.json({
        ...desk, desk_revision: 2, waiting: { reference_id: item.id, reason: null },
      })
      revision++
      return new Response(null, { status: 409 })
    }
    if (url === urls.desk) return Response.json(desk)
    if (url === urls.references) return Response.json({ revision, start_here_id, references: [item] })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  for (const name of ['Example project', 'Library', '+ Sources']) await clickButton(name)
  await screen.findByText('Plan A')
  return { writes, replace: () => { revision++ } }
}

it('reviews updated management rows and roles after a placement conflict', async () => {
  const { writes } = await openManagement()
  await clickButton('Set as Waiting')
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Clear Start here' })).toBeNull()
  expect(await screen.findByText('Plan B')).toBeVisible()
  expect(screen.queryByText('Plan A')).toBeNull()
  expect(screen.getByRole('button', { name: 'Set as Start here' })).toHaveAttribute('aria-disabled', 'false')
  expect(writes).toHaveLength(1)
  await clickButton('Set as Waiting')
  await screen.findByRole('button', { name: 'Undo' })
  expect(writes).toHaveLength(2)
  expect(JSON.parse(String(writes[1].body))).toEqual({
    revision: 1, desk_revision: 1, sources: [{ kind: 'reference', id: reference.id }], role: 'waiting',
  })
})

it('blocks management placement and role clearing while Desk and Saved disagree', async () => {
  const { writes } = await openManagement(1)
  expect(screen.getByRole('button', { name: 'Set as Waiting' })).toBeDisabled()
  await clickButton('Clear Start here')
  expect(writes).toEqual([])
})

it('restores minimized management edits without overwriting a replaced target', async () => {
  const { replace, writes } = await openManagement()
  await clickButton('Manage')
  await clickButton('Replace source')
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Unfinished' } })
  const address = screen.getByLabelText('Address')
  fireEvent.change(address, { target: { value: 'https://example.org/draft' } })
  fireEvent.keyDown(address, { key: 'Escape' })
  await clickButton('Minimize to Desk')
  replace()
  for (const name of ['Home', 'Example project', 'Library', 'Resume editing']) await clickButton(name)
  expect(screen.getByLabelText(/Title/)).toHaveValue('Unfinished')
  expect(screen.getByLabelText('Address')).toHaveValue('https://example.org/draft')
  expect(screen.getByRole('button', { name: 'Save reference' })).toBeDisabled()
  await clickButton('Cancel')
  expect(screen.getByText('Plan B')).toBeVisible()
  expect(writes).toEqual([])
})

it('keeps an unfinished management Notion address across Escape, Desk and Home', async () => {
  await openManagement()
  fireEvent.click(screen.getByRole('tab', { name: 'Notion Notes' }))
  const address = await screen.findByLabelText('Parent page URL')
  fireEvent.change(address, { target: { value: 'https://www.notion.so/partial' } })
  fireEvent.keyDown(address, { key: 'Escape' })
  for (const name of ['Minimize to Desk', 'Home', 'Example project', 'Library']) await clickButton(name)
  expect(await screen.findByLabelText('Parent page URL')).toHaveValue('https://www.notion.so/partial')
})

it('resumes a management draft started directly from Home repair', async () => {
  installDialogStub()
  const broken = { ...reference, available: false, url: null, repository: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) {
      const data = await home().json()
      data.projects[0].start_here = broken
      return Response.json({ ...data, mode: 'sandbox' })
    }
    if (url === urls.desk) return Response.json({ ...emptyDesk, items: [broken], start_here_id: broken.id })
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: broken.id, references: [broken] })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Repair source')
  fireEvent.change(await screen.findByLabelText('Address'), { target: { value: 'https://example.org/repair' } })
  await clickButton('Minimize to Desk')
  await clickButton('Library')
  expect(await screen.findByLabelText('Address')).toHaveValue('https://example.org/repair')
})

it('renders the narrow home before collecting due repositories once across view changes', async () => {
  installDialogStub()
  const initialProjection = deferred<Response>()
  const refresh = deferred<Response>()
  let reads = 0
  const freshRepo = { ...repo, id: 'repo-fresh', last_usable_at: new Date().toISOString(), open_work: undefined }
  const projection = { ...cached, projects: [{ ...cached.projects[0], repositories: [repo, freshRepo] }, cached.projects[1]] }
  const fetch = vi.fn<typeof globalThis.fetch>((url) => {
    if (url === projectsHomeUrl) return Promise.resolve(home())
    if (url === API_ENDPOINTS.portfolio) return ++reads === 1 ? initialProjection.promise : Promise.resolve(Response.json(projection))
    if (url === refreshUrl) return refresh.promise
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  try {
    render(<PortfolioApp />)
    expect(await screen.findByRole('button', { name: 'Example project' })).toBeVisible()
    expect(fetch.mock.calls[0][0]).toBe(projectsHomeUrl)
    expect(fetch.mock.calls.some(([url]) => url === refreshUrl)).toBe(false)
    await act(async () => initialProjection.resolve(Response.json(projection)))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(refreshUrl, expect.objectContaining({
      method: 'POST', headers: { 'X-APEX-Portfolio-Mode': 'production' },
    })))
    await clickButton('All projects')
    await clickButton('Manage projects')
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeVisible()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Manage projects' })).toHaveFocus())
    await clickButton('Close')
    await screen.findByRole('button', { name: 'Example project' })
    await act(async () => refresh.resolve(Response.json({ ...repo, status: 'failed', reason_code: 'network_error' })))
    await waitFor(() => expect(reads).toBe(2))
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([url]) => url)).toEqual([refreshUrl])
  } finally {
    vi.restoreAllMocks()
  }
})

it('opens only the selected local Desk in sandbox and rejects a mode change before showing saved material', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...cached, mode: 'sandbox' })
    if (url === urls.desk) return new Response(null, { status: 412 })
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/mode changed/i)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([projectsHomeUrl, API_ENDPOINTS.portfolio, urls.desk])
  expect(fetch.mock.calls[2][1]).toMatchObject({ cache: 'no-store', headers: { 'X-APEX-Portfolio-Mode': 'sandbox' } })
  fireEvent.click(screen.getByRole('button', { name: 'Reload Projects' }))
  expect(await screen.findByRole('button', { name: 'Example project' })).toHaveFocus()
})

const emptyDesk = { revision: 0, desk_revision: 0, waiting: null, start_here_id: null, items: [] }

it('keeps Browse search scoped to the current mode across Home and respects typing shortcuts', async () => {
  let mode = 'sandbox'
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(pinPage)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
  await click('Example project')
  await screen.findByRole('button', { name: 'Browse work' })
  expect(screen.queryByRole('searchbox')).toBeNull()
  fireEvent.keyDown(window, { key: 'b' })
  const search = await screen.findByRole('searchbox')
  fireEvent.change(search, { target: { value: 'private phrase' } })
  for (const key of ['b', '2', 'n', '/']) expect(fireEvent.keyDown(search, { key })).toBe(true)
  expect(search).toBeVisible()
  await click('Home')
  await click('Example project')
  expect(await screen.findByRole('searchbox')).toHaveValue('private phrase')
  fireEvent.keyDown(window, { key: 'b' })
  expect(screen.queryByRole('searchbox')).toBeNull()
  fireEvent.keyDown(window, { key: '/' })
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
  expect(screen.getByRole('searchbox')).toHaveValue('private phrase')
  mode = 'demo'
  await click('Home')
  await click('Example project')
  await click('Browse B')
  expect(await screen.findByRole('searchbox')).toHaveValue('')
})

it.each(['Home', 'Activity'])('forgets private drafts and searches when untracking and restoring from %s', async view => {
  installDialogStub()
  const project = { ...cached.projects[0], repositories: [{ ...repo, last_usable_at: '2020-01-01T00:00:00Z' }] }
  let tracked = true
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: null, references: [] })
    if (url === portfolioResumeUrl) return Response.json({ projects: [] })
    if (init?.method === 'PATCH') {
      tracked = JSON.parse(String(init.body)).tracked
      return Response.json({ ...project, tracked })
    }
    if (url === API_ENDPOINTS.portfolio || url === API_ENDPOINTS.portfolio + '?include_inactive=true') {
      const projects = tracked || url !== API_ENDPOINTS.portfolio ? [{ ...project, tracked }] : []
      return Response.json({ ...portfolioFixture(), projects })
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
  await click(project.name)
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'private draft' } })
  await click('Library')
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'private search' } })
  await click(view)
  if (view === 'Home') {
    await click('All projects')
    await click('Manage projects')
  } else fireEvent.click(await screen.findByRole('button', { name: /View coverage/ }))
  await click('Untrack')
  await screen.findByText('Project untracked.')
  if (view === 'Activity') {
    const switcher = screen.getByRole('combobox', { name: 'Switch project' })
    expect(within(switcher).queryByRole('option', { name: project.name })).toBeNull()
  }
  await click('Restore untracked projects')
  await click('Restore ' + project.name)
  await screen.findByText('No inactive projects.')
  await click('Close')
  if (view === 'Home') await click('Close')
  else expect(screen.getByRole('combobox', { name: 'Switch project' })).toHaveDisplayValue(project.name)
  await click(view === 'Home' ? project.name : 'Desk')
  expect(await screen.findByRole('textbox')).toHaveValue('')
  await click('Library')
  expect(await screen.findByRole('searchbox')).toHaveValue('')
})

it.each(['DELETE response', 'follow-up read'])('reconciles removal when leaving Library during the %s', async phase => {
  const item = { ...reference, repository: null, source: { kind: 'link', locator: issueUrl } }
  const interrupted = deferred<void>()
  const followUp = deferred<Response>()
  let removed = false
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.desk) return Response.json(removed ? emptyDesk : { ...emptyDesk, items: [item], start_here_id: item.id })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (init?.method === 'DELETE') {
      removed = true
      if (phase === 'DELETE response') {
        interrupted.resolve()
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      }
      return new Response(null, { status: 204 })
    }
    if (url === urls.references) {
      if (!removed) return Response.json({ revision: 0, start_here_id: item.id, references: [item] })
      interrupted.resolve()
      return followUp.promise
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  installDialogStub()
  for (const name of ['Example project', 'Library', '+ Sources', 'Manage', 'Remove', 'Remove reference']) {
    fireEvent.click(await screen.findByRole('button', { name }))
  }
  await act(async () => interrupted.promise)
  await clickButton('Close Sources')
  fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
  expect(await screen.findByRole('button', { name: 'Browse work' })).toBeVisible()
  expect(screen.queryByText(item.title)).toBeNull()
})

it('keeps the Library search across Activity failure and Home, without collecting or switching modes with private state', async () => {
  const slow = deferred<Response>()
  let mode = 'sandbox'
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url === API_ENDPOINTS.portfolio) return slow.promise
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: null, references: [] })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  const button = (name: string) => screen.getByRole('button', { name })
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  const navigation = screen.getByRole('navigation', { name: 'Project views' })
  fireEvent.click(button('Library'))
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'private search' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(button('Activity'))
  await screen.findByText(/Loading projects/)
  fireEvent.click(button('Desk'))
  await screen.findByRole('button', { name: 'Browse work' })
  await act(async () => slow.resolve(new Response(null, { status: 503 })))
  expect(button('Desk')).toHaveAttribute('aria-current', 'page')
  fireEvent.click(button('Activity'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/)
  fireEvent.click(button('Library'))
  expect(await screen.findByRole('searchbox')).toHaveValue('private search')
  expect(navigation).toContainElement(button('Library'))
  for (mode of ['sandbox', 'demo']) {
    fireEvent.click(button('Home'))
    const star = await screen.findByRole('button', { name: 'Example project' })
    if (mode === 'sandbox') expect(star).toHaveFocus()
    fireEvent.click(star)
    expect(button('Desk')).toHaveAttribute('aria-current', 'page')
    fireEvent.click(button('Library'))
    expect(await screen.findByRole('searchbox')).toHaveValue(mode === 'sandbox' ? 'private search' : '')
  }
  expect(fetch.mock.calls.some(([url, init]) => init?.method === 'POST' && url !== urls.libraryQuery)).toBe(false)
})

it('opens an unavailable Home source directly in the Library editor and restores its trigger', async () => {
  const broken = { ...reference, available: false, url: null, repository: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) {
      const data = await home().json()
      data.projects[0].start_here = broken
      return Response.json({ ...data, mode: 'sandbox' })
    }
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: broken.id, references: [broken] })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Repair source' }))
  expect(await screen.findByLabelText('Address')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  fireEvent.click(screen.getByRole('button', { name: 'Home' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Repair source' })).toHaveFocus())
})

it('opens the exact Next up pin on Desk and limits Timeline to project Activity', async () => {
  const pin = {
    id: 'pin-a', project_id: cached.projects[0].id, text: 'Current pin body', status: 'next_up', item_id: null,
    anchor_title: null, source_url: null, created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', revision: 1,
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) {
      const data = await home().json()
      data.projects[0].next_up = { id: pin.id, text: 'Pin shortcut' }
      return Response.json({ ...data, mode: 'demo' })
    }
    if (url === API_ENDPOINTS.portfolio) return Response.json(portfolioFixture())
    if (url === portfolioResumeUrl) return Response.json({ projects: [] })
    if (url === urls.libraryQuery) return Response.json({ ...pinPage, total: 1,
      rows: [{ ...noteRow, key: { kind: 'pin', id: pin.id }, title: pin.text, state: pin.status }] })
    if (url === urls.desk) return Response.json(emptyDesk)
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  const { container } = render(<PortfolioApp />)
  const sky = container.querySelector('[aria-hidden="true"][data-mode]')
  expect(sky).toHaveAttribute('data-mode', 'home')
  fireEvent.click(await screen.findByRole('button', { name: 'Pin shortcut' }))
  expect(sky).toHaveAttribute('data-mode', 'workspace')
  const browse = await screen.findByRole('region', { name: 'Browse' })
  expect(await within(browse).findByText(pin.text)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-current', 'page')
  expect(fetch.mock.calls.filter(([url]) => url === API_ENDPOINTS.portfolio)).toHaveLength(1)
  await clickButton('Activity')
  await clickButton('Timeline')
  fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
  await screen.findByRole('button', { name: 'Browse work' })
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  expect(await screen.findByRole('button', { name: 'Timeline' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Home' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Pin shortcut' })).toHaveFocus())
  expect(sky).toHaveAttribute('data-mode', 'home')
  expect(screen.queryByRole('button', { name: /^(Resume|Timeline|Manage projects)$/ })).toBeNull()
  expect(fetch.mock.calls.some(([url]) => url === portfolioResumeUrl)).toBe(false)
})

it.each([false, true])('invalidates a conflicting Undo without replay, including when reload fails (%s)', async failReload => {
  installDialogStub()
  const plan = { ...reference, title: 'Plan', repository: null, source: { kind: 'link', locator: issueUrl } }
  const initial = { revision: 4, desk_revision: 2, waiting: null, start_here_id: null, items: [plan] }
  const saved = { ...initial, revision: 5, desk_revision: 3, start_here_id: plan.id }
  const latest = { ...initial, revision: 6, desk_revision: 4, waiting: { reason: 'Awaiting review', reference_id: null } }
  const writes: RequestInit[] = []
  let reloadFailed = false
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...cached, mode: 'sandbox' })
    if (url === urls.desk && !init?.method) {
      if (failReload && writes.length === 2) {
        if (reloadFailed) return Response.json(saved)
        reloadFailed = true
        return new Response(null, { status: 503 })
      }
      return Response.json([initial, saved, latest][writes.length])
    }
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url !== (writes.length ? urls.desk : urls.placements) || !init) throw new Error('Unexpected write')
    writes.push(init)
    return writes.length === 1 ? Response.json(saved) : new Response(null, { status: 409 })
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Plan' }))
  fireEvent.click(screen.getByRole('button', { name: 'Set as Start here' }))
  await screen.findByRole('button', { name: 'Undo' })
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Desk' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toHaveFocus())
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  if (failReload) {
    const reload = await screen.findByRole('button', { name: 'Reload Desk' })
    fireEvent.click(reload)
  }
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed elsewhere/)
  if (failReload) expect(screen.getByRole('button', { name: 'Actions for Plan' })).toBeVisible()
  else expect(screen.getByText('Awaiting review')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(writes.map(write => JSON.parse(String(write.body)))).toEqual([
    { revision: 4, desk_revision: 2, sources: [{ kind: 'reference', id: plan.id }], role: 'start_here' },
    { revision: 5, desk_revision: 3, items: [plan.id], start_here_id: null, waiting_id: null },
  ])
  expect(writes.map(write => write.method)).toEqual(['POST', 'PUT'])
  for (const write of writes) expect(write.headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'sandbox' })
})

it('shows incomplete Browse coverage and preserves scope and search in Full Library', async () => {
  const searches: unknown[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      searches.push(query)
      if (query.scope === 'issues') return Response.json({ ...issuePage, coverage: { [repo.id]: { issue: feed } } })
      return Response.json(query.scope === 'pins' && query.query === 'review'
        ? { ...pinPage, total: 1, rows: [noteRow] } : pinPage)
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Browse B')
  const coverage = await screen.findByRole('button', { name: /Incomplete coverage/ })
  fireEvent.mouseEnter(coverage)
  expect(screen.getByRole('tooltip')).toHaveTextContent(repo.full_name)
  expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(false)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.mouseEnter(coverage)
  fireEvent.mouseLeave(coverage)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.focus(coverage)
  expect(screen.getByRole('tooltip')).toHaveTextContent(repo.full_name)
  fireEvent.keyDown(coverage, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  await clickButton('Pins')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'review' } })
  await screen.findByRole('button', { name: /^Review note/ })
  searches.length = 0
  await clickButton('Full Library')
  expect(await screen.findByRole('searchbox', { name: 'Search collection' })).toHaveValue('review')
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  await screen.findByRole('button', { name: /^Review note/ })
  expect(searches).toContainEqual(expect.objectContaining({ scope: 'pins', query: 'review' }))
})

it('inspects cached results in order and places one issue without reading it or replacing a role', async () => {
  const initial = { ...emptyDesk, revision: 8, desk_revision: 3 }
  const writes: unknown[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'all'
      ? { ...issuePage, revision: 8, desk_revision: 3, rows: [issueRow, noteRow], total: 2 } : pinPage)
    if (url === urls.desk && !init?.method) return Response.json(initial)
    if (url !== urls.placements || init?.method !== 'POST') throw new Error('Unexpected request')
    writes.push(JSON.parse(String(init.body)))
    return Response.json({ ...initial, revision: 9, desk_revision: 4, items: [reference] })
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  expect(await screen.findByRole('heading', { name: issueRow.title })).toBeVisible()
  expect(screen.getByText(/example\/project-a .*Issue #5/)).toBeVisible()
  expect(screen.getByRole('checkbox', { name: /Review the saved issue/ })).not.toBeChecked()
  await clickButton('Next')
  expect(await screen.findByText(/Private pin/)).toBeVisible()
  await clickButton('Previous')
  await screen.findByRole('heading', { name: issueRow.title })
  await clickButton('Close inspector')
  expect(screen.queryByRole('heading', { name: issueRow.title })).toBeNull()
  await clickButton(/^Review the saved issue/)
  const inspector = (await screen.findByRole('heading', { name: issueRow.title })).closest('article')!
  fireEvent.click(within(inspector).getByRole('button', { name: 'Add to focus' }))
  await screen.findByRole('button', { name: 'Actions for ' + reference.title })
  expect(screen.getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-current', 'page')
  expect(writes).toEqual([{ revision: 8, desk_revision: 3, sources: [issueRow.key] }])
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/issues/'))).toBe(false)
})

it('places mixed selections across search pages in one Library save and undoes the whole batch', async () => {
  const initial = { ...emptyDesk, revision: 8, desk_revision: 3 }
  const pin = { ...reference, id: 'saved-note', title: noteRow.title, repository: null, url: null,
    source: { kind: 'pin', pin_id: noteRow.key.id } }
  const firstPage = [noteRow, ...Array.from({ length: 24 }, (_, i) => ({
    ...noteRow, key: { kind: 'pin', id: 'other-' + i }, title: 'Other review ' + i,
  }))]
  const saved = { ...initial, revision: 9, desk_revision: 4, items: [pin, reference] }
  const restored = { ...initial, revision: 10, desk_revision: 5 }
  const writes: unknown[] = []
  const searches: unknown[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk && !init?.method) return Response.json([initial, saved, restored][writes.length])
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      if (query.scope !== 'all' || query.query !== 'review') return Response.json(pinPage)
      searches.push(query)
      const { revision, desk_revision } = [initial, saved, restored][writes.length]
      const rows = query.cursor ? [issueRow] : firstPage
      return Response.json({ ...issuePage, revision, desk_revision, total: 26, next_cursor: query.cursor ? null : 'second',
        rows: writes.length === 1 ? rows.map(row => row === issueRow || row === noteRow
          ? { ...row, in_focus: true, reference_id: row === issueRow ? reference.id : pin.id } : row) : rows })
    }
    if (url !== urls.placements && url !== urls.desk) throw new Error('Unexpected request')
    writes.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) })
    return Response.json(writes.length === 1 ? saved : restored)
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  fireEvent.change(await screen.findByRole('searchbox', { name: 'Search collection' }), { target: { value: 'review' } })
  fireEvent.click(await screen.findByRole('checkbox', { name: /Review note/ }))
  await clickButton('Load more')
  fireEvent.click(await screen.findByRole('checkbox', { name: /Review the saved issue/ }))
  expect(searches.at(-1)).toMatchObject({ scope: 'all', query: 'review', cursor: 'second' })
  await screen.findByText(/2 selected/)
  await clickButton(/^Review the saved issue/)
  await clickButton('Close inspector')
  await clickButton(/^Add to focus/)
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('searchbox', { name: 'Search collection' })).toHaveValue('review')
  fireEvent.click(undo)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
  expect(writes).toEqual([
    { url: urls.placements, method: 'POST', body: { revision: 8, desk_revision: 3, sources: [noteRow.key, issueRow.key] } },
    { url: urls.desk, method: 'PUT', body: { revision: 9, desk_revision: 4, items: [], start_here_id: null, waiting_id: null } },
  ])
})

it('places a pin as Waiting once and preserves the prior layout through a no-op assignment', async () => {
  const plan = { ...reference, title: 'Plan', repository: null, source: { kind: 'link', locator: issueUrl } }
  const pin = { ...reference, id: 'saved-note', title: 'Note', source: { kind: 'pin', pin_id: 'note' }, repository: null, url: null }
  const initial = { revision: 4, desk_revision: 2, items: [plan], start_here_id: plan.id,
    waiting: { reference_id: plan.id, reason: 'Pending review' } }
  const saved = { ...initial, revision: 5, desk_revision: 3, items: [plan, pin],
    waiting: { ...initial.waiting, reference_id: pin.id } }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      // A stale result can offer the same assignment again. The unchanged save must retain Undo.
      if (query.scope === 'all') return Response.json({ ...pinPage, revision: 4, desk_revision: 2,
        rows: [{ ...noteRow, title: pin.title }], total: 1 })
      return Response.json(writes.length === 1 && query.scope === 'pins'
        ? { ...pinPage, revision: 5, desk_revision: 3, rows: [{ ...noteRow, title: pin.title,
          in_focus: true, waiting: true, reference_id: pin.id }], total: 1 } : pinPage)
    }
    if (url === urls.placements && init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)))
      return Response.json(saved)
    }
    if (url !== urls.desk) throw new Error('Unexpected request')
    if (!init?.method) return Response.json(writes.length === 1 ? saved : initial)
    writes.push(JSON.parse(String(init.body)))
    return Response.json({ ...initial, revision: 6, desk_revision: 4 })
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  await screen.findByRole('button', { name: 'Actions for Plan' })
  for (let attempt = 0; attempt < 2; attempt++) {
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    await clickButton(/^Note\b/)
    fireEvent.click(await screen.findByRole('button', { name: 'Set as Waiting' }))
    await screen.findByRole('region', { name: 'Desk' })
  }
  expect(screen.getByText('Pending review')).toBeVisible()
  expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'z', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Undo' }), { key: 'z', ctrlKey: true })).toBe(false)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
  expect(writes).toEqual([
    { revision: 4, desk_revision: 2, sources: [{ kind: 'pin', id: 'note' }], role: 'waiting' },
    { revision: 5, desk_revision: 3, sources: [{ kind: 'pin', id: 'note' }], role: 'waiting' },
    { revision: 5, desk_revision: 3, items: [plan.id], start_here_id: plan.id, waiting_id: plan.id },
  ])
})

it('removes project navigation and private drafts when placement detects a mode switch', async () => {
  installDialogStub()
  const plan = { ...reference, title: 'Plan', source: { kind: 'link', locator: issueUrl }, repository: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json({ ...emptyDesk, items: [plan] })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url === urls.placements) return new Response(null, { status: 412 })
    throw new Error(`Unexpected request ${url}`)
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Private draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Plan' }))
  fireEvent.click(screen.getByRole('button', { name: 'Set as Waiting' }))
  const reload = await screen.findByRole('button', { name: 'Reload Projects' })
  expect(screen.queryByRole('navigation', { name: 'Project views' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Example project' })).toBeNull()
  fireEvent.click(reload)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  expect(await screen.findByRole('textbox')).toHaveValue('')
})

it('discards the old Desk when a pin preview reports a mode switch', async () => {
  installDialogStub()
  const pin = { ...reference, title: 'Private pin', source: { kind: 'pin', pin_id: 'pin-1' }, repository: null, url: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json({ revision: 4, desk_revision: 1, waiting: null, start_here_id: null, items: [pin] })
    if (url === urls.libraryQuery) {
      if (JSON.parse(String(init?.body)).state === 'in_focus' && !JSON.parse(String(init?.body)).source) return new Response(null, { status: 412 })
      return Response.json(pinPage)
    }
    throw new Error(`Unexpected request ${url}`)
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  fireEvent.click(await screen.findByRole('button', { name: pin.title }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reload Projects' }))
  await screen.findByRole('button', { name: 'Example project' })
  expect(screen.queryByRole('region', { name: 'Desk' })).toBeNull()
  expect(screen.queryByText(pin.title)).toBeNull()
})

it('undoes placement and assignment together when Start here is chosen in the Library', async () => {
  installDialogStub()
  const plan = { ...reference, title: 'Plan', source: { kind: 'link', locator: issueUrl }, repository: null }
  const empty = { revision: 4, desk_revision: 0, waiting: null, start_here_id: null, items: [] }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.references) return Response.json({ revision: 4, start_here_id: null, references: [plan] })
    if (url === urls.desk && !init?.method) return Response.json(empty)
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'all'
      ? { ...pinPage, revision: 4, total: 1, rows: [{ ...noteRow, key: { kind: 'reference', id: plan.id },
        source: 'links', title: plan.title, reference_id: plan.id, state: 'saved' }] } : pinPage)
    if (url !== (writes.length ? urls.desk : urls.placements) || !init) throw new Error('Unexpected write')
    writes.push(JSON.parse(String(init.body)))
    return Response.json(writes.length === 1 ?
      { ...empty, revision: 5, desk_revision: 1, start_here_id: plan.id, items: [plan] } :
      { ...empty, revision: 6, desk_revision: 2 })
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Library' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Set as Start here' }))
  await screen.findByRole('button', { name: 'Actions for Plan' })
  fireEvent.click(screen.getByRole('button', { name: 'Library' }))
  await screen.findByRole('searchbox', { name: 'Search collection' })
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  await screen.findByRole('button', { name: 'Browse work' })
  expect(writes).toEqual([
    { revision: 4, desk_revision: 0, sources: [{ kind: 'reference', id: plan.id }], role: 'start_here' },
    { revision: 5, desk_revision: 1, items: [], start_here_id: null, waiting_id: null },
  ])
})

it('keeps the drawer and its search open when Escape cancels a nested issue preview', async () => {
  installDialogStub()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(home(reference))
    .mockReturnValue(deferred<Response>().promise))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'All projects' }))
  const drawer = within(screen.getByRole('dialog'))
  fireEvent.change(drawer.getByRole('searchbox'), { target: { value: 'Example' } })
  fireEvent.click(drawer.getByRole('button', { name: 'Options for Example project' }))
  fireEvent.click(drawer.getAllByRole('button', { name: /Read issue/ })[0])
  const issue = await screen.findByRole('dialog', { name: reference.title })
  fireEvent(issue, new Event('cancel', { cancelable: true }))
  expect(issue).not.toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toHaveValue('Example')
})

it('retires a Waiting issue read when a newer projection blocks the Start here and Waiting links', async () => {
  installDialogStub()
  const projection = deferred<Response>()
  const issue = deferred<Response>()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(home(reference))
    .mockReturnValueOnce(projection.promise)
    .mockReturnValueOnce(issue.promise)
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  const trigger = await screen.findByRole('button', { name: /Read issue/ })
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog')).toBeVisible()
  const signal = fetch.mock.calls[2][1]?.signal
  const blocked = { ...repo, url: null, link_revision: 1, last_usable_at: new Date().toISOString() }
  await act(async () => projection.resolve(Response.json({
    ...cached, projects: [{ ...cached.projects[0], repositories: [blocked] }],
  })))
  await waitFor(() => expect(signal?.aborted).toBe(true))
  await act(async () => issue.resolve(new Response(null, { status: 403 })))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /Read issue/ })).toBeNull()
  expect(screen.queryByRole('link', { name: reference.title })).toBeNull()
})

it('withholds delayed GitHub links and re-reads them after a newer verified repository revision', async () => {
  const references = deferred<Response>()
  const blockedReferences = deferred<Response>()
  const initialProjection = deferred<Response>()
  const conflicted = {
    ...repo, last_usable_at: new Date().toISOString(), url: null, link_revision: 1, status: 'failed', reason_code: 'identity_conflict',
  }
  const projection = { ...cached, projects: [{ ...cached.projects[0], repositories: [conflicted] }, cached.projects[1]] }
  const renamedUrl = 'https://github.com/example/renamed'
  const recovered = { ...conflicted, url: renamedUrl, full_name: 'example/renamed', link_revision: 2, status: 'complete', reason_code: 'observed' }
  const newReference = {
    ...reference, url: `${renamedUrl}/issues/5`, repository: { id: repo.id, link: { url: renamedUrl, revision: 2 } },
  }
  const pasted = {
    ...reference, id: 'pasted-link', title: 'Explicitly saved URL', source: { kind: 'link', locator: issueUrl }, repository: null,
  }
  const referenceList = (entry: unknown) => Response.json({
    revision: 0, desk_revision: 1, waiting: null, start_here_id: reference.id, items: [entry, pasted],
  })
  let projections = 0
  let referenceReads = 0
  const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
    if (url === projectsHomeUrl) return Promise.resolve(home(reference))
    if (url === API_ENDPOINTS.portfolio) return ++projections === 1 ? initialProjection.promise :
      Promise.resolve(Response.json({ ...cached, projects: [{ ...cached.projects[0], repositories: [recovered] }, cached.projects[1]] }))
    if (url === urls.references) return Promise.resolve(Response.json({
      revision: 0, start_here_id: null, references: [pasted],
    }))
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      if (query.scope === 'pins') return Promise.resolve(Response.json(pinPage))
      const link = { url: renamedUrl, revision: 2 }
      const common = { in_focus: true, start_here: false, waiting: false, available: true, updated_at: null, time_kind: null,
        number: null, number_label: null, draft: null, anchor_title: null, anchor_id: null, review_version: null }
      const row = referenceReads < 4
        ? { ...common, key: { kind: 'reference', id: pasted.id }, source: 'links', title: pasted.title,
          reference_id: pasted.id, state: 'saved', repository: null, item_kind: null }
        : { ...common, key: { kind: 'github', id: reference.source.item_id }, source: 'github', title: reference.title,
          reference_id: reference.id, state: 'open', repository: { id: repo.id, full_name: recovered.full_name, link },
          item_kind: 'issue', number_label: '#5', number: 5 }
      const coverage = { ...recovered, cached_count: 1, confirmed_count: 1 }
      return Promise.resolve(Response.json(referenceReads < 4 ? { ...pinPage, total: 1, rows: [row] } :
        { ...pinPage, total: 1, rows: [row], repository_links: { [repo.id]: link },
          coverage: { [repo.id]: query.scope === 'issues' ? { issue: coverage } : { issue: coverage, pull_request: coverage } } }))
    }
    if (url === urls.desk) {
      referenceReads += 1
      if (referenceReads === 1) return references.promise
      if (referenceReads === 2) return deferred<Response>().promise
      if (referenceReads === 3) return blockedReferences.promise
      return Promise.resolve(referenceList(newReference))
    }
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  await screen.findAllByRole('link', { name: reference.title })
  fireEvent.click(screen.getByRole('button', { name: 'Example project' }))
  await screen.findByRole('region', { name: 'Desk' })
  await act(async () => initialProjection.resolve(Response.json(projection)))
  await act(async () => references.resolve(referenceList(reference)))
  const saved = within(screen.getByRole('region', { name: 'Desk' }))
  expect(await saved.findByRole('button', { name: 'Repair source' })).toBeVisible()
  expect(saved.queryByText(reference.title, { exact: false })).toBeNull()
  expect(saved.queryByTitle(reference.title)).toBeNull()
  expect(saved.queryByRole('button', { name: 'Actions for ' + reference.title })).toBeNull()
  expect(saved.queryByRole('link', { name: reference.title })).toBeNull()
  fireEvent.click(saved.getByRole('button', { name: pasted.title }))
  expect(await saved.findByRole('link', { name: pasted.title })).toHaveAttribute('href', issueUrl)
  expect(saved.queryByRole('button', { name: /Read issue/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Home' }))
  const card = within(await screen.findByRole('article', { name: 'Example project' }))
  expect(card.getByText('Source unavailable')).toBeVisible()
  expect(card.queryByRole('link', { name: reference.title })).toBeNull()

  fireEvent.click(card.getByRole('button', { name: 'Example project' }))
  await waitFor(() => expect(referenceReads).toBe(2))
  fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
  await waitFor(() => expect(projections).toBe(2))
  fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
  await waitFor(() => expect(referenceReads).toBe(3))
  await act(async () => blockedReferences.resolve(referenceList({
    ...reference, url: null, available: false, repository: { id: repo.id, link: { url: null, revision: 1 } },
  })))
  const recoveredPanel = within(await screen.findByRole('region', { name: 'Desk' }))
  fireEvent.click(await recoveredPanel.findByRole('button', { name: reference.title }))
  expect(await recoveredPanel.findByRole('link', { name: 'Open in GitHub' })).toHaveAttribute('href', newReference.url)
  expect(recoveredPanel.getByRole('button', { name: /Read issue/ })).toHaveAccessibleName(expect.stringContaining(reference.title))
  expect(referenceReads).toBe(4)
})

it.each([409, 200])('retires shared issue links after an identity change (HTTP %i)', async (status) => {
  installDialogStub()
  const recovery = deferred<Response>()
  const repository = 'example/renamed'
  const response = status === 409 ? new Response(null, { status }) : Response.json({
    item_id: reference.source.item_id, repository_id: repo.id, link_revision: 1, number: 5,
    repository, title: 'New title', url: `https://github.com/${repository}/issues/5`,
    state: 'open', body: '', labels: [], milestone: null,
  })
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(home(reference))
    .mockReturnValueOnce(deferred<Response>().promise).mockResolvedValueOnce(response)
    .mockReturnValueOnce(recovery.promise)
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  const triggers = await screen.findAllByRole('button', { name: /Read issue/ })
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  await act(async () => fireEvent.click(triggers[0]))
  expect(screen.queryByRole('link', { name: reference.title })).toBeNull()
  expect(screen.queryByRole('button', { name: /Read issue/ })).toBeNull()
  expect(screen.getByText(reference.title)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Example project' })).toHaveFocus()
  if (status === 200) {
    const url = `https://github.com/${repository}`
    await act(async () => recovery.resolve(home({
      ...reference, url: `${url}/issues/5`, repository: { id: repo.id, link: { url, revision: 1 } },
    })))
    for (const link of await screen.findAllByRole('link', { name: reference.title })) {
      expect(link).toHaveAttribute('href', `${url}/issues/5`)
    }
  }
})

it('keeps managed-owner links available while issue collection is busy', async () => {
  installDialogStub()
  const url = 'https://github.com/Mona-Cat_Octo/Trial'
  const managed = { ...reference, url: `${url}/issues/5`, repository: { id: repo.id, link: { url, revision: 0 } } }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(home(managed))
    .mockReturnValueOnce(deferred<Response>().promise).mockResolvedValueOnce(new Response(null, { status: 423 }))
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  await screen.findByRole('button', { name: 'Example project' })
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getAllByRole('button', { name: /Read issue/ })[0])
  expect(await screen.findByRole('alert')).toHaveTextContent(/busy/i)
  expect(screen.getByRole('link', { name: reference.title })).toHaveAttribute('href', managed.url)
})

const pinPage = { revision: 0, desk_revision: 0, next_cursor: null, total: 0, rows: [], coverage: {}, repository_links: {} }

it('keeps separate project and item drafts across project navigation and scopes N to non-editing controls', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'all' ? issuePage : pinPage)
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...cached, mode: 'sandbox' })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
  await click('Example project')
  await screen.findByRole('textbox')
  fireEvent.keyDown(window, { key: 'n' })
  const field = screen.getByRole('textbox')
  expect(field).toHaveFocus()
  fireEvent.change(field, { target: { value: 'project draft' } })
  await click('Library')
  const search = await screen.findByRole('searchbox')
  fireEvent.keyDown(search, { key: 'n' })
  fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
  fireEvent.keyDown(window, { key: 'n', isComposing: true })
  expect(search).toBeVisible()
  await clickButton(/^Review the saved issue/)
  await click('Add private pin')
  expect(screen.getByRole('textbox')).toHaveFocus()
  expect(screen.getByRole('textbox')).toHaveValue('')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'issue draft' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByRole('heading', { name: issueRow.title })).toBeVisible()
  await click('Close inspector')
  fireEvent.keyDown(window, { key: 'n' })
  expect(screen.getByRole('textbox')).toHaveFocus()
  expect(screen.getByRole('textbox')).toHaveValue('project draft')
  await click('Home')
  await click('Example project')
  await click('Library')
  await clickButton(/^Review the saved issue/)
  await click('Add private pin')
  expect(screen.getByRole('textbox')).toHaveValue('issue draft')
  await click('Cancel')
  expect(screen.getByRole('button', { name: 'Add private pin' })).toHaveFocus()
  await click('Desk')
  expect(await screen.findByRole('textbox')).toHaveValue('project draft')
  await click('Library')
  await clickButton(/^Review the saved issue/)
  await click('Add private pin')
  expect(screen.getByRole('textbox')).toHaveValue('issue draft')
  await click('Activity')
  fireEvent.keyDown(window, { key: 'n' })
  expect(await screen.findByRole('textbox')).toHaveValue('project draft')
  expect(screen.getByRole('textbox')).toHaveFocus()
})

it('saves from an empty Desk and updates recent notes without loading Activity or writing a layout', async () => {
  const projectId = cached.projects[0].id
  const writes: unknown[] = []
  const now = '2026-12-03T14:00:00Z'
  let rows: unknown[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...cached, mode: 'sandbox' })
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'pins'
      ? { ...pinPage, total: rows.length, rows } : pinPage)
    if (init?.method === 'POST' && url === projectPinsUrl(projectId)) {
      const payload = JSON.parse(String(init.body))
      writes.push(payload)
      rows = [{ key: { kind: 'pin', id: payload.id }, source: 'pins', title: payload.text, reference_id: null,
        in_focus: false, start_here: false, waiting: false, available: true, state: 'note', updated_at: now,
        time_kind: 'updated', repository: null, item_kind: null, number: null, number_label: null,
        draft: null, anchor_title: null, anchor_id: null, review_version: null }]
      return Response.json({ ...payload, project_id: projectId, anchor_title: null, source_url: null,
        status: 'note', revision: 1, created_at: now, updated_at: now })
    }
    if (url === urls.desk) return Response.json(emptyDesk)
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  fireEvent.keyDown(window, { key: 'n' })
  const field = await screen.findByRole('textbox')
  fireEvent.change(field, { target: { value: '  pick this up  ' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByText('pick this up')).toBeVisible()
  expect(field).toHaveFocus()
  expect(field).toHaveValue('')
  expect(writes).toEqual([{ id: expect.any(String), item_id: null, text: 'pick this up' }])
  expect(fetch.mock.calls.filter(([url]) => url === API_ENDPOINTS.portfolio)).toHaveLength(1)
  expect(fetch.mock.calls.some(([url, init]) => url === portfolioResumeUrl || init?.method === 'PUT')).toBe(false)
})

it.each(['older read last', 'newer read first', 'newer read last', 'mode conflict'])(
  'reconciles pin lifecycle with an overlapping Desk refresh (%s)', async order => {
    const now = '2026-12-03T14:00:00Z'
    const pin = { id: 'pin-a', project_id: reference.project_id, text: 'Current note', status: 'next_up',
      item_id: null, anchor_title: null, source_url: null, created_at: now, updated_at: now, revision: 3 }
    const saved = { ...reference, id: 'note', source: { kind: 'pin', pin_id: pin.id }, repository: null, url: null }
    const initial = { ...emptyDesk, items: [saved, reference] }
    const completed = { ...emptyDesk, desk_revision: 1, items: [reference] }
    const restored = { ...initial, desk_revision: 2 }
    const newer = { ...completed, revision: 1, items: [{ ...reference, title: 'Updated issue' }] }
    const invalidate = vi.fn()
    const props: DeskProps = {
      projectId: pin.project_id, mode: 'production', drafts: createPinDrafts(), projectionRevision: 0,
      workspace: { layout: {}, browse: {}, collection: { session: {} } }, searchRequest: 0, onCollection: vi.fn(),
      captureRequest: { id: 0 }, onCapture: vi.fn(), onMarker: vi.fn(), onSearch: vi.fn(),
      library: false, onLibrary: vi.fn(), onDesk: vi.fn(), undo: null, setUndo: vi.fn(),
      linkPolicy: { repositoryLinksByMode: { production: issuePage.repository_links }, recordRepositoryLinks: () => issuePage.repository_links },
    }
    const reads = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(Response.json(initial))
    const writes = vi.fn<() => Promise<Response>>()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
      if (url === urls.desk) return reads()
      if (url === urls.libraryQuery) return Response.json({ ...pinPage, repository_links: issuePage.repository_links,
        total: 1, rows: [{ ...noteRow, key: { kind: 'pin', id: pin.id }, title: pin.text, state: pin.status,
          updated_at: now, time_kind: 'updated', reference_id: saved.id, in_focus: true }] })
      if (url === pinUrl(pin.id)) return Response.json(pin)
      if (url === `${projectPinsUrl(pin.project_id)}/${pin.id}/lifecycle`) return writes()
      throw new Error('Unexpected request')
    }))
    const desk = (projectionRevision: number) => <ProjectModeConflict.Provider value={invalidate}>
      <ProjectDesk {...props} projectionRevision={projectionRevision} />
    </ProjectModeConflict.Provider>
    const view = render(desk(0))
    async function overlap(action: string, revision: number, read: Response, result: typeof restored) {
      const write = deferred<Response>()
      const refresh = deferred<Response>()
      writes.mockReturnValueOnce(write.promise)
      reads.mockReturnValueOnce(refresh.promise)
      await clickButton(action)
      await waitFor(() => expect(writes).toHaveBeenCalledTimes(revision))
      view.rerender(desk(revision))
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(revision + 1))
      if (order === 'newer read first') await act(async () => refresh.resolve(read))
      pin.status = action === 'Undo' ? 'next_up' : 'done'
      pin.revision++
      await act(async () => write.resolve(Response.json({ pin, desk: result })))
      if (order !== 'newer read first') await act(async () => refresh.resolve(read))
    }
    await overlap('Mark done', 1, order === 'mode conflict' ? new Response(null, { status: 412 })
      : Response.json(order === 'older read last' ? initial : newer), completed)
    if (order === 'mode conflict') {
      expect(invalidate).toHaveBeenCalledOnce()
    } else if (order === 'older read last') {
      expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Current note' })).toBeNull()
      await overlap('Undo', 2, Response.json(completed), restored)
      expect(await screen.findByRole('button', { name: 'Current note' })).toBeVisible()
    } else {
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
      expect(screen.getByText('Updated issue')).toBeVisible()
    }
  },
)

it('completes and restores both roles by receipt without revealing a stale reference on read failure', async () => {
  installDialogStub()
  const now = '2026-12-03T14:00:00Z'
  const saved = { ...reference, source: { kind: 'pin', pin_id: 'pin-a' }, title: 'Stale title', repository: null, url: null }
  const desk = { ...emptyDesk, items: [saved], start_here_id: saved.id, waiting: { reference_id: saved.id, reason: 'Needs review' } }
  const pin = { id: 'pin-a', project_id: reference.project_id, text: 'Current note', status: 'next_up',
    item_id: null, anchor_title: null, source_url: null, created_at: now, updated_at: now, revision: 3 }
  const writes: unknown[] = []
  let failed = false
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(desk)
    if (url === urls.libraryQuery) {
      if (JSON.parse(String(init?.body)).scope === 'issues') return Response.json(pinPage)
      if (failed) return new Response(null, { status: 503 })
      if (pin.status === 'done' && JSON.parse(String(init?.body)).scope === 'pins') return Response.json(pinPage)
      return Response.json({ ...pinPage, total: 1, rows: [{ key: { kind: 'pin', id: pin.id }, source: 'pins',
        title: pin.text, reference_id: saved.id, in_focus: true, start_here: true, waiting: true, available: true,
        state: pin.status, updated_at: now, time_kind: 'updated', repository: null, item_kind: null, number: null,
        number_label: null, draft: null, anchor_title: null, anchor_id: null, review_version: null }] })
    }
    if (url === pinUrl(pin.id)) return Response.json(pin)
    if (url === `${API_ENDPOINTS.portfolio}/projects/${pin.project_id}/pins/${pin.id}/lifecycle`) {
      const body = JSON.parse(String(init?.body))
      writes.push([init?.method, new Headers(init?.headers).get('X-APEX-Portfolio-Mode'), body])
      pin.status = body.action === 'complete' ? 'done' : 'next_up'
      pin.revision++
      return Response.json({ pin, desk: pin.status === 'done'
        ? { ...emptyDesk, revision: 8, desk_revision: 6, waiting: { reference_id: null, reason: 'Needs review' } }
        : { ...desk, revision: 9, desk_revision: 7 } })
    }
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  const focus = within(await screen.findByRole('region', { name: 'Desk objects' }))
  const editPin = await focus.findByRole('button', { name: 'Edit pin' })
  expect(within(screen.getByRole('region', { name: 'Private pins' })).queryByText(pin.text)).toBeNull()
  fireEvent.click(editPin)
  const editor = await screen.findByRole('dialog')
  fireEvent.change(within(editor).getByRole('textbox'), { target: { value: 'Unfinished edit' } })
  fireEvent(editor, new Event('cancel', { cancelable: true }))
  fireEvent.click(focus.getByRole('button', { name: 'Edit pin' }))
  const reopened = within(await screen.findByRole('dialog'))
  expect(reopened.getByRole('textbox')).toHaveValue('Unfinished edit')
  fireEvent.click(reopened.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(await focus.findByRole('button', { name: 'Mark done' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(screen.getByText('Needs review')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Current note' })).toBeNull()
  fireEvent.click(undo)
  const restored = within(await screen.findByRole('region', { name: 'Desk objects' }))
  expect(await restored.findByRole('button', { name: 'Current note' })).toBeVisible()
  expect(restored.getByText('Needs review')).toBeVisible()
  expect(restored.getByText('Start here', { selector: 'strong' })).toBeVisible()
  failed = true
  fireEvent.click(restored.getByRole('button', { name: 'Mark done' }))
  await screen.findByRole('button', { name: 'Retry pins' })
  expect(screen.queryByText('Stale title')).toBeNull()
  expect(writes).toEqual([
    ['POST', 'sandbox', { action: 'complete', expected_revision: 3, revision: 0, desk_revision: 0 }],
    ['POST', 'sandbox', { action: 'undo', expected_revision: 4, revision: 8, desk_revision: 6 }],
    ['POST', 'sandbox', { action: 'complete', expected_revision: 5, revision: 9, desk_revision: 7 }],
  ])
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
})

it('reveals and refocuses the exact duplicate card on repeated compact Locate requests', async () => {
  vi.stubGlobal('innerWidth', 640)
  const first = { ...reference, id: 'first', source: { kind: 'pin', pin_id: 'one' }, repository: null, url: null }
  const second = { ...first, id: 'second' }
  const row = { key: { kind: 'pin', id: 'one' }, source: 'pins', title: 'Shared text', reference_id: first.id,
    in_focus: true, start_here: true, waiting: false, available: true, state: 'note', updated_at: null,
    time_kind: null, repository: null, item_kind: null, number: null, number_label: null, draft: null,
    anchor_title: null, anchor_id: null, review_version: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json({ ...emptyDesk, items: [first, second], start_here_id: first.id })
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'issues'
      ? pinPage : { ...pinPage, rows: [row], total: 1 })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Example project' }))
  const target = (await screen.findAllByRole('button', { name: row.title }))[1]
  for (let i = 0; i < 2; i++) {
    fireEvent.click(target)
    const locate = await screen.findByRole('button', { name: 'Locate on Desk' })
    expect(screen.getByRole('button', { name: 'Set as Start here' })).toBeVisible()
    locate.focus()
    fireEvent.click(locate)
    await waitFor(() => expect(target).toHaveFocus())
    expect(target).toBeVisible()
  }
})

it.each([true, false])('rechecks pending notes on Back and opens management for review (denied %s)', async denied => {
  installDialogStub()
  const id = 'a'.repeat(32)
  const page = { id, title: 'Private title', url: 'https://www.notion.so/' + id }
  const row = { key: { kind: 'notion', id }, source: 'notion', title: page.title, reference_id: null,
    in_focus: false, start_here: false, waiting: false, available: true, state: 'review', updated_at: null,
    time_kind: null, repository: null, item_kind: null, number: null, number_label: null, draft: null,
    anchor_title: null, anchor_id: null, review_version: 'v1' }
  let checked = false
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === API_ENDPOINTS.portfolio) return Response.json({ ...cached, mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      return Response.json((query.scope === 'all' || query.source === 'notion') && !(denied && checked)
        ? { ...pinPage, rows: [row], total: 1 } : pinPage)
    }
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: null, references: [] })
    if (url === urls.notion) {
      checked = true
      return Response.json({ source: { ...page, generation: id }, configured: true, status: denied ? 'denied' : 'ready',
        last_success_at: null, notes: [{ ...page, preview: 'Note preview', version: 'v1' }], truncated: false })
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
  await click('Example project')
  await click('Library')
  await screen.findByRole('searchbox', { name: 'Search collection' })
  if (denied) {
    await waitFor(() => expect(checked).toBe(true))
    await waitFor(() => expect(screen.queryByText(page.title)).toBeNull())
    expect(screen.queryByRole('button', { name: /Private title/ })).toBeNull()
  } else {
    await screen.findByRole('button', { name: 'Review in Library' })
    await click('Activity')
    fireEvent.keyDown(window, { key: '/' })
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
    await click('Review in Library')
    expect(await screen.findByRole('tab', { name: 'Notion Notes', selected: true })).toBeVisible()
  }
})

it('consumes a search shortcut once and restores inspection after switching views', async () => {
  const row = { key: { kind: 'pin', id: 'note' }, source: 'pins', title: 'Saved thought', reference_id: null,
    in_focus: false, start_here: false, waiting: false, available: true, state: 'note', updated_at: null,
    time_kind: null, repository: null, item_kind: null, number: null, number_label: null, draft: null,
    anchor_title: null, anchor_id: null, review_version: null }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.references) return Response.json({ revision: 0, start_here_id: null, references: [] })
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'pins'
      ? { ...pinPage, rows: [row], total: 1 } : pinPage)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
  await click('Example project')
  await click('Browse B')
  await click('Pins')
  fireEvent.keyDown(window, { key: '/' })
  expect(screen.getByRole('searchbox')).toHaveFocus()
  await click(/^Saved thought/)
  await screen.findByRole('navigation', { name: 'Inspection' })
  await click('Library')
  await screen.findByRole('searchbox', { name: 'Search collection' })
  await click('Desk')
  expect(await screen.findByRole('navigation', { name: 'Inspection' })).toBeVisible()
})

it('clears eligible selections after a rejected batch even when the same IDs return', async () => {
  let writes = 0
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json({ ...emptyDesk, revision: writes })
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'all'
      ? { ...issuePage, revision: writes, total: 2, rows: [noteRow, { ...issueRow, title: writes ? 'Changed' : issueRow.title }] }
      : pinPage)
    if (url === urls.placements) {
      writes++
      return new Response(null, { status: 409 })
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  await screen.findByRole('checkbox', { name: /Review note/ })
  fireEvent.click(screen.getByRole('checkbox', { name: /Review note/ }))
  await clickButton('Select page')
  await clickButton('Close inspector')
  await clickButton('Add to focus')
  expect(await screen.findByRole('checkbox', { name: /Changed/ })).not.toBeChecked()
  expect(screen.getByRole('checkbox', { name: /Review note/ })).not.toBeChecked()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  expect(writes).toBe(1)
})

it('restores compact inspection on tab return and exposes retry after failed Next', async () => {
  vi.stubGlobal('innerWidth', 640)
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) {
      const query = JSON.parse(String(init?.body))
      if (query.cursor) return new Response(null, { status: 503 })
      return Response.json(query.scope === 'all' ? { ...pinPage, total: 2, rows: [noteRow], next_cursor: 'next' } : pinPage)
    }
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  await clickButton('Review note')
  await clickButton('Desk')
  await clickButton('Library')
  const panel = within(await screen.findByRole('region', { name: 'Library inspector' }))
  expect(await panel.findByText(noteRow.title)).toBeVisible()
  fireEvent.click(panel.getByRole('button', { name: 'Next' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
})

it('clears Library when a saved source inspection detects a mode change', async () => {
  const link = { ...noteRow, key: { kind: 'reference', id: 'link' }, reference_id: 'link', source: 'links', state: 'saved' }
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'sandbox' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(JSON.parse(String(init?.body)).scope === 'all'
      ? { ...pinPage, total: 1, rows: [link] } : pinPage)
    if (url === urls.references) return new Response(null, { status: 412 })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  await screen.findByRole('button', { name: 'Reload Projects' })
  expect(screen.queryByText(link.title)).toBeNull()
  expect(screen.queryByRole('searchbox')).toBeNull()
})

it('undoes a Desk placement from Activity without opening inspection', async () => {
  const saved = { ...emptyDesk, revision: 1, desk_revision: 1, items: [reference] }
  const writes: RequestInit[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === API_ENDPOINTS.portfolio) return Response.json(portfolioFixture())
    if (url === urls.libraryQuery) return Response.json(issuePage)
    if (url === urls.placements || url === urls.desk && init?.method === 'PUT') writes.push(init!)
    if (url === urls.desk || url === urls.placements) return Response.json(writes.length === 1 ? saved : emptyDesk)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Library')
  await clickButton(/^Review the saved issue/)
  const inspector = await screen.findByRole('region', { name: 'Library inspector' })
  fireEvent.click(within(inspector).getByRole('button', { name: 'Add to focus' }))
  await screen.findByRole('button', { name: 'Undo' })
  await clickButton('Activity')
  await screen.findByRole('region', { name: 'Feed' })
  expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible()
  expect(screen.queryByRole('complementary', { name: 'Activity inspection' })).toBeNull()
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
  await screen.findByRole('region', { name: 'Desk' })
  expect(writes.map(write => write.method)).toEqual(['POST', 'PUT'])
  expect(JSON.parse(String(writes[1].body))).toMatchObject({ items: [], revision: 1, desk_revision: 1 })
})

it('follows visible Feed order and clears inspection and private drafts on a receipt mode conflict', async () => {
  const [merge, release] = cached.projects[0].items
  const rows = [merge, release].map(item => ({
    ...issueRow, title: item.title, key: { kind: 'github', id: item.id }, item_kind: item.kind,
    state: item.kind === 'release' ? 'published' : 'merged',
  }))
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === API_ENDPOINTS.portfolio) return Response.json(portfolioFixture())
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) {
      const { key } = JSON.parse(String(init?.body))
      const matches = rows.filter(row => row.key.kind === key.kind && row.key.id === key.id)
      return Response.json({ ...issuePage, rows: matches, total: matches.length })
    }
    if (String(url).endsWith('/catch-up')) return new Response(null, { status: 412 })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'private draft' } })
  await clickButton('Activity')
  expect(screen.queryByRole('button', { name: 'Manage projects' })).toBeNull()
  await clickButton('Timeline')
  await clickButton(/PR merged/)
  await screen.findByRole('heading', { name: merge.title })
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  await clickButton('Previous')
  await screen.findByRole('heading', { name: release.title })
  await clickButton('Feed')
  await clickButton(/Editor release/)
  expect(await screen.findByRole('link', { name: 'Open in GitHub' })).toHaveAttribute('href', release.url)
  await clickButton('Next')
  await screen.findByRole('heading', { name: merge.title })
  await clickButton('Releases')
  expect(screen.queryByRole('complementary', { name: 'Activity inspection' })).toBeNull()
  await clickButton(/Editor release/)
  await screen.findByRole('heading', { name: release.title })
  await clickButton('Mark shown as read')
  await screen.findByRole('button', { name: 'Reload Projects' })
  expect(screen.queryByText(release.title)).toBeNull()
  await clickButton('Reload Projects')
  await clickButton('Example project')
  expect(await screen.findByRole('textbox')).toHaveValue('')
})

it.each(['success', 'projection failure', 'mode conflict'])('reconciles an open Desk after a due refresh reports %s', async outcome => {
  const refresh = deferred<Response>()
  const started = deferred<void>()
  const projection = { ...cached, projects: [{ ...cached.projects[0], repositories: [{ ...repo, last_usable_at: null }] }] }
  let refreshed = false
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return home()
    if (url === API_ENDPOINTS.portfolio) return refreshed && outcome === 'projection failure'
      ? new Response(null, { status: 503 }) : Response.json(projection)
    if (url === refreshUrl) {
      started.resolve()
      return refresh.promise
    }
    if (url === urls.desk) return Response.json({ ...emptyDesk,
      items: [{ ...reference, item_kind: 'issue', state: refreshed ? null : 'open' }] })
    if (url === urls.libraryQuery) return Response.json(pinPage)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await started.promise
  const objects = within(await screen.findByRole('region', { name: 'Desk objects' }))
  expect(objects.getByText(/Issue.*open/)).toBeVisible()
  fireEvent.change(screen.getByRole('textbox', { name: 'Pin text' }), { target: { value: 'Private draft' } })
  await act(async () => {
    refreshed = true
    refresh.resolve(outcome !== 'mode conflict' ? Response.json(repo) : new Response(null, { status: 412 }))
  })
  if (outcome !== 'mode conflict') {
    expect(await objects.findByText(/Issue.*Unknown/)).toBeVisible()
    expect(screen.getByDisplayValue('Private draft')).toBeVisible()
  } else {
    expect(screen.queryByDisplayValue('Private draft')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload Projects' })).toBeVisible()
  }
})

it('retires the project session when management rejects the displayed mode', async () => {
  installDialogStub()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === API_ENDPOINTS.portfolio) return Response.json(portfolioFixture())
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (init?.method === 'PATCH') return new Response(null, { status: 412 })
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await clickButton('Activity')
  expect(screen.queryByRole('button', { name: 'Manage projects' })).toBeNull()
  await clickButton(/View coverage/)
  const settings = within(await screen.findByRole('dialog', { name: 'Settings' }))
  const project = within(settings.getByRole('region', { name: 'Example project' }))
  fireEvent.click(project.getByRole('button', { name: 'Pause' }))
  await screen.findByRole('alert')
  expect(screen.queryByRole('navigation', { name: 'Project views' })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('clears private session state on mode rejection from Home', async () => {
  installDialogStub()
  const conflict = () => new Response(null, { status: 412 })
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(pinPage)
    if (url === urls.choices) return conflict()
    throw new Error('Unexpected request')
  }))
  // A click on the first recovery control must not be lost to a second recovery screen.
  let firstReload: HTMLElement | null = null
  render(<Profiler id="recovery" onRender={() => {
    firstReload ??= screen.queryByRole('button', { name: /^Reload projects$/i })
  }}><PortfolioApp /></Profiler>)
  await clickButton('Example project')
  fireEvent.change(await screen.findByRole('textbox', { name: 'Pin text' }), { target: { value: 'Private draft' } })
  await clickButton('Home')
  await clickButton('Options for Example project')
  await clickButton('Pause project')
  await screen.findByRole('alert')
  expect(screen.queryAllByText('Example project')).toHaveLength(0)
  const reload = await screen.findByRole('button', { name: /^Reload projects$/i })
  expect(reload).toBe(firstReload)
  fireEvent.click(reload)
  await clickButton('Example project')
  expect(await screen.findByRole('textbox', { name: 'Pin text' })).toHaveValue('')
})

it('opens the selected Desk without sharing drafts between projects', async () => {
  const other = projectChoiceUrls('project-b')
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.desk || url === other.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery || url === other.libraryQuery) return Response.json(pinPage)
    throw new Error('Unexpected request')
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  const draft = () => screen.findByRole('textbox', { name: 'Pin text' })
  fireEvent.change(await draft(), { target: { value: 'Keep in A' } })
  const switchTo = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Switch project' }), { target: { value } })
  switchTo('project-b')
  expect(await draft()).toHaveValue('')
  expect(screen.getByRole('heading', { name: 'Quiet project' })).toBeVisible()
  switchTo('project-a')
  expect(await draft()).toHaveValue('Keep in A')
})

it('refreshes Home after a project rename from the Settings gear', async () => {
  const projection = portfolioFixture()
  const project = projection.projects[0]
  const snapshot = await home().json()
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (url === projectsHomeUrl) return Response.json({ ...snapshot, mode: 'demo' })
    if (url === API_ENDPOINTS.portfolio) return Response.json(projection)
    if (url === API_ENDPOINTS.portfolio + '/projects/' + project.id && init?.method === 'PATCH') {
      project.name = 'Renamed project'
      snapshot.projects[0].name = project.name
      return Response.json(project)
    }
    return new Response(null, { status: 503 })
  }))
  render(<PortfolioApp />)
  await screen.findByRole('button', { name: project.name })
  const gear = screen.getByRole('button', { name: 'Settings' })
  gear.focus()
  fireEvent.click(gear)
  const settings = within(await screen.findByRole('dialog', { name: 'Settings' }))
  fireEvent.click(settings.getByRole('tab', { name: 'Projects' }))
  const row = within(await settings.findByRole('region', { name: project.name }))
  fireEvent.click(row.getByRole('button', { name: 'Rename' }))
  fireEvent.change(row.getByLabelText('Display name'), { target: { value: 'Renamed project' } })
  fireEvent.click(row.getByRole('button', { name: 'Save name' }))
  await settings.findByRole('region', { name: 'Renamed project' })
  fireEvent.click(settings.getByRole('button', { name: 'Close' }))
  expect(await screen.findByRole('button', { name: 'Renamed project' })).toBeVisible()
  expect(gear).toHaveFocus()
})

it('opens Settings above the Desk and suspends project shortcuts until close', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async url => {
    if (url === projectsHomeUrl) return Response.json({ ...await home().json(), mode: 'demo' })
    if (url === urls.desk) return Response.json(emptyDesk)
    if (url === urls.libraryQuery) return Response.json(pinPage)
    return new Response(null, { status: 503 })
  }))
  render(<PortfolioApp />)
  await clickButton('Example project')
  await screen.findByRole('textbox', { name: 'Pin text' })
  const gear = screen.getByRole('button', { name: 'Settings' })
  gear.focus()
  fireEvent.click(gear)
  const settings = await screen.findByRole('dialog', { name: /settings/i })
  fireEvent.keyDown(settings, { key: '2' })
  expect(screen.getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-current', 'page')
  fireEvent.click(within(settings).getByRole('button', { name: /close settings/i }))
  expect(gear).toHaveFocus()
  fireEvent.keyDown(gear, { key: '2' })
  expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('aria-current', 'page')
})
