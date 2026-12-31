import { useEffect, useRef, useState } from 'react'
import { Play, RotateCcw } from 'lucide-react'
import type { FlightRoute, FlightSpeed, UiSettings } from '../types/settings'
import { cameraAt, duration, layoutSky, type Journey, type SkyProject } from './sky'
import { createSky } from './skyCanvas'
import { Choice, Toggle } from './PreferenceControls'

const routes: Record<FlightRoute, string> = {
  focus_speed: 'Open from focus',
  deck_speed: 'Open from deck',
  return_speed: 'Return Home',
  switch_speed: 'Switch projects',
}
const defaults: Record<FlightRoute, FlightSpeed> = {
  focus_speed: 'cinematic',
  deck_speed: 'slow',
  return_speed: 'cinematic',
  switch_speed: 'cinematic',
}
const speeds = [
  { id: 'cinematic', name: 'Cinematic', hint: '1.18 s' },
  { id: 'slow', name: 'Slow motion', hint: '3.8 s' },
] as const
const stars: SkyProject[] = ['#ffc777', '#75b4ff', '#b296fc', '#68dfcc'].map((color, i) => ({
  color,
  id: String(i),
  name: '',
  placement: i === 3 ? 'deck' : 'focus',
  activity: { active: 4, saved: 12, weeks: 5, daysSinceEdit: 1 },
}))
type Replay = { key: FlightRoute; speed: FlightSpeed }

function Movie({ play, finish }: { play?: Replay; finish: (value: undefined) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null),
    nebula = useRef<HTMLDivElement>(null),
    progress = useRef<HTMLDivElement>(null)
  const renderer = useRef<ReturnType<typeof createSky> | null>(null)
  useEffect(() => {
    const node = canvas.current!,
      ctx = node.getContext('2d')
    if (!ctx) return
    const render = (renderer.current ??= createSky(ctx, nebula.current!))
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      if (!node.clientWidth || !node.clientHeight) return
      const layout = layoutSky(stars, node.clientWidth, node.clientHeight)
      const draw = render(layout)
      const trip: Journey | null = !play
        ? null
        : play.key === 'switch_speed'
          ? { route: 'switch', star: stars[1], from: stars[0], direction: 1, speed: play.speed }
          : {
              route: play.key === 'return_speed' ? 'return' : 'enter',
              star: stars[play.key === 'deck_speed' ? 3 : 0],
              speed: play.speed,
            }
      const start = performance.now()
      function tick(now: number) {
        const elapsed = Math.max(0, (now - start) / 1000)
        const camera = cameraAt(trip, elapsed)
        draw({
          camera,
          trip,
          clock: elapsed + 4,
          delta: 1 / 60,
          still: !trip,
          pointerX: 0,
          pointerY: 0,
          hover: null,
          writing: false,
          echo: Infinity,
          save: Infinity,
        })
        progress.current!.style.transform = 'scaleX(' + (trip ? camera.t : 0) + ')'
        if (trip && elapsed < duration(trip)) frame = requestAnimationFrame(tick)
        else if (trip) finish(undefined)
      }
      tick(start)
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [play, finish])
  return (
    <div className="speed-preview">
      <div ref={nebula} />
      <canvas ref={canvas} aria-label="Home transition preview" />
      {play && <span role="status">{routes[play.key]}</span>}
      <i ref={progress} />
    </div>
  )
}
export function FlightSettings({
  ui,
  save,
  reduced,
}: {
  ui: UiSettings
  save: (patch: Partial<UiSettings>) => void
  reduced: boolean
}) {
  const [play, setPlay] = useState<Replay>()
  return (
    <>
      <Movie play={reduced ? undefined : play} finish={setPlay} />
      <div className="pref-group">
        <h3>Transitions</h3>
        <button
          onClick={() => {
            setPlay(undefined)
            save(defaults)
          }}
        >
          <RotateCcw />
          Restore defaults
        </button>
      </div>
      {(Object.keys(routes) as FlightRoute[]).map((key) => {
        const speed = ui[key] ?? defaults[key]
        return (
          <div className="pref-row" key={key}>
            <span>{routes[key]}</span>
            <Choice
              label={routes[key]}
              value={speed}
              options={speeds}
              select={(value) => {
                setPlay(undefined)
                save({ [key]: value })
              }}
            />
            <button
              className="replay"
              aria-label={'Replay ' + routes[key]}
              disabled={reduced}
              onClick={(e) => {
                e.currentTarget.closest('.pref-scroll')?.scrollTo(0, 0)
                setPlay({ key, speed })
              }}
            >
              <Play />
            </button>
          </div>
        )
      })}
      <Toggle
        title="Reduce motion"
        hint={
          reduced && !ui.reduced_motion
            ? 'Motion is reduced by your operating system.'
            : 'Pause the sky and skip travel animations.'
        }
        checked={!!ui.reduced_motion}
        change={(reduced_motion) => {
          setPlay(undefined)
          save({ reduced_motion })
        }}
      />
    </>
  )
}
