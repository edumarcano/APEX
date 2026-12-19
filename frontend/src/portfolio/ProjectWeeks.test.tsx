import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { portfolioFixture } from '../test/portfolioFixture'
import { projectMarks, timelineWeeks } from './data'
import { ProjectWeeks } from './ProjectWeeks'

function setup() {
  const { projects: [project], window_start: start, window_end: end } = portfolioFixture()
  return {
    project, marks: projectMarks(project, start, end), weeks: timelineWeeks(start, end),
    pinCounts: new Map<string, number>(), hidden: false, selectedId: null, session: {},
    onInspect: vi.fn(), onOrder: vi.fn(),
  }
}

it('skips quiet weeks, keeps calendar headings and inspects the terminal event by keyboard', async () => {
  const user = userEvent.setup()
  const props = setup()
  const [opened, merged, release] = props.marks
  const view = render(<ProjectWeeks {...props} />)
  const week = screen.getByRole('button', { name: /two weeks ago/i })
  expect(screen.getAllByRole('heading')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /PR opened/ })).toBeNull()
  const row = screen.getByRole('button', { name: /PR merged/ })
  expect(Array.from(row.querySelectorAll('time'), time => time.dateTime)).toEqual([opened.at, merged.at])
  screen.getByRole('region', { name: /timeline/i }).focus()
  await user.keyboard('{End}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
  expect(props.onInspect).toHaveBeenCalledWith(merged)
  await user.keyboard('{ArrowUp}')
  expect(screen.getByRole('button', { name: /Editor release/ })).toHaveFocus()
  await user.click(week)
  expect(props.onOrder).toHaveBeenLastCalledWith([])
  view.unmount()
  render(<ProjectWeeks {...props} />)
  expect(screen.queryByRole('button', { name: /PR merged/ })).toBeNull()
  await user.click(screen.getByRole('button', { name: /two weeks ago/i }))
  expect(props.onOrder).toHaveBeenLastCalledWith([release.id, merged.id])
})

it('combines same-week closes but keeps both events across a local Monday boundary', async () => {
  const props = setup()
  const [opened, merged] = props.marks
  const closed = { ...merged, label: 'PR closed' }
  const view = render(<ProjectWeeks {...props} marks={[opened, closed]} />)
  expect(props.onOrder).toHaveBeenLastCalledWith([closed.id])
  expect(screen.getByRole('button', { name: /PR closed/ }).querySelectorAll('time')).toHaveLength(2)
  const monday = props.weeks.at(-3)!.start
  view.rerender(<ProjectWeeks {...props} marks={[
    { ...opened, at: new Date(monday - 1).toISOString() }, { ...closed, at: new Date(monday).toISOString() },
  ]} />)
  expect(props.onOrder).toHaveBeenLastCalledWith([closed.id, opened.id])
  screen.getByRole('region', { name: /timeline/i }).focus()
  await userEvent.keyboard('{Home}{ArrowRight}')
  expect(screen.getByRole('region', { name: props.weeks.at(-4)!.label })).toHaveFocus()
})

it('keeps an oldest-boundary prerelease visible and replaces an entirely quiet window with one message', () => {
  const props = setup()
  const { window_start: start, window_end: end } = portfolioFixture()
  const release = { ...props.project.items[1], published_at: start, prerelease: true }
  const marks = projectMarks({ ...props.project, items: [release] }, start, end)
  const view = render(<ProjectWeeks {...props} marks={marks} />)
  const oldest = screen.getByRole('region', { name: props.weeks[0].label })
  expect(oldest).toContainElement(screen.getByRole('button', { name: /prerelease/i }))
  view.rerender(<ProjectWeeks {...props} marks={[]} />)
  expect(screen.queryByRole('heading')).toBeNull()
  expect(screen.getByText(/no observed activity/i)).toBeVisible()
  expect(props.onOrder).toHaveBeenLastCalledWith([])
})

it('reports only visible events, retains maintenance details and promotes pinned routine work', async () => {
  const props = setup()
  const [, merged, release] = props.marks
  merged.item.routine = true
  const view = render(<ProjectWeeks {...props} />)
  expect(props.onOrder).toHaveBeenCalledWith([release.id])
  view.rerender(<ProjectWeeks {...props} marks={[...props.marks]} />)
  expect(props.onOrder).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByText(/maintenance/))
  expect(props.onOrder).toHaveBeenLastCalledWith([release.id, merged.id])
  view.unmount()
  const returned = render(<ProjectWeeks {...props} />)
  expect(screen.getByRole('button', { name: /PR merged/ })).toBeVisible()
  returned.rerender(<ProjectWeeks {...props} pinCounts={new Map([[merged.item.id, 1]])} />)
  expect(screen.queryByText(/maintenance/)).toBeNull()
  expect(screen.getByRole('button', { name: /PR merged.*1 pin/i })).toBeVisible()
})

it('restores both scroll axes after inspection, Feed and remount', () => {
  const props = setup()
  const view = render(<ProjectWeeks {...props} />)
  const timeline = screen.getByRole('region', { name: /timeline/i })
  fireEvent.scroll(timeline, { target: { scrollLeft: 124, scrollTop: 73 } })
  const button = screen.getByRole('button', { name: /PR merged/ })
  button.scrollIntoView = vi.fn()
  fireEvent.click(button)
  view.rerender(<ProjectWeeks {...props} selectedId={props.onInspect.mock.calls[0][0].id} />)
  expect(button.scrollIntoView).toHaveBeenCalled()
  fireEvent.scroll(timeline, { target: { scrollLeft: 380, scrollTop: 10 } })
  view.rerender(<ProjectWeeks {...props} />)
  expect(timeline).toMatchObject({ scrollLeft: 124, scrollTop: 73 })
  view.rerender(<ProjectWeeks {...props} hidden />)
  fireEvent.scroll(timeline, { target: { scrollLeft: 0, scrollTop: 0 } })
  view.rerender(<ProjectWeeks {...props} />)
  expect(timeline).toMatchObject({ scrollLeft: 124, scrollTop: 73 })
  view.unmount()
  render(<ProjectWeeks {...props} />)
  expect(screen.getByRole('region', { name: /timeline/i })).toMatchObject({ scrollLeft: 124, scrollTop: 73 })
})
