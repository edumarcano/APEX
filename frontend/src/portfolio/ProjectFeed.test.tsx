import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { portfolioFixture } from '../test/portfolioFixture'
import { projectMarks } from './data'
import { ProjectFeed, type FeedSession } from './ProjectFeed'

afterEach(() => { vi.unstubAllGlobals() })

function fixture() {
  const { projects, mode, window_start, window_end } = portfolioFixture()
  const project = projects[0]
  const [merge, release] = project.items
  const marks = () => projectMarks(project, window_start, window_end)
  const session: FeedSession = {}
  const props = {
    project, mode, hidden: false, selectedId: null, pinCounts: new Map([[merge.id, 1]]),
    session, onOrder: vi.fn(), onInspect: vi.fn(), onAcknowledged: vi.fn(() => true),
    getReloadAttempt: () => 0, lastSuccessfulReload: 0, onReloadProjects: vi.fn(), reloadingProjects: false,
  }
  return { props, project, merge, release, marks }
}

function receipt(ids: string[]) {
  return Response.json({ acknowledged_item_ids: ids })
}

it('reports visible inspection order and restores the filter, disclosure and scroll after leaving Activity', () => {
  const { props, project, merge, release, marks } = fixture()
  merge.routine = true
  release.prerelease = true
  project.items.push({ ...merge, id: 'routine', title: 'Update packages' },
    { ...merge, id: 'unknown', title: 'Repair editor', routine: null, acknowledged: true },
    { ...merge, id: 'closed', title: 'Withdrawn', merged_at: null })
  const events = marks()
  const view = <ProjectFeed {...props} marks={events} />
  const { rerender, unmount } = render(view)
  const selected = events.find(mark => mark.item === release)!
  const mergedId = (id: string) => events.find(mark => mark.item.id === id && mark.label === 'PR merged')!.id
  const first = screen.getByRole('button', { name: /Prerelease/ })
  const unread = within(first).getByRole('img', { name: 'Unread' })
  expect(unread.compareDocumentPosition(first.querySelector('time')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(within(screen.getByRole('button', { name: /Repair editor/ })).queryByRole('img')).toBeNull()
  expect(first).toHaveAttribute('data-activity-event', selected.id)
  expect(props.onOrder).toHaveBeenLastCalledWith([selected.id, mergedId('unknown'), mergedId(merge.id)])
  fireEvent.click(first)
  expect(props.onInspect).toHaveBeenCalledWith(selected)
  rerender(<ProjectFeed {...props} marks={events} selectedId={selected.id} />)
  expect(first).toHaveAttribute('aria-current', 'true')
  expect(props.onOrder).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Unread' }))
  expect(props.onOrder).toHaveBeenLastCalledWith([selected.id, mergedId(merge.id)])
  fireEvent.click(screen.getByRole('button', { name: /maintenance merge/ }))
  expect(props.onOrder).toHaveBeenLastCalledWith([selected.id, mergedId(merge.id), mergedId('routine')])
  const scroller = screen.getByRole('region', { name: 'Events by day' })
  fireEvent.scroll(scroller, { target: { scrollTop: 87 } })
  unmount()
  render(view)
  expect(screen.getByRole('button', { name: 'Unread' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: /Update packages/ })).toBeVisible()
  expect(screen.getByRole('region', { name: 'Events by day' }).scrollTop).toBe(87)
})

it('excludes collapsed merges, hidden filters and already read items from explicit receipts', async () => {
  const { props, project, merge, release, marks } = fixture()
  const write = vi.fn().mockResolvedValueOnce(receipt([merge.id])).mockResolvedValueOnce(receipt(['routine']))
  vi.stubGlobal('fetch', write)
  project.items.push({ ...merge, id: 'routine', title: 'Update packages', routine: true },
    { ...merge, id: 'read', acknowledged: true })
  const { rerender } = render(<ProjectFeed {...props} marks={marks()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Merges' }))
  const button = screen.getByRole('button', { name: 'Mark shown as read' })
  rerender(<ProjectFeed {...props} marks={marks()} hidden />)
  fireEvent.click(button)
  expect(write).not.toHaveBeenCalled()
  rerender(<ProjectFeed {...props} marks={marks()} />)
  await act(async () => fireEvent.click(button))
  expect(JSON.parse(write.mock.calls[0][1].body).item_ids).toEqual([merge.id])
  merge.acknowledged = true
  rerender(<ProjectFeed {...props} marks={marks()} />)
  expect(button).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(screen.getByRole('button', { name: /maintenance merge/ }))
  await act(async () => fireEvent.click(button))
  expect(JSON.parse(write.mock.calls[1][1].body).item_ids).toEqual(['routine'])
  fireEvent.click(screen.getByRole('button', { name: 'Releases' }))
  expect(screen.getByText(release.title)).toBeVisible()
  expect(screen.queryByText(merge.title)).toBeNull()
})

it('keeps a fixed batch across Timeline and retries only unresolved IDs despite new arrivals', async () => {
  const { props, project, release, marks } = fixture()
  project.items = Array.from({ length: 101 }, (_, i) => ({ ...release, id: String(i) }))
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(complete => { resolve = complete })
  const write = vi.fn().mockReturnValueOnce(promise).mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', write)
  const { rerender } = render(<ProjectFeed {...props} marks={marks()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Mark shown as read' }))
  const batch = (index: number): string[] => JSON.parse(write.mock.calls[index][1].body).item_ids
  const first = batch(0)
  expect(first).toHaveLength(100)
  project.items.push({ ...release, id: 'arrival' })
  rerender(<ProjectFeed {...props} marks={marks()} hidden />)
  await act(async () => resolve(receipt(first.slice(1))))
  expect(props.onAcknowledged).toHaveBeenCalledWith(new Set(first.slice(1)))
  expect(batch(1)).toHaveLength(1)
  expect([...first, ...batch(1)]).not.toContain('arrival')
  rerender(<ProjectFeed {...props} marks={marks()} />)
  write.mockResolvedValueOnce(receipt([first[0], ...batch(1)]))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /Retry/ })))
  expect(new Set(batch(2))).toEqual(new Set([first[0], ...batch(1)]))
})

it('keeps failed items outside a narrower retry separate from later arrivals', async () => {
  const { props, project, merge, release, marks } = fixture()
  const write = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(receipt([release.id])).mockResolvedValueOnce(receipt([merge.id]))
  vi.stubGlobal('fetch', write)
  const { rerender } = render(<ProjectFeed {...props} marks={marks()} />)
  const button = screen.getByRole('button', { name: 'Mark shown as read' })
  await act(async () => fireEvent.click(button))
  fireEvent.click(screen.getByRole('button', { name: 'Releases' }))
  await act(async () => fireEvent.click(button))
  expect(JSON.parse(write.mock.calls[1][1].body).item_ids).toEqual([release.id])
  release.acknowledged = true
  project.items.push({ ...merge, id: 'arrival' })
  rerender(<ProjectFeed {...props} marks={marks()} />)
  fireEvent.click(screen.getByRole('button', { name: 'All events' }))
  await act(async () => fireEvent.click(button))
  expect(JSON.parse(write.mock.calls[2][1].body).item_ids).toEqual([merge.id])
})

it('distinguishes releases with the same title and publication time across repositories', () => {
  const { props, project, release, marks } = fixture()
  project.repositories.push({ ...project.repositories[0], id: 'second', full_name: 'example/second' })
  project.items.push({ ...release, id: 'other-release', repository_id: 'second' })
  render(<ProjectFeed {...props} marks={marks()} />)
  expect(screen.getByRole('button', { name: /Editor release.*example\/project-a/ })).toBeVisible()
  expect(screen.getByRole('button', { name: /Editor release.*example\/second/ })).toBeVisible()
})
