import { useLayoutEffect, useRef, useState } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import './imageViewer.css'

type View = { zoom: number; x: number; y: number }
const fit: View = { zoom: 1, x: 0, y: 0 }
const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v))

export function ImageViewer({ data, title }: { data: string; title: string }) {
  const frame = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const [view, setView] = useState(fit)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const [failed, setFailed] = useState(false)
  function adjust(next: (current: View) => View) {
    const box = frame.current,
      img = image.current
    if (!box || !img) return
    const { clientWidth: w, clientHeight: h } = box
    const width = img.clientWidth,
      height = img.clientHeight
    setView((current) => {
      const v = next(current)
      return {
        zoom: v.zoom,
        x: clamp(v.x, Math.max(0, (width * v.zoom - w) / 2)),
        y: clamp(v.y, Math.max(0, (height * v.zoom - h) / 2)),
      }
    })
  }
  function zoomBy(factor: number, x = 0, y = 0) {
    adjust((v) => {
      const zoom = Math.min(8, Math.max(1, v.zoom * factor))
      return { zoom, x: x + ((v.x - x) * zoom) / v.zoom, y: y + ((v.y - y) * zoom) / v.zoom }
    })
  }
  function pan(x: number, y: number) {
    adjust((v) => ({ ...v, x: v.x + x, y: v.y + y }))
  }
  useLayoutEffect(() => {
    const el = frame.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => adjust((v) => v))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  if (failed) return <p role="alert">Image preview unavailable.</p>
  return (
    <div className="image-viewer">
      <div
        className="image-frame"
        tabIndex={0}
        role="group"
        aria-label="Image preview"
        ref={frame}
        data-zoomed={view.zoom > 1}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) return
          const r = e.currentTarget.getBoundingClientRect()
          zoomBy(
            Math.exp(-e.deltaY * 0.002),
            e.clientX - r.left - r.width / 2,
            e.clientY - r.top - r.height / 2,
          )
        }}
        onDoubleClick={() => (view.zoom > 1 ? setView(fit) : zoomBy(2))}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        }}
        onPointerMove={(e) => {
          const start = drag.current
          if (!start || start.id !== e.pointerId) return
          pan(e.clientX - start.x, e.clientY - start.y)
          start.x = e.clientX
          start.y = e.clientY
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.altKey || e.metaKey) return
          switch (e.key) {
            case '+':
            case '=':
              zoomBy(1.25)
              break
            case '-':
              zoomBy(0.8)
              break
            case '0':
              setView(fit)
              break
            case 'ArrowLeft':
              pan(60, 0)
              break
            case 'ArrowRight':
              pan(-60, 0)
              break
            case 'ArrowDown':
              pan(0, -60)
              break
            case 'ArrowUp':
              pan(0, 60)
              break
            default:
              return
          }
          e.preventDefault()
        }}
      >
        <img
          ref={image}
          draggable={false}
          alt={title}
          src={'data:image/png;base64,' + data}
          onError={() => setFailed(true)}
          style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')' }}
        />
      </div>
      <div className="image-controls">
        <button type="button" aria-label="Zoom out" disabled={view.zoom <= 1} onClick={() => zoomBy(0.8)}>
          <Minus />
        </button>
        <output aria-label="Zoom relative to fit">{Math.round(view.zoom * 100)}%</output>
        <button type="button" aria-label="Zoom in" disabled={view.zoom >= 8} onClick={() => zoomBy(1.25)}>
          <Plus />
        </button>
        <button type="button" aria-label="Fit image" onClick={() => setView(fit)}>
          <Maximize />
          Fit
        </button>
      </div>
    </div>
  )
}
