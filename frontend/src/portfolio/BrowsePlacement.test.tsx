import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { BrowsePlacement } from './BrowsePlacement'
import { DeskSurface } from './DeskSurface'
import type { ProjectReference } from './projectChoices'

it('shows the insertion point before committing and suppresses the captured click after Escape or drop', () => {
  const items: ProjectReference[] = [{
    id: 'saved', project_id: 'one', title: 'Guide', available: true, source: { kind: 'pin', pin_id: 'pin' },
    repository: null, url: null,
  }]
  const onPlace = vi.fn()
  render(<div data-browse-workspace="">
    <DeskSurface items={items} startHereId={null} waiting={null} busy={false} onAssign={vi.fn()}
      onChange={vi.fn()} renderOpen={item => item.title} locateId={null} />
    <section className="project-browse">
      <BrowsePlacement items={items} title="Plan" disabled={false} onPlace={onPlace} />
      <div hidden data-browse-preview="" role="status" />
    </section>
  </div>)
  const button = screen.getByRole('button', { name: /Add to focus/ })
  const guide = screen.getByText('Guide')
  button.setPointerCapture = vi.fn()
  screen.getByRole('region').getBoundingClientRect = () => new DOMRect(0, 0, 400, 400)
  guide.closest('li')!.getBoundingClientRect = () => new DOMRect(0, 0, 400, 100)
  const prior = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => guide })
  const pointer = { pointerId: 2, isPrimary: true, button: 0, clientX: 80, clientY: 10 }
  try {
    for (const cancel of [true, false]) {
      fireEvent.pointerDown(button, { ...pointer, clientX: 700 })
      fireEvent.pointerMove(button, pointer)
      expect(screen.getByRole('status')).toHaveTextContent(/before Guide/)
      expect(onPlace).not.toHaveBeenCalled()
      if (cancel) expect(fireEvent.keyDown(button, { key: 'Escape' })).toBe(false)
      fireEvent.pointerUp(button, pointer)
      fireEvent.click(button, { detail: 1 })
      if (cancel) expect(onPlace).not.toHaveBeenCalled()
    }
    expect(onPlace).toHaveBeenCalledExactlyOnceWith('saved')
    fireEvent.click(button, { detail: 0 })
    expect(onPlace).toHaveBeenLastCalledWith()
    expect(onPlace).toHaveBeenCalledTimes(2)
  } finally {
    if (prior) Object.defineProperty(document, 'elementFromPoint', prior)
    else Reflect.deleteProperty(document, 'elementFromPoint')
  }
})
