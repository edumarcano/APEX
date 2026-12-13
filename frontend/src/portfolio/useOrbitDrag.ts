import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'

import type { ProjectChoice, ProjectHomeEntry } from './projectChoices'

export type OrbitHandle = ReturnType<ReturnType<typeof useOrbitDrag>['handle']>
type Destination = number | 'deck' | 'enter'
type Gesture = {
  scope: string
  source: ProjectHomeEntry
  pointer: number
  x: number
  y: number
  preview?: { target: Destination | null; above: boolean }
}

function hit(x: number, y: number): Destination | null {
  const value = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-orbit-drop]')?.dataset.orbitDrop
  if (value === 'deck' || value === 'enter') return value
  return value ? Number(value) : null
}

export function exchangePreview(source: ProjectHomeEntry, rank: number, target: ProjectHomeEntry, destination: number) {
  return `${source.name} → #${destination} · ${target.name} → ${rank ? `#${rank}` : 'On deck'}`
}

export function useOrbitDrag(scope: string | null, shortlist: ProjectHomeEntry[], ranks: Map<string, number>,
  save: (id: string, choice: ProjectChoice, focusId: string) => Promise<boolean>) {
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const suppressClick = useRef(false)
  if (gesture && gesture.scope !== scope) setGesture(null)

  const pressed = !!gesture
  useEffect(() => {
    if (!pressed) return
    function cancel() {
      suppressClick.current = true
      setGesture(null)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', cancel)
    }
  }, [pressed])

  const source = gesture?.source
  const rank = source ? ranks.get(source.id) ?? 0 : 0
  const destination = gesture?.preview?.target
  const target = typeof destination === 'number' ? shortlist[destination - 1] : null

  function dropZone(place: Destination) {
    if (!source || place === rank || (place === 'deck' && !rank) || (place === 'enter' && rank)) return {}
    return { 'data-orbit-drop': place, 'data-orbit-current': gesture?.preview && destination === place }
  }

  function cancelPointer(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerId === gesture?.pointer) setGesture(null)
  }

  function handle(project: ProjectHomeEntry) {
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (!scope || !event.isPrimary || event.button !== 0 || gesture) return
        suppressClick.current = false
        event.currentTarget.setPointerCapture(event.pointerId)
        setGesture({ scope, source: project, pointer: event.pointerId, x: event.clientX, y: event.clientY })
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (!gesture || event.pointerId !== gesture.pointer) return
        const { clientX: x, clientY: y } = event
        if (!gesture.preview && Math.hypot(x - gesture.x, y - gesture.y) < 6) return
        suppressClick.current = true
        const preview = { target: hit(x, y), above: y > window.innerHeight / 2 }
        if (preview.target !== destination || preview.above !== gesture.preview?.above) setGesture({ ...gesture, preview })
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (!gesture || event.pointerId !== gesture.pointer) return
        setGesture(null)
        if (!source || !destination || hit(event.clientX, event.clientY) !== destination) return
        const choice: ProjectChoice = target ? { action: 'exchange', target_id: target.id }
          : { action: destination === 'deck' ? 'leave' : 'enter' }
        void save(source.id, choice, event.currentTarget.id)
      },
      onPointerCancel: cancelPointer,
      onLostPointerCapture: cancelPointer,
      onClickCapture(event: MouseEvent<HTMLButtonElement>) {
        if (event.detail && suppressClick.current) event.stopPropagation()
      },
    }
  }

  const message = gesture?.preview && source && (target ? exchangePreview(source, rank, target, ranks.get(target.id)!)
    : destination === 'deck' ? `${source.name} → On deck`
      : destination === 'enter' ? `${source.name} → #${shortlist.length + 1}`
        : rank ? 'Drop on another rank or On deck. Esc cancels.' : 'Drop on a rank to replace it or In focus to append. Esc cancels.')
  return { handle, dropZone, message, above: gesture?.preview?.above, showDeck: !!gesture?.preview && !!rank }
}
