import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'
import type { SkyLayout, SkyProject } from './sky'
import { place, type Order } from './arrangement'

type Point = { x: number; y: number }
type Gesture = {
  source: SkyProject
  origin: Point
  pointer: number
  anchor?: string
  active: boolean
}
type Preview = {
  label: string
  target?: string
  next?: Order
  page?: string
}

function destination(layout: SkyLayout, order: Order, source: SkyProject, { x, y }: Point): Preview {
  const { width, height, stars, start, limit, deck } = layout
  const cancel = { label: 'Release to cancel' }
  const u = x / width
  const v = y / height
  if (u < 0 || u > 1 || v < 0 || v > 1) return cancel
  if (v > 0.6 && v < 0.82 && deck.length > limit && (u < 0.09 || u > 0.91)) {
    const forward = u > 0.91
    const page = deck[start + (forward ? limit : -limit)]
    return page ? { page: page.id, label: forward ? 'Next page' : 'Previous page' } : cancel
  }
  let nearest = Infinity
  let target: SkyProject | undefined
  for (const star of stars) {
    const distance = Math.hypot(x - star.x, y - star.y)
    if (distance < Math.max(star.d * 0.62, 30) && distance < nearest) {
      target = star.project
      nearest = distance
    }
  }
  if (target) {
    if (target.id === source.id) return cancel
    return {
      target: target.id,
      label: 'Swap ' + source.name + ' and ' + target.name,
      next: place(order, source.id, target.id),
    }
  }
  const toFocus = source.placement === 'deck'
  if (toFocus ? v <= 0.11 || v >= 0.58 : v <= 0.602 || v >= 0.865) return cancel
  const next = place(order, source.id)
  if (next === order) return {
    label: toFocus ? 'Drop on a focus star to replace it' : 'Keep one in focus. Drop on a deck star to swap.',
  }
  return { next, label: toFocus ? 'Add ' + source.name + ' to focus' : 'Send ' + source.name + ' to deck' }
}

export function useStarDrag(
  home: RefObject<HTMLDivElement | null>,
  layout: SkyLayout,
  order: Order,
  scope: string | undefined,
  anchor: string | undefined,
  setAnchor: (id?: string) => void,
  drop: (next: Order) => void,
) {
  const gesture = useRef<Gesture | null>(null)
  const suppress = useRef(false)
  const restore = useRef<string | undefined>(undefined)
  const [drag, setDrag] = useState<(Point & { source: SkyProject })>()
  const preview = drag && destination(layout, order, drag.source, drag)
  const page = preview?.page
  useEffect(() => {
    if (!page) return
    const timer = setTimeout(() => setAnchor(page), 650)
    return () => clearTimeout(timer)
  }, [page, setAnchor])

  function finish(next?: Order) {
    const current = gesture.current
    gesture.current = null
    if (!current) return
    if (!current.active) {
      suppress.current = true
      return
    }
    setDrag(undefined)
    restore.current = current.source.id
    if (!next) setAnchor(current.anchor)
    else {
      if (next.deck.includes(current.source.id)) setAnchor(current.source.id)
      drop(next)
    }
  }

  useLayoutEffect(() => {
    if (!scope || !restore.current) return
    const id = restore.current
    restore.current = undefined
    const focused = document.activeElement
    if (focused !== document.body && focused !== home.current?.parentElement &&
        !(focused instanceof HTMLElement && focused.dataset.project === id)) return
    const button = Array.from(home.current?.querySelectorAll('button') ?? []).find(b => b.dataset.project === id)
    ;(button ?? home.current?.parentElement)?.focus({ preventScroll: true })
  })

  const cancel = useEffectEvent(() => finish())
  useLayoutEffect(() => {
    function key(event: KeyboardEvent) {
      if (!gesture.current) return
      if (event.key === 'Escape' || event.key === 'Tab') cancel()
      if (event.key !== 'Tab') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [scope])

  function position(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  return {
    drag,
    preview,
    events: {
      onPointerDown(e: PointerEvent<HTMLDivElement>) {
        if (gesture.current || e.button !== 0 || !e.isPrimary) return
        suppress.current = false
        const button = (e.target as Element).closest<HTMLButtonElement>('button[data-project]')
        const source = layout.stars.find(s => s.project.id === button?.dataset.project)?.project
        if (!scope || !button || !source) return
        button.focus({ preventScroll: true })
        if (e.isTrusted) button.setPointerCapture(e.pointerId)
        gesture.current = { source, pointer: e.pointerId, origin: position(e), anchor, active: false }
      },
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const current = gesture.current
        if (!current || current.pointer !== e.pointerId) return
        const point = position(e)
        if (!current.active) {
          if (Math.hypot(point.x - current.origin.x, point.y - current.origin.y) < 7) return
          // The source button may unmount when paging across the deck.
          if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId)
          current.active = true
          suppress.current = true
        }
        setDrag({ ...point, source: current.source })
      },
      onPointerUp(e: PointerEvent<HTMLDivElement>) {
        const current = gesture.current
        if (current?.pointer !== e.pointerId) return
        if (!current.active) gesture.current = null
        else finish(destination(layout, order, current.source, position(e)).next)
      },
      onPointerCancel(e: PointerEvent) {
        if (gesture.current?.pointer === e.pointerId) finish()
      },
      onLostPointerCapture(e: PointerEvent) {
        if (gesture.current?.pointer === e.pointerId && (!gesture.current.active || e.target === e.currentTarget)) finish()
      },
      onClickCapture(e: MouseEvent) {
        if (suppress.current && e.detail > 0) {
          e.preventDefault()
          e.stopPropagation()
          suppress.current = false
        }
      },
    },
  }
}
