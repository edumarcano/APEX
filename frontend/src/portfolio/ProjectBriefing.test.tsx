import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { ProjectsHome } from './ProjectsHome'
import { projectChoiceUrls } from './projectChoices'

installDialogStub()
afterEach(() => vi.unstubAllGlobals())

const project = { id: 'atlas', name: 'Atlas', focus: 'active', shortlist_position: null,
  waiting: null, waiting_reference: null, start_here: null, next_up: null }
const url = projectChoiceUrls(project.id).briefing
const sources = Array.from({ length: 7 }, (_, i) => ({
  key: String(i), title: 'Task ' + i, remote: i === 0, kind: i === 0 ? 'github' : 'pin',
  location: i === 0 ? 'https://github.com/example/atlas/issues/7' : null,
}))
const preview = {
  token: 'opaque',
  model: { display_name: 'Example', model_id: 'example-v1', provider: 'Sample provider', available: true, reason: null },
  sources: [{ id: 'S1', title: 'Task 0', kind: 'github', excerpt: 'First line\n  Second', url: null }],
}
const button = (name: string) => screen.getByRole('button', { name })

async function open() {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ revision: 1, mode: 'production', projects: [project] }))
    .mockResolvedValueOnce(Response.json({ sources }))
  vi.stubGlobal('fetch', fetch)
  const home = render(<ProjectsHome onOpen={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Brief me' }))
  const issue = await screen.findByRole('checkbox', { name: /Task 0.*remote/ })
  return { fetch, issue, ...home }
}

async function review() {
  const home = await open()
  home.fetch.mockResolvedValueOnce(Response.json(preview))
  fireEvent.click(home.issue)
  fireEvent.click(button('Preview'))
  await screen.findByRole('button', { name: 'Generate' })
  return home
}

it('requires a bounded explicit selection, then sends only the reviewed token and navigates to the excerpt', async () => {
  const { fetch } = await open()
  expect(screen.getByRole('checkbox', { name: /atlas\/issues\/7/ })).toBeVisible()
  expect(button('Preview')).toBeDisabled()
  const boxes = screen.getAllByRole('checkbox')
  boxes.slice(0, 6).forEach(box => fireEvent.click(box))
  expect(boxes[6]).toBeDisabled()
  boxes.slice(1, 6).forEach(box => fireEvent.click(box))
  expect(boxes[6]).toBeEnabled()
  fetch.mockResolvedValueOnce(Response.json(preview)).mockResolvedValueOnce(Response.json({
    claims: [{ kind: 'inference', text: 'Possible delay', citations: ['S1'] }],
  }))
  fireEvent.click(button('Preview'))
  expect(await screen.findByText(/example-v1.*Sample provider/)).toBeVisible()
  expect(screen.getByText(/First line/).textContent).toBe(preview.sources[0].excerpt)
  expect(fetch.mock.calls.slice(1).map(([path]) => path)).toEqual([url + '/sources', url + '/preview'])
  fireEvent.click(button('Generate'))
  fireEvent.click(await screen.findByRole('button', { name: /Show evidence S1/ }))
  expect(screen.getByRole('heading', { name: /S1.*Task 0/ })).toHaveFocus()
  expect(screen.getByText('Inference')).toBeVisible()
  expect(fetch.mock.calls[3][0]).toBe(url + '/generate')
  expect(fetch.mock.calls.slice(2).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ keys: ['0'] }, { token: preview.token }])
  for (const [, init] of fetch.mock.calls.slice(1)) expect(init?.headers).toMatchObject({ 'X-APEX-Portfolio-Mode': 'production' })
  fireEvent.click(button('Close'))
  expect(button('Brief me')).toHaveFocus()
  expect(screen.queryByText(/Possible delay/)).toBeNull()
})

it.each([409, 503, 200])('keeps evidence and retires the token for stale, unavailable or uncited responses (%i)', async status => {
  const { fetch } = await review()
  fetch.mockResolvedValueOnce(Response.json({ claims: [{ kind: 'recorded', text: 'Invalid', citations: ['S2'] }] }, { status }))
  fireEvent.click(button('Generate'))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText(/Invalid/)).toBeNull()
  expect(screen.getByText(/First line/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull()
  expect(button('Preview again')).toBeEnabled()
})

it.each(['cancel', 'unmount'])('aborts generation and cancels the server operation on %s', async action => {
  const { fetch, unmount } = await review()
  fetch.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(new Response(null, { status: 204 }))
  fireEvent.click(button('Generate'))
  if (action === 'cancel') fireEvent.click(button('Cancel'))
  else unmount()
  expect(fetch.mock.calls[3][1]?.signal?.aborted).toBe(true)
  expect(fetch).toHaveBeenLastCalledWith(url + '/cancel', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: preview.token }),
    headers: expect.objectContaining({ 'X-APEX-Portfolio-Mode': 'production' }),
  }))
})

it('retires evidence on mode change and reopens Projects without the previous mode', async () => {
  const { fetch } = await review()
  fetch.mockResolvedValueOnce(new Response(null, { status: 412 }))
    .mockResolvedValueOnce(Response.json({ revision: 0, mode: 'demo', projects: [] }))
  fireEvent.click(button('Generate'))
  const reload = await screen.findByRole('button', { name: 'Reload projects' })
  expect(screen.queryByText(/First line/)).toBeNull()
  fireEvent.click(reload)
  expect(await screen.findByText(/Synthetic demo/)).toBeVisible()
  expect(fetch.mock.calls.at(-1)?.[1]?.headers).toEqual({})
})

it('shows unavailable model details and discards the preview when editing sources', async () => {
  const { fetch, issue } = await open()
  fetch.mockResolvedValueOnce(Response.json({ ...preview, model: { ...preview.model, available: false, reason: 'Offline' } }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  fireEvent.click(issue)
  fireEvent.click(button('Preview'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
  expect(button('Generate')).toBeDisabled()
  fireEvent.click(button('Change sources'))
  expect(fetch.mock.calls.at(-1)?.[0]).toBe(url + '/cancel')
  expect(screen.getByRole('checkbox', { name: /Task 0/ })).toBeChecked()
})
