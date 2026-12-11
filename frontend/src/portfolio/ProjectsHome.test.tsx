import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectsHome } from './ProjectsHome'
import { projectChoiceUrls, projectsHomeUrl, type ProjectHomeEntry } from './projectChoices'

afterEach(() => vi.unstubAllGlobals())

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
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, [project('Beacon', 0), project('Atlas', 1), project('Cedar', null)]))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(response(4, [project('Beacon', 1), project('Atlas', 0), project('Cedar', null)]))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  const focus = await screen.findByRole('region', { name: 'In focus' })
  expect(within(focus).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['In focus', 'Beacon', 'Atlas'])
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([projectsHomeUrl])

  const atlas = within(focus).getByRole('article', { name: 'Atlas' })
  const move = within(atlas).getByRole('button', { name: 'Move up' })
  move.focus()
  fireEvent.click(move)
  await waitFor(() => expect(within(focus).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['In focus', 'Atlas', 'Beacon']))
  expect(move).toHaveFocus()
  expect(fetch.mock.calls[1][0]).toBe(projectChoiceUrls('Atlas').choices)
  expect(fetch.mock.calls[1][1]?.headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'production' })
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action: 'move_up', expected_revision: 3 })
})

it('reopens the active mode after a stale mode response without rendering the previous projects', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response(3, [project('Production Atlas', null)]))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(response(0, [project('Sandbox Beacon', null)], 'sandbox'))
  vi.stubGlobal('fetch', fetch)
  render(<ProjectsHome onOpen={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Bring into focus' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('mode changed')
  expect(screen.queryByRole('button', { name: 'Production Atlas' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reload projects' }))
  expect(await screen.findByRole('button', { name: 'Sandbox Beacon' })).toBeInTheDocument()
  expect(fetch.mock.calls[2][1]?.headers).toEqual({})
})
