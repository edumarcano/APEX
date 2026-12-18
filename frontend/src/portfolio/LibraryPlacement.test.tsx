import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { BrowsePlacement } from './BrowsePlacement'

const originalHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  if (originalHit) Object.defineProperty(document, 'elementFromPoint', originalHit)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})

const pointer = { pointerId: 1, button: 0, isPrimary: true, clientX: 900, clientY: 100 }
const destination = { ...pointer, clientX: 320 }

function setup(wide = true) {
  const onPlace = vi.fn()
  const content = (disabled = false, place = onPlace) => <section data-browse-workspace="">
    <section aria-label="Desk objects" className="desk-surface" />
    <section className="project-browse">
      <BrowsePlacement items={[]} title="Plan" disabled={disabled} onPlace={place} />
      <div hidden data-browse-preview="" role="status" />
    </section>
  </section>
  const view = render(content())
  const button = screen.getByRole('button')
  // Supply the layout, pointer capture and hit testing missing from jsdom.
  button.setPointerCapture = vi.fn()
  const desk = screen.getByRole('region', { name: 'Desk objects' })
  desk.getBoundingClientRect = () => new DOMRect(0, 50, wide ? 640 : 0, 400)
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true, value: (x: number) => x === destination.clientX ? desk : button,
  })
  function drag() {
    fireEvent.pointerDown(button, pointer)
    fireEvent.pointerMove(button, destination)
  }
  function release(at = destination) {
    fireEvent.pointerUp(button, at)
    fireEvent.click(button, { detail: 1 })
  }
  return { onPlace, button, drag, release, content, view }
}

it('consumes Escape during a drag and preserves the next keyboard activation', () => {
  const { drag, release, onPlace, button } = setup()
  drag()
  expect(fireEvent.keyDown(button, { key: 'Escape' })).toBe(false)
  release()
  expect(onPlace).not.toHaveBeenCalled()
  expect(fireEvent.keyDown(button, { key: 'Escape' })).toBe(true)
  fireEvent.click(button, { detail: 0 })
  expect(onPlace).toHaveBeenCalledTimes(1)
})

it('discards outside, cancelled, interrupted and stale drops', () => {
  const { drag, release, onPlace, button, content, view } = setup()
  drag()
  expect(screen.getByRole('status')).toBeVisible()
  release(pointer)
  drag()
  fireEvent.pointerCancel(button, pointer)
  release()
  drag()
  view.rerender(content(true))
  view.rerender(content())
  release()
  drag()
  const replacement = vi.fn()
  view.rerender(content(false, replacement))
  release()
  expect(screen.queryByRole('status')).toBeNull()
  expect(onPlace).not.toHaveBeenCalled()
  expect(replacement).not.toHaveBeenCalled()
})

it('leaves compact placement to the explicit button', () => {
  const { drag, onPlace, button } = setup(false)
  drag()
  expect(screen.queryByRole('status')).toBeNull()
  expect(onPlace).not.toHaveBeenCalled()
  fireEvent.click(button, { detail: 1 })
  expect(onPlace).toHaveBeenCalledOnce()
})
