import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectNotion } from './ProjectNotion'
import { isNotionUrl } from './notion'
import { ProjectReferences } from './ProjectReferences'
import { projectChoiceUrls } from './projectChoices'

const source = { generation: 'c'.repeat(32), id: 'a'.repeat(32), title: 'Research', url: 'https://www.notion.so/' + 'a'.repeat(32) }
const note = { id: 'b'.repeat(32), title: 'Reading', url: 'https://www.notion.so/' + 'b'.repeat(32),
  preview: '<b>Review</b>', version: 'v1' }
const empty = { configured: true, source: null, last_success_at: null, status: 'unlinked', notes: [], truncated: false }
const mapped = { ...empty, source, status: 'ready' }
const ready = { ...mapped, last_success_at: '2026-11-03T13:00:00Z', notes: [note] }
const refs = { revision: 0, start_here_id: null, references: [] }
const { notion } = projectChoiceUrls('sample')
const button = (name: string) => screen.findByRole('button', { name })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(snapshot: unknown, mode: 'production' | 'sandbox' | 'demo' = 'sandbox') {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(refs))
    .mockResolvedValueOnce(Response.json(snapshot))
  vi.stubGlobal('fetch', fetch)
  const view = render(<ProjectReferences mode={mode} projectId="sample" onBack={vi.fn()} onPin={vi.fn()}
    linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: () => ({}) }} />)
  const summary = await screen.findByText('Notion notes')
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(summary)
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(notion, expect.objectContaining({
    headers: expect.objectContaining({ 'X-APEX-Portfolio-Mode': mode }),
  })))
  return { fetch, view }
}

it('maps locally, reads only on refresh and submits the displayed version for each decision', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const { fetch } = await open(empty)
  const page = await screen.findByLabelText('Parent page URL')
  fireEvent.change(page, { target: { value: source.url.replace('notion.so', 'notion.so.example.org') } })
  fireEvent.click(await button('Connect page'))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(2)
  fetch.mockResolvedValueOnce(Response.json(mapped))
  fireEvent.change(page, { target: { value: source.url } })
  fireEvent.click(await button('Connect page'))
  const refresh = await button('Refresh notes')
  expect(fetch).toHaveBeenLastCalledWith(notion, expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ page_url: source.url }),
  }))
  fetch.mockResolvedValueOnce(Response.json(ready))
  fireEvent.click(refresh)
  expect(await screen.findByText(note.preview)).toBeVisible()
  expect(timeout).toHaveBeenCalledWith(30_000)
  expect(fetch).toHaveBeenLastCalledWith(notion + '/refresh', expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ 'X-APEX-Notion-Generation': source.generation }),
  }))
  fetch.mockResolvedValueOnce(Response.json({ ...ready, notes: [] }))
  fireEvent.click(await button('Dismiss'))
  await waitFor(() => expect(screen.queryByText(note.preview)).toBeNull())
  expect(fetch).toHaveBeenLastCalledWith(notion + '/notes/' + note.id + '/dismiss',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: 'v1' }) }))
  fetch.mockResolvedValueOnce(Response.json({ ...ready, notes: [{ ...note, preview: 'Updated', version: 'v2' }] }))
    .mockResolvedValueOnce(Response.json({ ...ready, notes: [] }))
    .mockResolvedValueOnce(Response.json({ ...refs, revision: 1, references: [{
      id: 'saved', project_id: 'sample', title: note.title, url: note.url, available: true,
      source: { kind: 'link', locator: note.url }, repository: null,
    }] }))
  fireEvent.click(refresh)
  await screen.findByText('Updated')
  fireEvent.click(await button('Keep'))
  expect(await button('Set as Start here')).toBeEnabled()
  expect(fetch).toHaveBeenCalledWith(notion + '/notes/' + note.id + '/keep', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ version: 'v2' }),
  }))
  fetch.mockResolvedValueOnce(Response.json(empty))
  fireEvent.click(await button('Disconnect'))
  await button('Connect page')
  expect(fetch).toHaveBeenLastCalledWith(notion, expect.objectContaining({
    method: 'DELETE', headers: expect.objectContaining({ 'X-APEX-Notion-Generation': source.generation }),
  }))
  expect(screen.getByRole('link', { name: note.title })).toHaveAttribute('href', note.url)
  expect(fetch.mock.calls.every(([, init]) => new Headers(init?.headers).get('X-APEX-Portfolio-Mode') === 'sandbox')).toBe(true)
})

it('blocks overlapping decisions and clears cached previews when access is denied', async () => {
  const { fetch } = await open(ready, 'production')
  let finish!: (response: Response) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  fireEvent.click(await button('Refresh notes'))
  expect(await button('Keep')).toBeDisabled()
  expect(await button('Disconnect')).toBeDisabled()
  await act(async () => finish(Response.json({ ...ready, status: 'denied' })))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText(note.preview)).toBeNull()
})

it('requires a local reload after a stale decision and aborts the read on exit', async () => {
  const { fetch, view } = await open(ready)
  fetch.mockResolvedValueOnce(new Response(null, { status: 409 })).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(await button('Dismiss'))
  fireEvent.click(await button('Reload saved notes'))
  expect(screen.queryByText(note.preview)).toBeNull()
  expect(fetch.mock.lastCall?.[0]).toBe(notion)
  view.unmount()
  expect(fetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true)
})

it('rejects mismatched page URLs before exposing previews or review actions', async () => {
  await open({ ...ready, notes: [{ ...note, url: source.url }] })
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText(note.preview)).toBeNull()
})

it('shows setup without requesting credentials and bounds cached text while unconfigured', async () => {
  const { fetch } = await open({ ...ready, configured: false, status: 'unconfigured',
    notes: [{ ...note, preview: 'Excerpt ' + 'x'.repeat(2000) + 'hidden tail' }] }, 'production')
  expect(await screen.findByText('APEX_NOTION_TOKEN')).toBeVisible()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(await button('Refresh notes')).toBeDisabled()
  expect(screen.getByText(/^Excerpt/)).not.toHaveTextContent('hidden tail')
  fetch.mockResolvedValueOnce(Response.json({ ...empty, configured: false }))
  fireEvent.click(await button('Disconnect'))
  await button('Connect page')
  expect(screen.queryByText(/^Excerpt/)).toBeNull()
})

it('reloads a stale mapping locally and uses its new generation even for the same page', async () => {
  const { fetch } = await open(ready)
  const generation = 'd'.repeat(32)
  fetch.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...mapped, source: { ...source, generation } }))
    .mockResolvedValueOnce(Response.json(empty))
  fireEvent.click(await button('Refresh notes'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/page/i)
  expect(screen.queryByText(note.preview)).toBeNull()
  fireEvent.click(await button('Reload saved notes'))
  fireEvent.click(await button('Disconnect'))
  await button('Connect page')
  expect(fetch).toHaveBeenLastCalledWith(notion, expect.objectContaining({
    method: 'DELETE', headers: expect.objectContaining({ 'X-APEX-Notion-Generation': generation }),
  }))
})

it('blocks actions when the saved page has no generation', async () => {
  await open({ ...ready, source: { ...source, generation: undefined } })
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
})

it.each(['sandbox', 'demo'] as const)('explains sample notes in %s', async mode => {
  await open(empty, mode)
  expect(await screen.findByText(/sample notes/i)).toBeVisible()
  expect(screen.queryByText(/share the parent/i)).toBeNull()
})

it('accepts shared page links and rejects unsupported hosts, raw ports, separators and partial UUIDs', () => {
  expect(isNotionUrl('https://team-1.notion.site/path/Review-12345678-1234-1234-1234-123456789abc/?x=1')).toBe(true)
  for (const host of ['team.notion.so', 'a.b.notion.site', '-team.notion.site', 'notion.so:443']) {
    expect(isNotionUrl('https://' + host + '/' + source.id)).toBe(false)
  }
  expect(isNotionUrl('https://notion.so/12345678-' + 'a'.repeat(24))).toBe(false)
  expect(isNotionUrl('https://notion.so\\' + source.id)).toBe(false)
  expect(isNotionUrl(source.url + '?q=' + 'x'.repeat(2048))).toBe(false)
})

it('filters pending notes locally and keeps the selected duplicate with its own version', async () => {
  const second = { ...note, id: 'd'.repeat(32), url: 'https://www.notion.so/' + 'd'.repeat(32),
    preview: 'Atlas notes', version: 'v2' }
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ ...ready, notes: [note, second] }))
    .mockResolvedValueOnce(Response.json(ready))
  vi.stubGlobal('fetch', fetch)
  const props = { url: notion, mode: 'demo' as const, blocked: false, onBack: vi.fn(), onKeeping: vi.fn(), onKept: vi.fn() }
  const view = render(<ProjectNotion {...props} search="reading" />)
  const panel = screen.getByRole('region', { name: 'Notion notes' })
  const groups = await within(panel).findAllByRole('group', { name: /Reading/ })
  expect(groups[0].getAttribute('aria-label')).not.toEqual(groups[1].getAttribute('aria-label'))
  view.rerender(<ProjectNotion {...props} search="missing" />)
  expect(screen.queryByRole('group')).toBeNull()
  expect(await button('Refresh notes')).toBeEnabled()
  view.rerender(<ProjectNotion {...props} search=" ATLAS " />)
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(within(screen.getByRole('group')).getByRole('button', { name: 'Keep' }))
  await waitFor(() => expect(props.onKept).toHaveBeenCalledOnce())
  expect(fetch).toHaveBeenLastCalledWith(notion + '/notes/' + second.id + '/keep',
    expect.objectContaining({ body: JSON.stringify({ version: second.version }) }))
})
