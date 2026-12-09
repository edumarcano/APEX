import { useEffect, useId, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'

import type { PortfolioItem, PortfolioPin } from './types'
import type { PinChange, useProjectPins } from './useProjectPins'

type Pins = ReturnType<typeof useProjectPins>
export type PinEditorTarget =
  | { kind: 'add'; item: Pick<PortfolioItem, 'id' | 'title'> | null }
  | { kind: 'edit' | 'remove'; pin: PortfolioPin }

type Conflict = { kind: 'pending' } | { kind: 'review'; pin: PortfolioPin } | { kind: 'missing' }

const textLimit = 2000
const textHelp = 'Enter 1 to 2,000 characters.'

function anchorLabel(pin: PortfolioPin) {
  return pin.anchor_title ?? (pin.item_id === null ? 'Project' : 'Saved activity')
}

export function ProjectPins({ id, projectName, open, pins, target, onEdit, onReloadProjects, reloadingProjects }: {
  id: string
  projectName: string
  open: boolean
  pins: Pins
  target: PinEditorTarget | null
  onEdit: (target: PinEditorTarget | null) => void
  onReloadProjects: () => void
  reloadingProjects: boolean
}) {
  const { page, pending, listFailure, modeChanged, load } = pins
  const heading = useRef<HTMLHeadingElement>(null)
  const [status, setStatus] = useState('')

  function finish(message = '') {
    onEdit(null)
    setStatus(message)
    heading.current?.focus()
  }

  return <section id={id} className="portfolio-pins" aria-labelledby={`${id}-heading`} hidden={!open}>
    <h3 id={`${id}-heading`} tabIndex={-1} ref={heading}>Private pins for {projectName}</h3>
    <p role="status">{pending === 'list' ? 'Loading pins…' : target ? '' : status}</p>
    {modeChanged && <>
      <p role="alert">The portfolio mode changed. {target && target.kind !== 'remove'
        ? 'Copy your draft before reloading projects.' : 'Reload projects before editing pins.'}</p>
      <div className="portfolio-pin-actions">
        <button type="button" disabled={reloadingProjects} onClick={onReloadProjects}>Reload projects</button>
        <button type="button" disabled={pending !== null} onClick={() => void load(null)}>Retry pin list</button>
      </div>
    </>}
    {target ? <PinEditor target={target} pins={pins} onFinish={finish} /> : <>
      <button type="button" disabled={modeChanged} onClick={() => {
        setStatus('')
        onEdit({ kind: 'add', item: null })
      }}>Add project pin</button>
      {page?.pins.length === 0 && page.next_cursor === null && <p>No private pins.</p>}
      {page && page.pins.length > 0 && <ul className="portfolio-pin-list">{page.pins.map((pin) => <li key={pin.id}>
        <div className="portfolio-pin-meta">
          <span>{anchorLabel(pin)}</span>
          <time dateTime={pin.created_at}>{new Date(pin.created_at).toLocaleString()}</time>
        </div>
        <p className="portfolio-pin-text">{pin.text}</p>
        <div className="portfolio-pin-actions">
          <button type="button" disabled={pending !== null || modeChanged} onClick={() => {
            setStatus('')
            onEdit({ kind: 'edit', pin })
          }}>Edit pin</button>
          <button type="button" disabled={pending !== null || modeChanged} onClick={() => {
            setStatus('')
            onEdit({ kind: 'remove', pin })
          }}>Remove pin</button>
        </div>
      </li>)}</ul>}
      {listFailure && !modeChanged && <>
        <p role="alert">{listFailure.cursor === null ? 'Private pins could not be loaded.' : 'Older pins could not be loaded.'}</p>
        <button type="button" disabled={pending !== null} onClick={() => void load(listFailure.cursor)}>Retry pin list</button>
      </>}
      {!listFailure && !modeChanged && page?.next_cursor && <button type="button" disabled={pending !== null}
        onClick={() => void load(page.next_cursor)}>Load older pins</button>}
    </>}
  </section>
}

function PinEditor({ target, pins, onFinish }: { target: PinEditorTarget; pins: Pins; onFinish: (message?: string) => void }) {
  const [text, setText] = useState(target.kind === 'edit' ? target.pin.text : '')
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [uncertainAdd, setUncertainAdd] = useState(false)
  const [error, setError] = useState('')
  const id = useRef<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const helpId = useId()
  const busy = pins.pending !== null
  const removing = target.kind === 'remove'
  const canSave = !busy && !pins.modeChanged && conflict?.kind !== 'pending' && conflict?.kind !== 'missing'
  const currentPin = target.kind === 'add' ? null : conflict?.kind === 'review' ? conflict.pin : target.pin

  useEffect(() => (input.current ?? cancel.current)?.focus(), [])

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave) return
    setError('')
    const trimmed = text.trim()
    if (!removing && (!trimmed || [...trimmed].length > textLimit)) {
      setError(textHelp)
      return
    }
    let change: PinChange
    if (target.kind === 'add') {
      id.current ??= crypto.randomUUID()
      change = { kind: 'add', id: id.current, itemId: target.item?.id ?? null, text: trimmed }
    } else if (currentPin) {
      change = removing ? { kind: 'remove', pin: currentPin } : { kind: 'edit', pin: currentPin, text: trimmed }
    } else {
      return
    }
    const result = await pins.save(change)
    if (!result) return
    if (result.ok) {
      onFinish(removing ? 'Pin removed.' : 'Pin saved.')
    } else if (target.kind !== 'add' && (result.status === 409 || result.status === 404)) {
      setConflict({ kind: 'pending' })
    } else if (result.status === 422) {
      setError('APEX rejected the pin. Check the pin text and try again.')
    } else if (result.status === 404 || result.status === 409) {
      setError('This pin or its anchor is unavailable. Check the project and its saved pins.')
    } else if (result.status !== 412) {
      setUncertainAdd(target.kind === 'add')
      setError(target.kind === 'add' ? 'APEX could not confirm the save. Retry the same pin.' : 'APEX could not confirm the change. Try again.')
    }
  }

  async function checkCurrent() {
    if (target.kind === 'add') return
    setError('')
    const result = await pins.checkCurrent(target.pin)
    if (result?.ok) {
      setConflict(result.value ? { kind: 'review', pin: result.value } : { kind: 'missing' })
    } else if (result && result.status !== 412) {
      setError('The current pin could not be loaded. Try checking again.')
    }
  }

  return <form className="portfolio-pin-editor" onSubmit={(event) => void save(event)}>
    <p>{target.kind === 'add' ? target.item?.title ?? 'Project' : anchorLabel(target.pin)}</p>
    {conflict?.kind === 'pending' && <>
      <p role="alert">The saved pin changed or was removed. Check the current pin before continuing.</p>
      <button type="button" disabled={busy || pins.modeChanged} onClick={() => void checkCurrent()}>
        {pins.pending === 'check' ? 'Checking current pin…' : 'Check current pin'}
      </button>
    </>}
    {conflict?.kind === 'review' && <>
      <p role="status">Review the current saved text before continuing.</p>
      <p className="portfolio-pin-text">{conflict.pin.text}</p>
    </>}
    {conflict?.kind === 'missing' && <p role="alert">This pin is no longer available.</p>}
    {removing ? conflict?.kind !== 'review' && <p className="portfolio-pin-text">{target.pin.text}</p> : <>
      <label>Pin text
        <textarea ref={input} value={text} rows={4} required spellCheck={false} autoComplete="off" aria-describedby={helpId}
          readOnly={uncertainAdd || (busy && pins.pending !== 'list')}
          onChange={(event) => setText(event.target.value)} />
      </label>
      <p id={helpId} className="portfolio-pin-meta">{textHelp}</p>
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="portfolio-pin-actions">
      <button disabled={!canSave}>{removing ? (conflict?.kind === 'review' ? 'Remove current pin' : 'Confirm removal')
        : conflict?.kind === 'review' ? 'Save my draft' : uncertainAdd ? 'Retry save' : 'Save pin'}</button>
      <button ref={cancel} type="button" disabled={busy && pins.pending !== 'list'} onClick={() => onFinish()}>Cancel</button>
    </div>
    {busy && pins.pending === target.kind && <p role="status">{removing ? 'Removing pin…' : 'Saving pin…'}</p>}
  </form>
}
