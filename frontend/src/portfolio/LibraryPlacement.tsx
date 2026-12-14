import { GripVertical } from 'lucide-react'
import { useLayoutEffect, useRef, type PointerEvent } from 'react'

type Props = { placed: boolean; disabled: boolean; onPlace: () => void }

// A modal makes the real Desk inert. Keep its temporary hit area in the same top layer.
export function LibraryDropTarget() {
  return <div className="library-drop" hidden>
    <span role="status">Drop on Desk · Esc cancels</span>
  </div>
}

export function LibraryPlacement({ placed, disabled, onPlace }: Props) {
  const cancel = useRef<(() => void) | null>(null)
  const suppressClick = useRef(false)
  useLayoutEffect(() => () => cancel.current?.(), [disabled, placed, onPlace])

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return
    suppressClick.current = false
    if (disabled || placed || event.pointerType === 'touch') return
    const source: HTMLButtonElement = event.currentTarget
    const dialog = source.closest('dialog')
    const target = dialog?.querySelector<HTMLElement>('.library-drop')
    const desk = dialog?.closest('.project-desk')?.querySelector('.desk-surface')
    if (!dialog || !target || !desk || !target.hidden || !window.matchMedia?.('(min-width: 64rem)').matches) return

    const bounds = desk.getBoundingClientRect()
    const left = Math.max(0, bounds.left)
    const top = Math.max(0, bounds.top)
    const width = Math.min(dialog.getBoundingClientRect().left, bounds.right) - left
    const height = Math.min(window.innerHeight, bounds.bottom) - top
    if (width <= 0 || height <= 0) return

    const { pointerId, clientX, clientY } = event
    const controller = new AbortController()
    const { signal } = controller
    source.setPointerCapture(pointerId)
    const finish = () => {
      controller.abort()
      target.hidden = true
      target.removeAttribute('data-over')
      cancel.current = null
    }
    function stop() {
      suppressClick.current = true
      finish()
    }
    cancel.current = stop
    window.addEventListener('blur', stop, { signal })
    window.addEventListener('resize', stop, { signal })
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopPropagation()
      stop()
    }, { signal, capture: true })
    source.addEventListener('lostpointercapture', stop, { signal })
    source.addEventListener('pointercancel', stop, { signal })
    const overDesk = (pointer: globalThis.PointerEvent) =>
      target.contains(document.elementFromPoint(pointer.clientX, pointer.clientY))
    source.addEventListener('pointermove', pointer => {
      if (pointer.pointerId !== pointerId) return
      if (target.hidden) {
        if (Math.hypot(pointer.clientX - clientX, pointer.clientY - clientY) < 6) return
        suppressClick.current = true
        Object.assign(target.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
        target.hidden = false
      }
      target.toggleAttribute('data-over', overDesk(pointer))
    }, { signal })
    source.addEventListener('pointerup', pointer => {
      if (pointer.pointerId !== pointerId) return
      const drop = target.hasAttribute('data-over') && overDesk(pointer) && !source.closest('[hidden]')
      finish()
      if (drop) onPlace()
    }, { signal })
  }

  return <button type="button" className="desk-place" disabled={disabled} onPointerDown={begin}
    onClick={event => { if (!event.detail || !suppressClick.current) onPlace() }}>
    {!placed && <GripVertical aria-hidden size={16} />}
    {placed ? 'Locate on Desk' : 'Place on Desk'}
  </button>
}
