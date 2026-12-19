import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef, type PointerEvent } from 'react'

import type { ProjectReference } from './projectChoices'

export function BrowsePlacement({ title, items, disabled, onPlace }: {
  title: string
  items: ProjectReference[]
  disabled: boolean
  onPlace: (beforeId?: string) => void
}) {
  const cancel = useRef<(() => void) | null>(null)
  const suppress = useRef(false)
  useLayoutEffect(() => () => cancel.current?.(), [disabled, items, onPlace])

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return
    suppress.current = false
    const button: HTMLButtonElement = event.currentTarget
    const workspace = button.closest('[data-browse-workspace]')
    const desk = workspace?.querySelector<HTMLElement>('.desk-surface')
    const preview = button.closest('.project-browse')?.querySelector<HTMLElement>('[data-browse-preview]')
    if (!desk || !preview || !desk.getBoundingClientRect().width || !preview.hidden) return
    const { pointerId, clientX, clientY } = event
    const controller = new AbortController()
    const { signal } = controller
    let target: HTMLElement | null = null
    function stop() {
      controller.abort()
      suppress.current = true
      target?.removeAttribute('data-insert')
      desk!.removeAttribute('data-receiving')
      preview!.hidden = true
      preview!.textContent = ''
      cancel.current = null
    }
    cancel.current = stop
    button.setPointerCapture(pointerId)
    window.addEventListener('blur', stop, { signal })
    window.addEventListener('resize', stop, { signal })
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopPropagation()
      stop()
    }, { signal, capture: true })
    button.addEventListener('lostpointercapture', stop, { signal })
    button.addEventListener('pointercancel', stop, { signal })
    const hit = (pointer: globalThis.PointerEvent) => {
      const node = document.elementFromPoint(pointer.clientX, pointer.clientY)
      if (!node || !desk.contains(node)) return null
      const slot = node.closest<HTMLElement>('[data-desk-index]')
      if (!slot) return desk
      const bounds = slot.getBoundingClientRect()
      if (pointer.clientY < bounds.top + bounds.height / 2) return slot
      return slot.nextElementSibling instanceof HTMLElement ? slot.nextElementSibling : desk
    }
    button.addEventListener('pointermove', pointer => {
      if (pointer.pointerId !== pointerId) return
      if (preview.hidden && Math.hypot(pointer.clientX - clientX, pointer.clientY - clientY) < 6) return
      suppress.current = true
      preview.hidden = false
      desk.toggleAttribute('data-receiving', true)
      target?.removeAttribute('data-insert')
      target = hit(pointer)
      target?.toggleAttribute('data-insert', true)
      const before = target && items[Number(target.dataset.deskIndex)]
      preview.textContent = !target ? 'Drop on Desk · Esc cancels' :
        before ? 'Insert before ' + before.title : 'Add at end of Desk'
    }, { signal })
    button.addEventListener('pointerup', pointer => {
      if (pointer.pointerId !== pointerId) return
      const drop = target && target === hit(pointer) && !button.closest('[hidden]')
      const before = target && items[Number(target.dataset.deskIndex)]
      const clicked = preview.hidden
      stop()
      if (clicked) suppress.current = false
      if (drop) onPlace(before?.id)
    }, { signal })
  }

  return <button type="button" className="browse-add" aria-label={'Add to focus · ' + title}
    aria-description="Activate to add at the end or drag onto Desk. Escape cancels a drag."
    title="Add to focus or drag onto Desk" disabled={disabled} onPointerDown={begin}
    onClick={event => { if (!event.detail || !suppress.current) onPlace() }}>
    <Plus aria-hidden size={18} />
  </button>
}
