import { CircleDot, Compass, Ellipsis, FileText, GitPullRequest, Hourglass, Link2, NotebookPen, Pin, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'

import { isNotionUrl } from './notion'
import type { DeskRole, ProjectReference, WaitingChoice } from './projectChoices'
import type { PinStatus } from './types'
import './desk.css'

type DeskProps = {
  items: ProjectReference[]
  startHereId: string | null
  waiting: WaitingChoice | null
  busy: boolean
  onAssign: (id: string, role: DeskRole) => void
  onChange: (items: string[], startHereId: string | null, waitingId: string | null) => void
  onLibrary?: () => void
  inviteLabel?: string
  renderOpen: (item: ProjectReference) => ReactNode
  locateId: string | null
  locateRequest?: object | null
  pinStatuses?: ReadonlyMap<string, PinStatus>
  renderPinActions?: (pinId: string) => ReactNode
  onCaptureItem?: (itemId: string) => void
}

function artwork({ source, url, item_kind }: ProjectReference) {
  switch (source.kind) {
    case 'local_file': return { icon: FileText, label: 'Document', shape: 'document' }
    case 'pin': return { icon: Pin, label: 'Pin', shape: 'pin' }
    case 'github':
      if (item_kind === 'release') return { icon: CircleDot, label: 'Release', shape: 'issue' }
      if (item_kind === 'pull_request' || url?.includes('/pull/')) return { icon: GitPullRequest, label: 'Pull request', shape: 'pull' }
      return { icon: CircleDot, label: item_kind === 'issue' || url ? 'Issue' : 'GitHub', shape: 'issue' }
    case 'link': return isNotionUrl(source.locator)
      ? { icon: NotebookPen, label: 'Notion note', shape: 'note' }
      : { icon: Link2, label: 'Link', shape: 'link' }
  }
}

const roles = ['Start here', 'Waiting'] as const
type Place = number | typeof roles[number]
type Interaction =
  | { scope: string; index: number; mode: 'actions' | 'remove' }
  | { scope: string; index: number; mode: 'drag'; pointer: number; x: number; y: number; target?: Place | null }

const pinLabels: Record<PinStatus, string> = { note: 'Note', next_up: 'Next up', done: 'Done' }

export function DeskSurface({
  items, startHereId, waiting, busy, onAssign, onChange, onLibrary, renderOpen, locateId, locateRequest,
  pinStatuses, renderPinActions, onCaptureItem, inviteLabel = 'Open Library',
}: DeskProps) {
  const ids = items.map(item => item.id)
  // Promote the role visually while keeping all placement operations in saved coordinates.
  const order = items.map((_, index) => index)
  const start = startHereId ? ids.indexOf(startHereId) : -1
  if (start > 0) order.unshift(...order.splice(start, 1))
  const waitingId = waiting?.reference_id ?? null
  const assigned = { 'Start here': startHereId, Waiting: waitingId }
  const scope = JSON.stringify([ids, startHereId, waiting])
  const [active, setInteraction] = useState<Interaction | null>(null)
  const interaction = !busy && active?.scope === scope ? active : null
  if (active && !interaction) setInteraction(null)
  const drag = interaction?.mode === 'drag' ? interaction : null
  const selected = interaction && items[interaction.index]
  const target = drag?.target
  const surface = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const located = useRef<string | object | null>(null)
  const removed = useRef<{ id: string; index: number } | null>(null)
  const locate = locateId ? order.indexOf(ids.indexOf(locateId)) : -1

  useEffect(() => {
    if (removed.current && !busy) {
      const { id, index } = removed.current
      removed.current = null
      if (!items.some(item => item.id === id)) {
        const slots = surface.current?.querySelectorAll<HTMLElement>('.desk-slot')
        const neighbor = slots?.[Math.min(index, items.length - 1)]
        const next = neighbor?.querySelector<HTMLElement>('button:enabled, a[href]') ??
          surface.current?.querySelector<HTMLElement>('.desk-invite')
        next?.focus()
      }
    }
  }, [items, busy])

  useEffect(() => {
    if (!locateId) located.current = null
    if (locate >= 0 && !busy && located.current !== (locateRequest ?? locateId)) {
      located.current = locateRequest ?? locateId
      const slot = surface.current?.querySelectorAll<HTMLElement>('.desk-slot')[locate]
      slot?.querySelector<HTMLElement>('button:enabled, a[href]')?.focus()
    }
  }, [locate, locateId, locateRequest, busy])

  const suppressClick = useRef(false)
  const dragging = !!drag
  useEffect(() => {
    if (!dragging) return
    function cancel() { suppressClick.current = true; setInteraction(null) }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') cancel()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', cancel)
    }
  }, [dragging])

  function close() {
    surface.current?.querySelector<HTMLDialogElement>('.desk-actions')?.close()
    setInteraction(null)
    trigger.current?.focus()
  }

  function place(destination: Place) {
    if (!interaction || !selected || busy) return
    if (!drag) close()
    else setInteraction(null)
    if (typeof destination === 'number') {
      if (interaction.index === destination) return
      const next = [...ids]
      next.splice(interaction.index, 1)
      next.splice(destination, 0, selected.id)
      onChange(next, startHereId, waitingId)
    } else {
      if (assigned[destination] !== selected.id) onAssign(selected.id, destination === 'Waiting' ? 'waiting' : 'start_here')
      else if (destination === 'Waiting') onChange(ids, startHereId, null)
      else onChange(ids, null, waitingId)
    }
  }

  function dropZone(destination: Place) {
    if (!drag || (typeof destination === 'number' ? destination === drag.index : assigned[destination] === selected?.id)) return {}
    return {
      'data-desk-drop': destination,
      'data-destination': target === undefined ? undefined : target === destination ? 'current' : 'valid',
    }
  }

  function hit(event: PointerEvent): Place | null {
    const node = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-desk-drop]')
    if (!node || !surface.current?.contains(node)) return null
    const value = node.dataset.deskDrop
    return value === 'Start here' || value === 'Waiting' ? value : Number(value)
  }

  function handle(index: number) {
    return {
      onDragStart: (event: React.DragEvent) => event.preventDefault(),
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (busy || interaction || !event.isPrimary || event.button !== 0 ||
          (event.target as Element).closest('dialog, input, textarea')) return
        suppressClick.current = false
        const handle = (event.target as Element).closest('button, a') ?? event.currentTarget
        handle.setPointerCapture(event.pointerId)
        setInteraction({ mode: 'drag', index, scope, pointer: event.pointerId, x: event.clientX, y: event.clientY })
      },
      onPointerMove(event: PointerEvent) {
        if (!drag || drag.pointer !== event.pointerId) return
        if (target === undefined && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return
        suppressClick.current = true
        const destination = hit(event)
        if (target !== destination) setInteraction({ ...drag, target: destination })
      },
      onPointerUp(event: PointerEvent) {
        if (!drag || drag.pointer !== event.pointerId) return
        setInteraction(null)
        if (target != null && hit(event) === target) place(target)
      },
      onLostPointerCapture(event: PointerEvent) {
        if (drag?.pointer === event.pointerId) setInteraction(null)
      },
      onPointerCancel(event: PointerEvent) {
        if (drag?.pointer === event.pointerId) setInteraction(null)
      },
      onClickCapture(event: React.MouseEvent) {
        if (event.detail && suppressClick.current) {
          event.preventDefault()
          event.stopPropagation()
        }
      },
    }
  }

  const held = roles.filter(role => assigned[role] === selected?.id)
  function remove() {
    if (!interaction || !selected || busy) return
    if (held.length && interaction.mode !== 'remove') {
      setInteraction({ ...interaction, mode: 'remove' })
      return
    }
    removed.current = { id: selected.id, index: order.indexOf(interaction.index) }
    close()
    onChange(ids.filter(id => id !== selected.id), startHereId === selected.id ? null : startHereId,
      waitingId === selected.id ? null : waitingId)
  }

  return <section ref={surface} className="desk-surface" aria-label="Desk objects">
    <header className="desk-focus-header">
      <h2>In focus <span>{items.length}</span></h2>
      {items.length > 0 && roles.map(role => {
        const Icon = role === 'Waiting' ? Hourglass : Compass
        return <h3 key={role} className="desk-role" {...dropZone(role)}>
          <Icon aria-hidden size={15} />{role}
          {!assigned[role] && <span>Unassigned</span>}
        </h3>
      })}
    </header>
    {waiting?.reason && <p className="desk-reason"><Hourglass aria-hidden size={15} />
      <span>Waiting</span> {waiting.reason}</p>}
    {!items.length ? (onLibrary ? <button type="button" className="desk-invite" onClick={onLibrary} disabled={busy}>
      <Plus aria-hidden /> {inviteLabel}
    </button> : <p className="desk-invite">Drop on Desk</p>) : <ol className="desk-slots">
      {order.map(index => {
        const item = items[index]
        const { icon: Icon, shape, label } = artwork(item)
        const { source } = item
        const status = source.kind === 'pin' && pinStatuses?.get(source.pin_id)
        return <li key={item.id} className="desk-slot" data-desk-index={index}
          data-start={index === start || undefined} {...dropZone(index)}>
          <div className="desk-object" data-shape={shape} {...handle(index)}>
            {index === start && <strong><Compass aria-hidden size={16} /> Start here</strong>}
            <div className="desk-open" title={item.title}>{renderOpen(item)}</div>
            <small>
              <Icon aria-hidden size={16} /> {label}
              {item.available && source.kind === 'github' && <>
                {item.repository?.full_name && ' · ' + item.repository.full_name}
                {item.number && ' #' + item.number}
                {' · ' + (item.state ?? 'Unknown')}
              </>}
              {status && ' · ' + pinLabels[status]}
              {!item.available && ' · Unavailable'}
              {item.id === waitingId && <span><Hourglass aria-hidden size={13} /> Waiting</span>}
            </small>
          </div>
          <div className="desk-tools">
            {item.available && source.kind === 'pin' && renderPinActions?.(source.pin_id)}
            {item.available && source.kind === 'github' && onCaptureItem &&
              <button type="button" disabled={busy} aria-label={`Add private pin for ${item.title}`}
                onClick={() => onCaptureItem(source.item_id)}><NotebookPen aria-hidden size={17} /></button>}
            <button className="desk-options" type="button" aria-disabled={busy} aria-label={`Actions for ${item.title}`}
              aria-haspopup="dialog" onClick={event => {
                if (busy) return
                trigger.current = event.currentTarget
                setInteraction({ mode: 'actions', index, scope })
              }}><Ellipsis aria-hidden size={20} /></button>
          </div>
        </li>
      })}
    </ol>}
    {drag && target !== undefined && selected && <div className="desk-preview" role="status">
      {typeof target === 'number'
        ? <>{selected.title} → #{target + 1} · {items[target].title} → #{target + (target > drag.index ? 0 : 2)}</>
        : target ? <>{selected.title} → {target}
          {assigned[target] && <> · Replaces {items.find(item => item.id === assigned[target])?.title}</>}</>
          : 'Drop on another object, Start here or Waiting. Esc cancels.'}
    </div>}
    {interaction && interaction.mode !== 'drag' && selected &&
      <dialog className="portfolio-management desk-actions" aria-labelledby="desk-selected"
        ref={node => { if (node && !node.open) node.showModal() }}
        onCancel={event => { event.preventDefault(); close() }}>
        <div className="portfolio-management-body">
          <h3 id="desk-selected">{selected.title}</h3>
          {interaction.mode === 'remove' ? <>
            <p>Returning this object to the Library clears {held.join(' and ')}.</p>
            {held.includes('Waiting') && waiting?.reason && <p>The waiting reason stays.</p>}
            <button type="button" onClick={remove}>Clear and return to Library</button>
          </> : <>
            {roles.map(role => <button type="button" key={role} onClick={() => place(role)}>
              {held.includes(role) ? 'Clear' : 'Set as'} {role}
            </button>)}
            {items.length > 1 && <form onSubmit={event => {
              event.preventDefault()
              place(Number(new FormData(event.currentTarget).get('position')))
            }}>
              <label>Position <select name="position" defaultValue={interaction.index}>
                {items.map((entry, position) => <option key={entry.id} value={position}>{position + 1}</option>)}
              </select></label>
              <button type="submit">Move</button>
            </form>}
            <button type="button" onClick={remove}>Return to Library</button>
          </>}
          <button type="button" onClick={close} ref={node => {
            if (interaction.mode === 'remove') node?.focus()
          }}>Cancel</button>
        </div>
      </dialog>}
  </section>
}
