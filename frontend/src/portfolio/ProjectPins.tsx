import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { repositoryLink } from './data'
import { IssueAction } from './IssueAction'
import { LocalTime } from './PortfolioTime'
import { pinStatuses, type PinStatus, type Portfolio, type PortfolioItem, type PortfolioPin, type PortfolioRepository } from './types'
import type { PinChange, PinFilter, useProjectPins } from './useProjectPins'

type Pins = ReturnType<typeof useProjectPins>
export type PinEditorTarget =
  | { kind: 'add'; item: Pick<PortfolioItem, 'id' | 'title'> | null }
  | { kind: 'edit' | 'remove'; pin: PortfolioPin }
  | { kind: 'status'; pin: PortfolioPin; status: 'next_up' | 'done'; failure: 'conflict' | 'retry' }

type Conflict = { kind: 'pending' } | { kind: 'review'; pin: PortfolioPin } | { kind: 'missing' }

const textLimit = 2000
const textHelp = 'Enter 1 to 2,000 characters.'
const statusLabels: Record<PinStatus, string> = { note: 'Note', next_up: 'Next up', done: 'Done' }
const statusActions = { next_up: 'Reopen as Next up', done: 'Mark done' }

function anchorLabel(pin: PortfolioPin) {
  return pin.anchor_title ?? (pin.item_id === null ? 'Project' : 'Saved activity')
}

export function ProjectPins({ id, projectName, open, pins, target, onEdit, mode, sourceRepository, onReloadProjects, reloadingProjects }: {
  id: string
  projectName: string
  open: boolean
  pins: Pins
  target: PinEditorTarget | null
  onEdit: (target: PinEditorTarget | null) => void
  mode: Portfolio['mode']
  sourceRepository: (url: string) => PortfolioRepository | undefined
  onReloadProjects: () => void
  reloadingProjects: boolean
}) {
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

  async function changeStatus(pin: PortfolioPin, nextStatus: 'next_up' | 'done') {
    setStatus('')
    const result = await pins.save({ kind: 'edit', pin, patch: { status: nextStatus } })
    if (result?.ok) {
      finish(nextStatus === 'done' ? 'Pin marked done.' : 'Pin reopened.')
    } else if (result && result.status !== 412) {
      onEdit({ kind: 'status', pin, status: nextStatus, failure: result.status === 409 || result.status === 404 ? 'conflict' : 'retry' })
    }
  }

  function pinContent(pin: PortfolioPin) {
    const repo = pin.source_url && sourceRepository(pin.source_url)
    const nextStatus = pin.status === 'next_up' ? 'done' : pin.status === 'done' ? 'next_up' : null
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
    {modeChanged && <>
      <p role="alert">The portfolio mode changed. {target && (target.kind === 'add' || target.kind === 'edit')
        ? 'Copy your draft before reloading projects.' : 'Reload projects before editing pins.'}</p>
      <div className="portfolio-pin-actions">
        <button type="button" disabled={reloadingProjects} onClick={onReloadProjects}>Reload projects</button>
        <button type="button" disabled={pending !== null}
          onClick={() => focused ? void focusPin(focused.id) : void load(filter, null, requestedDepth)}>Retry private pins</button>
      </div>
    </>}
    {target ? <PinEditor target={target} pins={pins} onFinish={finish} /> : !modeChanged && <>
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

function PinEditor({ target, pins, onFinish }: { target: PinEditorTarget; pins: Pins; onFinish: (message?: string) => void }) {
  const [text, setText] = useState(target.kind === 'edit' ? target.pin.text : '')
  const [status, setStatus] = useState<PinStatus>(target.kind === 'edit' ? target.pin.status : 'note')
  const [conflict, setConflict] = useState<Conflict | null>(target.kind === 'status' && target.failure === 'conflict' ? { kind: 'pending' } : null)
  const [uncertainAdd, setUncertainAdd] = useState(false)
  const [error, setError] = useState(target.kind === 'status' && target.failure === 'retry' ? 'APEX could not confirm the change. Try again.' : '')
  const id = useRef<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const helpId = useId()
  const busy = pins.pending !== null
  const removing = target.kind === 'remove'
  const editingText = target.kind === 'add' || target.kind === 'edit'
  const textChanged = target.kind === 'edit' && text.trim() !== target.pin.text
  const statusChanged = target.kind === 'edit' && status !== target.pin.status
  const canSave = !busy && !pins.modeChanged && conflict?.kind !== 'pending' && conflict?.kind !== 'missing' &&
    (target.kind !== 'edit' || textChanged || statusChanged)
  const currentPin = target.kind === 'add' ? null : conflict?.kind === 'review' ? conflict.pin : target.pin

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
    if (target.kind === 'add') {
      id.current ??= crypto.randomUUID()
      change = { kind: 'add', id: id.current, itemId: target.item?.id ?? null, text: trimmed, status }
    } else if (currentPin) {
      if (removing) change = { kind: 'remove', pin: currentPin }
      else if (target.kind === 'status') change = { kind: 'edit', pin: currentPin, patch: { status: target.status } }
      else change = { kind: 'edit', pin: currentPin, patch: textChanged
        ? { text: trimmed, ...(statusChanged ? { status } : {}) } : { status } }
    } else {
      return
    }
    const result = await pins.save(change)
    if (!result) return
    if (result.ok) {
      onFinish(removing ? 'Pin removed.' : target.kind === 'status'
        ? target.status === 'done' ? 'Pin marked done.' : 'Pin reopened.' : 'Pin saved.')
    } else if (target.kind !== 'add' && (result.status === 409 || result.status === 404)) {
      setConflict({ kind: 'pending' })
    } else if (result.status === 422) {
      setError('APEX rejected the pin change. Check the draft and try again.')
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
      <p role="status">Review the saved pin before continuing. Its status is {statusLabels[conflict.pin.status]}.</p>
      <p className="portfolio-pin-text">{conflict.pin.text}</p>
    </>}
    {conflict?.kind === 'missing' && <p role="alert">This pin is no longer available.</p>}
    {editingText ? <>
      <label>Pin text
        <textarea ref={input} value={text} rows={4} required spellCheck={false} autoComplete="off" aria-describedby={helpId}
          readOnly={uncertainAdd || (busy && pins.pending !== 'list')}
          onChange={(event) => setText(event.target.value)} />
      </label>
      <p id={helpId} className="portfolio-pin-meta">{textHelp}</p>
      <label>Pin status
        <select value={status} disabled={uncertainAdd || busy || pins.modeChanged}
          onChange={(event) => setStatus(event.target.value as PinStatus)}>
          {pinStatuses.map((choice) => <option key={choice} value={choice}>{statusLabels[choice]}</option>)}
        </select>
      </label>
    </> : conflict?.kind !== 'review' && <p className="portfolio-pin-text">{target.pin.text}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="portfolio-pin-actions">
      <button disabled={!canSave}>{removing ? (conflict?.kind === 'review' ? 'Remove current pin' : 'Confirm removal')
        : target.kind === 'status' ? statusActions[target.status]
          : conflict?.kind === 'review' ? 'Save my draft' : uncertainAdd ? 'Retry save' : 'Save pin'}</button>
      <button ref={cancel} type="button" disabled={busy && pins.pending !== 'list'} onClick={() => onFinish()}>Cancel</button>
    </div>
    {busy && (pins.pending === target.kind || (target.kind === 'status' && pins.pending === 'edit')) &&
      <p role="status">{removing ? 'Removing pin…' : 'Saving pin…'}</p>}
  </form>
}
