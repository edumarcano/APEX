import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ProjectHistory } from './ProjectHistory'
import { useThoughtDrafts } from './useThoughtDrafts'
import { historyClock, workspaceClient, type Moment } from './workspaceData'

it('keeps active visits together and separates idle and returning visits', () => {
  vi.useFakeTimers()
  try {
    const clock = historyClock()
    clock.begin()
    const first = clock.stamp('/save')
    vi.advanceTimersByTime(1700000)
    clock.activity()
    vi.advanceTimersByTime(1700000)
    expect(clock.stamp('/save')).toBe(first)
    vi.advanceTimersByTime(1800000)
    const next = clock.stamp('/save')
    expect(next).not.toBe(first)
    clock.begin()
    expect(clock.stamp('/save')).not.toBe(next)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps project writing selected while capturing from a trace', async () => {
  const client = workspaceClient('production', vi.fn())
  vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  await act(async () => {
    result.current('p').start('unfinished')
  })
  await act(async () => {
    result.current('p', true).start('from history')
  })
  expect(result.current('p').active?.draft.text).toBe('unfinished')
  expect(result.current('p', true).active?.draft.context).toBe('history')
  expect(result.current('p').others).toHaveLength(0)
})

it('traces only connected rows chronologically and returns to the expanded release', async () => {
  const client = workspaceClient('production', vi.fn())
  const row = (node: string, day: number, links: string[] = []): Moment => ({
    node,
    event: node,
    title: node,
    kind: 'Change',
    visit: null,
    links,
    actions: [],
    versions: [],
    at: new Date(Date.UTC(2026, 1, day)).toISOString(),
  })
  vi.spyOn(client, 'history').mockResolvedValue([
    row('thought:question', 1, ['reference:source']),
    row('thought:other', 2),
    row('reference:source', 3, ['item:release']),
    row('item:release', 4),
  ])
  render(<ProjectHistory client={client} id="p" notes={[]} />)
  const titles = () => screen.getAllByRole('button', { name: /Change/ }).map((b) => b.textContent)
  fireEvent.click(await screen.findByRole('button', { name: /item:release/ }))
  const before = titles()
  fireEvent.click(screen.getByRole('button', { name: /Trace this idea/ }))
  expect(titles()).toEqual([before[3], before[1], before[0]])
  fireEvent.click(screen.getByRole('button', { name: /All history/ }))
  expect(screen.getByRole('button', { name: /item:release/ })).toHaveAttribute('aria-expanded', 'true')
  expect(titles()).toEqual(before)
  fireEvent.click(screen.getByRole('button', { name: /Newest first/ }))
  expect(titles()).toEqual(before.reverse())
})
