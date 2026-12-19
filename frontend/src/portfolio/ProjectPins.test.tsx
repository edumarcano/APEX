import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { installDialogStub, portfolioFixture, stubPortfolioFetch } from '../test/portfolioFixture'
import { StandalonePortfolioActivity as PortfolioApp } from './PortfolioActivity'
import { PinComposer } from './PinComposer'
import { createPinDrafts, type PinDrafts } from './pinDrafts'
import { ProjectModeConflict } from './useProjectSnapshot'
import { useProjectPins } from './useProjectPins'
import { portfolioResumeUrl } from './requests'
import type { PortfolioPin } from './types'

const portfolioUrl = API_ENDPOINTS.portfolio
const listUrl = `${portfolioUrl}/projects/project-a/pins`
const pinUrl = `${portfolioUrl}/pins/pin-a`
const demoHeaders = { 'X-APEX-Portfolio-Mode': 'demo' }
const pin: PortfolioPin = {
  id: 'pin-a', project_id: 'project-a', item_id: 'pr-a', anchor_title: 'Improve the editor',
  text: 'Saved note', created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z', revision: 1,
  status: 'note', source_url: null,
}

afterEach(() => vi.unstubAllGlobals())

function page(pins: PortfolioPin[], next_cursor: string | null = null) {
  return Response.json({ pins, next_cursor })
}

function resumePage(leading: PortfolioPin, total: number) {
  return Response.json({ projects: [{ project_id: leading.project_id, pin: leading, total }] })
}

async function openPins() {
  fireEvent.click(await screen.findByRole('button', { name: 'Private pins (1)' }))
  return within(screen.getByRole('region', { name: 'Private pins for Example project' }))
}

describe('Portfolio private pins', () => {
  it('recovers an inline edit after Escape and requires review if the saved revision changed', async () => {
    const newer = { ...pin, text: 'Changed elsewhere', revision: 2 }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(page([newer]))
      .mockResolvedValueOnce(Response.json(newer))
    stubPortfolioFetch(fetch)
    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Edit pin' }))
    const field = panel.getByRole('textbox')
    fireEvent.change(field, { target: { value: 'An unfinished change' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(panel.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Private pins (1)' }))
    await openPins()
    await panel.findByText(newer.text)
    fireEvent.click(panel.getByRole('button', { name: 'Edit pin' }))
    expect(panel.getByRole('textbox')).toHaveValue('An unfinished change')
    expect(panel.getByRole('button', { name: 'Save pin' })).toBeDisabled()
    fireEvent.click(panel.getByRole('button', { name: 'Check current pin' }))
    expect(await panel.findByRole('button', { name: 'Save my draft' })).toBeEnabled()
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
  })

  it('reads a closed issue by its saved anchor even when absent from open work', async () => {
    installDialogStub()
    const saved = { ...pin, item_id: 'old-issue', anchor_title: 'Previous title', source_url: 'https://github.com/example/project-a/issues/8' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([saved]))
      .mockResolvedValueOnce(Response.json({
        item_id: saved.item_id, repository_id: 'repo-a', link_revision: 0, number: 8, repository: 'example/project-a',
        title: 'Resolved', state: 'closed', url: saved.source_url, labels: [], milestone: null, body: '',
      }))
    stubPortfolioFetch(fetch)
    render(<PortfolioApp />)
    const pins = await openPins()
    fireEvent.click(await pins.findByRole('button', { name: /Read issue/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Resolved' })
    expect(fetch.mock.calls.at(-1)?.[0]).toBe(`${portfolioUrl}/projects/project-a/issues/old-issue`)
    expect(dialog).toHaveTextContent(/example\/project-a #8 .*Closed/)
    expect(dialog).toHaveTextContent(/No description/)
    expect(within(dialog).queryByRole('list')).toBeNull()
  })

  it.each(['an eligible peer', 'no eligible projects'])('forgets the last preview on pause with %s', async (scenario) => {
    installDialogStub()
    const keepPeer = scenario === 'an eligible peer'
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const [project, peer] = portfolio.projects
    project.repositories[0].last_usable_at = new Date().toISOString()
    if (!keepPeer) peer.focus = 'paused'
    const leader = { ...pin, status: 'next_up' as const, text: 'Completed while paused' }
    const done = { ...leader, status: 'done' as const, revision: 2 }
    const successor = { ...leader, id: 'successor', text: 'New next step after reactivation' }
    const peerPin = { ...leader, id: 'peer', project_id: peer.id, item_id: null, anchor_title: null, text: 'Still active' }
    const peers = keepPeer ? [peerPin] : []
    const paused = { ...portfolio, projects: [{ ...project, focus: 'paused' as const }, peer] }
    const queue = (...pins: PortfolioPin[]) => Response.json({
      projects: pins.map((pin) => ({ project_id: pin.project_id, pin, total: 1 })),
    })
    let finishOldResume!: (response: Response) => void
    let finishPausedResume!: (response: Response) => void
    let finishFreshResume!: (response: Response) => void
    let finishExact!: (response: Response) => void
    const oldResume = new Promise<Response>((resolve) => { finishOldResume = resolve })
    const pausedResume = new Promise<Response>((resolve) => { finishPausedResume = resolve })
    const freshResume = new Promise<Response>((resolve) => { finishFreshResume = resolve })
    const pendingExact = new Promise<Response>((resolve) => { finishExact = resolve })
    const resumeMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(queue(leader, ...peers)).mockReturnValueOnce(oldResume)
    if (keepPeer) resumeMock.mockReturnValueOnce(pausedResume)
    resumeMock.mockReturnValueOnce(freshResume)
    const snapshots = [portfolio, portfolio, paused, portfolio]
    let projectionReads = 0
    let exactReads = 0
    stubPortfolioFetch(async (url) => {
      if (url === portfolioUrl) return Response.json(snapshots[projectionReads++])
      if (url === `${portfolioUrl}/repositories/repo-a/refresh`) return Response.json(project.repositories[0])
      if (url === pinUrl) {
        exactReads += 1
        if (exactReads === 1) return Response.json(leader)
        return exactReads === 2 ? pendingExact : Response.json(done)
      }
      throw new Error('Unexpected request')
    }, resumeMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: /1 next up Completed while paused/ }))
    const row = within(screen.getByRole('article', { name: project.name }))
    const panel = within(row.getByRole('region', { name: 'Private pins for Example project' }))
    expect(await panel.findByRole('button', { name: 'Mark done' })).toBeVisible()
    expect(resumeMock).toHaveBeenCalledTimes(1)

    const manage = screen.getByRole('button', { name: 'Manage projects' })
    fireEvent.click(manage)
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    const refresh = management.getByRole('button', { name: 'Refresh example/project-a' })
    fireEvent.click(refresh)
    await waitFor(() => expect(exactReads).toBe(2))
    await waitFor(() => expect(refresh).toBeEnabled())
    expect(resumeMock).toHaveBeenCalledTimes(2)
    fireEvent.click(refresh)
    const expand = await row.findByRole('button', { name: 'Expand paused project Example project' })
    const readsWhilePaused = keepPeer ? 3 : 2
    expect(resumeMock).toHaveBeenCalledTimes(readsWhilePaused)
    expect(resumeMock.mock.calls[1][1]?.signal?.aborted).toBe(true)
    if (keepPeer) expect(screen.getByRole('button', { name: /1 next up Still active/ })).toBeVisible()
    else expect(screen.queryByRole('region', { name: 'Resume' })).not.toBeInTheDocument()

    await act(async () => finishExact(Response.json(done)))
    expect(resumeMock).toHaveBeenCalledTimes(readsWhilePaused)
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    fireEvent.click(expand)
    expect(await panel.findByRole('button', { name: 'Reopen' })).toBeVisible()
    fireEvent.click(panel.getByRole('button', { name: 'Edit pin' }))
    const draft = panel.getByRole('textbox', { name: 'Pin text' })
    fireEvent.change(draft, { target: { value: 'Draft kept after reactivation' } })
    fireEvent.click(manage)
    fireEvent.click(refresh)
    await waitFor(() => expect(resumeMock).toHaveBeenCalledTimes(readsWhilePaused + 1))
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    draft.focus()

    expect(row.queryByRole('button', { name: /Next up Completed while paused/ })).not.toBeInTheDocument()
    await act(async () => {
      finishOldResume(queue(leader, ...peers))
      if (keepPeer) finishPausedResume(queue(...peers))
    })
    expect(screen.queryByRole('button', { name: /next up Completed while paused/i })).not.toBeInTheDocument()
    if (keepPeer) expect(screen.getByRole('button', { name: /1 next up Still active/ })).toBeVisible()
    else expect(screen.queryByRole('region', { name: 'Resume' })).not.toBeInTheDocument()
    expect(draft).toHaveValue('Draft kept after reactivation')
    expect(draft).toHaveFocus()

    await act(async () => finishFreshResume(queue(successor, ...peers)))
    expect(row.getByRole('button', { name: /Next up New next step after reactivation/ })).toBeVisible()
    expect(draft).toHaveFocus()
    fireEvent.click(panel.getByRole('button', { name: 'Cancel' }))
    expect(panel.getByRole('button', { name: 'Reopen' })).toBeVisible()
    expect(row.getByRole('button', { name: 'Private pins (1)' })).toBeVisible()
    expect(resumeMock).toHaveBeenCalledTimes(readsWhilePaused + 1)
  })

  it.each(['same eligibility', 'changed eligibility'])('keeps a newer exact pin ahead of a pending Resume response with %s', async (scenario) => {
    installDialogStub()
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    const [project, quiet] = portfolio.projects
    project.repositories[0].last_usable_at = new Date().toISOString()
    const leader = { ...pin, status: 'next_up' as const, text: 'Task completed during refresh' }
    const done = { ...leader, status: 'done' as const, revision: 2 }
    const quietPin = { ...leader, id: 'quiet-pin', project_id: quiet.id, item_id: null, text: 'Quiet task' }
    const peerPin = { ...leader, id: 'peer-pin', project_id: 'project-c', item_id: null, text: 'Other active task' }
    const marker = ({ id, item_id, created_at }: PortfolioPin) => ({ id, item_id, created_at })
    portfolio.projects[1] = { ...quiet, pin_count: 1, pin_markers: [marker(quietPin)] }
    portfolio.projects.push({ ...quiet, id: peerPin.project_id, name: 'Other project', order: 2, pin_count: 1, pin_markers: [marker(peerPin)] })
    const changedEligibility = scenario === 'changed eligibility'
    const refreshed = { ...portfolio, projects: portfolio.projects.map((entry) =>
      changedEligibility && entry.id === quiet.id ? { ...entry, focus: 'paused' as const } : entry) }
    const peers = changedEligibility ? [peerPin] : [quietPin, peerPin]
    const queue = (...pins: PortfolioPin[]) => Response.json({
      projects: pins.map((pin) => ({ project_id: pin.project_id, pin, total: 1 })),
    })
    let finishStaleResume!: (response: Response) => void
    let finishNewResume!: (response: Response) => void
    let finishNewExact!: (response: Response) => void
    const staleResume = new Promise<Response>((resolve) => { finishStaleResume = resolve })
    const newResume = new Promise<Response>((resolve) => { finishNewResume = resolve })
    const newExact = new Promise<Response>((resolve) => { finishNewExact = resolve })
    const resumeMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(queue(leader, quietPin, peerPin))
      .mockReturnValueOnce(staleResume)
      .mockReturnValueOnce(newResume)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(leader))
      .mockResolvedValueOnce(Response.json(project.repositories[0]))
      .mockResolvedValueOnce(Response.json(refreshed))
      .mockReturnValueOnce(newExact)
    stubPortfolioFetch(fetchMock, resumeMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: /1 next up Task completed during refresh/ }))
    const row = within(screen.getByRole('article', { name: project.name }))
    const panel = within(row.getByRole('region', { name: 'Private pins for Example project' }))
    fireEvent.click(await panel.findByRole('button', { name: 'Edit pin' }))
    const draft = panel.getByRole('textbox', { name: 'Pin text' })
    fireEvent.change(draft, { target: { value: 'Private draft during refresh' } })
    expect(resumeMock).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === pinUrl)).toHaveLength(2))
    expect(resumeMock).toHaveBeenCalledTimes(2)
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    draft.focus()
    await act(async () => finishNewExact(Response.json(done)))
    await act(async () => finishStaleResume(queue(leader, ...peers)))

    expect(row.queryByRole('button', { name: /Next up Task completed during refresh/ })).not.toBeInTheDocument()
    const resume = within(screen.getByRole('region', { name: 'Resume' }))
    expect(resume.queryByRole('button', { name: /Task completed during refresh/ })).not.toBeInTheDocument()
    expect(resume.getByRole('button', { name: /Other active task/ })).toBeVisible()
    expect(Boolean(resume.queryByRole('button', { name: /Quiet task/ }))).toBe(!changedEligibility)
    expect(resumeMock).toHaveBeenCalledTimes(3)
    expect(resumeMock.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect(draft).toHaveValue('Private draft during refresh')
    expect(draft).toHaveFocus()

    await act(async () => finishNewResume(queue(...peers)))
    fireEvent.click(panel.getByRole('button', { name: 'Cancel' }))
    expect(panel.getByRole('button', { name: 'Reopen' })).toBeVisible()
    expect(row.getByRole('button', { name: 'Private pins (1)' })).toBeVisible()
    expect(row.getByText('1 pin')).toBeVisible()
    expect(resumeMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls.every(([, init]) => !init?.body)).toBe(true)
  })

  it('replaces a cached Resume leader after an exact read observes completion in another tab', async () => {
    const leader = { ...pin, status: 'next_up' as const, text: 'Finish the editor' }
    const done = { ...leader, status: 'done' as const, revision: 2 }
    const successor = { ...leader, id: 'peer-pin', text: 'Check the release' }
    let finishResume!: (response: Response) => void
    const updatedResume = new Promise<Response>((resolve) => { finishResume = resolve })
    const resumeMock = vi.fn()
      .mockResolvedValueOnce(resumePage(leader, 2))
      .mockReturnValueOnce(updatedResume)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(Response.json(done))
      .mockResolvedValueOnce(Response.json(successor))
    stubPortfolioFetch(fetchMock, resumeMock)

    render(<PortfolioApp />)
    const resume = within(await screen.findByRole('region', { name: 'Resume' }))
    fireEvent.click(resume.getByRole('button', { name: /2 next up Finish the editor/ }))
    const row = within(screen.getByRole('article', { name: 'Example project' }))
    const panel = within(row.getByRole('region', { name: 'Private pins for Example project' }))
    expect(await panel.findByText('Done', { selector: 'span' })).toBeVisible()
    expect(panel.getByRole('heading', { name: 'Selected pin' })).toHaveFocus()
    expect(resumeMock).toHaveBeenCalledTimes(2)
    expect(row.queryByRole('button', { name: /Next up Finish the editor/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Resume' })).not.toBeInTheDocument()

    fireEvent.click(panel.getByRole('button', { name: 'Edit pin' }))
    const draft = panel.getByRole('textbox', { name: 'Pin text' })
    fireEvent.change(draft, { target: { value: 'Follow-up draft' } })
    await act(async () => finishResume(resumePage(successor, 1)))
    expect(await screen.findByRole('button', { name: /1 next up Check the release/ })).toBeVisible()
    expect(row.getByRole('button', { name: /Next up Check the release/ })).toBeVisible()
    expect(draft).toHaveValue('Follow-up draft')
    expect(draft).toHaveFocus()
    fireEvent.click(panel.getByRole('button', { name: 'Cancel' }))
    expect(panel.getByText(leader.text)).toBeVisible()
    expect(panel.getByRole('button', { name: 'Reopen' })).toBeVisible()

    fireEvent.click(row.getByRole('button', { name: /Next up Check the release/ }))
    expect(await panel.findByText(successor.text)).toBeVisible()
    expect(panel.getByRole('heading', { name: 'Selected pin' })).toHaveFocus()
    expect(resumeMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Pin history', 'Load older pins', ''],
    ['Next up', 'Load more Next up pins', 'status=next_up'],
  ])('preserves pending pagination and keyboard focus across refresh and retry in %s', async (view, moreLabel, filter) => {
    installDialogStub()
    const portfolio = { ...portfolioFixture(), mode: 'production' as const }
    portfolio.projects[0].repositories[0].last_usable_at = new Date().toISOString()
    const first = { ...pin, status: 'next_up' as const }
    const second = { ...first, id: 'second-page', text: 'Pin from the refreshed second page' }
    const stale = { ...first, id: 'stale-page', text: 'Pin from an interrupted request' }
    const list = filter ? `${listUrl}?${filter}` : listUrl
    const cursorUrl = (cursor: string) => `${list}${filter ? '&' : '?'}cursor=${cursor}`
    let finishProjection!: (response: Response) => void
    let finishStalePage!: (response: Response) => void
    const projection = new Promise<Response>((resolve) => { finishProjection = resolve })
    const stalePage = new Promise<Response>((resolve) => { finishStalePage = resolve })
    const observations = { portfolio: 0, first: 0, second: 0 }
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      if (url === portfolioUrl) return ++observations.portfolio === 1 ? Response.json(portfolio) : projection
      if (url === `${portfolioUrl}/repositories/repo-a/refresh`) return Response.json(portfolio.projects[0].repositories[0])
      if (url === list) return page([first], ++observations.first === 1 ? 'before' : 'after')
      if (url === cursorUrl('before')) return stalePage
      if (url === cursorUrl('after')) return ++observations.second === 1
        ? new Response(null, { status: 503 }) : page([second])
      if (url === listUrl) return page([first])
      throw new Error('Unexpected request')
    })
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    if (filter) fireEvent.click(panel.getByRole('button', { name: view }))
    const more = await panel.findByRole('button', { name: moreLabel })
    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    fireEvent.click(management.getByRole('button', { name: 'Refresh example/project-a' }))
    await waitFor(() => expect(observations.portfolio).toBe(2))
    fireEvent.click(management.getByRole('button', { name: 'Close' }))

    more.focus()
    fireEvent.click(more)
    const interrupted = fetchMock.mock.calls.find(([url]) => url === cursorUrl('before'))?.[1]?.signal
    expect(interrupted?.aborted).toBe(false)
    await act(async () => finishProjection(Response.json(portfolio)))
    expect(interrupted?.aborted).toBe(true)
    const retry = await panel.findByRole('button', { name: 'Retry pin list' })
    expect(retry).toHaveFocus()
    expect(panel.getByText(first.text)).toBeVisible()
    fireEvent.click(retry)
    expect(await panel.findByText(second.text)).toBeVisible()
    expect(panel.getByRole('button', { name: 'All pins shown' })).toHaveFocus()
    await act(async () => finishStalePage(page([stale])))
    expect(panel.queryByText(stale.text)).not.toBeInTheDocument()
  })

  it('opens an aged pin by ID with cached source context and retains it after completion and reopening', async () => {
    const user = userEvent.setup()
    const portfolio = portfolioFixture()
    const [project] = portfolio.projects
    project.repositories[0].status = 'failed'
    project.repositories[0].reason_code = 'network_error'
    const aged: PortfolioPin = {
      ...pin, id: 'aged-pin', item_id: 'aged-draft', status: 'next_up', text: 'Continue the old draft',
      anchor_title: 'Old draft PR', source_url: 'https://github.com/example/project-a/pull/34', created_at: '2026-07-11T00:00:00Z',
    }
    const peer = { ...pin, status: 'next_up' as const, text: 'Review the release notes' }
    const done = { ...aged, status: 'done' as const, revision: 2 }
    const reopened = { ...aged, status: 'note' as const, revision: 3 }
    const desk = { revision: 7, desk_revision: 5, items: [], start_here_id: null, waiting: null }
    project.pin_count = 2
    project.pin_markers.push({ id: aged.id, item_id: aged.item_id, created_at: aged.created_at })
    const exactUrl = `${portfolioUrl}/pins/${aged.id}`
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(aged))
      .mockResolvedValueOnce(Response.json(desk))
      .mockResolvedValueOnce(Response.json({ pin: done, desk }))
      .mockResolvedValueOnce(page([peer, done]))
      .mockResolvedValueOnce(Response.json(reopened))
    const resumeMock = vi.fn()
      .mockResolvedValueOnce(resumePage({ ...aged, text: 'Previous draft text' }, 2))
      .mockResolvedValueOnce(resumePage(peer, 1))

    stubPortfolioFetch(fetchMock, resumeMock)

    render(<PortfolioApp />)
    const resume = within(await screen.findByRole('region', { name: 'Resume' }))
    const row = within(screen.getByRole('article', { name: project.name }))
    expect(resume.getAllByRole('button')).toHaveLength(1)
    expect(row.getByRole('button', { name: /Next up Previous draft text/ })).toBeVisible()
    const entry = resume.getByRole('button', { name: /Example project 2 next up Previous draft text/ })
    entry.focus()
    await user.keyboard('{Enter}')
    const panel = within(row.getByRole('region', { name: 'Private pins for Example project' }))
    expect(await panel.findByText(aged.text)).toBeVisible()
    expect(panel.getByRole('heading', { name: 'Selected pin' })).toHaveFocus()
    expect(panel.getByRole('link', { name: aged.anchor_title! })).toHaveAttribute('href', aged.source_url)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, exactUrl])
    expect(fetchMock.mock.calls[1][1].headers).toEqual(demoHeaders)
    expect(resumeMock.mock.calls[0]).toEqual([portfolioResumeUrl, expect.objectContaining({ headers: demoHeaders })])

    await user.click(panel.getByRole('button', { name: 'Mark done' }))
    expect(await panel.findByText('Done', { selector: 'span' })).toBeVisible()
    const updated = within(await screen.findByRole('region', { name: 'Resume' }))
    expect(await updated.findByRole('button', { name: /1 next up Review the release notes/ })).toBeVisible()
    expect(updated.queryByText(aged.text)).not.toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Private pins (2)' })).toBeVisible()
    expect(fetchMock.mock.calls[2]).toEqual([`${portfolioUrl}/projects/project-a/desk`, expect.objectContaining({ headers: demoHeaders })])
    expect(fetchMock.mock.calls[3]).toEqual([`${listUrl}/${aged.id}/lifecycle`, expect.objectContaining({
      method: 'POST', headers: expect.objectContaining(demoHeaders),
      body: JSON.stringify({ action: 'complete', expected_revision: 1, revision: 7, desk_revision: 5 }),
    })])

    await user.click(panel.getByRole('button', { name: 'Pin history' }))
    const retained = within((await panel.findByText(aged.text)).closest('li')!)
    expect(retained.getByText('Done')).toBeVisible()
    await user.click(retained.getByRole('button', { name: 'Reopen' }))
    expect(await retained.findByText('Note')).toBeVisible()
    expect(updated.queryByText(aged.text)).not.toBeInTheDocument()
    expect(fetchMock.mock.calls[5]).toEqual([exactUrl, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ status: 'note', expected_revision: 2 }),
    })])
  })

  it('pages Next up within a paused project and excludes its cached preview from Resume', async () => {
    installDialogStub()
    const portfolio = portfolioFixture()
    const paused = { ...portfolio.projects[0], focus: 'paused' as const }
    const first = { ...pin, status: 'next_up' as const, text: 'First paused task' }
    const second = { ...first, id: 'next-pin', text: 'Second paused task' }
    let finishResume!: (response: Response) => void
    const initialResume = new Promise<Response>((resolve) => { finishResume = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolio))
      .mockResolvedValueOnce(Response.json(paused))
      .mockResolvedValueOnce(Response.json({ ...portfolio, projects: [paused, portfolio.projects[1]] }))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(page([first], 'next=+/'))
      .mockResolvedValueOnce(page([second]))
    const resumeMock = vi.fn<typeof fetch>(async () => Response.json({ projects: [] })).mockReturnValueOnce(initialResume)
    stubPortfolioFetch(fetchMock, resumeMock)

    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Manage projects' }))
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    fireEvent.click(within(management.getByRole('region', { name: 'Example project' })).getByRole('button', { name: 'Pause' }))
    expect(await management.findByText('Project paused.')).toBeInTheDocument()
    expect(resumeMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => finishResume(resumePage(first, 2)))
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Expand paused project Example project' }))
    const panel = await openPins()
    expect(await panel.findByText(pin.text)).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Resume' })).not.toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: 'Next up' }))
    fireEvent.click(await panel.findByRole('button', { name: 'Load more Next up pins' }))
    expect(await panel.findByText(second.text)).toBeVisible()
    expect(panel.getByText(first.text)).toBeVisible()
    expect(panel.queryByText(pin.text)).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.slice(4)).toEqual([
      [`${listUrl}?status=next_up`, expect.objectContaining({ headers: demoHeaders })],
      [`${listUrl}?status=next_up&cursor=next%3D%2B%2F`, expect.objectContaining({ headers: demoHeaders })],
    ])
  })

  it('aborts an exact pin read when a project reload switches modes', async () => {
    installDialogStub()
    const selected = { ...pin, status: 'next_up' as const }
    let finishExact!: (response: Response) => void
    const exact = new Promise<Response>((resolve) => { finishExact = resolve })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockReturnValueOnce(exact)
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(Response.json({ ...portfolioFixture(), mode: 'sandbox' }))
    const resumeMock = vi.fn()
      .mockResolvedValueOnce(resumePage(selected, 1))
      .mockResolvedValueOnce(Response.json({ projects: [] }))
    stubPortfolioFetch(fetchMock, resumeMock)

    render(<PortfolioApp />)
    const resume = within(await screen.findByRole('region', { name: 'Resume' }))
    fireEvent.click(resume.getByRole('button', { name: /Saved note/ }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(pinUrl, expect.objectContaining({ headers: demoHeaders })))
    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }))
    const management = within(screen.getByRole('dialog', { name: 'Manage projects' }))
    fireEvent.click(within(management.getByRole('region', { name: 'Example project' })).getByRole('button', { name: 'Pause' }))
    fireEvent.click(await management.findByRole('button', { name: 'Reload projects' }))
    expect(await screen.findByText('Sandbox data')).toBeVisible()
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true)
    await act(async () => finishExact(Response.json({ ...selected, text: 'Prior-mode pin data' })))
    fireEvent.click(management.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Resume' })).not.toBeInTheDocument()
    expect(screen.queryByText('Prior-mode pin data')).not.toBeInTheDocument()
    expect(resumeMock.mock.calls[1][1].headers).toEqual({ 'X-APEX-Portfolio-Mode': 'sandbox' })
  })

  it('retries a project pin with the same trimmed payload and renders the saved text literally', async () => {
    const text = '<a href="https://github.com/example">local draft</a>'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementationOnce(async (_url: string, init: RequestInit) => Response.json({
        ...pin, ...JSON.parse(init.body as string), anchor_title: null,
      }))
    stubPortfolioFetch(fetchMock)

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
      .mockResolvedValueOnce(Response.json(latest))
      .mockResolvedValueOnce(Response.json({ ...latest, text: 'My draft', revision: 3, status: 'next_up' }))
    stubPortfolioFetch(fetchMock)

    render(<PortfolioApp />)
    const panel = await openPins()
    fireEvent.click(await panel.findByRole('button', { name: 'Load older pins' }))
    const older = (await panel.findByText(old.text)).closest('li')!
    expect(within(older).getByText(old.anchor_title)).toBeInTheDocument()
    fireEvent.click(within(older).getByRole('button', { name: 'Edit pin' }))
    fireEvent.change(panel.getByRole('textbox'), { target: { value: 'My draft' } })
    fireEvent.change(panel.getByRole('combobox'), { target: { value: 'next_up' } })
    fireEvent.click(panel.getByRole('button', { name: 'Save pin' }))
    expect(await panel.findByRole('button', { name: 'Check current pin' })).toBeEnabled()
    expect(panel.getByRole('button', { name: 'Save pin' })).toBeDisabled()
    expect(panel.getByRole('textbox')).toHaveValue('My draft')
    fireEvent.click(panel.getByRole('button', { name: 'Check current pin' }))
    expect(await panel.findByText(latest.text)).toBeInTheDocument()
    expect(panel.getByRole('textbox')).toHaveValue('My draft')
    expect(panel.getByRole('combobox')).toHaveValue('next_up')
    fireEvent.click(panel.getByRole('button', { name: 'Save my draft' }))
    expect(await panel.findByText('My draft', { selector: 'p' })).toBeInTheDocument()
    const oldPinUrl = `${portfolioUrl}/pins/${old.id}`
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([portfolioUrl, listUrl, olderUrl, oldPinUrl, oldPinUrl, oldPinUrl])
    expect(fetchMock.mock.calls[2][1].headers).toEqual(demoHeaders)
    expect(fetchMock.mock.calls[3][1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ text: 'My draft', status: 'next_up', expected_revision: 1 }),
    })
    expect(fetchMock.mock.calls[5][1]).toMatchObject({
      method: 'PATCH', body: JSON.stringify({ text: 'My draft', status: 'next_up', expected_revision: 2 }),
    })
  })

  it('confirms removal after a stale revision and retains linked GitHub activity', async () => {
    const updated = { ...pin, text: 'Updated elsewhere', revision: 2 }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(portfolioFixture()))
      .mockResolvedValueOnce(page([pin]))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json(updated))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    stubPortfolioFetch(fetchMock)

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
    stubPortfolioFetch(fetchMock)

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
    stubPortfolioFetch(fetchMock)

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
    stubPortfolioFetch(fetchMock)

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
    stubPortfolioFetch(fetchMock)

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

describe('pin completion receipts', () => {
  const desk = { revision: 4, desk_revision: 6, items: [], start_here_id: null, waiting: null }
  function setup() {
    const reconcile = vi.fn()
    const invalidate = vi.fn()
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      pin: { ...pin, revision: 2, status: 'done' }, desk,
    }))
    vi.stubGlobal('fetch', request)
    const { result } = renderHook(() => useProjectPins({
      mode: 'demo', projectId: pin.project_id, readVersion: '', visible: false,
      onMarker: vi.fn(), onResumeChanged: vi.fn(), onPinObserved: vi.fn(),
      desk: { ...desk, policy: { repositoryLinksByMode: {}, recordRepositoryLinks: vi.fn() }, reconcile },
    }), { wrapper: ({ children }) => <ProjectModeConflict.Provider value={invalidate}>{children}</ProjectModeConflict.Provider> })
    const complete = () => act(async () => { await result.current.save({ kind: 'edit', pin, patch: { status: 'done' } }) })
    return { request, reconcile, invalidate, result, complete }
  }

  it('expires Undo after five seconds even for a retained click handler', async () => {
    vi.useFakeTimers()
    try {
      const { result, request, complete } = setup()
      await complete()
      act(() => { vi.advanceTimersByTime(4999) })
      const undo = result.current.undo!
      expect(undo).toBeTypeOf('function')
      act(() => { vi.advanceTimersByTime(1) })
      expect(result.current.undo).toBeNull()
      await act(async () => { await undo() })
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([409, 412])('retires Undo without retrying after HTTP %i', async status => {
    const { request, reconcile, invalidate, result, complete } = setup()
    await complete()
    request.mockResolvedValueOnce(new Response(null, { status }))
    await act(async () => { await result.current.undo!() })
    expect(result.current.undo).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
    if (status === 412) {
      expect(invalidate).toHaveBeenCalledOnce()
      expect(reconcile).toHaveBeenCalledTimes(1)
    } else {
      expect(reconcile).toHaveBeenLastCalledWith()
      expect(result.current.undoFailed).toBe(true)
    }
  })
})

function QuickCapture({ drafts, itemId = null, focusRequest, onCancel }: {
  drafts: PinDrafts
  itemId?: string | null
  focusRequest?: number
  onCancel?: () => void
}) {
  const pins = useProjectPins({
    mode: 'demo', projectId: 'project-a', readVersion: '', visible: false,
    onMarker: vi.fn(), onResumeChanged: vi.fn(), onPinObserved: vi.fn(),
  })
  return <PinComposer pins={pins} drafts={drafts} itemId={itemId} focusRequest={focusRequest} onCancel={onCancel} />
}

describe('private quick capture', () => {
  it('saves multiline input on plain Enter and keeps newer typing across a delayed confirmation', async () => {
    const user = userEvent.setup()
    let confirm!: () => void
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      await new Promise<void>((resolve) => { confirm = resolve })
      return Response.json({ ...pin, ...JSON.parse(init.body as string) })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<QuickCapture drafts={createPinDrafts()} focusRequest={1} />)
    const input = screen.getByRole('textbox')
    expect(input).toHaveFocus()
    await user.keyboard('First{Shift>}{Enter}{/Shift}line')
    for (const modifier of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }]) {
      fireEvent.keyDown(input, { key: 'Enter', ...modifier })
    }
    expect(fetchMock).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({ text: 'First\nline', item_id: null })
    await user.clear(input)
    await user.keyboard('Another{Enter}')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await act(async () => confirm())
    expect(input).toHaveValue('Another')
    await user.click(screen.getByRole('button', { name: 'Save pin' }))
    await act(async () => confirm())
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
  })

  it('recovers a cancelled anchor and retries its original write after switching drafts and sessions', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementation(async (_url: string, init: RequestInit) => Response.json({ ...pin, ...JSON.parse(init.body as string) }))
    vi.stubGlobal('fetch', fetchMock)
    const drafts = createPinDrafts()
    const cancel = vi.fn()
    const view = render(<QuickCapture drafts={drafts} itemId="pr-a" onCancel={cancel} />)
    const input = screen.getByRole('textbox')
    expect(input).not.toHaveFocus()
    view.rerender(<QuickCapture drafts={drafts} itemId="pr-a" focusRequest={2} onCancel={cancel} />)
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: 'Original' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('alert')
    fireEvent.change(input, { target: { value: 'New thought' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(cancel).toHaveBeenCalledOnce()
    view.rerender(<QuickCapture drafts={drafts} />)
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: 'Project draft' } })
    view.rerender(<QuickCapture drafts={createPinDrafts()} itemId="pr-a" />)
    expect(input).toHaveValue('')
    view.unmount()
    const next = render(<QuickCapture drafts={drafts} itemId="pr-a" />)
    const restored = screen.getByRole('textbox')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry save' })))
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body)
    expect(restored).toHaveValue('New thought')
    await act(async () => fireEvent.keyDown(restored, { key: 'Enter' }))
    const saved = JSON.parse(fetchMock.mock.calls[2][1].body)
    expect(saved).toMatchObject({ item_id: 'pr-a', text: 'New thought' })
    expect(saved.id).not.toBe(JSON.parse(fetchMock.mock.calls[0][1].body).id)
    expect(restored).toHaveValue('')
    next.rerender(<QuickCapture drafts={drafts} />)
    expect(restored).toHaveValue('Project draft')
  })
})
