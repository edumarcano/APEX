import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

import { isPin } from './data'
import { guardReferenceLink, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import { ProjectReferences } from './ProjectReferences'
import { ReferenceAction } from './ReferenceAction'
import { pinUrl } from './requests'
import type { Portfolio, PortfolioPin } from './types'
import { useProjectPins } from './useProjectPins'
import { useProjectSnapshot } from './useProjectSnapshot'
import './deskLibrary.css'

type Scope = { projectId: string; mode: Portfolio['mode'] }
type Source = { referenceId: string } | { pinId: string }
type Props = Scope & {
  open: boolean
  onClose: () => void
  linkPolicy: ReferenceLinkPolicy
  items: ProjectReference[]
  busy: boolean
  onPlace: (source: Source) => void
  onStart: (reference: ProjectReference | null) => void
  onRefresh: () => void
  repairId: string | null
}

function useModal() {
  const panel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = panel.current!
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('div:not([hidden]) > label > input[type="search"]')?.focus()
    return () => dialog.close()
  }, [])
  return panel
}

function PinText({ pin }: { pin: PortfolioPin }) {
  return <>
    <small>{pin.status === 'next_up' ? 'Next up' : pin.status === 'done' ? 'Done' : 'Note'}
      {pin.anchor_title && ' · ' + pin.anchor_title}</small>
    <p className="portfolio-pin-text">{pin.text}</p>
  </>
}

function PinPreview({ projectId, mode, id, onClose }: Scope & { id: string; onClose: () => void }) {
  const panel = useModal()
  const pin = useProjectSnapshot(pinUrl(id), mode, value => {
    if (!isPin(value) || value.id !== id || value.project_id !== projectId) throw new Error('Invalid project pin')
    return value
  })
  return <dialog ref={panel} className="portfolio-management desk-pin-preview" aria-label="Private pin"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="portfolio-management-header projects-actions">
      <h2>Private pin</h2>
      <button type="button" onClick={onClose}>Close preview</button>
    </div>
    <div className="portfolio-management-body">
      {pin.pending && <p role="status">Loading pin…</p>}
      {pin.snapshot && <PinText pin={pin.snapshot} />}
      {pin.problem && <><p role="alert">This pin is unavailable.</p>
        <button type="button" onClick={() => pin.reload()}>Retry</button></>}
    </div>
  </dialog>
}

export function DeskOpen({ reference, mode, linkPolicy, onRepair }: Pick<Props, 'mode' | 'linkPolicy'> & {
  reference: ProjectReference; onRepair: () => void
}) {
  const [preview, setPreview] = useState<string | null>(null)
  const checked = guardReferenceLink(reference, linkPolicy.repositoryLinksByMode[mode] ?? {})
  if (!checked.available) return <>
    <span>Source unavailable</span>
    <button type="button" onClick={onRepair}>Repair source</button>
  </>
  return <>
    <ReferenceAction key={JSON.stringify(checked.source)} reference={checked} mode={mode}
      onPin={setPreview} onRelink={onRepair} />
    {checked.source.kind === 'pin' && preview === checked.source.pin_id &&
      <PinPreview key={mode + ':' + checked.project_id} id={preview} projectId={checked.project_id}
        mode={mode} onClose={() => setPreview(null)} />}
  </>
}

export function DeskLibrary(props: Props) {
  return <Visit key={props.mode + ':' + props.projectId} {...props} />
}

function Visit(props: Props) {
  const [search, setSearch] = useState({ saved: '', pins: '', showPins: false, nextUp: false })
  return props.open ? <Drawer {...props} search={search} onSearch={setSearch} /> : null
}

type Search = { saved: string; pins: string; showPins: boolean; nextUp: boolean }

function Drawer({ projectId, mode, linkPolicy, items, busy, repairId, onPlace, onStart, onRefresh, onClose, search, onSearch }:
  Props & { search: Search; onSearch: (search: Search) => void }) {
  const panel = useModal()
  const [preview, setPreview] = useState<string | null>(null)
  const [showPins, setShowPins] = useState(search.showPins && !repairId)
  const [savedOpened, setSavedOpened] = useState(!showPins)
  const pins = useProjectPins({
    projectId, mode, readVersion: '', visible: showPins,
    onMarker: () => {}, onResumeChanged: onRefresh, onPinObserved: () => {},
  })
  const loadPins = useEffectEvent(() => { void pins.load(search.nextUp ? 'next_up' : 'all') })
  useEffect(() => {
    if (!showPins) return
    let cancelled = false
    queueMicrotask(() => { if (!cancelled) loadPins() })
    return () => { cancelled = true }
  }, [showPins, search.nextUp])
  const { page, filter, failure } = pins.list
  const query = search.pins.trim().toLowerCase()
  const matches = page?.pins.filter(pin => [pin.text, pin.anchor_title].some(text => text?.toLowerCase().includes(query)))

  function selectSection(showPins: boolean) {
    if (!showPins) setSavedOpened(true)
    setShowPins(showPins)
    onSearch({ ...search, showPins })
  }

  function placement(source: Source, disabled: boolean) {
    const placed = items.some(item => 'referenceId' in source ? item.id === source.referenceId :
      item.source.kind === 'pin' && item.source.pin_id === source.pinId)
    return <button type="button" className="desk-place" disabled={busy || disabled} onClick={() => onPlace(source)}>
      {placed ? 'Locate on Desk' : 'Place on Desk'}
    </button>
  }

  return <dialog ref={panel} className="portfolio-management orbit-drawer desk-library" aria-label="Library"
    onCancel={event => {
      if (event.currentTarget !== event.target) return
      event.preventDefault()
      onClose()
    }}>
    <div className="portfolio-management-header projects-actions">
      <h2>Library</h2>
      <button type="button" onClick={onClose}>Close Library</button>
    </div>
    <div className="portfolio-management-body">
      <div className="projects-actions">
        <button type="button" aria-pressed={!showPins} onClick={() => selectSection(false)}>Saved</button>
        <button type="button" aria-pressed={showPins} onClick={() => selectSection(true)}>Private pins</button>
      </div>
      {savedOpened && <div hidden={showPins}>
        <label>Search saved references<input type="search" value={search.saved}
          onChange={event => onSearch({ ...search, saved: event.currentTarget.value })} /></label>
        <ProjectReferences projectId={projectId} mode={mode} linkPolicy={linkPolicy} repairId={repairId ?? undefined}
          onPin={setPreview} onBack={() => { onClose(); onRefresh() }}
          library={{ query: search.saved, busy, onRefresh, onStart, placement: (ref, disabled) => {
            if (!ref.available) return null
            return placement(ref.source.kind === 'pin' ? { pinId: ref.source.pin_id } : { referenceId: ref.id }, disabled)
          } }} />
      </div>}
      {showPins && <div>
        <label>Search loaded pins<input type="search" value={search.pins}
          onChange={event => onSearch({ ...search, pins: event.currentTarget.value })} /></label>
        <button type="button" aria-pressed={filter === 'next_up'} disabled={pins.modeChanged}
          onClick={() => onSearch({ ...search, nextUp: !search.nextUp })}>Next up</button>
        {pins.pending && <p role="status">Loading pins…</p>}
        {pins.modeChanged ? <p role="alert">Portfolio mode changed. Reload Projects.</p> : <>
          {failure && <><p role="alert">Could not load pins.</p>
            <button type="button" onClick={() => void pins.load(filter, failure.cursor, failure.depth)}>Retry</button></>}
          {!pins.pending && matches?.length === 0 && <p>No matching pins loaded.</p>}
          <ul className="projects-list">{matches?.map(pin => <li key={pin.id}>
            <PinText pin={pin} />
            {placement({ pinId: pin.id }, !!pins.pending)}
          </li>)}</ul>
          {page?.next_cursor && !failure && <button type="button" disabled={!!pins.pending}
            onClick={() => void pins.load(filter, page.next_cursor)}>More pins</button>}
        </>}
      </div>}
    </div>
    {preview && <PinPreview id={preview} projectId={projectId} mode={mode} onClose={() => setPreview(null)} />}
  </dialog>
}
