export type SkyProject = {
  id: string
  name: string
  color: string
  placement: 'focus' | 'deck' | 'archived'
  spotlight?: boolean
  cue?: string
  activity: { saved: number; daysSinceEdit: number; active: number; weeks: number }
}

export function starSeed(id: string) {
  let seed = 21
  for (const c of id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0
  return seed
}
export function driftForId(id: string) {
  let seed = starSeed(id)
  function unit() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  return {
    axis: unit() * 1.65 - 0.825,
    tilt: 0.44 + unit() * 0.43,
    rate: 0.175 + unit() * 0.23,
    sense: unit() < 0.5 ? 1 : -1,
    breath: 0.021 + unit() * 0.073,
  }
}

export function measuresFor({ saved, daysSinceEdit, active, weeks }: SkyProject['activity']) {
  return {
    size: 0.76 + 0.33 * (1 - Math.exp(-saved / 50)),
    heat: Math.exp(-Math.min(60, daysSinceEdit) / 8),
    grains: 1 - Math.exp(-active / 14),
    air: weeks / 8,
  }
}

// Positions are fractions of the stage, with the diameter measured against width.
const wide = [
  [],
  [[0.5, 0.35, 0.153]],
  [
    [0.258, 0.31, 0.17],
    [0.742, 0.31, 0.17],
  ],
  [
    [0.223, 0.268, 0.139],
    [0.777, 0.268, 0.139],
    [0.5, 0.38, 0.139],
  ],
  [
    [0.191, 0.176, 0.105],
    [0.809, 0.176, 0.105],
    [0.315, 0.408, 0.105],
    [0.685, 0.408, 0.105],
  ],
]
const narrow = [
  [],
  [[0.5, 0.335, 0.291]],
  [
    [0.252, 0.291, 0.252],
    [0.748, 0.291, 0.252],
  ],
  [
    [0.25, 0.228, 0.216],
    [0.75, 0.228, 0.216],
    [0.5, 0.411, 0.216],
  ],
  [
    [0.246, 0.211, 0.179],
    [0.754, 0.211, 0.179],
    [0.246, 0.418, 0.179],
    [0.754, 0.418, 0.179],
  ],
]

export function beltY(u: number, mobile: boolean) {
  return (mobile ? 0.72 : 0.716) - 0.048 * ((u - 0.5) * 2.48) ** 2
}

export function layoutSky(projects: readonly SkyProject[], width: number, height: number, anchor?: string) {
  const mobile = width <= 550
  const limit = width < 640 ? 3 : width < 1080 ? 5 : 7
  const focus = projects.filter((p) => p.placement === 'focus')
  const deck = projects.filter((p) => p.placement === 'deck')
  const start =
    Math.floor(
      Math.max(
        0,
        deck.findIndex((p) => p.id === anchor),
      ) / limit,
    ) * limit
  const page = deck.slice(start, start + limit)
  const positions = (mobile ? narrow : wide)[focus.length]
  const stars = [...focus, ...page].map((project, index) => {
    const focused = index < focus.length
    const u = 0.095 + 0.81 * ((index - focus.length + 0.5 + (limit - page.length) * 0.5) / limit)
    const [x, y, diameter] = focused ? positions[index] : [u, beltY(u, mobile), mobile ? 0.113 : 0.064]
    const life = measuresFor(project.activity)
    return {
      ...life,
      project,
      focused,
      index: starSeed(project.id) % 997,
      orbit: driftForId(project.id),
      size: focused ? life.size : 0.92 + (life.size - 0.91) * 0.38,
      x: x * width,
      y: y * height,
      d: Math.max(focused ? 48 : 37, Math.min(width * diameter, mobile ? 145 : width * 0.25)),
    }
  })
  return { width, height, mobile, stars, deck, start, limit }
}

export type SkyLayout = ReturnType<typeof layoutSky>
export type SkyStar = SkyLayout['stars'][number]
import type { FlightSpeed } from '../types/settings'
export type Journey = { speed?: FlightSpeed } & (
  | { route: 'enter' | 'form'; star: SkyProject }
  | { route: 'return'; star: SkyProject; echo?: boolean }
  | { route: 'switch'; star: SkyProject; from: SkyProject; direction: number }
)

export function duration(trip: Journey) {
  if (trip.route === 'form') return 3.3
  if (trip.speed) return trip.speed === 'slow' ? 3.8 : 1.18
  return trip.route === 'enter' && trip.star.placement === 'deck' ? 3.8 : 1.18
}

export const clamp = (x: number) => Math.max(0, Math.min(1, x))
export const lerp = (a: number, b: number, v: number) => a + (b - a) * v
export function smooth(a: number, b: number, x: number) {
  const k = clamp((x - a) / (b - a))
  return k * k * (3 - 2 * k)
}

// Absolute elapsed seconds keep the camera independent of display refresh rate.
export function cameraAt(trip: Journey | null, elapsed: number) {
  const t = trip ? clamp(elapsed / duration(trip)) : 1
  if (trip?.route === 'form') return { flight: 0, t, home: smooth(0.62, 0.98, t), reveal: 0, shift: 0 }
  const switching = trip?.route === 'switch'
  const flight = !trip ? 0 : switching ? 1 : trip.route === 'return' ? 1 - t : t
  const fade = switching ? 1 - smooth(0.05, 0.48, t) + smooth(0.51, 0.96, t) : 1
  return {
    flight,
    t,
    home: 1 - smooth(0.01, 0.245, flight),
    reveal: fade * smooth(0.774, 1, flight),
    shift: switching ? trip.direction * (t < 0.5 ? -1 : 1) * (1 - fade) * 0.125 : 0,
  }
}
