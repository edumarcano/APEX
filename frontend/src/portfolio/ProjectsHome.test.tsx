import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub, portfolioFixture } from '../test/portfolioFixture'
import { ProjectsHome } from './ProjectsHome'
import { projectChoiceUrls, projectsHomeUrl, type ProjectHomeEntry } from './projectChoices'

const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  vi.unstubAllGlobals()
  if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})

it('restores the seventh priority after a detail visit without counting paused ranks', async () => {
  const entries = Array.from({ length: 8 }, (_, index) => ({ ...project(`p${index}`, index), name: `Priority ${index}` }))
  entries[2].focus = 'paused'
  vi.stubGlobal('fetch', vi.fn(async () => response(7, [...entries].reverse())))
  const open = vi.fn()
  const home = render(<ProjectsHome onOpen={open} />)
  const stars = within(await screen.findByRole('region', { name: 'In focus' }))
  expect(stars.getAllByRole('article')).toHaveLength(4)
  expect(stars.getAllByRole('article')[2]).toHaveAccessibleName('Priority 3')
  const more = within(screen.getByRole('region', { name: 'More in focus' }))
  fireEvent.click(more.getByRole('button', { name: 'Priority 7' }))
  expect(open.mock.calls[0][0]).toMatchObject({ projectId: 'p7' })
  home.unmount()
  render(<ProjectsHome onOpen={open} returnPosition={open.mock.calls[0][2]} />)
  expect(await screen.findByRole('button', { name: 'Priority 7' })).toHaveFocus()
})

function project(id: string, position: number | null): ProjectHomeEntry {
  return {
    id, name: id, focus: 'active', shortlist_position: position,
    start_here: null, waiting: null, waiting_reference: null, next_up: null,
  }
}

function response(revision: number, projects: ProjectHomeEntry[], mode = 'production') {
  return Response.json({ revision, mode, projects })
}

it('shows sync progress and warnings in the header', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(1, [])))
  const onOpen = vi.fn()
  const view = render(<ProjectsHome onOpen={onOpen} sync="busy" />)
  await screen.findByRole('region', { name: 'In focus' })
  expect(screen.getByRole('img', { name: /sync in progress/i })).toBeVisible()
  view.rerender(<ProjectsHome onOpen={onOpen} sync="warning" />)
  expect(screen.getByRole('img', { name: /sync needs attention/i })).toBeVisible()
})

it('keeps activity out of the home and reorders the shortlist using the displayed mode and revision', async () => {
  installDialogStub()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, [project('Beacon', 0), project('Atlas', 1), project('Cedar', null)]))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(4, [project('Beacon', 1), project('Atlas', 0), project('Cedar', null)]))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  const focus = await screen.findByRole('region', { name: 'In focus' })
  expect(within(focus).getAllByRole('article')[0]).toHaveAccessibleName('Beacon')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([projectsHomeUrl])

  const atlas = within(focus).getByRole('article', { name: 'Atlas' })
  fireEvent.click(within(atlas).getByRole('button', { name: 'Options for Atlas' }))
  const move = within(screen.getByRole('dialog')).getByRole('button', { name: 'Move up' })
  move.focus()
  fireEvent.click(move)
  await waitFor(() => expect(within(focus).getAllByRole('article')[0]).toHaveAccessibleName('Atlas'))
  expect(move).toHaveFocus()
  expect(fetch.mock.calls[1][0]).toBe(projectChoiceUrls('Atlas').choices)
  expect(fetch.mock.calls[1][1]?.headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'production' })
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action: 'move_up', expected_revision: 3 })
})

it('reopens the active mode after a stale mode response without rendering the previous projects', async () => {
  installDialogStub()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, [project('Production Atlas', null)]))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(response(0, [project('Sandbox Beacon', null)], 'sandbox'))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Options for Production Atlas' }))
  fireEvent.click(screen.getByRole('button', { name: 'Bring into focus' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('mode changed')
  expect(screen.queryByRole('button', { name: 'Production Atlas' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
  expect(await screen.findByRole('button', { name: 'Sandbox Beacon' })).toBeInTheDocument()
  expect(fetch.mock.calls[2][1]?.headers).toEqual({})
})

it('offers only the highest priority shortcut for each star and opens Next up directly', async () => {
  const plan = {
    id: 'plan', project_id: 'Atlas', title: 'Release plan', source: { kind: 'link' as const, locator: 'https://example.org/plan' },
    url: 'https://example.org/plan', repository: null, available: true,
  }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response(7, [
    { ...project('Atlas', 0), start_here: plan },
    { ...project('Beacon', 1), start_here: { ...plan, project_id: 'Beacon', title: 'Hidden plan' },
      waiting: { reference_id: null, reason: 'Review pending' } },
    { ...project('Cedar', 2), next_up: { id: 'pin', text: 'Check release' } },
  ]))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  render(<ProjectsHome onOpen={open} />)
  expect(await screen.findByRole('link', { name: plan.title })).toHaveAttribute('href', plan.url)
  expect(screen.queryByRole('link', { name: 'Hidden plan' })).toBeNull()
  expect(screen.getByText(/Review pending/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /Check release/ }))
  expect(open.mock.calls[0][0]).toMatchObject({ kind: 'project', projectId: 'Cedar', pinRequest: { id: 'pin' } })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('finds a paused project by name without changing its saved rank or resuming it', async () => {
  installDialogStub()
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response(2, [
    project('Beacon', 1), { ...project('Atlas', 0), focus: 'paused', next_up: { id: 'pin', text: 'Read project brief' } },
  ]))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  render(<ProjectsHome onOpen={open} />)
  fireEvent.click(await screen.findByRole('button', { name: /All projects/i }))
  const drawer = within(screen.getByRole('dialog'))
  fireEvent.change(drawer.getByRole('searchbox'), { target: { value: 'tLa' } })
  expect(drawer.queryByRole('button', { name: 'Beacon' })).toBeNull()
  expect(drawer.getByText(/Read project brief/)).toBeVisible()
  expect(drawer.getByRole('button', { name: 'Manage projects' })).toBeEnabled()
  fireEvent.click(drawer.getByRole('button', { name: 'Options for Atlas' }))
  expect(drawer.queryByRole('button', { name: 'Leave focus' })).toBeNull()
  expect(drawer.getByRole('button', { name: 'Resume project' })).toBeEnabled()
  fireEvent.click(drawer.getByRole('button', { name: 'Atlas' }))
  expect(open.mock.calls[0][0]).toMatchObject({ kind: 'project', projectId: 'Atlas' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('returns to the same search and expanded choices after opening a different project', async () => {
  installDialogStub()
  vi.stubGlobal('fetch', vi.fn(async () => response(1, [project('Atlas', 0), project('Beacon', 1)])))
  const open = vi.fn()
  const home = render(<ProjectsHome onOpen={open} />)
  fireEvent.click(await screen.findByRole('button', { name: 'All projects' }))
  const drawer = within(screen.getByRole('dialog'))
  fireEvent.change(drawer.getByRole('searchbox'), { target: { value: 'a' } })
  fireEvent.click(drawer.getByRole('button', { name: 'Options for Atlas' }))
  fireEvent.click(drawer.getByRole('button', { name: 'Beacon' }))
  home.unmount()
  render(<ProjectsHome onOpen={open} returnPosition={open.mock.calls[0][2]} />)
  const restored = within(await screen.findByRole('dialog'))
  expect(restored.getByRole('searchbox')).toHaveValue('a')
  expect(restored.getByRole('button', { name: 'Options for Atlas' })).toHaveAttribute('aria-expanded', 'true')
  expect(restored.getByRole('button', { name: 'Options for Beacon' })).toHaveAttribute('aria-expanded', 'false')
  expect(restored.getByRole('button', { name: 'Beacon' })).toHaveFocus()
})

function pointAt(source: HTMLElement, destination: Element) {
  // jsdom has no layout or pointer capture. Dispatch captured events to the source.
  source.setPointerCapture = vi.fn()
  const hit = vi.fn(() => destination)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit })
  const pointer = { pointerId: 1, isPrimary: true, button: 0 }
  fireEvent.pointerDown(source, pointer)
  fireEvent.pointerMove(source, { ...pointer, clientX: 50 })
  return (release = destination) => {
    hit.mockReturnValue(release)
    fireEvent.pointerUp(source, { ...pointer, clientX: 50 })
    fireEvent.click(source, { detail: 1 })
  }
}

const priorities = [
  project('Atlas', 0), { ...project('Paused', 1), focus: 'paused' as const },
  project('Beacon', 2), project('Cedar', 3), project('Delta', 4), project('Echo', null),
]

it.each([
  ['Delta', /Delta.*#1.*Atlas.*#4/, 4],
  ['Echo', /Echo.*#1.*Atlas.*On deck/, null],
] as const)('previews both positions before exchanging %s with the first star', async (id, preview, displaced) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, priorities))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(4, priorities.map(entry =>
      entry.id === id ? project(id, 0) : entry.id === 'Atlas' ? project('Atlas', displaced) : entry)))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  render(<ProjectsHome onOpen={open} />)
  const release = pointAt(await screen.findByRole('button', { name: id }), screen.getByText('Atlas'))
  expect(screen.getByRole('status')).toHaveTextContent(preview)
  expect(fetch).toHaveBeenCalledTimes(1)
  release()
  const stars = within(screen.getByRole('region', { name: 'In focus' }))
  await waitFor(() => expect(stars.getByRole('button', { name: id })).toHaveFocus())
  expect(open).not.toHaveBeenCalled()
  expect(fetch.mock.calls[1][0]).toBe(projectChoiceUrls(id).choices)
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action: 'exchange', target_id: 'Atlas', expected_revision: 3 })
})

it('cancels with Escape or an outside release without opening the project or saving', async () => {
  const fetch = vi.fn(async () => response(3, priorities))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  render(<ProjectsHome onOpen={open} />)
  const atlas = await screen.findByRole('button', { name: 'Atlas' })
  const release = pointAt(atlas, screen.getByText('On deck'))
  expect(screen.getByRole('status')).toHaveTextContent(/Atlas.*On deck/)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('status')).toBeNull()
  release()
  fireEvent.pointerDown(atlas, { pointerId: 2, isPrimary: true, button: 0 })
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.pointerUp(atlas, { pointerId: 2 })
  fireEvent.click(atlas, { detail: 1 })
  pointAt(atlas, screen.getByText('Delta'))(document.body)
  expect(screen.queryByRole('status')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(atlas)
  expect(open).toHaveBeenCalledOnce()
})

it('inserts from a filtered All projects drawer using the full active order', async () => {
  installDialogStub()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, priorities))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(4, [...priorities.slice(0, 4), project('Echo', 4), project('Delta', 5)]))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'All projects' }))
  const drawer = within(screen.getByRole('dialog'))
  fireEvent.change(drawer.getByRole('searchbox'), { target: { value: 'Echo' } })
  fireEvent.click(drawer.getByRole('button', { name: 'Options for Echo' }))
  fireEvent.change(drawer.getByRole('combobox', { name: /Destination rank/ }), { target: { value: '4' } })
  fireEvent.click(drawer.getByRole('button', { name: /Insert before Delta/ }))
  await waitFor(() => expect(drawer.getByRole('button', { name: 'Echo' })).toHaveFocus())
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action: 'insert', target_id: 'Delta', expected_revision: 3 })
  expect(drawer.getByRole('combobox')).toHaveValue('0')
})

it('swaps ranks from the keyboard and restores focus to the options trigger', async () => {
  installDialogStub()
  const user = userEvent.setup()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, priorities))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(4, [project('Delta', 0), ...priorities.slice(1, 4), project('Atlas', 4), project('Echo', null)]))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  const trigger = await screen.findByRole('button', { name: 'Options for Atlas' })
  trigger.focus()
  await user.keyboard('{Enter}')
  const drawer = within(screen.getByRole('dialog'))
  await user.selectOptions(drawer.getByRole('combobox'), '4')
  expect(drawer.getByRole('status')).toHaveTextContent(/Atlas.*#4.*Delta.*#1/)
  await user.tab()
  expect(drawer.getByRole('button', { name: 'Swap ranks' })).toHaveFocus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(drawer.getByRole('button', { name: 'Atlas' })).toHaveFocus())
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({ action: 'exchange', target_id: 'Delta' })
  fireEvent.click(drawer.getByRole('button', { name: 'Close' }))
  expect(screen.getByRole('button', { name: 'Options for Atlas' })).toHaveFocus()
})

it.each([
  ['Atlas', 'On deck', 'leave', null],
  ['Echo', 'In focus', 'enter', 5],
] as const)('moves %s across the focus boundary with one edit', async (id, label, action, position) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(7, priorities))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(8, priorities.map(entry => entry.id === id ? project(id, position) : entry)))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  const release = pointAt(await screen.findByRole('button', { name: id }), screen.getByRole('heading', { name: label }))
  expect(screen.getByRole('status')).toHaveTextContent(position ? /Echo.*#5/ : /Atlas.*On deck/)
  release()
  await waitFor(() => expect(screen.getByRole('button', { name: id })).toHaveFocus())
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1)
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action, expected_revision: 7 })
})

it('follows the latest pointer or keyboard input across stars', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(1, [project('Alpha', 0), project('Beta', 1)])))
  const user = userEvent.setup()
  render(<ProjectsHome onOpen={vi.fn()} />)
  const first = await screen.findByRole('button', { name: 'Alpha' })
  const second = screen.getByRole('button', { name: 'Beta' })
  first.focus()
  await user.hover(second)
  expect(within(second.closest('article')!).getByRole('button', { name: 'Open Desk' })).toBeVisible()
  expect(first).toHaveFocus()
  await user.tab()
  expect(within(first.closest('article')!).getByRole('button', { name: 'Open Desk' })).toBeVisible()
})

it('shows same-mode confirmed totals independently of partial caches and dismisses the card by keyboard', async () => {
  const portfolio = portfolioFixture()
  const repo = portfolio.projects[0].repositories[0]
  repo.open_work = {
    issue: { items: [], coverage: { ...repo, cached_count: 15, confirmed_count: 2 } },
    pull_request: { items: [], coverage: { ...repo, status: 'complete', cached_count: 4, confirmed_count: 4 } },
  }
  const entry = project('project-a', 0)
  vi.stubGlobal('fetch', vi.fn(async () => response(1, [entry], 'demo')))
  const onHalo = vi.fn()
  const onOpen = vi.fn()
  const user = userEvent.setup()
  const view = render(<ProjectsHome portfolio={portfolio} onHalo={onHalo} onOpen={onOpen} />)
  const star = await screen.findByRole('button', { name: entry.name })
  await user.hover(star)
  expect(screen.getByText(/Issues 2 .*incomplete/)).toBeVisible()
  expect(screen.getByText('PRs 4')).toBeVisible()
  expect(onHalo).toHaveBeenCalledWith(expect.any(HTMLElement))
  await user.unhover(star)
  expect(onHalo).toHaveBeenLastCalledWith(null)
  screen.getByRole('button', { name: 'Settings' }).focus()
  await user.tab()
  expect(star).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Ask Lynx' })).toBeEnabled()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('button', { name: 'Open Desk' })).toBeNull()
  expect(star).toHaveFocus()
  view.rerender(<ProjectsHome portfolio={{ ...portfolio, mode: 'production' }} onOpen={onOpen} />)
  await user.tab()
  expect(screen.getByText(/PRs unknown/)).toBeVisible()
  await user.tab()
  expect(screen.getByRole('button', { name: 'Open Desk' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onOpen.mock.calls[0][0]).toMatchObject({ kind: 'project', projectId: entry.id })
})
