import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { installDialogStub } from '../test/portfolioFixture'
import { LibraryDrawer } from './LibraryDrawer'
import { useThoughtDrafts } from './useThoughtDrafts'
import { workspaceClient } from './workspaceData'
import type { ProjectReference } from './projectChoices'
import { fromReference, type Source } from './workspaceSources'

afterEach(() => vi.unstubAllGlobals())

const alias: ProjectReference = {
  id: 'card',
  project_id: 'ocean',
  title: 'Reef',
  available: true,
  source: { kind: 'github', item_id: 'stable' },
  item_kind: 'issue',
  repository: {
    id: 'repo',
    full_name: 'org/reef',
    link: { url: 'https://github.com/org/reef', revision: 1 },
  },
  url: 'https://github.com/org/reef/issues/57',
}
const desk = { revision: 5, desk_revision: 3, items: [alias], start_here_id: 'card', waiting: null }
const page = { rows: [] as Source[], next: null, revision: 5, deskRevision: 3 }
function setup() {
  installDialogStub()
  const client = workspaceClient('production', vi.fn())
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  vi.spyOn(client.sources, 'snapshot').mockResolvedValue({ desk, references: [alias] })
  vi.spyOn(client.sources, 'page').mockResolvedValue(page)
  const props = {
    client,
    id: 'ocean',
    name: 'Ocean',
    notes: [],
    close: vi.fn(),
    refresh: vi.fn(),
    saved: vi.fn(),
    edit: vi.fn(),
  }
  return { client, result, props }
}
it('shares the GitHub item between saved aliases while removing only the chosen card', async () => {
  const api = workspaceClient('sandbox', vi.fn()).sources
  const second = { ...alias, id: 'another', title: 'Alternative' }
  const request = vi.fn().mockResolvedValue(Response.json(desk))
  vi.stubGlobal('fetch', request)
  const first = fromReference(alias),
    other = fromReference(second)
  expect(other.link).toEqual({ kind: 'item', target: 'stable' })
  expect(other.link).toEqual(first.link)
  await api.place(
    'ocean',
    { ...desk, items: [alias, second], waiting: { reference_id: second.id, reason: null } },
    other,
    second.id,
  )
  const [url, init] = request.mock.calls[0]
  expect(url).toMatch(/\/desk$/)
  expect(init.method).toBe('PUT')
  expect(JSON.parse(init.body)).toEqual({
    revision: 5,
    desk_revision: 3,
    items: ['card'],
    start_here_id: 'card',
    waiting_id: null,
  })
})
it('keeps picks local until Done and puts the stable item on the unfinished draft without a thought commit', async () => {
  const { client, result, props } = setup()
  vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const commit = vi.spyOn(client, 'commit')
  await act(async () => result.current('ocean').start('First frame'))
  const session = result.current('ocean')
  render(<LibraryDrawer {...props} session={session} draft={session.active!.draft} />)
  fireEvent.click(await screen.findByRole('button', { name: /Link to draft.*Reef/ }))
  expect(result.current('ocean').active!.draft.links).toEqual([])
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Done' })))
  expect(result.current('ocean').active!.draft).toMatchObject({
    text: 'First frame',
    links: [{ kind: 'item', target: 'stable' }],
  })
  expect(commit).not.toHaveBeenCalled()
})
it('ignores a superseded search response even when its transport returns after the latest result', async () => {
  const { client, result, props } = setup()
  let finish!: (p: typeof page) => void
  const old = new Promise<typeof page>((resolve) => {
    finish = resolve
  })
  const load = vi.mocked(client.sources.page).mockReturnValueOnce(old)
  const current = {
    ...fromReference(alias),
    saved: undefined,
    link: { kind: 'item' as const, target: 'different' },
    title: 'Latest',
  }
  load.mockResolvedValue({ ...page, rows: [current] })
  render(<LibraryDrawer {...props} session={result.current('ocean')} />)
  await waitFor(() => expect(load).toHaveBeenCalledOnce())
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Latest' } })
  expect(await screen.findByText('Latest')).toBeVisible()
  await act(async () => finish({ ...page, rows: [{ ...current, title: 'Earlier' }] }))
  expect(screen.queryByText('Earlier')).toBeNull()
  expect(screen.getByText('Latest')).toBeVisible()
})
it('invalidates the session when a Library request encounters a mode change', async () => {
  const invalidate = vi.fn()
  const api = workspaceClient('production', invalidate).sources
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 412 })))
  await expect(api.page('ocean', '', null, new AbortController().signal)).rejects.toMatchObject({
    status: 412,
  })
  expect(invalidate).toHaveBeenCalledOnce()
})
it('reads only on request and drops private text arriving after the reader closes', async () => {
  const { client, result, props } = setup()
  const locator = 'https://notion.so/' + 'a'.repeat(32)
  const ref: ProjectReference = {
    ...alias,
    source: { kind: 'link', locator },
    title: 'Field notes',
    repository: null,
    url: locator,
  }
  vi.mocked(client.sources.snapshot).mockResolvedValue({ desk, references: [ref] })
  const read = vi.spyOn(client.sources, 'notion')
  let finish!: () => void
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ title: 'Late page', blocks: [], excerpt: false })
      }),
  )
  read.mockResolvedValue({ title: 'New page', blocks: [['paragraph', 'Current text']], excerpt: true })
  render(
    <LibraryDrawer
      {...props}
      session={result.current('ocean')}
      initial={{ kind: 'reference', target: ref.id }}
    />,
  )
  const trigger = await screen.findByRole('button', { name: 'Read page from Notion' })
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(trigger)
  expect(read).toHaveBeenCalledWith('ocean', ref.id, desk.revision, expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: 'Library' }))
  expect(read.mock.calls[0][3].aborted).toBe(true)
  fireEvent.click(trigger)
  expect(await screen.findByText('Current text')).toBeVisible()
  await act(async () => finish())
  expect(screen.queryByText('Late page')).toBeNull()
  expect(screen.getByText('Excerpt')).toBeVisible()
})
