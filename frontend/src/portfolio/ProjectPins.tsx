import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'

import './pinUndo.css'
import { ExternalAnchor } from '../components/ExternalAnchor'
import { repositoryLink } from './data'
import { IssueAction } from './IssueAction'
import { PinComposer } from './PinComposer'
import { createPinDrafts, type PinDrafts } from './pinDrafts'
import { LocalTime } from './PortfolioTime'
import { pinStatuses, type PinStatus, type Portfolio, type PortfolioItem, type PortfolioPin, type PortfolioRepository } from './types'
import type { PinChange, PinFilter, useProjectPins } from './useProjectPins'

type Pins = ReturnType<typeof useProjectPins>
export type PinEditorTarget =
  | { kind: 'add'; item: Pick<PortfolioItem, 'id' | 'title'> | null }
  | { kind: 'edit' | 'remove'; pin: PortfolioPin }
  | { kind: 'status'; pin: PortfolioPin; status: 'note' | 'done'; failure: 'conflict' | 'retry' }

type Conflict = { kind: 'pending' } | { kind: 'review'; pin: PortfolioPin } | { kind: 'missing' }

const textLimit = 2000
const textHelp = 'Enter 1 to 2,000 characters.'
const statusLabels: Record<PinStatus, string> = { note: 'Note', next_up: 'Next up', done: 'Done' }
const statusActions = { note: 'Reopen', done: 'Mark done' }

export function PinUndo({ pins, disabled }: { pins: Pins; disabled: boolean }) {
  const { undo } = pins
  if (pins.undoFailed) return <p role="alert">Could not undo completion. Review the latest pin and Desk.</p>
  if (!undo) return null
  return <div className="pin-undo" role="status">Pin marked done.
    <button type="button" disabled={disabled} onClick={() => void undo()}>Undo</button>
  </div>
}

function anchorLabel(pin: PortfolioPin) {
  return pin.anchor_title ?? (pin.item_id === null ? 'Project' : 'Saved activity')
}

export function ProjectPins({ id, projectName, open, pins, drafts, target, onEdit, mode, sourceRepository, onReloadProjects, reloadingProjects }: {
  id: string
  projectName: string
  open: boolean
  pins: Pins
  drafts?: PinDrafts
  target: PinEditorTarget | null
  onEdit: (target: PinEditorTarget | null) => void
  mode: Portfolio['mode']
  sourceRepository: (url: string) => PortfolioRepository | undefined
  onReloadProjects: () => void
  reloadingProjects: boolean
}) {
  const [localDrafts] = useState(createPinDrafts)
  const { list, focused, pending, modeChanged, load, focusPin } = pins
  const { filter, page, failure, requestedDepth } = list
  const nextCursor = page?.next_cursor ?? null
  const heading = useRef<HTMLHeadingElement>(null)
  const detailHeading = useRef<HTMLHeadingElement>(null)
  const focusedId = focused?.id
  const detailId = focused?.phase === 'ready' ? focused.pin.id : undefined
  const [status, setStatus] = useState('')
  const blocked = pending !== null || modeChanged

  useLayoutEffect(() => {
    if (open) heading.current?.focus()
  }, [open, focusedId])

  useLayoutEffect(() => {
    if (detailId && document.activeElement === heading.current) detailHeading.current?.focus()
  }, [detailId, open])

  function finish(message = '') {
    onEdit(null)
    setStatus(message)
    heading.current?.focus()
  }

  function showList(filter: PinFilter) {
    setStatus('')
    void load(filter)
  }

  async function changeStatus(pin: PortfolioPin, nextStatus: 'note' | 'done') {
    setStatus('')
    const result = await pins.save({ kind: 'edit', pin, patch: { status: nextStatus } })
    if (result?.ok) {
      finish(nextStatus === 'done' ? '' : 'Pin reopened.')
    } else if (result && result.status !== 412) {
      onEdit({ kind: 'status', pin, status: nextStatus, failure: result.status === 409 || result.status === 404 ? 'conflict' : 'retry' })
    }
  }

  function pinContent(pin: PortfolioPin) {
    const repo = pin.source_url && sourceRepository(pin.source_url)
    const nextStatus = pin.status === 'done' ? 'note' : 'done'
    return <>
      <div className="portfolio-pin-meta">
        {pin.source_url && repo
          ? <ExternalAnchor href={pin.source_url} target="_blank" rel="noreferrer">{anchorLabel(pin)}</ExternalAnchor>
          : <span>{anchorLabel(pin)}</span>}
        <span>{statusLabels[pin.status]}</span>
        <LocalTime value={pin.created_at} />
      </div>
      <p className="portfolio-pin-text">{pin.text}</p>
      <div className="portfolio-pin-actions">
        {repo && pin.item_id && pin.source_url && <IssueAction title={anchorLabel(pin)} blocked={modeChanged}
          source={{ mode, projectId: pin.project_id, itemId: pin.item_id,
            repository: { id: repo.id, link: repositoryLink(repo) }, url: pin.source_url }} />}
        {nextStatus && <button type="button" disabled={blocked} onClick={() => void changeStatus(pin, nextStatus)}>
          {statusActions[nextStatus]}
        </button>}
        <button type="button" disabled={blocked} onClick={() => onEdit({ kind: 'edit', pin })}>Edit pin</button>
        <button type="button" disabled={blocked} onClick={() => onEdit({ kind: 'remove', pin })}>Remove pin</button>
      </div>
    </>
  }

  return <section id={id} className="portfolio-pins" aria-labelledby={`${id}-heading`} hidden={!open}>
    <h3 id={`${id}-heading`} tabIndex={-1} ref={heading}>Private pins for {projectName}</h3>
    <p role="status">{pending === 'list' ? 'Loading pins…' : pending === 'focus' ? 'Loading saved pin…' : target ? '' : status}</p>
    <PinUndo pins={pins} disabled={blocked || !!target || !open} />
    {modeChanged && <>
      <p role="alert">The portfolio mode changed. {target && (target.kind === 'add' || target.kind === 'edit')
        ? 'Copy your draft before reloading projects.' : 'Reload projects before editing pins.'}</p>
      <div className="portfolio-pin-actions">
        <button type="button" disabled={reloadingProjects} onClick={onReloadProjects}>Reload projects</button>
        <button type="button" disabled={pending !== null}
          onClick={() => focused ? void focusPin(focused.id) : void load(filter, null, requestedDepth)}>Retry private pins</button>
      </div>
    </>}
    {target?.kind === 'add' ? <>
      <p>{target.item?.title ?? 'Project'}</p>
      <PinComposer key={target.item?.id ?? ''} pins={pins} drafts={drafts ?? localDrafts} itemId={target.item?.id ?? null}
        onCancel={() => finish()} focusRequest={1} activity={{ statuses: statusLabels, onSaved: () => finish('Pin saved.') }} />
    </> : target ? <PinEditor drafts={drafts ?? localDrafts} target={target} pins={pins} onFinish={finish} /> : !modeChanged && <>
      <div role="group" aria-label="Private pin views" className="portfolio-pin-actions">
        <button type="button" aria-pressed={!focused && filter === 'all'}
          onClick={() => showList('all')}>Pin history</button>
        <button type="button" aria-pressed={!focused && filter === 'next_up'}
          onClick={() => showList('next_up')}>Next up</button>
        {!focused && filter === 'all' && <button type="button" onClick={() => {
          setStatus('')
          onEdit({ kind: 'add', item: null })
        }}>Add project pin</button>}
      </div>
      {focused ? <div className="portfolio-pin-detail">
        {focused.phase === 'ready' && <>
          <h4 id={`${id}-selected`} tabIndex={-1} ref={detailHeading}>Selected pin</h4>
          {pinContent(focused.pin)}
        </>}
        {focused.phase === 'missing' && <p role="status">This pin is no longer available.</p>}
        {focused.phase === 'failed' && <>
          <p role="alert">The saved pin could not be loaded.</p>
          <button type="button" disabled={blocked} onClick={() => void focusPin(focused.id)}>Retry saved pin</button>
        </>}
      </div> : <>
        {page?.pins.length === 0 && page.next_cursor === null && <p>{filter === 'next_up' ? 'No pins marked Next up.' : 'No private pins.'}</p>}
        {page && page.pins.length > 0 && <ul className="portfolio-pin-list">{page.pins.map((pin) => <li key={pin.id}>
          {pinContent(pin)}
        </li>)}</ul>}
        {failure && <p role="alert">{failure.cursor === null ? 'Private pins could not be loaded.' : 'More pins could not be loaded.'}</p>}
        {(failure || nextCursor !== null || requestedDepth > 1) &&
          <button type="button" aria-disabled={blocked || (!failure && nextCursor === null)} onClick={() => {
            if (blocked) return
            if (failure) void load(filter, failure.cursor, failure.depth)
            else if (nextCursor !== null) void load(filter, nextCursor)
          }}>{failure ? 'Retry pin list' : nextCursor === null ? 'All pins shown'
            : filter === 'next_up' ? 'Load more Next up pins' : 'Load older pins'}</button>}
      </>}
    </>}
  </section>
}

export function PinEditor({ target, pins, drafts, onFinish }: { drafts: PinDrafts; target: Exclude<PinEditorTarget, { kind: 'add' }>; pins: Pins; onFinish: (message?: string) => void }) {
  const [draft] = useState(() => target.kind === 'edit' ? drafts.edits.get(target.pin.id) : undefined)
  const [text, setText] = useState(draft?.text ?? target.pin.text)
  const [status, setStatus] = useState<PinStatus>(target.pin.status === 'done' || draft?.status === 'done' ? target.pin.status : draft?.status ?? target.pin.status)
  const [conflict, setConflict] = useState<Conflict | null>(
    (target.kind === 'status' && target.failure === 'conflict') || (draft && draft.revision !== target.pin.revision)
      ? { kind: 'pending' } : null)
  const [error, setError] = useState(target.kind === 'status' && target.failure === 'retry' ? 'APEX could not confirm the change. Try again.' : '')
  const input = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const helpId = useId()
  const busy = pins.pending !== null
  const removing = target.kind === 'remove'
  const editingText = target.kind === 'edit'
  const textChanged = target.kind === 'edit' && text.trim() !== target.pin.text
  const currentPin = conflict?.kind === 'review' ? conflict.pin : target.pin
  const statusChanged = target.kind === 'edit' && status !== target.pin.status && currentPin.status !== 'done'
  const canSave = !busy && !pins.modeChanged && conflict?.kind !== 'pending' && conflict?.kind !== 'missing' &&
    (target.kind !== 'edit' || textChanged || statusChanged)

  function rememberEdit(text: string, status: PinStatus) {
    if (text === target.pin.text && status === target.pin.status) drafts.edits.delete(target.pin.id)
    else drafts.edits.set(target.pin.id, { text, status, revision: draft?.revision ?? target.pin.revision })
    setText(text)
    setStatus(status)
  }

  useEffect(() => (input.current ?? cancel.current)?.focus(), [])

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave) return
    setError('')
    const trimmed = text.trim()
    if (editingText && (!trimmed || [...trimmed].length > textLimit)) {
      setError(textHelp)
      return
    }
    let change: PinChange
    if (removing) change = { kind: 'remove', pin: currentPin }
    else if (target.kind === 'status') change = { kind: 'edit', pin: currentPin, patch: { status: target.status } }
    else change = { kind: 'edit', pin: currentPin, patch: textChanged
      ? { text: trimmed, ...(statusChanged ? { status } : {}) } : { status } }
    const result = await pins.save(change)
    if (!result) return
    if (result.ok) {
      if (target.kind !== 'status') drafts.edits.delete(target.pin.id)
      onFinish(removing ? 'Pin removed.' : target.kind === 'status'
        ? target.status === 'done' ? '' : 'Pin reopened.' : 'Pin saved.')
    } else if (result.status === 409 || result.status === 404) {
      setConflict({ kind: 'pending' })
    } else if (result.status === 422) {
      setError('APEX rejected the pin change. Check the draft and try again.')
    } else if (result.status !== 412) {
      setError('APEX could not confirm the change. Try again.')
    }
  }

  async function checkCurrent() {
    setError('')
    const result = await pins.checkCurrent(target.pin)
    if (result?.ok) {
      setConflict(result.value ? { kind: 'review', pin: result.value } : { kind: 'missing' })
    } else if (result && result.status !== 412) {
      setError('The current pin could not be loaded. Try checking again.')
    }
  }

  return <form className="portfolio-pin-editor" onSubmit={(event) => void save(event)}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
          event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLSelectElement) return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onFinish()
    }}>
    <p>{anchorLabel(target.pin)}</p>
    {conflict?.kind === 'pending' && <>
      <p role="alert">The saved pin changed or was removed. Check the current pin before continuing.</p>
      <button type="button" disabled={busy || pins.modeChanged} onClick={() => void checkCurrent()}>
        {pins.pending === 'check' ? 'Checking current pin…' : 'Check current pin'}
      </button>
    </>}
    {conflict?.kind === 'review' && <>
      <p role="status">Review the saved pin before continuing. Its status is {statusLabels[conflict.pin.status]}.</p>
      <p className="portfolio-pin-text">{conflict.pin.text}</p>
    </>}
    {conflict?.kind === 'missing' && <p role="alert">This pin is no longer available.</p>}
    {editingText ? <>
      <label>Pin text
        <textarea ref={input} value={text} rows={4} required spellCheck={false} autoComplete="off" aria-describedby={helpId}
          readOnly={busy && pins.pending !== 'list'}
          onChange={(event) => rememberEdit(event.target.value, status)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
            if (event.key === 'Enter') {
              event.preventDefault()
              if (!event.repeat) event.currentTarget.form?.requestSubmit()
            }
          }} />
      </label>
      <p id={helpId} className="portfolio-pin-meta">{textHelp}</p>
      <label>Pin status
        <select value={status} disabled={busy || pins.modeChanged || target.pin.status === 'done'}
          onChange={(event) => rememberEdit(text, event.target.value as PinStatus)}>
          {pinStatuses.filter(choice => target.pin.status === 'done' ? choice === 'done' : choice !== 'done').map((choice) => <option key={choice} value={choice}>{statusLabels[choice]}</option>)}
        </select>
      </label>
    </> : conflict?.kind !== 'review' && <p className="portfolio-pin-text">{target.pin.text}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="portfolio-pin-actions">
      <button disabled={!canSave}>{removing ? (conflict?.kind === 'review' ? 'Remove current pin' : 'Confirm removal')
        : target.kind === 'status' ? statusActions[target.status]
          : conflict?.kind === 'review' ? 'Save my draft' : 'Save pin'}</button>
      <button ref={cancel} type="button" disabled={busy && pins.pending !== 'list'} onClick={() => {
        if (target.kind === 'edit') drafts.edits.delete(target.pin.id)
        onFinish()
      }}>Cancel</button>
    </div>
    {busy && (pins.pending === target.kind || (target.kind === 'status' && pins.pending === 'edit')) &&
      <p role="status">{removing ? 'Removing pin…' : 'Saving pin…'}</p>}
  </form>
}
