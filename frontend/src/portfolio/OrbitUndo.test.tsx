import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { ProjectsHome } from './ProjectsHome'
import { projectChoiceUrls } from './projectChoices'

afterEach(() => vi.unstubAllGlobals())

function home(revision: number, position: number | null, mode = 'sandbox') {
  return Response.json({ revision, mode, projects: [{
    id: 'atlas', name: 'Atlas', focus: 'active', shortlist_position: position,
    start_here: null, waiting: null, waiting_reference: null, next_up: null,
  }] })
}

async function leave(revision: number, open = vi.fn()) {
  installDialogStub()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(home(7, 12))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(home(revision, null))
  vi.stubGlobal('fetch', fetch)
  const view = render(<ProjectsHome onOpen={open} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Options for Atlas' }))
  fireEvent.click(screen.getByRole('button', { name: 'Leave focus' }))
  await screen.findByRole('button', { name: 'Bring into focus' })
  return { fetch, view }
}

it('restores the saved slot even when the visible rank was first', async () => {
  const { fetch } = await leave(8)
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(home(9, 12))
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByRole('button', { name: 'Leave focus' })
  const [url, init] = fetch.mock.calls[3]
  expect(url).toBe(projectChoiceUrls('atlas').choices)
  expect(init?.headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'sandbox' })
  expect(JSON.parse(String(init?.body))).toEqual({ action: 'restore', position: 12, expected_revision: 8 })
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('withholds Undo when another edit lands before the confirmation read', async () => {
  await leave(9)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('discards a saved focus Undo after returning to a different mode at the same revision', async () => {
  const open = vi.fn()
  const { fetch, view } = await leave(8, open)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Atlas' }))
  view.unmount()
  fetch.mockResolvedValueOnce(home(8, null, 'demo'))
  render(<ProjectsHome onOpen={open} returnPosition={open.mock.calls[0][2]} />)
  await screen.findByRole('button', { name: 'All projects' })
  await screen.findByRole('button', { name: 'Atlas' })
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it.each([8, 9])('revalidates Undo after returning from detail at revision %i', async revision => {
  const open = vi.fn()
  const { fetch, view } = await leave(8, open)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Atlas' }))
  view.unmount()
  fetch.mockResolvedValueOnce(home(revision, null))
  render(<ProjectsHome onOpen={open} returnPosition={open.mock.calls[0][2]} />)
  await screen.findByRole('dialog')
  expect(!!screen.queryByRole('button', { name: 'Undo' })).toBe(revision === 8)
})

it('reloads a conflicting Undo once and shows the winning choice without retrying the write', async () => {
  const { fetch } = await leave(8)
  fetch.mockResolvedValueOnce(new Response(null, { status: 409 })).mockResolvedValueOnce(home(9, 2))
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
  expect(await screen.findByRole('alert')).toHaveFocus()
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave focus' })).toBeEnabled()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})
