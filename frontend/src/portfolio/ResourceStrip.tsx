import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { API_BASE } from '../lib/api'
import { usePresentationVisibility } from '../hooks/usePresentationVisibility'
import { isRecord } from './data'

type Capacity = { total: number; free: number }
type Sample = { at: number; cpu?: number; ram?: Capacity; disk?: Capacity }
function capacity(v: unknown): Capacity | undefined {
  if (
    !isRecord(v) ||
    typeof v.total !== 'number' ||
    typeof v.free !== 'number' ||
    !Number.isSafeInteger(v.total) ||
    !Number.isSafeInteger(v.free) ||
    v.total <= 0 ||
    v.free < 0 ||
    v.free > v.total
  )
    return
  return { total: v.total, free: v.free }
}
function useSamples() {
  const visible = usePresentationVisibility()
  const [samples, set] = useState<Sample[]>([])
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    let timer: number
    async function poll() {
      const at = Date.now()
      const point: Sample = { at }
      try {
        const response = await fetch(API_BASE + '/api/v1/diagnostics/resources', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3500)]),
        })
        const data: unknown = response.ok ? await response.json() : null
        if (isRecord(data)) {
          if (typeof data.cpu === 'number' && data.cpu >= 0 && data.cpu <= 100) point.cpu = data.cpu
          point.ram = capacity(data.ram)
          point.disk = capacity(data.disk)
        }
      } catch {
        /* A missing observation leaves a gap in the graph. */
      }
      if (controller.signal.aborted) return
      set((old) => [...old.filter((s) => s.at < at && s.at > at - 60000), point])
      timer = window.setTimeout(poll, Math.max(100, 1000 - (Date.now() - at)))
    }
    void poll()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [visible])
  return samples
}
function percent(c?: Capacity) {
  return c && (1 - c.free / c.total) * 100
}
function gb(n: number) {
  return (n / 1073741824).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GiB'
}
function graph(points: Sample[], key: 'cpu' | 'ram') {
  const end = points.at(-1)?.at ?? 0
  let previous = 0
  const coords = points
    .map((s) => {
      const value = key === 'cpu' ? s.cpu : percent(s.ram)
      if (value === undefined) {
        previous = 0
        return ''
      }
      const x = 300 - (end - s.at) / 200
      const y = 52 - value * 0.49
      const path = (s.at - previous > 1650 ? 'M' : 'L') + x + ' ' + y + 'h0.1'
      previous = s.at
      return path
    })
    .join(' ')
  return (
    <svg aria-hidden="true" viewBox="0 0 300 56" preserveAspectRatio="none">
      <path
        d={coords}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
export function ResourceStrip({ expanded, open }: { expanded: boolean; open: () => void }) {
  const points = useSamples()
  const current = points.at(-1)
  const readings = points.flatMap((p) => (p.cpu === undefined ? [] : [p.cpu]))
  const cells = (['cpu', 'ram', 'disk'] as const).map((key) => {
    const c = key === 'cpu' ? undefined : current?.[key]
    const value = key === 'cpu' ? current?.cpu : percent(c)
    const info = c
      ? key === 'disk'
        ? gb(c.free) + ' free on profile drive · ' + gb(c.total) + ' total'
        : gb(c.total - c.free) + ' used · ' + gb(c.free) + ' available · ' + gb(c.total) + ' installed'
      : key === 'cpu' && readings.length
        ? 'Average ' +
          (readings.reduce((a, b) => a + b) / readings.length).toFixed(1) +
          '% · Peak ' +
          Math.max(...readings).toFixed(1) +
          '%'
        : ''
    return (
      <span key={key} className={'meter ' + key}>
        <span>
          {key === 'disk' ? 'Disk' : key.toUpperCase()}
          <b>{value === undefined ? (current ? '—' : '…') : Math.round(value) + '%'}</b>
        </span>
        {key === 'disk' ? (
          <span className="capacity">
            <i style={{ width: (value ?? 0) + '%' }} />
          </span>
        ) : (
          graph(points, key)
        )}
        {expanded ? (
          <small>{info || 'Reading unavailable'}</small>
        ) : key === 'disk' && c ? (
          <small>{gb(c.free)} free</small>
        ) : null}
      </span>
    )
  })
  return expanded ? (
    <div className="resource-detail">
      <h3>Computer · Last 60 seconds</h3>
      {cells}
      <p>Only observed samples are shown. Gaps indicate missing readings.</p>
    </div>
  ) : (
    <button
      className="resource-strip"
      data-detail="Resources"
      onClick={open}
      aria-label="Resources"
      aria-describedby="workspace-readings"
    >
      <span id="workspace-readings" className="sr-only">
        {[current?.cpu, percent(current?.ram), percent(current?.disk)]
          .map(
            (v, i) =>
              ['CPU', 'RAM', 'Disk'][i] + ' ' + (v === undefined ? 'unavailable' : Math.round(v) + '%'),
          )
          .join(', ')}
      </span>
      {cells}
      <ChevronRight />
    </button>
  )
}
