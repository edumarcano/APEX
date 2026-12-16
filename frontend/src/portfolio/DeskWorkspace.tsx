import { useContext, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { Pin, Plus } from 'lucide-react'

import { DeskLibrary } from './DeskLibrary'
import { DeskSurface } from './DeskSurface'
import { PinComposer } from './PinComposer'
import type { DeskProps } from './ProjectDesk'
import { PinEditor, type PinEditorTarget } from './ProjectPins'
import { guardReferenceLink } from './projectChoices'
import type { ProjectLibraryRow } from './projectLibrary'
import { pinStatuses, type PinStatus } from './types'
import { useDeskPins } from './useDeskPins'
import { useProjectPins } from './useProjectPins'
import { ProjectModeConflict } from './useProjectSnapshot'
import './deskPins.css'

type Props = DeskProps & Pick<ComponentProps<typeof DeskSurface>,
  'items' | 'busy' | 'locateId' | 'startHereId' | 'waiting' | 'onChange' | 'renderOpen'> &
  Pick<ComponentProps<typeof DeskLibrary>, 'onPlace' | 'onStart' | 'onRefresh'> & { version: string }

function pinStatus(row: ProjectLibraryRow) {
  return pinStatuses.find(status => row.state === status)
}

export function DeskWorkspace(props: Props) {
  const { projectId, mode, linkPolicy, version, library, captureRequest, onCapture, onLibrary, onDesk,
    items, busy, onPlace, onMarker, onSearch, search } = props
  const invalidate = useContext(ProjectModeConflict)
  const placedIds = items.flatMap(item => item.source.kind === 'pin' && item.available ? [item.source.pin_id] : [])
  const notes = useDeskPins(projectId, mode, linkPolicy, version, placedIds)
  const [editor, setEditor] = useState<Extract<PinEditorTarget, { kind: 'edit' | 'remove' }> | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [message, setMessage] = useState('')
  const current = captureRequest.item
    ? guardReferenceLink(captureRequest.item, linkPolicy.repositoryLinksByMode[mode] ?? {}) : null
  const itemId = current?.available && current.source.kind === 'github' ? current.source.item_id : null
  const pins = useProjectPins({
    projectId, mode, readVersion: version, visible: false, onMarker,
    onSaved: notes.retry, onResumeChanged: notes.retry,
    onPinObserved: (_, pin, previous) => {
      if (!pin || previous && previous.revision !== pin.revision) notes.retry()
    },
  })
  useLayoutEffect(() => {
    if (pins.modeChanged) invalidate?.()
  }, [pins.modeChanged, invalidate])
  useLayoutEffect(() => {
    if (editor) dialog.current?.showModal()
  }, [editor])

  function allPins() {
    onSearch({ section: 'pin', nextUp: false, queries: { saved: '', github: '', notion: '', ...search?.queries, pin: '' } })
    onLibrary()
  }

  async function change(row: ProjectLibraryRow, status?: PinStatus) {
    setMessage('')
    const read = await pins.focusPin(row.key.id)
    if (!read) return
    if (!read.ok || !read.value) {
      setMessage(read.ok ? 'This pin is no longer available.' : 'Could not read this pin. Try again.')
      return
    }
    const pin = { ...read.value, anchor_title: null, source_url: null }
    if (!status) {
      setEditor({ kind: 'edit', pin })
      return
    }
    if (row.title !== pin.text || row.state !== pin.status || row.updated_at !== pin.updated_at) {
      notes.retry()
      setMessage('This pin changed. Review the latest note before changing its status.')
      return
    }
    const result = await pins.save({ kind: 'edit', pin, patch: { status } })
    if (result?.ok) setMessage(status === 'done' ? 'Pin marked done.' : status === 'note' ? 'Pin reopened.' : 'Pin marked Next up.')
    else if (result && result.status !== 412) {
      notes.retry()
      setMessage('Could not confirm this change. Check the latest pin and try again.')
    }
  }

  function actions(row: ProjectLibraryRow) {
    const disabled = pins.pending !== null || pins.modeChanged
    return <div className="desk-pin-actions">
      {row.state === 'note' && <button disabled={disabled} onClick={() => void change(row, 'next_up')}>Next up</button>}
      <button disabled={disabled} onClick={() => void change(row, row.state === 'done' ? 'note' : 'done')}>
        {row.state === 'done' ? 'Reopen' : 'Mark done'}
      </button>
      <button disabled={disabled} onClick={() => void change(row)}>Edit pin</button>
    </div>
  }

  const statuses = new Map<string, PinStatus>()
  const labeled = items.map(item => {
    if (item.source.kind !== 'pin' || !item.available) return item
    const row = notes.placed.get(item.source.pin_id)
    if (!row) return { ...item, title: 'Private pin' }
    const status = pinStatus(row)
    if (status) statuses.set(item.source.pin_id, status)
    return { ...item, title: row.title }
  })
  return <div className={library ? 'desk-with-library' : undefined}>
    <div className="desk-surface-pane" inert={library}>
      <DeskSurface items={labeled} startHereId={props.startHereId} waiting={props.waiting}
        busy={busy} locateId={props.locateId} onLibrary={library ? undefined : () => onLibrary()}
        onChange={props.onChange} onAssign={(id, role) => onPlace({ kind: 'reference', id }, role)}
        renderOpen={props.renderOpen} pinStatuses={statuses}
        renderPinActions={id => {
          const row = notes.placed.get(id)
          return row && actions(row)
        }}
        onCaptureItem={id => {
          const item = items.find(item => item.source.kind === 'github' && item.source.item_id === id)
          if (item?.available) onCapture(item)
        }} />
      <section className="desk-pins" aria-label="Private pins">
        <header><h3><Pin size={16} aria-hidden="true" /> Private pins</h3>
          <button onClick={allPins}>All pins</button></header>
        {current && <div className="desk-pin-anchor">
          {itemId ? current.title : 'Source unavailable'}
          <button onClick={() => onCapture()}>Switch to project note</button>
        </div>}
        {(!current || itemId) && <PinComposer key={itemId} itemId={itemId} drafts={props.drafts}
          focusRequest={captureRequest.id} pins={pins} onCancel={itemId ? () => onCapture() : undefined} />}
        {message && <p role="status">{message}</p>}
        {notes.failed && <p role="status">Could not load pins. <button onClick={notes.retry}>Retry pins</button></p>}
        {notes.loading && <p role="status">Loading private pins…</p>}
        <ul>{notes.recent.slice(0, library ? 2 : 6).map(row =>
          <li key={row.key.id}>
            <div>
              <p className="portfolio-pin-text">{row.title}</p>
              <small>{row.state === 'next_up' ? 'Next up' : 'Note'}{row.anchor_title && ' · ' + row.anchor_title}
                {row.in_focus && ' · In focus'}</small>
            </div>
            {actions(row)}
            {!row.in_focus && <button disabled={busy} onClick={() => onPlace({ kind: 'pin', id: row.key.id })}>
              <Plus size={14} aria-hidden="true" /> Add to focus</button>}
          </li>)}</ul>
      </section>
      {editor && <dialog ref={dialog} className="portfolio-management desk-pin-edit" aria-label="Edit private pin"
        onCancel={event => { event.preventDefault(); if (!pins.pending) setEditor(null) }}>
        <PinEditor drafts={props.drafts} target={editor} pins={pins} onFinish={message => { setEditor(null); setMessage(message ?? '') }} />
      </dialog>}
    </div>
    <DeskLibrary open={library} repairId={props.repairId ?? null} projectId={projectId} mode={mode}
      search={search} onSearch={onSearch} linkPolicy={linkPolicy} items={labeled} busy={busy}
      onPlace={onPlace} onStart={props.onStart} onRefresh={props.onRefresh} onClose={onDesk} onCapture={onCapture} />
  </div>
}
