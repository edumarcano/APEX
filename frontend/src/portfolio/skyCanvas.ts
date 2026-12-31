import {
  driftForId,
  starSeed,
  beltY,
  clamp,
  lerp,
  smooth,
  type SkyLayout,
  type SkyStar,
  type Journey,
  type cameraAt,
} from './sky'
import {
  band,
  cast,
  createTextures,
  flecks,
  journey,
  particles,
  skySpecks,
  star,
  starCloud,
} from './skyTextures'

const { cos, sin, pow, exp, sqrt } = Math
const TAU = Math.PI * 2
type Context = CanvasRenderingContext2D
type Motion = {
  echo: number
  save: number
  savedId?: string | null
  trip: Journey | null
  camera: ReturnType<typeof cameraAt>
  clock: number
  pointerX: number
  pointerY: number
  hover: string | null
  writing: boolean
  delta: number
  still: boolean
}

function projectedMote(field: SkyStar['orbit'], angle: number, radius: number, seed: number, age: number) {
  // A tilted orbital plane with small, persistent differences in inclination per grain.
  const s = field,
    theta = angle + s.sense * (age * s.rate * pow(54 / Math.max(radius, 24), 1.18))
  const r = radius * (1 + s.breath * sin(age * 0.97 + seed * 1.3)),
    inclination = Math.acos(s.tilt) + 0.3 * (seed - 0.5)
  const x = r * cos(theta),
    y = r * sin(theta) * cos(inclination) + 4 * cos(seed * 87 + age * 0.38)
  const z = r * sin(theta) * sin(inclination),
    perspective = 245 / (245 - z)
  const a = s.axis + 0.04 * sin(age * 0.21),
    ca = cos(a),
    sa = sin(a)
  return [(ca * x - sa * y) * perspective, (sa * x + ca * y) * perspective, perspective]
}
function mixColor(a: string, b: string, f: number) {
  return (
    '#' +
    [1, 3, 5]
      .map((k) =>
        Math.round(lerp(parseInt(a.slice(k, k + 2), 16), parseInt(b.slice(k, k + 2), 16), f))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

function corona(
  ctx: Context,
  clock: number,
  W: number,
  H: number,
  sprite: Pick<SkyStar, 'index' | 'heat' | 'orbit' | 'focused'> & { project: { color: string } },
  cloud: HTMLCanvasElement[],
  hot: number,
  x: number,
  y: number,
  D: number,
  amount: number,
  v: number,
  opacity: number,
) {
  const {
    index: i,
    heat,
    orbit: field,
    project: { color: tint },
  } = sprite
  const time = clock
  if (opacity <= 0.001) return
  const t = time + 3.27 * i,
    k = smooth(0.1, 0.85, v)
  const pass = smooth(0.51, 0.84, v),
    d = D / 100,
    base = 1 + pow(k, 3) * 7.8
  ctx.save()
  ctx.translate(x, y)
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = opacity
  const rad = base * d
  const lv = 1 - k
  const effect = lv * (sprite.focused ? 1 : 0.44)
  const power = lerp(1, 0.46 + 0.72 * heat + 0.15 * hot, lv)
  ctx.globalAlpha = opacity * Math.min(1, power)
  if (lv > 0.001) {
    cast(ctx, 0, 0, rad * (70 + heat * 49), tint, 0.32 * heat * lv)
    cast(ctx, 0, 0, rad * 30, tint, 0.16 * lv * heat)
  }

  cast(ctx, 0, 0, 111 * rad, tint, 0.42 + 0.05 * sin(t * 0.6))
  cast(ctx, 0, 0, 60 * rad, tint, 0.4)
  for (let j = 0; j < 2; j++) {
    ctx.save()
    const a = field.axis + 0.045 * sin(0.25 * t),
      breath = 1 + effect * field.breath * sin(0.97 * t + 0.22 * j)
    ctx.rotate(a)
    ctx.scale(
      (1 + effect * (1 - field.tilt) * 0.35) * breath,
      (1 - effect * (1 - field.tilt) * 0.63) * breath,
    )
    ctx.rotate(-a)
    ctx.rotate((j ? -0.088 : 0.054) * t + i * 1.2 + (j ? -0.28 : 0.31) * k)
    const q = (1 + 0.047 * sin(t * 0.67 + j)) * d * (1 + (j ? 9 : 4.6) * pow(k, 2.9)) * (0.78 + 0.36 * amount)
    ctx.scale(q * (j ? 1.23 : 0.97), q * (j ? 1.01 : 1))
    ctx.globalAlpha = Math.min(
      1,
      opacity * (j ? 0.65 : 0.79) * (0.4 + amount) * (1 - 0.74 * pass) * lerp(1, 0.58 + 0.2 * heat, lv),
    )
    ctx.drawImage(cloud[j], -132, -132, 264, 264)
    ctx.restore()
  }
  const density = 0.2 + 0.8 * amount
  for (let n = 0; n < flecks.length * density; n++) {
    const [a, b, u, q] = flecks[n]
    const theta = a * TAU + t * (0.12 + 0.17 * q),
      r = 21 + b * 48 + 4 * sin(5 * theta + 2 * b)
    let sx = cos(theta) * r * rad,
      sy = sin(theta) * r * 0.83 * rad,
      near = 1
    if (effect > 0.001) {
      const [xx, yy, depth] = projectedMote(field, a * TAU, 21 + b * 48, u, t)
      sx = lerp(sx, xx * rad, effect)
      sy = lerp(sy, yy * rad, effect)
      near = lerp(1, depth, effect)
    }
    ctx.globalAlpha = opacity * (0.36 + 0.31 * cos(68 * a + t * 1.7)) * (0.25 + 0.75 * u) * (1 - pass)
    ctx.fillStyle = u > 0.55 ? '#fff9ea' : tint
    ctx.beginPath()
    ctx.arc(sx, sy, (0.22 + 0.58 * u) * d * (1 + 2 * k) * near, 0, TAU)
    ctx.fill()
    if (q > 0.935) cast(ctx, sx, sy, 3.2 * d, tint, 0.7)
  }
  if (v > 0.025 && v < 0.96) {
    const travel = smooth(0.02, 0.94, v) * 1.14,
      light = smooth(0.025, 0.29, v) * (1 - smooth(0.66, 0.96, v)),
      count = (0.4 + amount * 0.6) * journey.length
    ctx.lineCap = 'round'
    for (let j = 0; j < count; j++) {
      const [u, a, b, g, z] = journey[j]
      const depth = 0.18 + z * 0.98 - travel
      if (depth < 0.015) continue
      const r = (0.021 + 0.43 * u * u) * D,
        angle = a * TAU + 0.12 * sin(u * 23) + 0.025 * time
      const px = (r * cos(angle)) / depth,
        py = (r * sin(angle) * 0.85) / depth
      if (px + x < -30 || px + x > W + 30 || py + y < -30 || py + y > H + 30) continue
      const w = Math.min(1.78, (0.14 + 0.46 * b * b) * d * (0.76 + 0.2 / depth))
      const streak = Math.min(0.145, 0.009 / (depth + 0.013)) * (0.45 + g) * sin(v * Math.PI)
      ctx.globalAlpha = opacity * light * clamp(2.12 - depth * 2) * (0.11 + 0.6 * g)
      ctx.strokeStyle = g > 0.76 ? '#e9f7ff' : g > 0.33 ? tint : '#ffdda7'
      ctx.lineWidth = w
      ctx.beginPath()
      ctx.moveTo(px * (1 - streak), py * (1 - streak))
      ctx.lineTo(px, py)
      ctx.stroke()
    }
  }
  ctx.globalAlpha = opacity * lerp(1, 0.64 + 0.36 * heat, lv)
  if (lv > 0.01 && amount > 0.17) {
    const peak = lv * (1 - pass) * opacity,
      points = 80 * amount
    for (let j = 0; j < points; j++) {
      const [a, b, g, vv] = flecks[(j * 31 + 7) % flecks.length]
      const theta = a * TAU + t * (0.048 + 0.085 * b) + i * 0.8
      const rr = rad * (31 + g * 56 + 8 * cos(3 * theta + t * 0.047))
      let px = rr * cos(theta),
        py = rr * sin(theta) * (0.67 + (i % 4) * 0.05),
        scale = 1
      if (effect > 0.001) {
        const [xx, yy, depth] = projectedMote(field, a * TAU + i * 0.8, 32 + g * 53, b, t)
        px = lerp(px, xx * rad, effect)
        py = lerp(py, yy * rad, effect)
        scale = lerp(1, depth, effect)
      }
      ctx.globalAlpha = peak * (0.13 + 0.74 * vv) * (0.7 + 0.3 * cos(t * 1.6 + g * 43))
      if (vv > 0.87) cast(ctx, px, py, rad * 5.6, tint, 0.88)
      ctx.fillStyle = b < 0.65 ? tint : '#f1f6ff'
      ctx.beginPath()
      ctx.arc(px, py, Math.max(0.35, (0.37 + 0.85 * vv * vv) * d * scale), 0, TAU)
      ctx.fill()
    }
  }
  ctx.globalAlpha = opacity * lerp(1, 0.64 + 0.36 * heat, lv)
  const core = d * lerp(1, 0.83 + 0.33 * heat, lv) * (1 + 2.55 * smooth(0.3, 0.68, v))
  ctx.scale(core, core)
  star(ctx, t, tint)
  ctx.restore()
}

// Use the same orbit, phase and texture as Home, framed for close inspection.
export function createPreview(ctx: Context, color: string, projectId?: string) {
  const id = projectId ?? 'new-project'
  const index = starSeed(id) % 997
  const sprite = { index, orbit: driftForId(id), heat: 0.78, focused: true, project: { color } }
  const cloud = starCloud(id, index, color)
  const { width, height } = ctx.canvas
  const diameter = Math.min(width, height) * 0.55
  return (clock: number) => {
    ctx.clearRect(0, 0, width, height)
    corona(
      ctx,
      clock,
      width,
      height,
      sprite,
      cloud,
      0,
      width / 2,
      height / 2,
      diameter,
      projectId ? 0.68 : 0.82,
      0,
      1,
    )
  }
}

// One canvas survives Home, entry, project switches and the flight back.
export function createSky(ctx: Context, sky: HTMLElement) {
  const textures = createTextures()
  let mx = 0,
    my = 0,
    writing = 0
  const hover = new Map<string, number>()
  return (layout: SkyLayout) => {
    const { width: W, height: H, mobile, stars } = layout
    const ratio = Math.min(window.devicePixelRatio || 1, 1.6)
    if (ctx.canvas.width !== Math.floor(W * ratio)) ctx.canvas.width = W * ratio
    if (ctx.canvas.height !== Math.floor(H * ratio)) ctx.canvas.height = H * ratio
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    const maps = textures(stars)
    const radius = W * Math.max(mobile ? 2.25 : 1.87, (1.55 * W) / H)
    let clock = 0
    function formation(x: number, y: number, color: string, t: number) {
      const gather = smooth(0.02, 0.65, t)
      const pull = smooth(0.55, 0.98, t)
      const cx = lerp(W * 0.5, x, pull),
        cy = lerp(H * 0.43, y, pull)
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      cast(ctx, cx, cy, Math.min(W, H) * (0.38 - 0.18 * pull), color, 0.18 + 0.45 * gather)
      for (const [u, v, z, a] of journey) {
        const angle = TAU * u + clock * (0.08 + z * 0.16) + gather * (1 + z) * 2
        const r = Math.min(W, H) * (v * v * 0.32 + a * 0.04) * (1 - smooth(0.02 + z * 0.22, 0.67, t) * 0.98)
        ctx.globalAlpha = (0.12 + a * 0.8) * (1 - pull)
        ctx.fillStyle = z > 0.74 ? '#fff6db' : color
        ctx.fillRect(cx + cos(angle) * r, cy + sin(angle) * r * 0.61, 1 + z, 1 + z)
      }
      if (gather > 0) {
        ctx.globalAlpha = gather * (1 - pull)
        ctx.translate(cx, cy)
        const scale = gather * (4 - 3 * pull)
        ctx.scale(scale, scale)
        star(ctx, clock, color)
      }
      ctx.restore()
    }
    function drawBelt(
      fade: number,
      camX: number,
      camY: number,
      origin: { x: number; y: number },
      zoom: number,
    ) {
      if (fade < 0.002) return
      ctx.save()
      ctx.translate(camX, camY)
      ctx.scale(zoom, zoom)
      ctx.translate(-origin.x, -origin.y)
      ctx.globalCompositeOperation = 'lighter'
      for (const [u, j, z, b] of band) {
        const q = (u + clock * 0.0017 * (1 + z)) % 1,
          fall = sin(Math.PI * q),
          y = H * (beltY(q, mobile) + j * 0.058 + 0.012 * sin(q * 18 + clock * 0.07))
        const x = q * W,
          col = q < 0.33 ? '#95d4ff' : q < 0.62 ? '#ffb690' : '#c8a4ff'
        ctx.globalAlpha = fade * fall * (0.14 + 0.71 * pow(z, 3))
        if (b < 0.08) cast(ctx, x, y, H * 0.086, col, 0.12)
        ctx.fillStyle = b > 0.66 ? '#edf7ff' : col
        const size = 0.5 + z * z * 1.05
        ctx.fillRect(x, y, size, size)
      }
      ctx.restore()
    }
    function ambientLife(
      p: SkyStar,
      vapor: HTMLCanvasElement,
      x: number,
      y: number,
      d: number,
      fade: number,
    ) {
      const { index: i, air, orbit: profile } = p
      if (fade < 0.005) return
      const t = clock * 0.075 + i * 1.789,
        span = d * (2.75 + 1.7 * air)
      ctx.save()
      ctx.translate(x, y)
      ctx.globalCompositeOperation = 'lighter'
      ctx.rotate(profile.axis + 0.075 * sin(t))
      ctx.scale(1 + 0.033 * cos(t * 1.3), 0.93 + 0.083 * sin(t * 1.4))
      ctx.globalAlpha = fade * (0.055 + 0.63 * air)
      ctx.drawImage(vapor, -span * 0.5, -span * 0.28125, span, span * 0.5625)
      if (air > 0.05) {
        ctx.scale(-1, 1)
        ctx.rotate(0.24 + 0.09 * sin(t))
        ctx.globalAlpha = fade * 0.21 * air
        ctx.drawImage(vapor, -span * 0.44, -span * 0.248, span * 0.88, span * 0.496)
      }
      ctx.restore()
    }
    function livingSky(col: string, rY: number, R: number, t: number, amount: number) {
      amount *= 1 - 0.64 * writing
      const breath = 0.5 + 0.5 * sin(t * 0.91 - 0.6)
      const border = col
      const base = (u: number) => rY - sqrt(R * R - (W * u - W * 0.5) ** 2)
      const lineColor = mixColor(col, '#eefbff', 0.31)
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      // A curtain of light following the curved limb. Its bright filaments
      // travel at different rates, with no changes below the reading area.
      const cols = Math.ceil(W / 2.5),
        step = W / cols
      const light = ctx.createLinearGradient(0, 0, 0, 1)
      light.addColorStop(0, border)
      light.addColorStop(0.33, border + '6b')
      light.addColorStop(0.82, border + '12')
      light.addColorStop(1, border + '00')
      const plane = ctx.getTransform()
      for (let j = 0; j < cols; j++) {
        const u = (j + 0.5) / cols,
          x = u * W,
          y = base(u)
        const ripple = sin(12 * u - t * 0.46 + 1.6 * sin(9 * u + t * 0.58))
        const sweep = 0.5 + 0.5 * sin(u * 23 + t * 0.54 + 1.8 * ripple)
        const shimmer = 0.5 + 0.5 * sin(u * 117 + t * 0.74 + 3.5 * ripple + 2 * sin(u * 46 - t * 0.42))
        const lobe = exp(-((u - 0.58 - 0.21 * cos(t * 0.32)) ** 2) * 22)
        const height = H * (0.017 + 0.041 * sweep + 0.038 * lobe + 0.013 * shimmer)
        const strength = 0.055 + 0.12 * sweep + 0.14 * lobe + 0.12 * shimmer * sweep
        ctx.globalAlpha = amount * strength * (0.78 + 0.44 * breath)
        ctx.setTransform(
          plane.a,
          0,
          plane.a * height * (0.17 + 0.085 * ripple),
          -height * plane.d,
          x * plane.a,
          (y - 1) * plane.d,
        )
        ctx.fillStyle = light
        ctx.fillRect(-step * 0.55, 0, step * 1.1, 1)
      }
      ctx.setTransform(plane)
      for (let j = 0; j < 3; j++) {
        const center = 0.5 + 0.395 * sin(t * (0.28 + j * 0.055) + j * 2.2 - 0.9)
        const x = W * center,
          y = base(center)
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(Math.asin((x - W * 0.5) / R))
        ctx.scale(1, 0.16 + 0.065 * breath)
        ctx.globalAlpha = amount * (0.24 + 0.19 * breath)
        cast(ctx, 0, 0, W * (0.27 - j * 0.043), j === 0 ? border : col)
        ctx.restore()
      }
      // Fine, lit grains peel away from the bright edge.
      for (const [a, b, c, d] of skySpecks) {
        const p = (b + t * (0.033 + 0.062 * d)) % 1
        const u = a + 0.014 * sin(t * 0.32 + c * 6) + 0.021 * p
        const y = base(u) - 2 - p * H * (0.027 + 0.092 * c * c)
        const power = sin(p * Math.PI) * (0.18 + 0.51 * d) * (0.7 + 0.3 * sin(t * 1.5 + a * 72))
        ctx.globalAlpha = amount * power
        ctx.fillStyle = d > 0.86 ? '#fff0cc' : lineColor
        const size = 0.5 + d * d * 1.45
        ctx.fillRect(u * W, y, size, size)
      }
      ctx.restore()
    }
    function horizon(col: string, cx: number, cy: number, progress: number, t: number, panning: boolean) {
      const R = radius
      if (progress <= 0) return
      ctx.save()
      ctx.globalAlpha = progress
      const horizonY = cy - (R - sqrt(R * R - (cx - W * 0.5) ** 2))
      const rY = horizonY + R,
        dx = cx - W * 0.5,
        yy = rY - sqrt(R * R - dx * dx)
      const pulse = 0.5 + 0.5 * sin(t * 0.91 - 0.6)
      const gradient = ctx.createRadialGradient(W * 0.5, rY, R - H * 0.26, W * 0.5, rY, R + H * 0.19)
      gradient.addColorStop(0, '#040912')
      gradient.addColorStop(0.32, '#080f1d')
      gradient.addColorStop(0.46, '#0d192b')
      gradient.addColorStop(0.521, '#102034')
      gradient.addColorStop(0.55, col + '75')
      gradient.addColorStop(0.57, col + 'df')
      gradient.addColorStop(0.575, '#c6f3ff')
      gradient.addColorStop(0.579, '#fcffff')
      gradient.addColorStop(0.582, col + 'dc')
      gradient.addColorStop(0.595, col + '74')
      gradient.addColorStop(0.64 + pulse * 0.025, col + '26')
      gradient.addColorStop(0.81, col + '00')
      gradient.addColorStop(1, col + '00')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, W, H)
      if (panning) {
        ctx.restore()
        return
      }
      livingSky(col, rY, R, t, progress)
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = progress * ((0.31 + 0.23 * pulse) * (1 - 0.42 * writing))
      cast(ctx, cx, yy, W * 0.32, col, 0.72)
      ctx.translate(cx, yy)
      ctx.rotate(Math.asin(dx / R))
      ctx.scale(1, 0.094)
      cast(ctx, 0, 0, W * 0.42, col)
      ctx.scale(1, 0.18)
      cast(ctx, 0, 0, W * 0.2, '#fff4dc')
      ctx.restore()
    }
    function passLights(from: string, to: string, sign: number, w: number, offsetY: number, f: number) {
      const R = radius
      for (const [idx, delta, alpha] of [
        [from, -sign * f, 1 - smooth(0.21, 0.66, f)],
        [to, sign * (1 - f), smooth(0.33, 0.84, f)],
      ] as const) {
        const x = w + delta * W * 1.05,
          dx = x - 0.5 * W
        if (alpha <= 0 || x < -0.25 * W || x > 1.25 * W) continue
        const y = offsetY + R - sqrt(R * R - dx * dx)
        ctx.save()
        ctx.globalAlpha = alpha
        ctx.translate(x, y)
        ctx.rotate(Math.asin(dx / R))
        ctx.globalCompositeOperation = 'lighter'
        cast(ctx, 0, 0, W * 0.245, idx, 0.71)
        ctx.scale(1, 0.075)
        cast(ctx, 0, 0, W * 0.34, idx)
        ctx.scale(1, 1 / 0.075)
        const scale = Math.max(0.68, Math.min(2.7, W / 660) * 0.87)
        ctx.scale(scale, scale)
        star(ctx, clock, idx)
        ctx.restore()
      }
      const strain = sin(Math.PI * f)
      if (strain > 0.002) {
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        for (const [x, y, z] of particles) {
          const k = 1 + z * 3
          const u = ((((x - sign * f * k) % 1) + 1) % 1) * W
          const v = y * H * 0.38 - 0.012 * H * strain
          const length = sign * strain * (2 + W * 0.022 * z * z)
          ctx.globalAlpha = (1 - smooth(0.125, 0.325, y * 0.38)) * strain * (0.16 + 0.58 * z)
          ctx.strokeStyle = z > 0.7 ? '#f3faff' : f < 0.5 ? from : to
          ctx.lineWidth = 0.35 + z * 1.06
          ctx.beginPath()
          ctx.moveTo(u, v)
          ctx.lineTo(u + length, v + length * (u / W - 0.5) * 0.13)
          ctx.stroke()
        }
        ctx.restore()
      }
    }

    return (motion: Motion) => {
      const { trip, camera, still, delta, hover: hotId } = motion
      clock = motion.clock
      const { flight: v, t } = camera
      const crossing = trip?.route === 'switch' && t < 1 ? trip : null
      const selected = stars.find((s) => s.project.id === trip?.star.id) ?? stars[0]
      if (!selected) {
        ctx.clearRect(0, 0, W, H)
        ctx.save()
        ctx.translate(W * 0.5, H * 0.428)
        const scale = Math.min(W / 1280, H / 720)
        ctx.scale(scale, scale)
        for (const [u, v, z, a] of journey) {
          const angle = TAU * u + clock * (0.04 + 0.16 * z)
          const r = v * v * 143
          ctx.globalAlpha = 0.16 + a * 0.65
          ctx.fillStyle = z > 0.8 ? '#fffdeb' : '#ffcf83'
          ctx.fillRect(cos(angle) * r, sin(angle) * r * 0.68, 1 + z, 1 + z)
        }
        ctx.globalAlpha = 1
        star(ctx, clock, '#ffd18a')
        ctx.restore()
        return
      }
      const pan = crossing ? smooth(0.025, 0.97, t) : 0,
        drop = sin(pan * Math.PI)
      const tint = crossing
        ? mixColor(crossing.from.color, selected.project.color, pan)
        : selected.project.color
      const step = still ? 1 : 1 - exp(-delta * 6)
      mx = lerp(mx, still ? 0 : motion.pointerX, step)
      my = lerp(my, still ? 0 : motion.pointerY, step)
      writing = lerp(writing, motion.writing && !still ? 1 : 0, step * 0.54)
      const destination = selected
      const source = crossing
        ? (stars.find((s) => s.project.id === crossing.from.id) ?? destination)
        : destination
      const origin = {
          x: lerp(source.x, destination.x, crossing ? pan : 1),
          y: lerp(source.y, destination.y, crossing ? pan : 1),
        },
        travel = smooth(0.015, 0.61, v),
        entry = smooth(0.595, 0.966, v),
        bloom = smooth(0.38, 0.69, v) * (1 - smooth(0.69, 0.99, v))
      const diskX = (mobile ? 0.66 : 0.69) + (0.022 * sin(clock * 0.19) + 0.007 * sin(clock * 0.45)),
        offset = (diskX - 0.5) * W
      const endY = H * 0.194 + radius - sqrt(radius ** 2 - offset * offset)
      const settle = smooth(0.548, 0.895, v),
        homeAlpha = 1 - smooth(0.01, 0.245, v)
      const aimX = lerp(lerp(origin.x, W * 0.5, travel), W * diskX, settle)
      const dip = drop * H * 0.041,
        aimY = lerp(lerp(origin.y, H * 0.48, travel), endY, settle) + dip
      const drift = travel
      const skyScale = 1.04 + 0.56 * drift + 0.4 * entry + 0.09 * drop,
        dx =
          mx * 6 -
          (crossing?.direction ?? 0) * W * 0.085 * sin(2 * Math.PI * pan) +
          (W * 0.5 - origin.x) * drift * 0.61,
        dy = my * 4 + dip * 0.62 + (H * 0.5 - origin.y) * drift * 0.52
      sky.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + skyScale + ')'
      sky.style.opacity = String(1 - 0.19 * entry)
      ctx.clearRect(0, 0, W, H)
      for (const [x, y, a, b, c] of particles) {
        const z = a * a,
          zoom = 1 + drift * z * 2.1
        const xx =
          (x * W - origin.x) * zoom +
          lerp(origin.x, aimX, drift) +
          mx * 18 * z +
          sin(clock * 0.16 + b) * z * 6
        const yy =
          (y * H - origin.y) * zoom +
          lerp(origin.y, aimY, drift) +
          my * 14 * z +
          cos(clock * 0.25 + b) * z * 8
        ctx.fillStyle = c > 0.8 ? '#ffd7aa' : '#dfefff'
        ctx.globalAlpha =
          (0.23 + 0.55 * a) * (0.72 + 0.26 * sin(b + clock * (0.4 + a))) * clamp((0.9 - y) * 5)
        ctx.beginPath()
        ctx.arc(xx, yy, (0.3 + z * 1.04) * (1 + drift * 0.5), 0, TAU)
        ctx.fill()
      }
      ctx.globalAlpha = 1

      if (layout.deck.length) drawBelt(1 - smooth(0.015, 0.47, v), aimX, aimY, origin, 1 + travel * 1.7)
      if (v < 0.795)
        stars.forEach((p, j) => {
          const { index: i, focused: f } = p
          const hot = lerp(hover.get(p.project.id) ?? 0, hotId === p.project.id ? 1 : 0, step)
          hover.set(p.project.id, hot)
          const { cloud, vapor } = maps[j]
          const theta = clock * 0.2 + i * 2.2,
            depth = f ? 1 : 0.44
          const dx = (cos(theta) * W * 0.012 + mx * 11) * depth * (1 - 0.7 * hot),
            dy = (sin(theta * 1.36) * H * 0.01 + my * 10) * depth * (1 - 0.7 * hot)
          const age =
            trip?.route === 'return' &&
            p.project.id === trip.star.id &&
            motion.echo >= 0 &&
            motion.echo < 1.34
              ? motion.echo
              : motion.savedId === p.project.id && v === 0
                ? motion.save
                : Infinity
          const echo = age >= 0 && age < 1.34 ? sin((Math.PI * age) / 1.34) ** 2 : 0
          const d = p.d * (p.size + 0.155 * echo + (f ? 0.062 : 0.207) * hot + 0.018 * sin(theta))

          const amount = clamp(
            (f ? 0.135 + 0.865 * p.grains : 0.39 + 0.22 * p.grains + 0.13 * hot) + 0.36 * echo,
          )
          if (p.project.spotlight && homeAlpha > 0) {
            ctx.save()
            ctx.translate(p.x + dx, p.y + dy)
            ctx.globalCompositeOperation = 'lighter'
            ctx.globalAlpha = homeAlpha * 0.68
            cast(ctx, 0, 0, d * 0.84, '#ffc25c', 0.39)
            for (const sign of [1, -1]) {
              ctx.rotate(clock * 0.13 * (sign === 1 ? 1 : -2))
              ctx.strokeStyle = sign === 1 ? '#ffe8ba' : '#eab3617d'
              ctx.lineWidth = sign === 1 ? 1 : 0.65
              const r = Math.min(d, p.d * 0.82) * (sign === 1 ? 0.545 : 0.592)
              for (const offset of [0, Math.PI]) {
                ctx.beginPath()
                ctx.arc(0, 0, r, offset + 0.36, offset + Math.PI - 0.28)
                ctx.stroke()
              }
            }
            ctx.restore()
          }
          if (vapor && f) ambientLife(p, vapor, p.x + dx, p.y + dy, d, homeAlpha)
          const entering = f ? d : lerp(d, Math.max(W * 0.153, mobile ? 94 : 105), smooth(0, 0.43, v))
          if (p === selected) {
            corona(
              ctx,
              clock,
              W,
              H,
              p,
              cloud,
              hot,
              aimX + dx * (1 - travel),
              aimY + dy * (1 - travel),
              entering,
              lerp(amount, 0.6, travel),
              v,
              1 - smooth(0.59, 0.795, v),
            )
          } else {
            const zoom = 1 + travel * 1.7
            corona(
              ctx,
              clock,
              W,
              H,
              p,
              cloud,
              hot,
              lerp(origin.x, aimX, travel) + (p.x - origin.x) * zoom + dx,
              lerp(origin.y, aimY, travel) + (p.y - origin.y) * zoom + dy,
              d * zoom,
              amount,
              0,
              (f ? 1 : 0.82 + 0.18 * hot) * (1 - smooth(0.06, 0.49, v)),
            )
          }
        })
      if (bloom > 0) {
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = bloom * 0.56
        cast(ctx, aimX, aimY, Math.max(W, H) * 0.84, selected.project.color)
        cast(ctx, aimX, aimY, Math.min(W, H) * 0.39, '#dbeaff', 0.7)
        ctx.restore()
      }
      horizon(tint, aimX, aimY, entry, clock, crossing !== null)
      if (
        !still &&
        !crossing &&
        entry > 0.95 &&
        motion.save < 1.15 &&
        motion.savedId === selected.project.id
      ) {
        const phase = motion.save / 1.15
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = sin(Math.PI * phase) ** 0.7
        const centerY = aimY + sqrt(radius ** 2 - (aimX - W * 0.5) ** 2)
        for (const dir of [-1, 1]) {
          const x = aimX + dir * W * 0.6 * phase
          const y = centerY - sqrt(radius ** 2 - (x - W * 0.5) ** 2)
          ctx.save()
          ctx.translate(x, y)
          ctx.rotate(Math.asin((x - W * 0.5) / radius))
          ctx.scale(1, 0.17)
          cast(ctx, 0, 0, W * 0.245, '#ffad43', 0.96)
          ctx.restore()
        }
        ctx.restore()
      }
      if (crossing)
        passLights(
          crossing.from.color,
          selected.project.color,
          crossing.direction,
          aimX,
          H * 0.194 + dip,
          pan,
        )
      else if (entry > 0) {
        ctx.save()
        ctx.globalAlpha = smooth(0.651, 0.825, v)
        ctx.translate(aimX, aimY)
        const k =
          Math.max(0.68, Math.min(2.7, W / 660)) *
          (0.87 + 0.5 * (1 - entry)) *
          (1 + (0.13 * cos(clock * 1.02) + 0.1 - 0.23 * writing))
        ctx.scale(k, k)
        star(ctx, clock, selected.project.color)
        ctx.restore()
      }
      if (trip?.route === 'form' && t < 1) {
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.globalAlpha = 1 - camera.home
        ctx.fillRect(0, 0, W, H)
        ctx.restore()
        formation(selected.x, selected.y, selected.project.color, t)
      }
    }
  }
}
