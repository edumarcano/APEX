import { useState } from 'react'

import { DeskOpen, type LibrarySearch, type Placement } from './DeskLibrary'
import { DeskWorkspace } from './DeskWorkspace'
import type { PinDrafts } from './pinDrafts'
import { guardReferenceLink, parseDesk, projectChoiceUrls, projectWrite, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import type { Portfolio, PortfolioPinMarker } from './types'
import { ProjectModeConflict, useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

export type DeskProps = {
  projectId: string
  mode: Portfolio['mode']
  drafts: PinDrafts
  captureRequest: { id: number; item?: ProjectReference }
  onCapture: (item?: ProjectReference) => void
  onMarker: (marker: PortfolioPinMarker, kind: 'add' | 'remove') => void
  projectionRevision: number
  repairId?: string
  linkPolicy: ReferenceLinkPolicy
  library: boolean
  onLibrary: (id?: string) => void
  onDesk: () => void
  search?: LibrarySearch
  onSearch: (search: LibrarySearch) => void
  onBack: () => void
  undo: DeskUndo | null
  setUndo: (value: DeskUndo | null) => void
}

type Desk = ReturnType<typeof parseDesk>
type Layout = { items: string[]; start_here_id: string | null; waiting_id: string | null }
export type DeskUndo = Layout & Pick<Desk, 'revision' | 'desk_revision'>

function layout(desk: Desk): Layout {
  return { items: desk.items.map(({ id }) => id), start_here_id: desk.start_here_id, waiting_id: desk.waiting?.reference_id ?? null }
}

function locate(desk: Desk, source: Placement) {
  return desk.items.find(({ id, source: saved }) => 'referenceId' in source
    ? id === source.referenceId
    : 'githubItemId' in source ? saved.kind === 'github' && saved.item_id === source.githubItemId
    : saved.kind === 'pin' && saved.pin_id === source.pinId)?.id
}

export default function ProjectDesk(props: DeskProps) {
  const { projectId, mode, linkPolicy, library, onLibrary, onDesk, onBack, undo, setUndo } = props
  const url = projectChoiceUrls(projectId).desk
  const request = useProjectSnapshot(url, mode, (value) => parseDesk(value, projectId, mode, linkPolicy))
  const { snapshot, pending, problem } = request
  const links = linkPolicy.repositoryLinksByMode[mode] ?? {}
  useRefreshReferenceLinks(mode, snapshot?.items ?? [], links, request)
  const [locateId, setLocateId] = useState<string | null>(null)
  if (library && locateId !== null) setLocateId(null)
  const [conflict, setConflict] = useState(false)
  const currentUndo = snapshot && undo?.revision === snapshot.revision && undo.desk_revision === snapshot.desk_revision ? undo : null

  function save(next: Layout, placement?: Placement, reversing = false) {
    if (!snapshot || pending || problem) return
    const { revision, desk_revision } = snapshot
    setConflict(false)
    void request.save(url, projectWrite('PUT', {
      ...next, revision, desk_revision,
      github_item_id: placement && 'githubItemId' in placement ? placement.githubItemId : undefined,
      pin_id: placement && 'pinId' in placement ? placement.pinId : null,
    }), mode, {
      returnsSnapshot: true,
      onConflict: () => {
        setConflict(true)
        onDesk()
        setUndo(null)
      },
      onSaved: (saved) => {
        setUndo(reversing ? null : { ...layout(snapshot), revision: saved.revision, desk_revision: saved.desk_revision })
        if (placement) {
          onDesk()
          setLocateId(locate(saved, placement) ?? null)
        }
      },
    })
  }

  function place(source: Placement) {
    if (!snapshot) return
    const existing = locate(snapshot, source)
    if (existing) {
      onDesk()
      setLocateId(existing)
      return
    }
    const next = layout(snapshot)
    if ('referenceId' in source) next.items.push(source.referenceId)
    save(next, source)
  }

  function assignStart(reference: ProjectReference | null) {
    if (!snapshot || pending || problem) return
    const next = layout(snapshot)
    const source = reference?.source
    const existing = source?.kind === 'pin' ? locate(snapshot, { pinId: source.pin_id }) : undefined
    next.start_here_id = existing ?? reference?.id ?? null
    if (next.start_here_id && !next.items.includes(next.start_here_id)) next.items.push(next.start_here_id)
    onDesk()
    save(next)
    setLocateId(next.start_here_id)
  }

  const items = snapshot?.items.map((item) => {
    const checked = guardReferenceLink(item, links)
    return checked.available ? checked : { ...checked, title: 'Unavailable reference', url: null }
  }) ?? []
  return <section aria-label={library ? undefined : 'Desk'} className="project-desk">
    <div className="projects-actions">
      <h2>{library ? 'Library' : 'Desk'}</h2>
      {!library && currentUndo && !problem && <button disabled={pending} onClick={() => save(currentUndo, undefined, true)}>Undo</button>}
    </div>
    {pending && <p role="status">{snapshot ? 'Updating Desk…' : 'Opening Desk…'}</p>}
    {conflict && !pending && <p role="alert">This project changed elsewhere. The latest Desk is shown. Try your change again.</p>}
    {problem && <div role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' :
      problem === 'missing' ? 'This project or source is unavailable.' : 'The Desk could not be confirmed.'}
      {problem === 'mode' ? <button onClick={onBack}>Reload Projects</button> :
        <button onClick={() => request.reload()}>Reload Desk</button>}
    </div>}
    {snapshot && !problem && <ProjectModeConflict value={onBack}>
      <DeskWorkspace {...props} items={items} busy={pending} locateId={locateId}
        version={JSON.stringify([snapshot.revision, snapshot.desk_revision, props.projectionRevision])}
        startHereId={snapshot.start_here_id} waiting={snapshot.waiting} onPlace={place}
        onChange={(ids, start, waiting) => save({ items: ids, start_here_id: start, waiting_id: waiting })}
        renderOpen={item => <DeskOpen reference={item} mode={mode} linkPolicy={linkPolicy} onRepair={() => onLibrary(item.id)} />}
        onStart={assignStart} onRefresh={() => request.reload(true)} />
    </ProjectModeConflict>}
  </section>
}
