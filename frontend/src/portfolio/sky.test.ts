import { expect, it } from 'vitest'
import { layoutSky, measuresFor, cameraAt, duration, type SkyProject, type Journey } from './sky'

function project(id: string, placement: SkyProject['placement']): SkyProject {
  return {
    id,
    name: id,
    placement,
    color: '#ffaacc',
    activity: { saved: 5, daysSinceEdit: 6, active: 2, weeks: 3 },
  }
}
const focus = project('a', 'focus')
const deck = project('b', 'deck')

it('keeps the destination on its own deck page as the viewport changes', () => {
  const projects = [
    focus,
    project('hidden', 'archived'),
    ...Array.from({ length: 12 }, (_, i) => project(String(i), 'deck')),
    deck,
  ]
  const desktop = layoutSky(projects, 1440, 900, deck.id)
  const mobile = layoutSky(projects, 390, 844, deck.id)
  expect(desktop.start).not.toBe(mobile.start)
  const target = desktop.stars.find((s) => s.project === deck)!
  expect(target.focused).toBe(false)
  expect(mobile.stars.find((s) => s.project === deck)?.orbit).toEqual(target.orbit)
  expect(mobile.stars[0].orbit).not.toEqual(target.orbit)
  expect(mobile.deck.some((p) => p.placement === 'archived')).toBe(false)
})

it.each([1, 2, 3, 4])('separates %i focus hit areas on wide and narrow stages', (count) => {
  const projects = Array.from({ length: count }, (_, i) => project(String(i), 'focus'))
  for (const width of [390, 1440]) {
    const { stars } = layoutSky(projects, width, 844)
    for (const [i, a] of stars.entries()) {
      expect(a.x).toBeGreaterThan(a.d / 2)
      expect(a.x + a.d / 2).toBeLessThan(width)
      for (const b of stars.slice(i + 1))
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan((a.d + b.d) / 2)
    }
  }
})

it('lets activity brighten the star without changing its accumulated size', () => {
  const old = measuresFor(focus.activity)
  const recent = measuresFor({ ...focus.activity, daysSinceEdit: 0, active: 12 })
  expect(recent.size).toBe(old.size)
  expect(recent.heat).toBeGreaterThan(old.heat)
  expect(recent.grains).toBeGreaterThan(old.grains)
})

it('reserves slow entry for the deck and reverses along the same camera path', () => {
  const entry: Journey = { route: 'enter', star: deck }
  const back: Journey = { route: 'return', star: deck }
  expect(cameraAt({...entry, speed:'cinematic'}, 1.18).flight).toBe(1)
  expect(cameraAt({...back, speed:'slow'}, 1.9).flight).toBeCloseTo(0.5)
  expect(duration(entry)).toBe(3.8)
  expect(duration(back)).toBe(1.18)
  expect(duration({ ...entry, star: focus })).toBe(duration(back))
  expect(cameraAt(entry, 0.95).flight).toBeCloseTo(cameraAt(back, 0.885).flight)
  expect(cameraAt(back, 20)).toMatchObject({ home: 1, reveal: 0, flight: 0 })
})
it('changes projects at the dark midpoint without exposing Home', () => {
  const trip: Journey = { route: 'switch', from: focus, star: deck, direction: 1 }
  expect(cameraAt(trip, duration(trip) / 2)).toMatchObject({ home: 0, reveal: 0, flight: 1 })
  expect(cameraAt(trip, 0.3).shift).toBeLessThan(0)
  expect(cameraAt(trip, 0.8).shift).toBeGreaterThan(0)
  expect(cameraAt(trip, 2)).toMatchObject({ reveal: 1, shift: 0 })
})
