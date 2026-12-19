import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { projectMarks, repositoryLink, sameRepositoryLink, timelineWeeks } from './data'
import { LocalTime } from './PortfolioTime'
import { RelatedItems } from './ProjectBrowse'
import ProjectDesk, { type DeskProps } from './ProjectDesk'
import { ProjectFeed, type FeedSession } from './ProjectFeed'
import { InspectorNavigation, ProjectInspector, type ProjectInspectorProps } from './ProjectInspector'
import { RepositoryCoverage } from './ProjectManagement'
import { ProjectSplit } from './ProjectSplit'
import { ProjectWeeks, type WeeksSession } from './ProjectWeeks'
import type { ProjectLibraryRow } from './projectLibrary'
import type { PortfolioProject, TimelineMark } from './types'
import { useLibraryResults } from './useLibraryResults'
import type { usePortfolio } from './usePortfolio'
import { useProjectLayout } from './useProjectLayout'
import './activityWorkspace.css'

type Key = ProjectLibraryRow['key']
type Selection = { id: string; related: Key[] }
export type ActivitySession = {
  feed: FeedSession
  weeks: WeeksSession
  timeline?: boolean
  selection?: Selection
}
export type ProjectActivityProps = { desk: DeskProps; session: ActivitySession }

function Inspection({ actions, source, onRelated }: {
  actions: Omit<ProjectInspectorProps, 'row'>
  source: Key
  onRelated: (key: Key) => void
}) {
  const [revision, refresh] = useState(0)
  const scope = { ...actions, version: actions.version + ':' + revision }
  const results = useLibraryResults(scope, { key: source, source: source.kind === 'pin' ? 'pins' : 'github' }, 1)
  const row = results.page?.rows.find(({ key }) => key.kind === source.kind && key.id === source.id)
  if (results.pending) return <p role="status">Loading item…</p>
  if (results.failed) return <p role="alert">Could not load this item. <button onClick={results.retry}>Retry</button></p>
  if (!row) return <p role="status">Item no longer available.</p>
  return <>
    <ProjectInspector {...scope} row={row} onRefresh={() => refresh(value => value + 1)} />
    <RelatedItems row={row} scope={scope} onInspect={onRelated} />
  </>
}

type Props = ProjectActivityProps & {
  portfolio: ReturnType<typeof usePortfolio>
  project: PortfolioProject
  onManage: (trigger: HTMLButtonElement, focusId?: string) => void
}

export function ActivityWorkspace({ portfolio, project, desk, session, onManage }: Props) {
  // Keep conflict recovery mounted even after a rejected Undo clears the inverse.
  const [hasUndo] = useState(!!desk.undo)
  const [timeline, setTimeline] = useState(session.timeline ?? false)
  const [selection, select] = useState(session.selection)
  const [feedOrder, setFeedOrder] = useState<string[]>()
  const [weeksOrder, setWeeksOrder] = useState<string[]>()
  const feed = useCallback((ids: string[]) => setFeedOrder(old => sameOrder(old, ids) ? old : ids), [])
  const weeks = useCallback((ids: string[]) => setWeeksOrder(old => sameOrder(old, ids) ? old : ids), [])
  const visibleIds = timeline ? weeksOrder : feedOrder
  const order = visibleIds ?? []
  const layout = useProjectLayout(desk.workspace.layout)
  const backButton = useRef<HTMLButtonElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLElement>(null)
  const wasInspecting = useRef(false)
  const { state, pending, repositoryLinks, refreshNotices } = portfolio
  const snapshot = state.phase === 'ready' ? state.portfolio : null
  const start = snapshot?.window_start ?? ''
  const end = snapshot?.window_end ?? ''
  const blocked = new Set(project.repositories.filter(repo => !repo.url ||
    !sameRepositoryLink(repositoryLinks[repo.id] ?? repositoryLink(repo), repositoryLink(repo))).map(repo => repo.id))
  const syncing = pending?.kind === 'refresh' && project.repositories.some(repo => repo.id === pending.repositoryId)
  const latest = project.repositories.reduce<string | null>((last, repo) => {
    if (blocked.has(repo.id) || !repo.last_usable_at) return last
    return !last || Date.parse(repo.last_usable_at) > Date.parse(last) ? repo.last_usable_at : last
  }, null)
  const marks = projectMarks(project, start, end).filter(mark => !blocked.has(mark.item.repository_id))
  const pinCounts = new Map<string, number>()
  for (const { item_id } of project.pin_markers) {
    if (item_id) pinCounts.set(item_id, (pinCounts.get(item_id) ?? 0) + 1)
  }
  const current = marks.find(mark => selection?.id === mark.id)
  const index = current ? order.indexOf(current.id) : -1
  const related = selection?.related ?? []
  const open = !!current
  if (selection && (!current || (visibleIds && index < 0))) select(undefined)
  function inspect(id: string) {
    select({ id, related: [] })
  }
  function close() {
    select(undefined)
    requestAnimationFrame(() => {
      const targets = root.current?.querySelectorAll<HTMLElement>('[data-activity-event]')
      const target = Array.from(targets ?? []).find(node => !node.closest('[hidden]') && node.dataset.activityEvent === selection?.id)
      const destination = target ?? toggle.current
      destination?.focus({ preventScroll: true })
    })
  }
  function back() {
    if (selection && related.length) select({ ...selection, related: related.slice(0, -1) })
    else close()
  }
  function toggleInspection() {
    if (open) close()
    else if (order.length) inspect(order[0])
  }
  useLayoutEffect(() => {
    Object.assign(session, { timeline, selection })
    if (selection) backButton.current?.focus()
    else if (wasInspecting.current && document.activeElement === document.body) toggle.current?.focus()
    wasInspecting.current = !!selection
  }, [session, selection, timeline])
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') || window.getSelection()?.toString()) return
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        back()
      } else if (event.key.toLowerCase() === 'b' && !(event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.closest('input,textarea,select,[role="textbox"]')))) {
        event.preventDefault()
        toggleInspection()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  const shared = { project, marks, pinCounts, selectedId: current?.id ?? null, onInspect: (mark: TimelineMark) => inspect(mark.id) }
  const main = <>
    <ProjectFeed {...shared} hidden={timeline} session={session.feed} onOrder={feed} mode={desk.mode}
      getReloadAttempt={portfolio.getReloadAttempt} lastSuccessfulReload={portfolio.lastSuccessfulReload}
      onAcknowledged={ids => portfolio.applyAcknowledgements(desk.mode, project.id, ids)}
      reloadingProjects={pending !== null} onReloadProjects={() => void portfolio.reloadProjects()} />
    <ProjectWeeks {...shared} hidden={!timeline} session={session.weeks} weeks={timelineWeeks(start, end)} onOrder={weeks} />
  </>
  const panel = current && selection && <aside className="project-browse" aria-label="Activity inspection">
    <InspectorNavigation focusRef={backButton} onBack={related.length ? back : undefined} onClose={close}
      onPrevious={index > 0 ? () => inspect(order[index - 1]) : undefined}
      onNext={index >= 0 && index + 1 < order.length ? () => inspect(order[index + 1]) : undefined} />
    {!related.length && <p>{current.label} · <LocalTime value={current.at} /></p>}
    <ProjectDesk {...desk} inspection={actions => <Inspection actions={{ ...actions, releaseUrl: !related.length && current.item.kind === 'release' ? current.item.url : null }}
      source={related.at(-1) ?? { kind: 'github', id: current.item.id }}
      onRelated={key => select({ ...selection, related: [...related, key] })} />} />
  </aside>
  return <section className="activity-workspace" aria-label="Project activity" ref={root}>
    <div className="projects-actions">
      <div className="activity-views" role="group" aria-label="Activity view">
        {['Feed', 'Timeline'].map((label, i) => <button key={label} aria-pressed={timeline === !!i} onClick={() => {
          if (timeline !== !!i) { setTimeline(!!i); select(undefined) }
        }}>{label}</button>)}
      </div>
      {!open && hasUndo && <ProjectDesk {...desk} inspection={() => null} />}
      <div className="activity-tools">
        <small>
          {project.focus === 'paused' && 'Paused \u00b7 '}
          <LocalTime value={start} dateOnly /> &ndash; <LocalTime value={end} dateOnly /> &middot; Local time &middot;{' '}
          {syncing ? 'Syncing' : latest ? <>Latest usable sync <LocalTime value={latest} /></> : 'No usable sync'}
        </small>
        <button ref={toggle} aria-keyshortcuts="b" aria-expanded={open} aria-disabled={!open && !order.length}
          onClick={toggleInspection}>{open ? 'Close inspection' : 'Inspect'}</button>
      </div>
    </div>
    <div className="activity-coverage">
      {project.repositories.map(repo => blocked.has(repo.id) ? <span key={repo.id}>Source unavailable</span> :
        <RepositoryCoverage key={repo.id} repository={repo} asOf={Date.parse(end)} notice={refreshNotices[repo.id]}
          windowHasActivity={marks.some(mark => mark.item.repository_id === repo.id)} onManage={onManage} />)}
      {!!blocked.size && <button disabled={!!pending} onClick={() => void portfolio.reloadProjects()}>Reload project links</button>}
    </div>
    <ProjectSplit main={main} panel={panel} open={open} busy={false}
      width={layout.activityWidth} defaultWidth={38} onWidth={activityWidth => layout.save({ activityWidth })} />
  </section>
}

function sameOrder(a: string[] | undefined, b: string[]) {
  return a?.length === b.length && a.every((id, i) => id === b[i])
}
