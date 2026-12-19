import { fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyDisplayPreferences } from '../lib/display'
import { CelestialBackground } from './CelestialBackground'

afterEach(() => {
  applyDisplayPreferences({})
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function motionPreference(matches: boolean) {
  const preference = Object.assign(new EventTarget(), { matches })
  vi.stubGlobal('matchMedia', () => preference)
  return (reduced: boolean) => {
    preference.matches = reduced
    preference.dispatchEvent(new Event('change'))
  }
}

function move(x: number, y: number) {
  fireEvent.mouseMove(window, { clientX: x, clientY: y })
}

describe('CelestialBackground', () => {
  it('moves two decorative planes by bounded amounts only on Home without scheduling frames', () => {
    motionPreference(false)
    const frame = vi.spyOn(window, 'requestAnimationFrame')
    const { container, rerender } = render(<CelestialBackground mode="home" />)
    const sky = container.querySelector('[aria-hidden="true"]')!
    const [far, near] = Array.from(sky.querySelectorAll('svg'))
    move(window.innerWidth, 0)
    const shifts = [far.style.transform, near.style.transform]
    expect(shifts[0]).toBeTruthy()
    expect(shifts[1]).toBeTruthy()
    expect(shifts[0]).not.toEqual(shifts[1])
    move(window.innerWidth * 2, -100)
    expect([far.style.transform, near.style.transform]).toEqual(shifts)
    rerender(<CelestialBackground mode="workspace" lynxOpen />)
    expect(sky).toHaveAttribute('data-mode', 'workspace')
    expect(sky).toHaveAttribute('data-lynx-open', 'true')
    move(0, 0)
    expect([far.style.transform, near.style.transform]).toEqual(['', ''])
    expect(frame).not.toHaveBeenCalled()
  })

  it('respects initial and live motion preferences and detaches on unmount', () => {
    const setReduced = motionPreference(true)
    const { container, unmount } = render(<CelestialBackground mode="home" />)
    const plane = container.querySelector('svg')!
    move(0, 0)
    expect(plane.style.transform).toBe('')
    setReduced(false)
    move(0, 0)
    expect(plane.style.transform).not.toBe('')
    setReduced(true)
    expect(plane.style.transform).toBe('')
    setReduced(false)
    move(0, 0)
    expect(plane.style.transform).not.toBe('')
    unmount()
    move(0, 0)
    expect(plane.style.transform).toBe('')
    setReduced(true)
    setReduced(false)
    move(0, 0)
    expect(plane.style.transform).toBe('')
  })

  it('stops parallax for either app preference and preserves the system motion override', () => {
    const setReduced = motionPreference(false)
    const { container } = render(<CelestialBackground mode="home" />)
    const plane = container.querySelector('svg')!
    for (const preferences of [{ reduced_motion: true }, { show_backdrop: false }]) {
      applyDisplayPreferences(preferences)
      move(0, 0)
      expect(plane.style.transform).toBe('')
    }
    setReduced(true)
    applyDisplayPreferences({ reduced_motion: false, show_backdrop: true })
    move(0, 0)
    expect(plane.style.transform).toBe('')
    setReduced(false)
    move(0, 0)
    expect(plane.style.transform).not.toBe('')
  })

  it('suspends pointer response while the presentation is hidden and resumes when visible', () => {
    motionPreference(false)
    const hidden = vi.spyOn(document, 'hidden', 'get')
    const { container } = render(<CelestialBackground mode="home" />)
    const plane = container.querySelector('svg')!
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    move(0, 0)
    expect(plane.style.transform).toBe('')
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    move(0, 0)
    expect(plane.style.transform).not.toBe('')
  })
})
