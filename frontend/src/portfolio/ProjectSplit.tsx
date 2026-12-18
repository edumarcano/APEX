import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import './projectSplit.css'

export type ProjectSplitProps = {
  main: ReactNode
  panel: ReactNode
  width: number
  onWidth: (width: number) => void
  open: boolean
  onCompact?: (compact: boolean) => void
  busy: boolean
  defaultWidth?: number
}

const divider = 24
const mainMinimum = 340
const panelMinimum = 304

type Drag = { pointer: number, x: number, width: number, available: number, current: number }

export function ProjectSplit({
  main, panel, width, onWidth, open, onCompact, busy, defaultWidth = 48,
}: ProjectSplitProps) {
  const root = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const [size, setSize] = useState(0)
  const [drag, setDrag] = useState<Drag | null>(null)

  useLayoutEffect(() => {
    const element = root.current!
    function measure() {
      setSize(Math.min(window.innerWidth, element.clientWidth || window.innerWidth))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  const available = size - divider
  const compact = size <= 700 || available < mainMinimum + panelMinimum
  const split = open && !compact
  useLayoutEffect(() => {
    if (size) onCompact?.(compact)
  }, [compact, onCompact, size])

  const min = split ? Math.max(10, Math.ceil(panelMinimum * 100 / available)) : 10
  const max = split ? Math.min(90, Math.floor(100 - mainMinimum * 100 / available)) : 90
  const clamp = (value: number) => Math.max(min, Math.min(max, value))
  const committed = clamp(width)
  if (drag && (!split || busy || drag.available !== available || drag.width !== width)) setDrag(null)
  const shown = drag?.current ?? committed

  const pointer = drag?.pointer
  useLayoutEffect(() => {
    if (pointer == null) return
    const target = handle.current!
    function cancel() { setDrag(null) }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      if (target.hasPointerCapture?.(pointer)) target.releasePointerCapture(pointer)
    }
  }, [pointer])

  function resize(x: number, finish: boolean) {
    if (!drag) return
    const current = clamp(committed + Math.round((drag.x - x) * 100 / available))
    if (finish) {
      setDrag(null)
      if (current !== committed) onWidth(current)
    } else {
      setDrag({ ...drag, current })
    }
  }

  function reset() {
    if (split && !busy && !drag && width !== defaultWidth) onWidth(defaultWidth)
  }

  return (
    <div ref={root} className="project-split" style={{
      gridTemplateColumns: split ? `minmax(0, 1fr) ${divider}px ${shown * available / 100}px` : 'minmax(0, 1fr)',
    }}>
      <div className="project-split-main" hidden={compact && open} inert={compact && open}>{main}</div>
      <div
        ref={handle}
        hidden={!split}
        className="project-split-divider"
        role="separator"
        tabIndex={busy ? -1 : 0}
        aria-disabled={busy}
        aria-label="Panel width"
        aria-controls={panelId}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={shown}
        aria-valuetext={`${shown}%`}
        aria-description="Use Left and Right to resize, Home and End for limits, or Enter to reset."
        title="Drag to resize or double-click to reset"
        data-dragging={drag ? '' : undefined}
        onDoubleClick={reset}
        onKeyDown={event => {
          if (!split || busy || drag || event.altKey || event.ctrlKey || event.metaKey) return
          const step = event.shiftKey ? 5 : 1
          const sizes: Record<string, number> = {
            ArrowLeft: committed + step, ArrowRight: committed - step, Home: min, End: max,
          }
          if (!Object.hasOwn(sizes, event.key) && event.key !== 'Enter') return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Enter') reset()
          else if (clamp(sizes[event.key]) !== committed) onWidth(clamp(sizes[event.key]))
        }}
        onPointerDown={event => {
          if (!split || busy || drag || !event.isPrimary || event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag({ pointer: event.pointerId, x: event.clientX, width, available, current: committed })
        }}
        onPointerMove={event => { if (pointer === event.pointerId) resize(event.clientX, false) }}
        onPointerUp={event => { if (pointer === event.pointerId) resize(event.clientX, true) }}
        onPointerCancel={event => { if (pointer === event.pointerId) setDrag(null) }}
        onLostPointerCapture={event => { if (pointer === event.pointerId) setDrag(null) }}
      />
      <div id={panelId} className="project-split-panel" hidden={!open} inert={!open}>{panel}</div>
    </div>
  )
}
