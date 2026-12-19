import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Pin, Plus } from 'lucide-react'

import { LibraryWorkspace } from './LibraryWorkspace'
import { ProjectBrowse } from './ProjectBrowse'
import { ProjectInspector } from './ProjectInspector'
import { ProjectSplit } from './ProjectSplit'
import { deskBrowseWidth, useProjectLayout } from './useProjectLayout'
import { DeskLibrary } from './DeskLibrary'
import { DeskSurface } from './DeskSurface'
import { PinComposer } from './PinComposer'
import type { DeskProps } from './ProjectDesk'
import { PinEditor, PinUndo, type PinEditorTarget } from './ProjectPins'
import { guardReferenceLink, type parseDesk, type DeskSource } from './projectChoices'
import type { ProjectLibraryRow } from './projectLibrary'
import { pinStatuses, type PinStatus } from './types'
import { useDeskPins } from './useDeskPins'
import { useProjectPins } from './useProjectPins'
import './deskPins.css'

type Props = DeskProps & { managing: boolean; feedback: ReactNode } & Pick<ComponentProps<typeof DeskSurface>,
  'items' | 'busy' | 'startHereId' | 'waiting' | 'onChange' | 'renderOpen'> &
  Pick<ComponentProps<typeof DeskLibrary>, 'onPlace' | 'onStart' | 'onRefresh'> & { deskRevision: number; reconcilePins: (value?: ReturnType<typeof parseDesk>) => void; onBatch: (sources: DeskSource[]) => Promise<boolean>; version: string; revision: number; invalidation: number; locate: { id: string } | null }

function pinStatus(row: ProjectLibraryRow) {
  return pinStatuses.find(status => row.state === status)
}

export function DeskWorkspace(props: Props) {
  const { projectId, mode, linkPolicy, version, library, captureRequest, onCapture,
    items, onPlace, onMarker, onSearch, search } = props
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
    desk: { revision: props.revision, desk_revision: props.deskRevision, policy: linkPolicy, reconcile: props.reconcilePins },
    onSaved: refresh, onResumeChanged: refresh,
    onPinObserved: (_, pin, previous) => {
      if (!pin || previous && previous.revision !== pin.revision) notes.retry()
    },
  })
  const busy = props.busy || pins.pending !== null
  const toast = <PinUndo pins={pins} disabled={busy} />
  useLayoutEffect(() => {
    if (editor) dialog.current?.showModal()
  }, [editor])

  const { workspace, searchRequest, onCollection } = props
  const layout = useProjectLayout(workspace.layout)
  const [compact, setCompact] = useState(false)
  const [temporary, setTemporary] = useState(!!props.pinRequest)
  const [mobileOpen, setMobileOpen] = useState(!!props.pinRequest)
  const [focusSearch, setFocusSearch] = useState(0)
  const [pinRevision, refreshPins] = useState(0)
  const toggle = useRef<HTMLButtonElement>(null)
  const workspaceRoot = useRef<HTMLDivElement>(null)
  const { managing } = props
  const open = compact ? mobileOpen : temporary || !layout.collapsed
  const browse = workspace.browse
  const [searchView, setSearchView] = useState(library)
  const [lastSearch, setLastSearch] = useState(0)
  const [lastCapture, setLastCapture] = useState(captureRequest)

  function refresh() {
    notes.retry()
    refreshPins(value => value + 1)
  }

  function show() {
    if (compact) setMobileOpen(true)
    else if (layout.collapsed) setTemporary(true)
  }

  function togglePanel() {
    setTemporary(false)
    if (compact) setMobileOpen(!open)
    else layout.save({ collapsed: open })
    if (open) requestAnimationFrame(() => toggle.current?.focus())
  }

  const [lastLocate, setLastLocate] = useState(props.locate)
  if (lastLocate !== props.locate) {
    setLastLocate(props.locate)
    if (props.locate) setMobileOpen(false)
  }
  if (lastCapture !== captureRequest) {
    setLastCapture(captureRequest)
    if (captureRequest.id) setMobileOpen(false)
  }
  if (searchView !== library) {
    setSearchView(library)
    setFocusSearch(0)
  }
  if (lastSearch !== searchRequest) {
    setLastSearch(searchRequest)
    if (searchRequest && !managing) {
      if (!library) show()
      setFocusSearch(value => value + 1)
    }
  }
  useLayoutEffect(() => {
    if (searchRequest && managing) {
      workspaceRoot.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
    }
  }, [searchRequest, managing])

  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') || window.getSelection()?.toString()) return
      if (event.key === 'Escape' && !library && open) {
        if (browse.back?.()) event.preventDefault()
        else if (compact || temporary) {
          event.preventDefault()
          setMobileOpen(false)
          setTemporary(false)
          requestAnimationFrame(() => toggle.current?.focus())
        }
      }
      if (library || event.key.toLowerCase() !== 'b' || (event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.closest('input,textarea,select,[role="textbox"]')))) return
      event.preventDefault()
      togglePanel()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  function inspect(item: Props['items'][number], origin: HTMLElement) {
    const restore = !open
    show()
    browse.inspect?.(item, () => {
      if (restore) {
        setTemporary(false)
        setMobileOpen(false)
      }
      requestAnimationFrame(() => (origin.isConnected ? origin : toggle.current)?.focus())
    })
  }

  async function change(row: ProjectLibraryRow, status?: PinStatus | 'remove') {
    setMessage('')
    const read = await pins.focusPin(row.key.id)
    if (!read) return
    if (!read.ok || !read.value) {
      setMessage(read.ok ? 'This pin is no longer available.' : 'Could not read this pin. Try again.')
      return
    }
    const pin = { ...read.value, anchor_title: null, source_url: null }
    if (!status || status === 'remove') {
      setEditor({ kind: status ?? 'edit', pin })
      return
    }
    if (row.title !== pin.text || row.state !== pin.status || row.updated_at !== pin.updated_at) {
      refresh()
      setMessage('This pin changed. Review the latest note before changing its status.')
      return
    }
    const result = await pins.save({ kind: 'edit', pin, patch: { status } })
    if (result?.ok) setMessage(status === 'done' ? '' : status === 'note' ? 'Pin reopened.' : 'Pin marked Next up.')
    else if (result && result.status !== 412) {
      notes.retry()
      setMessage('Could not confirm this change. Check the latest pin and try again.')
    }
  }

  function actions(row: ProjectLibraryRow) {
    const disabled = busy || pins.modeChanged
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
  const pinDialog = editor && <dialog ref={dialog} className="portfolio-management desk-pin-edit" aria-label="Edit private pin"
        onCancel={event => { event.preventDefault(); if (!pins.pending) setEditor(null) }}>
        <PinEditor drafts={props.drafts} target={editor} pins={pins} onFinish={message => { setEditor(null); setMessage(message ?? '') }} />
      </dialog>
  const main = <div className="desk-surface-pane" data-solo={!open || undefined}>
      <button type="button" className="desk-browse-toggle" ref={toggle} aria-expanded={open} aria-keyshortcuts="b"
        onClick={togglePanel}>{open ? 'Collapse Browse' : 'Browse'} <kbd>B</kbd></button>
      <DeskSurface items={labeled} startHereId={props.startHereId} waiting={props.waiting}
        busy={busy} locateId={props.locate?.id ?? null} locateRequest={props.locate} inviteLabel="Browse work"
        onLibrary={() => { show(); setFocusSearch(value => value + 1) }}
        onChange={props.onChange} onAssign={(id, role) => onPlace({ kind: 'reference', id }, role)}
        renderOpen={item => !item.available ? props.renderOpen(item) :
          <button type="button" onClick={event => inspect(item, event.currentTarget)}>{item.title}</button>}
        pinStatuses={statuses} renderPinActions={id => {
          const row = notes.placed.get(id)
          return row && actions(row)
        }} />
      <section className="desk-pins" aria-label="Private pins">
        <header><h3><Pin size={16} aria-hidden="true" /> Private pins</h3>
          <button onClick={() => { show(); browse.openPins?.() }}>All pins</button></header>
        {current && <div className="desk-pin-anchor">
          {itemId ? current.title : 'Source unavailable'}
          <button onClick={() => onCapture()}>Switch to project note</button>
        </div>}
        {(!current || itemId) && <PinComposer compact key={itemId} itemId={itemId} drafts={props.drafts}
          focusRequest={captureRequest.id} pins={pins} onCancel={itemId ? () => onCapture() : undefined} />}
        {message && <p role="status">{message}</p>}
        {notes.failed && <p role="status">Could not load pins. <button onClick={notes.retry}>Retry pins</button></p>}
        {notes.loading && <p role="status">Loading private pins…</p>}
        <ul>{notes.recent.slice(0, open ? 2 : 6).map(row =>
          <li key={row.key.id}>
            <div>
              <p className="portfolio-pin-text">{row.title}</p>
              <small>{row.state === 'next_up' ? 'Next up' : 'Note'}{row.anchor_title && ' · ' + row.anchor_title}</small>
            </div>
            {actions(row)}
            {!row.in_focus && row.state !== 'done' && <button disabled={busy} onClick={() => onPlace({ kind: 'pin', id: row.key.id })}>
              <Plus size={14} aria-hidden="true" /> Add to focus</button>}
          </li>)}</ul>
      </section>
    </div>
  const resultVersion = version + ':' + pinRevision
  const renderInspector = (row: ProjectLibraryRow, onDenied?: () => void) => <>
    <ProjectInspector {...props} busy={busy} row={row} onDenied={onDenied} onRefresh={refresh} />
    {row.available && row.key.kind === 'pin' && <div className="projects-actions">
      {actions(row)}
      <button disabled={!!pins.pending} onClick={() => void change(row, 'remove')}>Remove pin</button>
      {message && <p role="status">{message}</p>}
    </div>}
  </>
  if (library) return <>{toast}{pinDialog}<LibraryWorkspace {...props} busy={busy} layout={layout} visit={workspace.collection}
    onCursorConflict={() => { props.setUndo(null); props.onRefresh() }}
    version={resultVersion} searchRequest={focusSearch} renderInspector={renderInspector} />
    {managing && <div ref={workspaceRoot}>
      <DeskLibrary open feedback={props.feedback} onMinimize={props.onDesk}
        revision={props.revision} invalidation={props.invalidation} repairId={props.repairId ?? null}
        projectId={projectId} mode={mode} search={search} onSearch={onSearch} linkPolicy={linkPolicy}
        items={labeled} busy={busy} onPlace={onPlace} onStart={props.onStart} onRefresh={props.onRefresh}
        onClose={() => {
          if (search?.resumeManagement) onSearch({ ...search, resumeManagement: false })
          onCollection()
        }} />
    </div>}
  </>
  const results = <ProjectBrowse session={browse} pinRequest={props.pinRequest}
    startHereId={props.startHereId} waitingId={props.waiting?.reference_id} projectId={projectId} mode={mode} linkPolicy={linkPolicy}
    version={resultVersion} busy={busy} items={labeled} onPlace={onPlace}
    onLibrary={onCollection} searchRequest={focusSearch} visible={open} renderInspector={renderInspector} />
  return <div data-browse-workspace="" ref={workspaceRoot}>
    {toast}{pinDialog}
    <ProjectSplit main={main} defaultWidth={deskBrowseWidth} width={layout.width} onWidth={width => layout.save({ width })}
      onCompact={setCompact} open={open} busy={busy} panel={<>
        {compact && <button type="button" onClick={togglePanel}>Back to Desk</button>}
        {results}
      </>} />
  </div>
}
