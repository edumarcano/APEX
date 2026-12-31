import { starSeed, type SkyStar } from './sky'
type Context = CanvasRenderingContext2D
const { sin, cos, pow } = Math
const TAU = Math.PI * 2
function randomSequence(seed: number) {
  const next = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  return next
}

// Generate once. Moving the camera must never change the particle distribution.
const rand = randomSequence(7301)
export const particles = Array.from({ length: 235 }, () => [rand(), rand(), rand(), rand(), rand()])
export const flecks = Array.from({ length: 98 }, () => [rand(), rand(), rand(), rand()])
export const journey = Array.from({ length: 1650 }, () => [rand(), rand(), rand(), rand(), rand()])
export const band = Array.from({ length: 1700 }, () => [
  rand(),
  rand() + rand() + rand() - 1.5,
  rand(),
  rand(),
])
export const skySpecks = Array.from({ length: 143 }, (_, j) => {
  const fract = (k: number) => k - Math.floor(k)
  return [
    fract(sin(j * 3.72 + 7.2) * 14941),
    fract(sin(j * 6.93) * 25814),
    fract(cos(j * 7.57) * 18571),
    fract(sin(j * 9.35) * 41831),
  ]
})
export function cast(c: Context, x: number, y: number, r: number, tint: string, strength = 1) {
  const g = c.createRadialGradient(x, y, 0, x, y, r)
  g.addColorStop(0, tint)
  g.addColorStop(0.18, tint + '9d')
  g.addColorStop(0.48, tint + '36')
  g.addColorStop(0.75, tint + '0c')
  g.addColorStop(1, tint + '00')
  c.save()
  c.globalAlpha *= strength
  c.fillStyle = g
  c.fillRect(x - r, y - r, 2 * r, 2 * r)
  c.restore()
}
export function star(c: Context, t: number, tint: string) {
  c.save()
  c.globalCompositeOperation = 'lighter'
  cast(c, 0, 0, 50, tint, 0.46)
  cast(c, 0, 0, 25, tint, 0.65)
  cast(c, 0, 0, 12, '#ffffff', 0.66)
  const power = 1 + 0.07 * sin(t * 1.1)
  for (const [theta, length, width, alpha] of [
    [0, 86, 1.08, 0.83],
    [Math.PI / 2, 41, 0.81, 0.94],
    [0.75, 23, 0.56, 0.49],
    [-0.75, 23, 0.56, 0.49],
  ]) {
    c.save()
    c.rotate(theta)
    c.scale(1, width / length)
    cast(c, 0, 0, length * power, '#effcff', alpha)
    c.restore()
  }
  cast(c, 0, 0, 10, '#ffffff')
  c.beginPath()
  c.arc(0, 0, 4.45 * power, 0, TAU)
  c.fillStyle = '#ffffff'
  c.fill()
  c.restore()
}
export function starCloud(id: string, index: number, color: string) {
  const rng = randomSequence(starSeed(id))
  return [filamentMap(index, color, rng), filamentMap(index, color, rng)]
}

// Preserve the seeded texture sequence when revisiting a deck page.
export function createTextures() {
  const cache = new Map<string, { cloud: HTMLCanvasElement[]; vapor?: HTMLCanvasElement }>()
  return (stars: SkyStar[]) => {
    const visible = new Set(stars.map((s) => s.project.id + ':' + s.project.color))
    for (const id of cache.keys()) if (!visible.has(id)) cache.delete(id)
    return stars.map(({ project, focused, index }) => {
      const { id, color } = project
      const key = id + ':' + color
      let sprite = cache.get(key)
      if (!sprite) {
        sprite = { cloud: starCloud(id, index, color) }
        cache.set(key, sprite)
      }
      if (focused) sprite.vapor ??= vapor(index, color)
      return sprite
    })
  }
}
// Cache a translucent, irregular filament field in the project's own color.
function vapor(i: number, color: string) {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  const c = canvas.getContext('2d')!
  c.translate(320, 180)
  const rng = randomSequence(37917 + 83 * i)
  for (let n = 0; n < 1300; n++) {
    const u = rng() * 2 - 1,
      z = rng(),
      r = rng(),
      fall = pow(1 - u * u, 2)
    const h =
      sin(u * 6 + i) * 24 +
      sin(13 * u + i * 0.7) * 8 +
      (z - 0.5) * (80 + 35 * cos(u * 7)) +
      sin(24 * z + u * 13) * 8
    const x = 250 * u,
      y = h + rng() * 12
    if (n < 1100) cast(c, x, y, 10 + r * r * 79, color, fall * (0.021 + 0.054 * rng()))
    else {
      c.fillStyle = n % 5 ? color : '#fcf8ed'
      c.globalAlpha = fall * r * 0.83
      c.beginPath()
      c.arc(x, y, 0.5 + r, 0, TAU)
      c.fill()
    }
  }
  // A few fine threads behind the cloud make a longer history visible at the edges.
  for (let m = 0; m < 62; m++) {
    c.beginPath()
    const shift = (rng() - 0.5) * 50,
      phase = rng() * 2,
      diff = rng() * 7
    for (let j = -125; j <= 125; j++) {
      const u = j / 125,
        h =
          sin(6 * u + i) * 25 +
          sin(12 * u + 0.7 * i) * 8 +
          shift * cos(u * 3 + phase) +
          sin(u * 21 + phase) * diff
      c.lineTo(2.05 * j, h)
    }
    c.globalAlpha = 0.024 + rng() * 0.06
    c.lineWidth = 0.5 + rng() * 1.4
    c.strokeStyle = color
    c.stroke()
  }
  c.globalAlpha = 1
  c.globalCompositeOperation = 'destination-in'
  const fade = c.createLinearGradient(-265, 0, 265, 0)
  for (const [loc, alpha] of [
    [0, 0],
    [0.19, 1],
    [0.32, 0.95],
    [0.5, 0.16],
    [0.68, 0.95],
    [0.81, 1],
    [1, 0],
  ])
    fade.addColorStop(loc, 'rgba(0,0,0,' + alpha + ')')
  c.fillStyle = fade
  c.fillRect(-320, -180, 640, 360)
  return canvas
}
function filamentMap(i: number, color: string, rand: () => number) {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 656
  const c = tile.getContext('2d')!
  c.translate(328, 328)
  c.scale(2.48, 2.48)
  c.globalCompositeOperation = 'lighter'
  for (let n = 0; n < 28; n++) {
    const start = rand() * TAU,
      span = rand() * 3.1 + 0.72,
      bias = rand() * 23 + 13,
      spin = (rand() - 0.42) * 14,
      warp = rand() * 7 + 2
    for (let j = 0; j < 12; j++) {
      const f = rand() - 0.5
      const a = start + 0.4 * f
      c.beginPath()
      for (let s = 0; s <= 78; s++) {
        const u = s / 78,
          theta = a + span * u
        const r =
          bias +
          spin * u +
          warp * sin(theta * 2 + i) +
          f * 9 +
          6 * cos(theta * 3 + 2 * u + i) +
          0.67 * sin(theta * 13 + u)
        c.lineTo(cos(theta) * r, sin(theta) * r * (0.8 + 0.055 * (i % 6)))
      }
      c.lineWidth = 0.15 + rand() ** 3 * 2.4
      c.strokeStyle = rand() > 0.84 ? '#c3ecff' : color
      c.globalAlpha = 0.009 + rand() * 0.037
      c.stroke()
    }
  }
  for (let j = 0; j < 1650; j++) {
    const t = rand() * TAU,
      r = 15 + rand() ** 2 * 57 + 5 * sin(3 * t)
    const x = cos(t) * r,
      y = sin(t) * r * 0.81
    c.globalAlpha = 0.17 + rand() * 0.72
    if (j < 240) {
      cast(c, x, y, 4 + rand() * 18, color, 0.078)
      continue
    }
    c.fillStyle = rand() > 0.57 ? '#e2f6ff' : color
    c.globalAlpha *= 0.15 + 0.75 * rand() ** 4
    const s = 0.16 + rand() ** 3 * 0.78
    c.fillRect(x, y, s, s)
  }
  return tile
}
