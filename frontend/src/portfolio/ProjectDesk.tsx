import { useLayoutEffect, useRef, useState } from 'react'

import { DeskLibrary, DeskOpen, type Placement } from './DeskLibrary'
import { DeskSurface } from './DeskSurface'
import { guardReferenceLink, parseDesk, projectChoiceUrls, projectWrite, type ProjectReference, type ReferenceLinkPolicy } from './projectChoices'
import type { Portfolio } from './types'
import { ProjectModeConflict, useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

export type DeskProps = {
  projectId: string
  mode: Portfolio['mode']
  repairId?: string
  linkPolicy: ReferenceLinkPolicy
  onActivity: () => void
  onBack: () => void
  returning: boolean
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

export default function ProjectDesk({ projectId, mode, repairId, linkPolicy, onActivity, onBack, returning, undo, setUndo }: DeskProps) {
  const url = projectChoiceUrls(projectId).desk
  const request = useProjectSnapshot(url, mode, (value) => parseDesk(value, projectId, mode, linkPolicy))
  const { snapshot, pending, problem } = request
  const links = linkPolicy.repositoryLinksByMode[mode] ?? {}
  useRefreshReferenceLinks(mode, snapshot?.items ?? [], links, request)
  const [library, setLibrary] = useState<string | null>(repairId ?? null)
  const [locateId, setLocateId] = useState<string | null>(null)
  const activity = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (returning) activity.current?.focus()
  }, [returning])
  const [conflict, setConflict] = useState(false)
  const trigger = useRef<HTMLElement | null>(null)
  const currentUndo = snapshot && undo?.revision === snapshot.revision && undo.desk_revision === snapshot.desk_revision ? undo : null

  function openLibrary(id = '') {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLocateId(null)
    setLibrary(id)
  }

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
        setLibrary(null)
        setUndo(null)
      },
      onSaved: (saved) => {
        setUndo(reversing ? null : { ...layout(snapshot), revision: saved.revision, desk_revision: saved.desk_revision })
        if (placement) {
          setLibrary(null)
          setLocateId(locate(saved, placement) ?? null)
        }
      },
    })
  }

  function place(source: Placement) {
    if (!snapshot) return
    const existing = locate(snapshot, source)
    if (existing) {
      setLibrary(null)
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
    setLibrary(null)
    save(next)
    setLocateId(next.start_here_id)
  }

  const items = snapshot?.items.map((item) => {
    const checked = guardReferenceLink(item, links)
    return checked.available ? checked : { ...checked, title: 'Unavailable reference', url: null }
  }) ?? []
  return <section aria-label="Desk" className="project-desk">
    <div className="projects-actions">
      <h2>Desk</h2>
      {snapshot && items.length > 0 && <button aria-haspopup="dialog" disabled={!!problem || pending}
        onClick={() => openLibrary()}>Library</button>}
      <button ref={activity} onClick={onActivity}>Activity</button>
      {currentUndo && !problem && <button disabled={pending} onClick={() => save(currentUndo, undefined, true)}>Undo</button>}
    </div>
    {pending && <p role="status">{snapshot ? 'Updating Desk…' : 'Opening Desk…'}</p>}
    {conflict && !pending && <p role="alert">This project changed elsewhere. The latest Desk is shown. Try your change again.</p>}
    {problem && <div role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' :
      problem === 'missing' ? 'This project or source is unavailable.' : 'The Desk could not be confirmed.'}
      {problem === 'mode' ? <button onClick={onBack}>Reload Projects</button> :
        <button onClick={() => request.reload()}>Reload Desk</button>}
    </div>}
    {snapshot && !problem && <ProjectModeConflict value={onBack}>
      <DeskSurface items={items} startHereId={snapshot.start_here_id} waiting={snapshot.waiting}
        busy={pending} locateId={locateId} onLibrary={() => openLibrary()}
        onChange={(ids, start, waiting) => save({ items: ids, start_here_id: start, waiting_id: waiting })}
        renderOpen={(item) => <DeskOpen reference={item} mode={mode} linkPolicy={linkPolicy} onRepair={() => openLibrary(item.id)} />} />
      <DeskLibrary open={library !== null} repairId={library || null} projectId={projectId} mode={mode}
        linkPolicy={linkPolicy} items={items} busy={pending} onActivity={onActivity} onPlace={place} onStart={assignStart} onRefresh={() => request.reload(true)}
        onClose={() => {
          setLibrary(null)
          const opener = trigger.current
          if (opener?.isConnected && !opener.matches(':disabled')) opener.focus()
          else activity.current?.focus()
        }} />
    </ProjectModeConflict>}
  </section>
}
