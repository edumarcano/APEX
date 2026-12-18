import { useLayoutEffect, useRef, useState } from 'react'

import { isPin } from './data'
import { guardReferenceLink, placedReference, projectChoiceUrls,
  type DeskRole, type DeskSource, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import { ProjectReferences } from './ProjectReferences'
import { ReferenceAction } from './ReferenceAction'
import { pinUrl } from './requests'
import type { Portfolio, PortfolioPin } from './types'
import { LibraryCandidates } from './LibraryCandidates'
import { LibraryDropTarget, LibraryPlacement } from './LibraryPlacement'
import { ProjectNotion } from './ProjectNotion'
import { useProjectSnapshot } from './useProjectSnapshot'
import './deskLibrary.css'

type Scope = { projectId: string; mode: Portfolio['mode'] }
type Props = Scope & {
  open: boolean
  onClose: () => void
  linkPolicy: ReferenceLinkPolicy
  items: ProjectReference[]
  busy: boolean
  search?: LibrarySearch
  onSearch?: (search: LibrarySearch) => void
  onCapture?: (item: ProjectReference) => void
  onPlace: (source: DeskSource, role?: DeskRole, beforeId?: string) => void
  onStart: (reference: ProjectReference | null) => void
  onRefresh: () => void
  repairId: string | null
}

function useModal() {
  const panel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = panel.current!
    dialog.showModal()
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

const sections = { saved: 'Saved', github: 'GitHub', pin: 'Private pins', notion: 'Notion' }
type Section = keyof typeof sections
export type LibrarySearch = { section: Section; queries: Record<Section, string>; nextUp: boolean }

function Visit(props: Props) {
  const [search, setSearch] = useState<LibrarySearch>(props.search ?? {
    section: 'saved', queries: { saved: '', github: '', pin: '', notion: '' }, nextUp: false,
  })
  const current = props.onSearch && props.search ? props.search : search
  return props.open ? <Collections {...props} search={current} onSearch={next => {
    setSearch(next)
    props.onSearch?.(next)
  }} /> : null
}

function Collections({ projectId, mode, linkPolicy, items, busy, repairId, onCapture, onPlace, onStart, onRefresh, onClose, search, onSearch }:
  Props & { search: LibrarySearch; onSearch: (search: LibrarySearch) => void }) {
  const [preview, setPreview] = useState<string | null>(null)
  const [section, setSection] = useState<Section>(repairId ? 'saved' : search.section)
  const [offset, setOffset] = useState(0)
  const [keeping, setKeeping] = useState(false)
  const [kept, setKept] = useState(false)
  const query = search.queries[section]
  const input = useRef<HTMLInputElement>(null)

  function selectSection(next: Section) {
    setSection(next)
    setOffset(0)
    onSearch({ ...search, section: next })
    input.current?.focus()
  }

  function placement(source: DeskSource, disabled: boolean) {
    const placed = !!placedReference(items, source)
    return <div className="projects-actions">
      <LibraryPlacement placed={placed} disabled={busy || disabled} onPlace={() => onPlace(source)} />
      {source.kind !== 'reference' && <button disabled={busy || disabled}
        onClick={() => onPlace(source, 'start_here')}>Set as Start here</button>}
      <button disabled={busy || disabled} onClick={() => onPlace(source, 'waiting')}>Set as Waiting</button>
    </div>
  }

  return <section className="desk-library" aria-label="Library">
    <div className="portfolio-management-body">
      <nav className="projects-actions" aria-label="Collections">
        {(Object.keys(sections) as Section[]).map(key => <button key={key} type="button" disabled={keeping}
          aria-pressed={section === key} onClick={() => selectSection(key)}>{sections[key]}</button>)}
      </nav>
      <label>Search {section === 'saved' ? 'saved references' : sections[section]}
        <input ref={input} type="search" maxLength={200} value={query} onChange={event => {
          setOffset(0)
          onSearch({ ...search, queries: { ...search.queries, [section]: event.currentTarget.value } })
        }} /></label>
      {section === 'saved' && <ProjectReferences projectId={projectId} mode={mode} linkPolicy={linkPolicy}
        repairId={repairId ?? undefined} onPin={setPreview} onBack={() => { onClose(); onRefresh() }}
        library={{ query, busy, onRefresh, onStart, placement: (ref, disabled) => {
          if (!ref.available) return null
          const source = ref.source
          const saved = { kind: 'reference', id: ref.id } as const
          if (placedReference(items, saved)) return placement(saved, disabled)
          const alias = source.kind === 'pin' ? placedReference(items, { kind: 'pin', id: source.pin_id })
            : source.kind === 'github' ? placedReference(items, { kind: 'github', id: source.item_id }) : undefined
          return placement(alias ? { kind: 'reference', id: alias.id } : saved, disabled)
        } }} />}
      {section === 'notion' && <>
        <ProjectNotion url={projectChoiceUrls(projectId).notion} mode={mode} search={query}
          blocked={busy} onBack={onClose} onKeeping={setKeeping} onKept={() => { setKept(true); onRefresh() }} />
        {kept && <p role="status">Link added to Saved.</p>}
      </>}
      {section === 'pin' && <button type="button" aria-pressed={search.nextUp}
        onClick={() => { setOffset(0); onSearch({ ...search, nextUp: !search.nextUp }) }}>Next up</button>}
      {(section === 'pin' || section === 'github') && <LibraryCandidates
        key={JSON.stringify([section, query, offset, search.nextUp])} projectId={projectId} mode={mode}
        linkPolicy={linkPolicy} onCapture={onCapture} kind={section} query={query} offset={offset} nextUp={search.nextUp}
        onPage={next => { setOffset(next); input.current?.focus() }} action={(source, disabled) =>
          placement(source.kind === 'pin' ? { kind: 'pin', id: source.pin_id } : { kind: 'github', id: source.item_id }, disabled)} />}
    </div>
    <LibraryDropTarget />
    {preview && <PinPreview id={preview} projectId={projectId} mode={mode} onClose={() => setPreview(null)} />}
  </section>
}
