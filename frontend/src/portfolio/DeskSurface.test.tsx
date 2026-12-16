import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { DeskSurface } from './DeskSurface'
import type { ProjectReference } from './projectChoices'

function setup() {
  installDialogStub()
  const items: ProjectReference[] = ['Plan', 'Review', 'Notes'].map(id => ({
    id, title: id, project_id: 'atlas', available: true, url: null, repository: null,
    source: { kind: 'pin', pin_id: id },
  }))
  return {
    items, busy: false, startHereId: 'Plan', waiting: { reference_id: 'Plan', reason: 'Pending feedback' },
    onLibrary: vi.fn(), onAssign: vi.fn(), onChange: vi.fn(), locateId: null,
    renderOpen: (item: ProjectReference) => <button>{item.title}</button>,
  }
}

const button = (name: string) => screen.getByRole('button', { name })

const originalHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  if (originalHit) Object.defineProperty(document, 'elementFromPoint', originalHit)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})

function dragTo(destination: HTMLElement) {
  const source = button('Review')
  source.setPointerCapture = vi.fn()
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => destination })
  const pointer = { pointerId: 1, isPrimary: true, button: 0 }
  fireEvent.pointerDown(source, pointer)
  fireEvent.pointerMove(source, { ...pointer, clientX: 40 })
  return () => fireEvent.pointerUp(source, { ...pointer, clientX: 40 })
}

it.each(['Start here', 'Waiting'])('previews replacement before assigning %s without moving either object', role => {
  const props = setup()
  render(<DeskSurface {...props} />)
  const drop = dragTo(screen.getByRole('heading', { name: role }))
  const preview = screen.getByRole('status')
  expect(preview).toHaveTextContent('Review')
  expect(preview).toHaveTextContent('Plan')
  expect(props.onChange).not.toHaveBeenCalled()
  expect(props.onAssign).not.toHaveBeenCalled()
  drop()
  expect(props.onAssign).toHaveBeenCalledWith('Review', role === 'Waiting' ? 'waiting' : 'start_here')
  expect(props.onChange).not.toHaveBeenCalled()
})

it('cancels escaped, outside and outdated drops without applying a preview', () => {
  const props = setup()
  const desk = render(<DeskSurface {...props} />)
  const escaped = dragTo(button('Notes'))
  fireEvent.keyDown(window, { key: 'Escape' })
  escaped()
  expect(screen.queryByRole('status')).toBeNull()
  dragTo(button('Plan'))
  fireEvent.pointerCancel(button('Review'), { pointerId: 1 })
  expect(screen.queryByRole('status')).toBeNull()
  const stale = dragTo(button('Plan'))
  desk.rerender(<DeskSurface {...props} items={[...props.items].reverse()} />)
  stale()
  desk.rerender(<DeskSurface {...props} />)
  const shortened = dragTo(button('Notes'))
  desk.rerender(<DeskSurface {...props} items={props.items.slice(0, 2)} />)
  shortened()
  expect(props.onAssign).not.toHaveBeenCalled()
  expect(screen.queryByRole('status')).toBeNull()
  expect(props.onChange).not.toHaveBeenCalled()
})

it('moves to the previewed slot with drag or keyboard and keeps both assignments', async () => {
  const props = setup()
  const user = userEvent.setup()
  render(<DeskSurface {...props} locateId="Review" />)
  expect(button('Review')).toHaveFocus()
  await user.tab()
  await user.keyboard('{Enter}')
  await user.selectOptions(screen.getByRole('combobox'), '3')
  await user.click(button('Move'))
  expect(props.onChange).toHaveBeenCalledWith(['Plan', 'Notes', 'Review'], 'Plan', 'Plan')
  props.onChange.mockClear()
  const drop = dragTo(button('Notes'))
  expect(screen.getByRole('status')).toHaveTextContent('Review → #3')
  drop()
  expect(props.onChange).toHaveBeenCalledWith(['Plan', 'Notes', 'Review'], 'Plan', 'Plan')
})

it('requires confirmation to clear both roles on removal and restores focus on cancel', async () => {
  const props = setup()
  const user = userEvent.setup()
  render(<DeskSurface {...props} />)
  const actions = button('Actions for Plan')
  await user.click(actions)
  await user.click(button('Return to Library'))
  expect(screen.getByRole('dialog')).toHaveTextContent('Start here and Waiting')
  expect(button('Cancel')).toHaveFocus()
  await user.click(button('Cancel'))
  expect(actions).toHaveFocus()
  expect(props.onChange).not.toHaveBeenCalled()
  await user.click(actions)
  await user.click(button('Return to Library'))
  await user.click(button('Clear and return to Library'))
  expect(props.onChange).toHaveBeenCalledWith(['Review', 'Notes'], null, null)
})

it('moves focus to a surviving object or the Library invitation after a removal saves', () => {
  const props = { ...setup(), startHereId: null, waiting: null }
  const desk = render(<DeskSurface {...props} />)
  for (const [index, item] of props.items.entries()) {
    fireEvent.click(button('Actions for ' + item.title))
    fireEvent.click(button('Return to Library'))
    const remaining = props.items.slice(index + 1)
    desk.rerender(<DeskSurface {...props} items={remaining} />)
    expect(button(remaining[0]?.title ?? 'Open Library')).toHaveFocus()
  }
})

it('clears just the waiting reference and shows an independent reason even on an empty Desk', async () => {
  const props = setup()
  const user = userEvent.setup()
  const desk = render(<DeskSurface {...props} />)
  await user.click(button('Actions for Plan'))
  await user.click(button('Clear Waiting'))
  expect(props.onChange).toHaveBeenCalledWith(['Plan', 'Review', 'Notes'], 'Plan', null)
  desk.rerender(<DeskSurface {...props} items={[]} startHereId={null} waiting={{ ...props.waiting, reference_id: null }} />)
  const surface = within(screen.getByRole('region', { name: 'Desk objects' }))
  expect(surface.getByText(props.waiting.reason)).toBeVisible()
  await user.click(surface.getByRole('button', { name: /Library/ }))
  expect(props.onLibrary).toHaveBeenCalledOnce()
})

it('promotes Start here once while locating and moving by saved position', async () => {
  const props = { ...setup(), startHereId: 'Notes' }
  render(<DeskSurface {...props} locateId="Plan" />)
  const rows = screen.getAllByRole('listitem')
  expect(rows.map(row => within(row).getAllByRole('button')[0].textContent)).toEqual(['Notes', 'Plan', 'Review'])
  expect(button('Plan')).toHaveFocus()
  expect(within(rows[1]).getByText('Waiting')).toBeVisible()
  const user = userEvent.setup()
  await user.click(button('Actions for Notes'))
  expect(screen.getByRole('combobox')).toHaveDisplayValue('3')
  await user.selectOptions(screen.getByRole('combobox'), '2')
  await user.click(button('Move'))
  expect(props.onChange).toHaveBeenCalledWith(['Plan', 'Notes', 'Review'], 'Notes', 'Plan')
})

it('uses pin identity for status and actions and keeps both roles on a completed pin', () => {
  const props = setup()
  const pin = { ...props.items[0], source: { kind: 'pin' as const, pin_id: 'private' } }
  render(<DeskSurface {...props} items={[pin]} pinStatuses={new Map([['private', 'done']])}
    renderPinActions={id => <button>Reopen {id}</button>} />)
  const row = within(screen.getByRole('listitem'))
  expect(row.getByText('Start here')).toBeVisible()
  expect(row.getByText('Waiting')).toBeVisible()
  expect(row.getByText(/Done/)).toBeVisible()
  expect(button('Reopen private')).toBeEnabled()
})

it('offers capture only for available GitHub items and passes the cached item ID', async () => {
  const props = setup()
  const issue: ProjectReference = {
    ...props.items[1], source: { kind: 'github', item_id: 'issue-id' }, item_kind: 'issue', number: 172,
  }
  const unavailable = { ...issue, id: 'missing', title: 'Missing', available: false }
  const capture = vi.fn()
  render(<DeskSurface {...props} items={[props.items[0], issue, unavailable]} onCaptureItem={capture} />)
  await userEvent.click(screen.getByRole('button', { name: /Add private pin/ }))
  expect(capture).toHaveBeenCalledWith('issue-id')
  expect(props.onChange).not.toHaveBeenCalled()
})
