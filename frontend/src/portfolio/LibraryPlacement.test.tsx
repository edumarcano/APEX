import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { LibraryDropTarget, LibraryPlacement } from './LibraryPlacement'

const originalHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  vi.unstubAllGlobals()
  if (originalHit) Object.defineProperty(document, 'elementFromPoint', originalHit)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})

const pointer = { pointerId: 1, button: 0, isPrimary: true, clientX: 900, clientY: 100 }
const destination = { ...pointer, clientX: 320 }

function setup(wide = true) {
  const onPlace = vi.fn()
  const content = (disabled = false, place = onPlace) => <section className="project-desk">
    <section aria-label="Desk objects" className="desk-surface" />
    <section className="desk-library" aria-label="Library">
      <LibraryPlacement placed={false} disabled={disabled} onPlace={place} />
      <LibraryDropTarget />
    </section>
  </section>
  const view = render(content())
  const button = screen.getByRole('button')
  // Supply the layout, pointer capture and hit testing missing from jsdom.
  vi.stubGlobal('matchMedia', () => ({ matches: wide }))
  button.setPointerCapture = vi.fn()
  screen.getByRole('region', { name: 'Desk objects' }).getBoundingClientRect = () => new DOMRect(0, 50, 640, 400)
  screen.getByRole('region', { name: 'Library' }).getBoundingClientRect = () => new DOMRect(640, 0, 512, 700)
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true, value: (x: number) => x === destination.clientX ? screen.getByRole('status') : button,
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

it('previews a drop inside the Library and commits once despite the following pointer click', () => {
  const { drag, release, onPlace } = setup()
  drag()
  expect(screen.getByRole('region', { name: 'Library' })).toContainElement(screen.getByRole('status'))
  expect(onPlace).not.toHaveBeenCalled()
  release()
  expect(onPlace).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).toBeNull()
})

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
