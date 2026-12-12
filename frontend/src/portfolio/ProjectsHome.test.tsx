import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { ProjectsHome } from './ProjectsHome'
import { projectChoiceUrls, projectsHomeUrl, type ProjectHomeEntry } from './projectChoices'

afterEach(() => vi.unstubAllGlobals())

it('restores the seventh priority after a detail visit without counting paused ranks', async () => {
  const entries = Array.from({ length: 8 }, (_, index) => ({ ...project(`p${index}`, index), name: `Priority ${index}` }))
  entries[2].focus = 'paused'
  vi.stubGlobal('fetch', vi.fn(async () => response(7, [...entries].reverse())))
  const open = vi.fn()
  const home = render(<ProjectsHome onOpen={open} />)
  const stars = within(await screen.findByRole('region', { name: 'In focus' }))
  expect(stars.getAllByRole('article')).toHaveLength(3)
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
    project('Beacon', 1), { ...project('Atlas', 0), focus: 'paused' },
  ]))
  vi.stubGlobal('fetch', fetch)
  const open = vi.fn()
  render(<ProjectsHome onOpen={open} />)
  fireEvent.click(await screen.findByRole('button', { name: /All projects/i }))
  const drawer = within(screen.getByRole('dialog'))
  fireEvent.change(drawer.getByRole('searchbox'), { target: { value: 'tLa' } })
  expect(drawer.queryByRole('button', { name: 'Beacon' })).toBeNull()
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
