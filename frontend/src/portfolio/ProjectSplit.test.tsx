import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectSplit } from './ProjectSplit'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  vi.stubGlobal('innerWidth', 1024)
  const props = {
    main: <input aria-label="Draft" />, panel: <input aria-label="Search" />,
    busy: false, open: true, width: 48, onWidth: vi.fn(), onCompact: vi.fn(),
  }
  const view = render(<ProjectSplit {...props} />)
  const handle = screen.getByRole('separator', { name: /width/i })
  handle.setPointerCapture = vi.fn()
  handle.hasPointerCapture = vi.fn(() => true)
  handle.releasePointerCapture = vi.fn()
  return { ...view, props, handle }
}

it('preserves mounted inputs and desktop width through compact navigation and container changes', () => {
  let measure: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
  const { props, handle, rerender } = setup()
  const main = screen.getByLabelText('Draft')
  const panel = screen.getByLabelText('Search')
  fireEvent.change(panel, { target: { value: 'open issues' } })
  vi.stubGlobal('innerWidth', 700)
  fireEvent.resize(window)
  expect(props.onCompact).toHaveBeenLastCalledWith(true)
  expect(handle).not.toBeVisible()
  expect(main).not.toBeVisible()
  expect(main.closest('[inert]')).toBeTruthy()
  expect(panel).toBeVisible()
  rerender(<ProjectSplit {...props} open={false} />)
  expect(main).toBeVisible()
  expect(panel).not.toBeVisible()
  expect(panel.closest('[inert]')).toBeTruthy()
  vi.stubGlobal('innerWidth', 1024)
  const container = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(630)
  fireEvent.resize(window)
  expect(props.onCompact).toHaveBeenLastCalledWith(true)
  container.mockReturnValue(701)
  act(() => measure())
  expect(props.onCompact).toHaveBeenLastCalledWith(false)
  rerender(<ProjectSplit {...props} width={37} />)
  expect(screen.getByLabelText('Search')).toHaveValue('open issues')
  expect(handle).toHaveAttribute('aria-valuenow', '45')
  container.mockReturnValue(1024)
  act(() => measure())
  expect(handle).toHaveAttribute('aria-valuenow', '37')
  expect(props.onWidth).not.toHaveBeenCalled()
})

it('resizes the right panel by keyboard within both pane limits and resets by keyboard or pointer', () => {
  const { props, handle, rerender } = setup()
  expect(handle).toHaveAttribute('aria-orientation', 'vertical')
  expect(document.getElementById(handle.getAttribute('aria-controls')!)).toContainElement(screen.getByLabelText('Search'))
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) fireEvent.keyDown(handle, { key })
  expect(props.onWidth.mock.calls).toEqual([[49], [47], [31], [66]])
  rerender(<ProjectSplit {...props} width={55} />)
  fireEvent.keyDown(handle, { key: 'Enter' })
  expect(props.onWidth).toHaveBeenLastCalledWith(48)
  rerender(<ProjectSplit {...props} defaultWidth={37} />)
  fireEvent.doubleClick(handle)
  expect(props.onWidth).toHaveBeenLastCalledWith(37)
})

const pointer = { pointerId: 1, button: 0, isPrimary: true, clientX: 500 }

function preview(handle: HTMLElement) {
  fireEvent.pointerDown(handle, pointer)
  fireEvent.pointerMove(handle, { ...pointer, clientX: 400 })
  expect(handle).toHaveAttribute('aria-valuenow', '58')
}

it('previews only the captured pointer and commits its final position once', () => {
  const { props, handle } = setup()
  preview(handle)
  expect(handle.setPointerCapture).toHaveBeenCalledWith(1)
  fireEvent.pointerUp(handle, { ...pointer, pointerId: 2, clientX: 0 })
  expect(props.onWidth).not.toHaveBeenCalled()
  fireEvent.pointerUp(handle, { ...pointer, clientX: 0 })
  expect(props.onWidth.mock.calls).toEqual([[66]])
  expect(handle.releasePointerCapture).toHaveBeenCalledWith(1)
})

it.each(['Escape', 'blur', 'cancel', 'lost capture', 'busy', 'collapse', 'resize'])(
  'discards the pending width on %s', reason => {
    const { props, handle, rerender } = setup()
    preview(handle)
    switch (reason) {
      case 'Escape': fireEvent.keyDown(window, { key: 'Escape' }); break
      case 'blur': fireEvent.blur(window); break
      case 'cancel': fireEvent.pointerCancel(handle, pointer); break
      case 'lost capture': fireEvent.lostPointerCapture(handle, pointer); break
      case 'busy':
        rerender(<ProjectSplit {...props} busy />)
        fireEvent.keyDown(handle, { key: 'ArrowLeft' })
        break
      case 'collapse': rerender(<ProjectSplit {...props} open={false} />); break
      case 'resize':
        vi.stubGlobal('innerWidth', 900)
        fireEvent.resize(window)
    }
    expect(handle).toHaveAttribute('aria-valuenow', '48')
    fireEvent.pointerUp(handle, { ...pointer, clientX: 400 })
    expect(props.onWidth).not.toHaveBeenCalled()
  },
)
