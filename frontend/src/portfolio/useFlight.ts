import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { usePresentationVisibility } from '../hooks/usePresentationVisibility'
import { cameraAt, duration, layoutSky, smooth, lerp, type Journey, type SkyProject } from './sky'
import { createSky } from './skyCanvas'

const reduced = () =>
  document.documentElement.hasAttribute('data-reduce-motion') ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

function subscribe(listener: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  media.addEventListener('change', listener)
  window.addEventListener('apex-display-changed', listener)
  return () => {
    media.removeEventListener('change', listener)
    window.removeEventListener('apex-display-changed', listener)
  }
}

type PaintPreview = (clock: number) => void
export const PreviewClock = createContext<((paint: PaintPreview) => () => void) | null>(null)

export type Frame = { clock: number; elapsed: number }

export function useFlight(
  projects: readonly SkyProject[],
  anchor: string | undefined,
  trip: Journey | null,
  paused: boolean,
  frame?: Frame,
  feedback?: { id: string | null; kind: 'saved' | 'error' },
) {
  const stage = useRef<HTMLElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const nebula = useRef<HTMLDivElement>(null)
  const home = useRef<HTMLDivElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const visible = usePresentationVisibility()
  const reduce = useSyncExternalStore(subscribe, reduced)
  const still = reduce || paused
  const [size, setSize] = useState(() => ({ width: innerWidth, height: innerHeight }))
  const layout = useMemo(() => layoutSky(projects, size.width, size.height, anchor), [projects, size, anchor])
  const previous = useRef(layout)
  const renderer = useRef<ReturnType<typeof createSky> | null>(null)
  const time = useRef({ trip, elapsed: 0, clock: 0, echoStart: Infinity, feedback, saveStart: -Infinity })
  const previews = useRef(new Set<PaintPreview>())
  const subscribePreview = useCallback((paint: PaintPreview) => {
    const listeners = previews.current
    listeners.add(paint)
    paint(time.current.clock)
    return () => {
      listeners.delete(paint)
    }
  }, [])
  const [arrived, setArrived] = useState<Journey | null>(null)
  const [crossed, setCrossed] = useState<Journey | null>(null)
  const traveling = !!trip && !still && arrived !== trip
  const pointer = useRef({ x: 0, y: 0, hover: null as string | null })
  const interactiveUntil = useRef(0)
  const skip = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const node = stage.current!
    const observer = new ResizeObserver(() => {
      const width = node.clientWidth,
        height = node.clientHeight
      if (width && height)
        setSize((old) => (old.width === width && old.height === height ? old : { width, height }))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const node = stage.current!
    function move(e: PointerEvent) {
      if (e.pointerType !== 'mouse') return
      interactiveUntil.current = performance.now() + 650
      const rect = node.getBoundingClientRect()
      pointer.current.x = 0.5 - (e.clientX - rect.left) / rect.width
      pointer.current.y = 0.5 - (e.clientY - rect.top) / rect.height
    }
    function leave() {
      interactiveUntil.current = performance.now() + 650
      pointer.current = { x: 0, y: 0, hover: null }
    }
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerleave', leave)
    return () => {
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerleave', leave)
    }
  }, [])

  useLayoutEffect(() => {
    if (!visible) return
    const ctx = canvas.current!.getContext('2d')
    if (ctx) renderer.current ??= createSky(ctx, nebula.current!)
    // Drive both button hit areas and canvas centers from one interpolation.
    const priorLayout = previous.current
    const moving =
      !still &&
      !frame &&
      (!trip || trip.route === 'return' || trip.route === 'form') &&
      priorLayout.width === layout.width &&
      priorLayout.height === layout.height
    const scene = { ...layout, stars: layout.stars.map((star) => ({ ...star })) }
    previous.current = scene
    const buttons = home.current!.querySelectorAll<HTMLButtonElement>('[data-project]')
    const tracks = moving
      ? scene.stars.flatMap((star, index) => {
          const from = priorLayout.stars.find((item) => item.project.id === star.project.id)
          const button = buttons[index]
          return from && button && (from.x !== star.x || from.y !== star.y || from.d !== star.d)
            ? [{ star, from, to: layout.stars[index], button }]
            : []
        })
      : []
    let motionTime = 0
    const draw = renderer.current?.(scene)
    const timeline = time.current
    if (timeline.trip !== trip) {
      const prior = timeline.trip
      timeline.elapsed =
        prior?.route === 'enter' && trip?.route === 'return' && prior.star.id === trip.star.id
          ? (1 - cameraAt(prior, timeline.elapsed).flight) * duration(trip)
          : 0
      timeline.trip = trip
      timeline.echoStart =
        trip?.route === 'return' && trip.echo && !still ? timeline.clock + duration(trip) - 0.1 : Infinity
    }
    if (timeline.feedback !== feedback) {
      timeline.feedback = feedback
      timeline.saveStart = feedback?.kind === 'saved' && !still ? timeline.clock : -Infinity
    }
    if (still) {
      timeline.echoStart = Infinity
      timeline.saveStart = -Infinity
    }
    const span = trip ? duration(trip) : 0
    if (still) timeline.elapsed = span
    const homeLayer = home.current!
    const desk = reading.current!
    let last = performance.now(),
      request = 0,
      complete = false,
      passed = false
    function paint(delta: number) {
      if (tracks.length && motionTime < 0.48) {
        motionTime += delta
        const t = smooth(0, 0.48, motionTime)
        for (const { star, from, to, button } of tracks) {
          star.x = lerp(from.x, to.x, t)
          star.y = lerp(from.y, to.y, t)
          star.d = lerp(from.d, to.d, t)
          button.style.translate = t === 1 ? '' : star.x - to.x + 'px ' + (star.y - to.y) + 'px'
        }
      }
      const camera = cameraAt(trip, frame?.elapsed ?? timeline.elapsed)
      const { x, y, hover } = pointer.current
      draw?.({
        camera,
        trip,
        echo: timeline.clock - timeline.echoStart,
        save: timeline.clock - timeline.saveStart,
        savedId: feedback?.id,
        clock: frame?.clock ?? timeline.clock,
        delta,
        still,
        writing: desk.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA',
        pointerX: x,
        pointerY: y,
        hover: trip && trip.route !== 'return' ? null : hover,
      })
      for (const preview of previews.current) preview(frame?.clock ?? timeline.clock)
      homeLayer.style.opacity = String(camera.home)
      const switching = trip?.route === 'switch'
      desk.style.opacity = switching ? '1' : String(camera.reveal)
      desk.style.setProperty('--page-opacity', switching ? String(camera.reveal) : '1')
      desk.style.setProperty('--page-offset', camera.shift * layout.width + 'px')
      desk.style.transform = 'translateY(' + (switching ? 0 : 12 * (1 - camera.reveal)) + 'px)'
      if (!passed && trip?.route === 'switch' && camera.t >= 0.5) {
        passed = true
        setCrossed(trip)
      }
      if (!complete && trip && camera.t === 1) {
        complete = true
        setArrived(trip)
      }
    }
    let nextAmbient = 0
    function tick(now: number) {
      // The slow drift needs fewer paints. Keep flights and direct feedback at display cadence.
      const idle =
        (!trip || complete) &&
        (timeline.echoStart === Infinity || timeline.clock - timeline.echoStart >= 1.34) &&
        now >= interactiveUntil.current &&
        (!tracks.length || motionTime >= 0.48) &&
        timeline.clock - timeline.saveStart >= 1.34
      if (idle && now + 1 < nextAmbient) {
        request = requestAnimationFrame(tick)
        return
      }
      nextAmbient = idle ? Math.max(now, nextAmbient + 1000 / 30) : now
      const dt = Math.max(0, now - last) / 1000
      last = now
      timeline.elapsed = Math.min(span, timeline.elapsed + dt)
      const ambient = stage.current?.hasAttribute('data-settings') ? dt * 0.18 : dt
      timeline.clock += Math.min(ambient, 0.045)
      paint(ambient)
      request = requestAnimationFrame(tick)
    }
    skip.current = () => {
      timeline.elapsed = span
      paint(0)
    }
    paint(0)
    if (!still && !frame) request = requestAnimationFrame(tick)
    return () => {
      for (const { button } of tracks) button.style.translate = ''
      cancelAnimationFrame(request)
      skip.current = () => {}
    }
  }, [layout, visible, trip, still, frame, feedback])

  function hover(id: string | null) {
    interactiveUntil.current = performance.now() + 650
    pointer.current.hover = id
  }
  const current = trip?.route === 'switch' && crossed !== trip && traveling ? trip.from : trip?.star
  return {
    current,
    subscribePreview,
    stage,
    canvas,
    nebula,
    home,
    reading,
    hover,
    layout,
    still,
    reduce,
    traveling,
    skip: () => skip.current(),
  }
}
