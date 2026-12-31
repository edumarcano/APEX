import { Check, ChevronDown } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export function Toggle({
  title,
  hint,
  checked,
  change,
  disabled,
}: {
  title: string
  hint?: string
  checked: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="pref-row">
      <span>
        {title}
        {hint && <small>{hint}</small>}
      </span>
      <button
        className="pref-toggle"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        disabled={disabled}
        onClick={() => change(!checked)}
      >
        <i />
      </button>
    </div>
  )
}
type Option<T> = { id: T; name: string; disabled?: boolean; icon?: ReactNode; hint?: string }
export function Choice<T extends string>({
  label,
  value,
  options,
  select,
  hover,
  summary,
  submenu,
  locked,
}: {
  label: string
  value: string
  options: readonly Option<T>[]
  select: (id: T) => void
  summary?: string
  submenu?: ReactNode
  locked?: boolean
  hover?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const selected = options.find((o) => o.id === value)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open) return
    const list = menu.current!,
      anchor = trigger.current!
    function position() {
      const rect = anchor.getBoundingClientRect()
      const dialog = anchor.closest('dialog')!
      const area = dialog.matches('.aurora') && window.innerWidth > 620
        ? new DOMRect(0, 0, window.innerWidth, window.innerHeight)
        : dialog.getBoundingClientRect()
      const parent = anchor.closest('[role=menu]')?.getBoundingClientRect()
      list.style.width = ''
      list.style.minHeight = ''
      if (parent && parent.left - area.left <= list.offsetWidth + 10) {
        // On compact screens replace the model list in place, leaving its
        // reasoning trigger visible for keyboard and touch navigation.
        list.style.width = parent.width + 'px'
        list.style.minHeight = Math.max(0, rect.top - parent.top) + 'px'
        list.style.left = parent.left + 'px'
        list.style.maxHeight = Math.max(0, rect.top - area.top - 10) + 'px'
        list.style.top = Math.min(parent.top, rect.top - list.offsetHeight) + 'px'
        return
      }
      if (parent) {
        list.style.left = parent.left - list.offsetWidth - 4 + 'px'
        list.style.maxHeight = Math.min(340, area.height - 20) + 'px'
        list.style.top = Math.min(rect.top, area.bottom - list.offsetHeight - 10) + 'px'
        return
      }
      const below = area.bottom - rect.bottom - 12,
        above = rect.top - area.top - 12
      const up = below < list.scrollHeight && above > below
      list.style.maxHeight = Math.min(340, Math.max(above, below)) + 'px'
      list.style.left = Math.max(area.left + 6, rect.right - list.offsetWidth) + 'px'
      list.style.top = (up ? rect.top - 6 - list.offsetHeight : rect.bottom + 6) + 'px'
    }
    position()
    const active =
      list.querySelector<HTMLButtonElement>('button[aria-checked=true]:enabled') ??
      list.querySelector<HTMLButtonElement>('button:enabled')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView({ block: 'nearest' })
    const dismiss = (e: Event) => {
      if (!anchor.contains(e.target as Node) && !list.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('resize', position)
    const panel = anchor.closest('.pref-scroll')
    panel?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('resize', position)
      panel?.removeEventListener('scroll', position)
    }
  }, [open])
  return (
    <div
      className="pref-choice"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
        if (e.key === 'Tab') setOpen(false)
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        if (!open) {
          setOpen(true)
          return
        }
        e.stopPropagation()
        const items = Array.from(
          menu.current!.querySelectorAll<HTMLButtonElement>(
            ':scope > button:enabled, :scope > .pref-choice > button:enabled',
          ),
        )
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
        ]?.focus()
      }}
    >
      <button
        type="button"
        ref={trigger}
        disabled={locked}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label + ', ' + (selected?.name ?? 'Choose model')}
        onPointerEnter={(e) => {
          if (hover && e.pointerType === 'mouse') setOpen(true)
        }}
        onClick={() => setOpen(!open)}
      >
        {selected?.icon}
        <span>
          {hover ? 'Reasoning' : (selected?.name ?? 'Choose model')}
          {summary && <em> · {summary}</em>}
        </span>
        {hover && selected?.name}
        {!locked && <ChevronDown />}
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={label}>
          {options.map((o) => (
            <button
              type="button"
              key={o.id}
              disabled={o.disabled}
              role="menuitemradio"
              aria-checked={o.id === value}
              tabIndex={-1}
              onClick={() => {
                close()
                if (value !== o.id) select(o.id)
              }}
            >
              <Check />
              {o.icon}
              {o.name}
              {o.hint && <small>{o.hint}</small>}
            </button>
          ))}
          {submenu}
        </div>
      )}
    </div>
  )
}
