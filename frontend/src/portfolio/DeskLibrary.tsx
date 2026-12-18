import { useLayoutEffect, useRef, useState } from 'react'

import { isPin } from './data'
import { guardReferenceLink, placedReference, projectChoiceUrls,
  type DeskRole, type DeskSource, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import { ProjectReferences, type ReferenceDraft } from './ProjectReferences'
import { managementEscape } from './managementEscape'
import { ReferenceAction } from './ReferenceAction'
import { pinUrl } from './requests'
import type { Portfolio, PortfolioPin } from './types'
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
  revision?: number
  invalidation?: number
  search?: LibrarySearch
  onSearch?: (search: LibrarySearch) => void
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

const sections = { saved: 'Saved', notion: 'Notion' }
type Section = keyof typeof sections
export type LibrarySearch = {
  section: Section
  queries: Record<Section, string>
  resumeManagement?: boolean
  referenceDraft?: ReferenceDraft
  notionAddress?: string
}

function Visit(props: Props) {
  const [search, setSearch] = useState<LibrarySearch>(props.search ?? {
    section: 'saved', queries: { saved: '', notion: '' },
  })
  const current = props.onSearch && props.search ? props.search : search
  return props.open ? <Management key={props.repairId} {...props} search={current} onSearch={next => {
    setSearch(next)
    props.onSearch?.({ ...next, resumeManagement: !!(next.referenceDraft || next.notionAddress) })
  }} /> : null
}

function Management({ projectId, mode, revision, invalidation, linkPolicy, items, busy, repairId, onPlace, onStart, onRefresh, onClose, search, onSearch }:
  Props & { search: LibrarySearch; onSearch: (search: LibrarySearch) => void }) {
  const [preview, setPreview] = useState<string | null>(null)
  const [section, setSection] = useState<Section>(search.referenceDraft || (repairId && !search.notionAddress) || search.section !== 'notion' ? 'saved' : 'notion')
  const [editing, setEditing] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [kept, setKept] = useState(false)
  const query = search.queries[section]
  const input = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    if (!repairId) input.current?.focus()
  }, [repairId])

  function selectSection(next: Section) {
    if (next === 'saved') setKept(false)
    setSection(next)
    onSearch({ ...search, section: next })
    input.current?.focus()
  }

  function placement(ref: ProjectReference, disabled: boolean) {
    if (!ref.available) return null
    const { source } = ref
    const saved = { kind: 'reference', id: ref.id } as const
    const placed = placedReference(items, saved) ??
      (source.kind === 'pin' ? placedReference(items, { kind: 'pin', id: source.pin_id })
        : source.kind === 'github' ? placedReference(items, { kind: 'github', id: source.item_id }) : undefined)
    const destination = placed ? { kind: 'reference' as const, id: placed.id } : saved
    return <>
      <button type="button" className="desk-place" disabled={disabled} onClick={() => onPlace(destination)}>
        {placed ? 'Locate on Desk' : 'Place on Desk'}
      </button>
      <button type="button" disabled={disabled} onClick={() => onPlace(destination, 'waiting')}>Set as Waiting</button>
    </>
  }

  return <section className="desk-library" aria-label="Library" onKeyDown={event => {
    if (!managementEscape(event) || event.target === input.current && query) return
    event.stopPropagation()
    event.preventDefault()
    if (!keeping && !editing) onClose()
  }}>
    <nav className="projects-actions" aria-label="Manage Library">
      <button type="button" disabled={keeping || editing} onClick={onClose}>Back to collection</button>
      {(Object.keys(sections) as Section[]).map(key => <button key={key} type="button" disabled={keeping || editing}
        aria-pressed={section === key} onClick={() => selectSection(key)}>{sections[key]}</button>)}
    </nav>
    <label>Search {section === 'saved' ? 'saved references' : 'Notion'}
      <input ref={input} type="search" maxLength={200} value={query} onChange={event =>
        onSearch({ ...search, queries: { ...search.queries, [section]: event.currentTarget.value } })} />
    </label>
    {section === 'saved' ? <ProjectReferences key={invalidation} projectId={projectId} mode={mode} linkPolicy={linkPolicy}
      repairId={repairId ?? undefined} onPin={setPreview} onBack={() => { onClose(); onRefresh() }}
      library={{ query, busy, revision, onRefresh, onStart, placement, onEditing: setEditing,
        referenceDraft: search.referenceDraft, onDraft: referenceDraft => onSearch({ ...search, referenceDraft }) }} /> : <>
      <ProjectNotion url={projectChoiceUrls(projectId).notion} mode={mode} search={query}
        initialAddress={search.notionAddress} onAddress={notionAddress => onSearch({ ...search, notionAddress })}
        blocked={busy} onEditing={setEditing} onBack={onClose} onKeeping={setKeeping} onKept={() => setKept(true)} onWriteSettled={onRefresh} />
      {kept && <p role="status">Link added to Saved.</p>}
    </>}
    {preview && <PinPreview id={preview} projectId={projectId} mode={mode} onClose={() => setPreview(null)} />}
  </section>
}
