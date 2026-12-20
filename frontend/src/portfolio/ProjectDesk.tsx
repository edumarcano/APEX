import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'

import { DeskOpen, type LibrarySearch } from './DeskLibrary'
import { DeskWorkspace } from './DeskWorkspace'
import { useLynx } from './lynxContext'
import type { ProjectInspectorProps } from './ProjectInspector'
import type { BrowseSession } from './ProjectBrowse'
import type { ProjectLayoutSession } from './useProjectLayout'
import type { LibrarySession } from './LibraryCollection'
import type { LibraryVisit } from './LibraryWorkspace'
import type { ProjectLibraryQuery } from './projectLibrary'
import type { PinDrafts } from './pinDrafts'
import { guardReferenceLink, parseDesk, placedReference, placementWrite, projectChoiceUrls, projectWrite,
  type DeskRole, type DeskSource, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import type { Portfolio, PortfolioPinMarker } from './types'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

export type DeskSession = {
  locate?: { id: string }
  layout: ProjectLayoutSession
  browse: BrowseSession
  collection: LibraryVisit
}

export type DeskProps = {
  workspace: DeskSession
  onCollection: (query?: ProjectLibraryQuery) => void
  searchRequest: number
  projectId: string
  mode: Portfolio['mode']
  drafts: PinDrafts
  captureRequest: { id: number; item?: ProjectReference }
  onCapture: (item?: ProjectReference) => void
  onMarker: (marker: PortfolioPinMarker, kind: 'add' | 'remove') => void
  projectionRevision: number
  pinRequest?: { id: string }
  repairId?: string
  linkPolicy: ReferenceLinkPolicy
  library: boolean
  onLibrary: (id?: string) => void
  onDesk: () => void
  search?: LibrarySearch
  onSearch: (search: LibrarySearch) => void
  undo: DeskUndo | null
  setUndo: (value: DeskUndo | null) => void
}

type Desk = ReturnType<typeof parseDesk>
type Layout = { items: string[]; start_here_id: string | null; waiting_id: string | null }
export type DeskUndo = Pick<DeskProps, 'mode' | 'projectId'> & Pick<Desk, 'revision' | 'desk_revision'> & { previous: Layout }

function layout(desk: Desk): Layout {
  return { items: desk.items.map(({ id }) => id), start_here_id: desk.start_here_id, waiting_id: desk.waiting?.reference_id ?? null }
}

function clearLibrarySelection(session: LibrarySession) {
  if (session.visit) Object.assign(session, { visit: { ...session.visit, selected: new Set<string>() } })
  session.clearSelection?.()
}

export default function ProjectDesk(props: DeskProps & { inspection?: (actions: Omit<ProjectInspectorProps, 'row'>) => ReactNode }) {
  const { projectId, mode, linkPolicy, library, onLibrary, onDesk, undo, setUndo } = props
  const { desk: url, placements } = projectChoiceUrls(projectId)
  const request = useProjectSnapshot(url, mode, (value) => parseDesk(value, projectId, mode, linkPolicy), undefined,
    (candidate, current) => candidate.revision < current.revision || candidate.desk_revision < current.desk_revision)
  const { snapshot, pending, problem } = request
  const links = linkPolicy.repositoryLinksByMode[mode] ?? {}
  useRefreshReferenceLinks(mode, snapshot?.items ?? [], links, request, props.projectionRevision)
  const [locate, setLocate] = useState<{ id: string } | null>(props.workspace.locate ?? null)
  useEffect(() => { delete props.workspace.locate }, [props.workspace])
  if (library && locate !== null) setLocate(null)
  const [conflict, setConflict] = useState(false)
  const [invalidation, invalidate] = useState(0)
  function reconcilePins(updated?: Desk) {
    setUndo(null)
    setConflict(!updated)
    setLocate(null)
    clearLibrarySelection(props.workspace.collection.session)
    invalidate(value => value + 1)
    if (updated) request.adopt(updated)
    else request.reload(true)
  }

  const currentUndo = snapshot && undo?.mode === mode && undo.projectId === projectId &&
    undo.revision === snapshot.revision && undo.desk_revision === snapshot.desk_revision ? undo : null

  useEffect(() => {
    if (!currentUndo || pending || problem) return
    function undoShortcut(event: KeyboardEvent) {
      if (!currentUndo || event.defaultPrevented || event.repeat || event.isComposing ||
          event.key.toLowerCase() !== 'z' || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey ||
          document.querySelector('dialog[open]:not(.desk-library), [role="dialog"][aria-modal="true"]') || window.getSelection()?.toString() ||
          (event.target instanceof HTMLElement && (event.target.isContentEditable ||
            event.target.closest('input,textarea,select,[role="textbox"]')))) return
      event.preventDefault()
      save({ layout: currentUndo.previous, reversing: true })
    }
    window.addEventListener('keydown', undoShortcut)
    return () => window.removeEventListener('keydown', undoShortcut)
  })

  async function save(change: { layout: Layout; reversing?: true } |
    { source: DeskSource; role?: DeskRole; beforeId?: string } | { sources: DeskSource[] }) {
    if (!snapshot || pending || problem) return false
    const { revision, desk_revision } = snapshot
    const placing = !('layout' in change)
    const init = !placing ? projectWrite('PUT', { ...change.layout, revision, desk_revision })
      : 'sources' in change ? placementWrite({ revision, desk_revision, sources: change.sources })
        : placementWrite({ revision, desk_revision, sources: [change.source], role: change.role, before_reference_id: change.beforeId })
    setConflict(false)
    return request.save(placing ? placements : url, init, mode, {
      returnsSnapshot: true,
      onConflict: () => {
        setConflict(true)
        setLocate(null)
        setUndo(null)
        clearLibrarySelection(props.workspace.collection.session)
        invalidate(value => value + 1)
      },
      onSaved: saved => {
        if (!placing && change.reversing) setUndo(null)
        else if (saved.desk_revision !== desk_revision || saved.revision !== revision) {
          setUndo({ mode, projectId, previous: layout(snapshot), revision: saved.revision, desk_revision: saved.desk_revision })
        }
        if ('sources' in change) return
        if (placing && (library || props.inspection)) {
          const placed = placedReference(saved.items, change.source)
          if (props.inspection && placed) props.workspace.locate = { id: placed.id }
          else setLocate(placed ? { id: placed.id } : null)
        }
        onDesk()
      },
    })
  }

  function place(source: DeskSource, role?: DeskRole, beforeId?: string) {
    if (!snapshot || pending || problem) return
    const existing = placedReference(snapshot.items, source)
    if (existing && !role) {
      onDesk()
      if (props.inspection) props.workspace.locate = { id: existing.id }
      else setLocate({ id: existing.id })
      return
    }
    save({ source, role, beforeId })
  }

  function assignStart(reference: ProjectReference | null) {
    if (!snapshot) return
    if (reference) place({ kind: 'reference', id: reference.id }, 'start_here')
    else save({ layout: { ...layout(snapshot), start_here_id: null } })
  }

  const items = snapshot?.items.map((item) => {
    const checked = guardReferenceLink(item, links)
    return checked.available ? checked : { ...checked, title: 'Unavailable reference', url: null }
  }) ?? []
  const { citation } = useLynx()
  const following = library && !props.inspection && citation?.project_id === projectId && citation.item_kind !== 'project'
  const { search, onSearch, onCollection } = props
  const resumeSources = props.workspace.collection.managing
  useLayoutEffect(() => {
    if (!following) return
    // Leave minimized source drafts intact, but don't reopen their dialog over the citation.
    if (search?.resumeManagement) onSearch({ ...search, resumeManagement: false })
    if (resumeSources) onCollection()
  }, [following, search, onSearch, resumeSources, onCollection])
  const managing = !!(library && !following && !props.inspection && snapshot && !problem &&
    (props.repairId || props.workspace.collection.managing || props.search?.resumeManagement))
  const feedback = <>
    {currentUndo && !problem && <button disabled={pending} aria-keyshortcuts="Control+z Meta+z"
      onClick={() => save({ layout: currentUndo.previous, reversing: true })}>Undo</button>}
    {pending && <p role="status">{snapshot ? 'Updating Desk…' : 'Opening Desk…'}</p>}
    {conflict && !pending && !problem && <p role="alert">This project changed elsewhere. The latest Desk was loaded. Try your change again.</p>}
  </>
  return <section aria-label={library || props.inspection ? undefined : 'Desk'} className="project-desk">
    <div className="projects-actions">
      {!props.inspection && <h2>{library ? 'Library' : 'Desk'}</h2>}
      {!managing && feedback}
    </div>
    {problem && problem !== 'mode' && <div role="alert">{problem === 'missing' ? 'This project or source is unavailable.' :
      problem === 'invalid' ? 'This Desk change is invalid.' : 'The Desk could not be confirmed.'}
      <button onClick={() => request.reload()}>Reload Desk</button>
    </div>}
    {snapshot && !problem && (props.inspection ? props.inspection({ ...props, busy: pending, onPlace: place, onStart: assignStart,
      version: JSON.stringify([snapshot.revision, snapshot.desk_revision, props.projectionRevision, invalidation]) }) :
      <DeskWorkspace {...props} managing={managing} feedback={feedback} reconcilePins={reconcilePins} deskRevision={snapshot.desk_revision} revision={snapshot.revision} invalidation={invalidation} items={items} busy={pending} locate={locate}
        version={JSON.stringify([snapshot.revision, snapshot.desk_revision, props.projectionRevision, invalidation])}
        startHereId={snapshot.start_here_id} waiting={snapshot.waiting} onPlace={place} onBatch={sources => save({ sources })}
        onChange={(ids, start, waiting) => save({ layout: { items: ids, start_here_id: start, waiting_id: waiting } })}
        renderOpen={item => <DeskOpen reference={item} mode={mode} linkPolicy={linkPolicy} onRepair={() => onLibrary(item.id)} />}
        onStart={assignStart} onRefresh={() => request.reload(true)} />)}
  </section>
}
