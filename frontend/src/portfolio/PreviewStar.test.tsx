import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PreviewStar } from './PreviewStar'
import { PreviewClock } from './useFlight'
import * as sky from './skyCanvas'

it('follows the sky clock only while visible and releases the old preview on a color change', () => {
  const listeners = new Set<(clock: number) => void>()
  const subscribe = (paint: (clock: number) => void) => {
    listeners.add(paint)
    paint(0)
    return () => {
      listeners.delete(paint)
    }
  }
  const tick = (time: number) => listeners.forEach((paint) => paint(time))
  const first = vi.fn(),
    second = vi.fn()
  const context = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({} as CanvasRenderingContext2D)
  const renderer = vi.spyOn(sky, 'createPreview').mockReturnValueOnce(first).mockReturnValue(second)
  try {
    const preview = (color: string) => (
      <PreviewClock.Provider value={subscribe}>
        <dialog open>
          <PreviewStar color={color} id="ocean" />
        </dialog>
      </PreviewClock.Provider>
    )
    const { container, rerender, unmount } = render(preview('#ffd18a'))
    const canvas = container.querySelector('canvas')!
    const visible = vi.fn().mockReturnValue(true)
    canvas.checkVisibility = visible
    expect(first).toHaveBeenCalledWith(0)
    tick(1)
    expect(first).toHaveBeenLastCalledWith(1)
    visible.mockReturnValue(false)
    tick(2)
    expect(first).toHaveBeenLastCalledWith(1)
    visible.mockReturnValue(true)
    rerender(preview('#30e4ce'))
    expect(renderer).toHaveBeenLastCalledWith(expect.anything(), '#30e4ce', 'ocean')
    tick(3)
    expect(second).toHaveBeenLastCalledWith(3)
    expect(first).toHaveBeenLastCalledWith(1)
    unmount()
    expect(listeners.size).toBe(0)
  } finally {
    renderer.mockRestore()
    context.mockRestore()
  }
})
