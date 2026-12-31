import { installDialogStub } from '../test/portfolioFixture'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DueList } from './Reminders'
import { due, scheduledTime, localMinute } from './reminderTime'
import type { Thought } from './types'

const scheduled: Thought = {
  id: 't',
  text: 'Read the essay',
  project_id: 'p',
  group_id: null,
  bookmarked: true,
  decision_version: null,
  revision: 1,
  text_version: 1,
  archived: false,
  intent: 'note',
  links: [],
  scheduled_at: '2027-01-15T12:00:00Z',
  created_at: null,
  edited_at: null,
}

it('distinguishes an actual entry tomorrow from a refresh, idle time and a scheduled instant', () => {
  const visit = { ...scheduled, scheduled_at: null, next_visit_after: 'today' }
  const tomorrow = Date.parse('2027-01-02T12:00:00Z')
  expect(due(visit, tomorrow, 'today')).toBe(false)
  expect(due(visit, tomorrow)).toBe(false)
  expect(due(visit, tomorrow, 'tomorrow')).toBe(true)
  expect(due(scheduled, tomorrow, 'tomorrow')).toBe(false)
  expect(due(scheduled, Date.parse('2027-01-15T13:00:00+01:00'))).toBe(true)
})
it('rechecks overdue writing when the window wakes and hides dismissed entries', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
    const view = render(<DueList thoughts={[scheduled]} save={vi.fn()} />)
    expect(screen.queryByRole('button')).toBeNull()
    vi.setSystemTime(new Date('2027-01-16T12:00:00Z'))
    act(() => window.dispatchEvent(new Event('focus')))
    expect(screen.getByRole('button', { name: /Reminders 1/ })).toBeVisible()
    view.rerender(<DueList thoughts={[]} save={vi.fn()} />)
    expect(screen.queryByRole('button')).toBeNull()
    view.unmount()
  } finally {
    vi.useRealTimers()
  }
})
it('returns focus to the first capture action after the last General reminder closes', () => {
  installDialogStub()
  const renderHome = (thoughts: Thought[]) => (
    <main className="flight-stage">
      <DueList thoughts={thoughts} save={vi.fn()} />
      <div className="first-star"><button>Capture a thought</button></div>
    </main>
  )
  const view = render(renderHome([{ ...scheduled, project_id: null, scheduled_at: '2000-01-01T00:00:00Z' }]))
  fireEvent.click(screen.getByRole('button', { name: /Reminders 1/ }))
  screen.getByRole('button', { name: 'Dismiss' }).focus()
  view.rerender(renderHome([]))
  expect(screen.getByRole('button', { name: 'Capture a thought' })).toHaveFocus()
})

it('round trips a local minute and rejects a calendar date that silently rolls over', () => {
  const date = new Date('2027-07-05T09:13:00Z')
  expect(scheduledTime(localMinute(date))).toBe(date.toISOString())
  expect(scheduledTime('2027-02-30T09:00')).toBeNull()
})
