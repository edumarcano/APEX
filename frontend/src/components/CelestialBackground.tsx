import { memo, useEffect, useRef } from 'react'
import { usePresentationVisibility } from '../hooks/usePresentationVisibility'

export interface CelestialBackgroundProps {
  mode: 'home' | 'workspace'
  hoverHalo?: HTMLElement | null
  lynxOpen?: boolean
  /** Classic workspaces retain their operational glow. */
  atmosphereGlowColor?: string
}

function mulberry32(seed: number): () => number {
  let state = seed
  return (): number => {
    state += 0x6d2b79f5
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Percentage coordinates keep the same sky on resize without a redraw loop.
function starPlane(seed: number, count: number, radius: number) {
  const random = mulberry32(seed)
  return Array.from({ length: count }, (_, index) => (
    <circle key={index} cx={`${random() * 100}%`} cy={`${random() * 100}%`}
      r={radius + random() * 0.4} opacity={0.32 + random() * 0.38} />
  ))
}

const far = starPlane(0x41504558, 90, 0.45)
const near = starPlane(0x53544152, 36, 0.85)

export const CelestialBackground = memo(function CelestialBackground({
  mode, hoverHalo, lynxOpen = false, atmosphereGlowColor,
}: CelestialBackgroundProps) {
  const halo = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bloom = halo.current
    if (!hoverHalo || !bloom) return
    const update = () => {
      const { x, y, width, height } = hoverHalo.getBoundingClientRect()
      bloom.style.left = (x + width / 2) + 'px'
      bloom.style.top = (y + height / 2) + 'px'
      bloom.style.color = getComputedStyle(hoverHalo).getPropertyValue('--star-color')
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(hoverHalo.closest('.orbit-stars') ?? hoverHalo)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [hoverHalo])
  const visible = usePresentationVisibility()
  const distant = useRef<SVGSVGElement>(null)
  const nearby = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const back = distant.current
    const front = nearby.current
    if (!visible || mode !== 'home' || !back || !front) return
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    function offset(position: number, size: number) {
      return Math.max(-1, Math.min(1, 2 * position / Math.max(size, 1) - 1))
    }
    const move = (event: MouseEvent) => {
      const x = offset(event.clientX, window.innerWidth)
      const y = offset(event.clientY, window.innerHeight)
      back.style.transform = `translate3d(${3 * x}px, ${3 * y}px, 0)`
      front.style.transform = `translate3d(${8 * x}px, ${8 * y}px, 0)`
    }
    const reset = () => {
      back.style.transform = ''
      front.style.transform = ''
    }
    function detach() {
      window.removeEventListener('mousemove', move)
      document.removeEventListener('mouseleave', reset)
      reset()
    }
    function sync() {
      if (motion?.matches || document.documentElement.matches('[data-reduce-motion], [data-hide-backdrop]')) return detach()
      window.addEventListener('mousemove', move)
      document.addEventListener('mouseleave', reset)
    }
    sync()
    motion?.addEventListener('change', sync)
    window.addEventListener('apex-display-changed', sync)
    return () => {
      motion?.removeEventListener('change', sync)
      window.removeEventListener('apex-display-changed', sync)
      detach()
    }
  }, [mode, visible])

  return <div aria-hidden="true" className="celestial" data-mode={mode} data-lynx-open={lynxOpen}>
    <div className="celestial-nebula" />
    {hoverHalo && <div ref={halo} className="hoverHalo" />}
    {atmosphereGlowColor && <div className="celestial-classic"
      style={{ background: `radial-gradient(ellipse, rgba(${atmosphereGlowColor}, 0.18), transparent 68%)` }} />}
    <svg ref={distant} focusable="false">{far}</svg>
    <svg ref={nearby} focusable="false">{near}</svg>
  </div>
})
