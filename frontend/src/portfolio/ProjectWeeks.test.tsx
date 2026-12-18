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

it('reaches partial and quiet weeks by keyboard and inspects the correct PR event', async () => {
  const user = userEvent.setup()
  const props = setup()
  render(<ProjectWeeks {...props} />)
  const timeline = screen.getByRole('region', { name: /timeline/i })
  timeline.focus()
  await user.keyboard('{End}')
  expect(screen.getByRole('region', { name: props.weeks[0].label })).toHaveFocus()
  await user.keyboard('{Home}{ArrowRight}')
  expect(screen.getByRole('region', { name: props.weeks.at(-2)!.label })).toHaveFocus()
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
  expect(props.onInspect).toHaveBeenCalledWith(props.marks.find(mark => mark.label === 'PR opened'))
  await user.keyboard('{ArrowUp}')
  expect(screen.getByRole('button', { name: /PR merged/ })).toHaveFocus()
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
  const [opened, merged, release] = props.marks
  merged.item.routine = true
  const view = render(<ProjectWeeks {...props} />)
  expect(props.onOrder).toHaveBeenCalledWith([release.id])
  view.rerender(<ProjectWeeks {...props} marks={[...props.marks]} />)
  expect(props.onOrder).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByText(/maintenance/))
  expect(props.onOrder).toHaveBeenLastCalledWith([release.id, merged.id, opened.id])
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
