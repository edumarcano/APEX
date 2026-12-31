import { Contour } from './WorkspaceSettings'

// Keep the same sky across scope changes and generate it only when Lynx loads.
function createField() {
  let seed = 3924
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  const normal = () => Math.sqrt(-2 * Math.log(Math.max(0.0001, random()))) * Math.cos(Math.PI * 2 * random())
  const stars = []
  for (let i = 0; i < 6 * 130; i++) {
    const u = normal() * 0.41
    const v = normal() * 0.43
    const distance = Math.hypot(u, v)
    if (distance > 0.99) continue
    const edge = Math.min(1, (1 - distance) / 0.64)
    const alpha = (0.24 + random() * 0.72) * edge ** 2
    const hue = random()
    const color = hue < 0.12 ? '#ffd798' : hue < 0.45 ? '#ae99ff' : '#faf0ff'
    const radius = 0.3 + random() ** 3 * 0.98
    // Leave a clear ellipse behind the face.
    const clearance = u * u * 28 + v * v * 4
    if (clearance < 0.79 && random() < 0.9) continue
    const shine = (i % 130) % 24 === 0 && distance > 0.22 && clearance > 1
    const x = u * 340
    const y = v * 158
    if (shine) {
      stars.push(
        <path
          key={'ray' + i}
          transform={`translate(${x} ${y}) scale(${0.43 + random() * 0.56})`}
          fill={color}
          opacity={Math.min(0.95, alpha * 1.85)}
          d="M-5 0Q0 -.25 0 -7Q0 -.25 5 0Q0 .25 0 7Q0 .25 -5 0Z"
        />,
        <circle key={'glow' + i} cx={x} cy={y} r={3.3} fill={color} opacity={alpha * 0.15} />,
      )
    }
    stars.push(
      <circle
        key={i}
        cx={x}
        cy={y}
        r={shine ? 1.35 : radius}
        fill={color}
        opacity={shine ? alpha * 1.27 : alpha}
      />,
    )
  }
  return <svg viewBox="-340 -158 680 316">{stars}</svg>
}

const field = createField()

export function ChatHalo() {
  return (
    <div className="pref-halo" aria-hidden="true">
      {field}
      <Contour />
    </div>
  )
}
