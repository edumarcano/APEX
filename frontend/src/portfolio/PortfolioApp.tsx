import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import { projectMarks, sameRepositoryUrls, timelineWeeks, type TimelineWeek } from './data'
import { OpenWorkCoverageNote } from './OpenWorkCoverageNote'
import type { PinActions } from './ProjectActivity'
import { ProjectFeedback, ProjectManagement, RepositoryCoverage, enrollmentInputId } from './ProjectManagement'
import { ProjectPins, type PinEditorTarget } from './ProjectPins'
import { PortfolioTimeline } from './PortfolioTimeline'
import { LocalTime } from './PortfolioTime'
import { PortfolioWorkspace } from './PortfolioWorkspace'
import { openWorkKinds, type OpenWorkPage, type Portfolio, type PortfolioProject } from './types'
import { usePortfolio } from './usePortfolio'
import { useProjectPins } from './useProjectPins'
import './portfolio.css'

export default function PortfolioApp() {
  const [attempt, setAttempt] = useState(0)
  return <PortfolioAttempt key={attempt} onRetry={() => setAttempt((value) => value + 1)} />
}

type View = 'workspace' | 'timeline'
type ProjectActions = {
  refreshNotices: ReturnType<typeof usePortfolio>['refreshNotices']
  onManage: (trigger: HTMLButtonElement, focusId: string) => void
  onMarker: ReturnType<typeof usePortfolio>['applyPinMarker']
  onReloadProjects: (onLoaded?: () => void) => void
  reloadingProjects: boolean
}

function PortfolioAttempt({ onRetry }: { onRetry: () => void }) {
  const portfolio = usePortfolio()
  const { state, pending, refreshNotices, reloadProjects, applyPinMarker } = portfolio
  const [managementOpen, setManagementOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const manageButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const tracked = state.phase === 'ready' ? state.portfolio.projects.filter((project) => project.tracked) : []
  const projects = [...tracked.filter(({ focus }) => focus === 'active'), ...tracked.filter(({ focus }) => focus === 'paused')]

  function openManagement(trigger: HTMLButtonElement, focusId?: string) {
    opener.current = trigger
    dialog.current?.showModal()
    if (focusId) document.getElementById(focusId)?.focus()
    setManagementOpen(true)
  }

  function closeManagement() {
    dialog.current?.close()
    const trigger = opener.current?.isConnected ? opener.current : manageButton.current
    trigger?.focus()
    setManagementOpen(false)
  }

  return <main className="portfolio">
    <header className="portfolio-header">
      <p className="portfolio-brand">APEX</p>
      <div className="portfolio-heading-actions">
        <h1>Portfolio</h1>
        {state.phase === 'ready' && <button ref={manageButton} type="button" aria-haspopup="dialog"
          onClick={(event) => openManagement(event.currentTarget)}>Manage projects</button>}
      </div>
      {state.phase === 'ready' && state.portfolio.mode !== 'production' &&
        <p>{state.portfolio.mode === 'demo' ? 'Synthetic demo data. Changes reset when the backend restarts.' : 'Sandbox data'}</p>}
    </header>
    {state.phase === 'loading' && <p role="status">Loading projects…</p>}
    {state.phase === 'failed' && <div role="alert">
      <p>Portfolio could not be loaded. Check that the APEX backend is available.</p>
      <button onClick={onRetry}>Retry</button>
    </div>}
    {state.phase === 'ready' && <>
      {!managementOpen && <ProjectFeedback {...portfolio} />}
      {projects.length === 0 ? <div className="portfolio-empty">
        <h2>Your portfolio is empty</h2>
        <button type="button" aria-haspopup="dialog"
          onClick={(event) => openManagement(event.currentTarget, enrollmentInputId)}>Enroll a project</button>
      </div> : <PortfolioViews
        key={state.portfolio.mode} portfolio={state.portfolio} projects={projects}
        refreshNotices={refreshNotices} onManage={openManagement} onMarker={applyPinMarker}
        onReloadProjects={(onLoaded) => void reloadProjects(onLoaded)} reloadingProjects={pending !== null}
      />}
      <ProjectManagement dialogRef={dialog} open={managementOpen} onClose={closeManagement} mode={state.portfolio.mode}
        asOf={Date.parse(state.portfolio.window_end)} projects={projects} actions={portfolio} />
    </>}
  </main>
}

function PortfolioViews({ portfolio, projects, ...actions }: { portfolio: Portfolio; projects: PortfolioProject[] } & ProjectActions) {
  const [view, setView] = useState<View>('workspace')
  const [timelineOpened, setTimelineOpened] = useState(false)
  const { window_start: start, window_end: end, mode } = portfolio
  const weeks = timelineOpened ? timelineWeeks(start, end) : []

  return <>
    <div className="portfolio-view-bar">
      <div role="group" aria-label="Portfolio view" className="portfolio-view-switch">
        <button type="button" aria-pressed={view === 'workspace'} onClick={() => setView('workspace')}>Workspace</button>
        <button type="button" aria-pressed={view === 'timeline'} onClick={() => {
          setTimelineOpened(true)
          setView('timeline')
        }}>Timeline</button>
      </div>
      <p className="portfolio-range">
        {view === 'workspace' ? 'Shipped in the latest eight weeks' : 'Latest eight weeks'} · <LocalTime value={start} dateOnly /> through{' '}
        <LocalTime value={end} dateOnly /> · Local time
      </p>
    </div>
    <section aria-label={view === 'workspace' ? 'Project workspace' : 'Project timeline'} data-view={view}
      style={{ '--portfolio-week-count': weeks.length } as CSSProperties}>
      {view === 'timeline' && <div className="portfolio-axis" aria-hidden="true"><span />{weeks.map((week) =>
        <span key={week.start}>{week.label}</span>)}</div>}
      <div className="portfolio-projects">{projects.map((project) => <ProjectRow key={project.id}
        project={project} view={view} start={start} end={end} weeks={weeks} mode={mode} {...actions} />)}</div>
    </section>
  </>
}

function ProjectRow({ project, view, start, end, weeks, mode, refreshNotices, onManage, onMarker, onReloadProjects, reloadingProjects }:
  { project: PortfolioProject; view: View; start: string; end: string; weeks: TimelineWeek[]; mode: Portfolio['mode'] } & ProjectActions) {
  const pins = useProjectPins(mode, project.id, (marker, change) => onMarker(mode, project.id, marker, change))
  const [pinsOpen, setPinsOpen] = useState(false)
  const [pinEditor, setPinEditor] = useState<PinEditorTarget | null>(null)
  const [disclosure, setDisclosure] = useState({ focus: project.focus, open: false })
  if (disclosure.focus !== project.focus) setDisclosure({ focus: project.focus, open: false })
  const paused = project.focus === 'paused'
  const collapsed = paused && (disclosure.focus !== project.focus || !disclosure.open)
  const id = useId()
  const headingId = `${id}-project`
  const pinsId = `${id}-pins`
  const bodyId = `${id}-body`
  const projectionUrls = Object.fromEntries(project.repositories.map(({ id, url }) => [id, url]))
  const [observedUrls, setObservedUrls] = useState<OpenWorkPage['repository_urls'] | null>(null)
  const linksChanged = observedUrls !== null && !sameRepositoryUrls(projectionUrls, observedUrls)
  if (observedUrls && !linksChanged) setObservedUrls(null)
  const repositoryUrls = linksChanged ? observedUrls : projectionUrls
  const latestUrls = useRef(repositoryUrls)
  useLayoutEffect(() => { latestUrls.current = repositoryUrls }, [repositoryUrls])
  const suppressedRepositories = new Set(project.repositories.filter(({ id, url }) => url === null || repositoryUrls[id] !== url)
    .map(({ id }) => id))
  const marks = projectMarks(project, start, end).map((mark) => suppressedRepositories.has(mark.item.repository_id)
    ? { ...mark, item: { ...mark.item, url: null } } : mark)
  const asOf = Date.parse(end)
  const pinCounts = new Map<string, number>()
  for (const { item_id } of project.pin_markers) {
    if (item_id !== null) pinCounts.set(item_id, (pinCounts.get(item_id) ?? 0) + 1)
  }

  function openPins() {
    if (pinsOpen) return
    setPinsOpen(true)
    void pins.load(null)
  }

  function observeRepositoryUrls(expected: OpenWorkPage['repository_urls'], received: OpenWorkPage['repository_urls']) {
    // The sibling feed can observe a link change before React commits the new projection of this row.
    if (!sameRepositoryUrls(latestUrls.current, expected)) return false
    if (!sameRepositoryUrls(expected, received)) {
      latestUrls.current = received
      setObservedUrls(received)
    }
    return true
  }

  const markActions: PinActions = {
    pinCounts, blocked: pinEditor !== null || pins.modeChanged, onPin: (item) => {
      setPinEditor({ kind: 'add', item: { id: item.id, title: item.title } })
      openPins()
    },
  }

  return <article className="portfolio-row" aria-labelledby={headingId} data-collapsed={collapsed}>
    <div className="portfolio-project-label">
      <h2 id={headingId} tabIndex={-1}>{project.name}</h2>
      {project.repositories.map((repository) => <RepositoryCoverage key={repository.id}
        repository={suppressedRepositories.has(repository.id) ? { ...repository, url: null, latest_event_url: null } : repository} asOf={asOf}
        windowHasActivity={marks.some((mark) => mark.item.repository_id === repository.id)}
        notice={refreshNotices[repository.id]} onManage={onManage} />)}
      {linksChanged && <button type="button" className="portfolio-more" aria-disabled={reloadingProjects} onClick={(event) => {
        if (reloadingProjects) return
        const trigger = event.currentTarget
        onReloadProjects(() => {
          setObservedUrls((current) => current === observedUrls ? null : current)
          if (document.activeElement === trigger) document.getElementById(headingId)?.focus()
        })
      }}>Reload project links</button>}
      {paused && <button type="button" className="portfolio-paused-toggle" aria-expanded={!collapsed} aria-controls={bodyId}
        aria-label={`${collapsed ? 'Expand' : 'Collapse'} paused project ${project.name}`}
        onClick={() => setDisclosure({ focus: project.focus, open: collapsed })}>Paused <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span></button>}
      <button className="portfolio-pin-toggle" type="button" aria-expanded={pinsOpen} aria-controls={pinsId} hidden={collapsed}
        disabled={pins.pending !== null && pins.pending !== 'list'}
        onClick={() => pinsOpen ? setPinsOpen(false) : openPins()}>Private pins ({project.pin_count})</button>
    </div>
    {collapsed && <ul className="portfolio-feed-notes portfolio-paused-coverage">{project.repositories.flatMap((repo) => openWorkKinds.map((kind) =>
      <OpenWorkCoverageNote key={`${repo.id}:${kind}`} kind={kind} coverage={repo.open_work?.[kind].coverage} asOf={asOf}
        repository={project.repositories.length > 1 ? repo.full_name : undefined} />))}</ul>}
    <div id={bodyId} className="portfolio-project-body" hidden={collapsed}>
      <PortfolioWorkspace hidden={view !== 'workspace'} project={project} mode={mode} asOf={asOf} marks={marks}
        repositoryUrls={repositoryUrls} observeRepositoryUrls={observeRepositoryUrls}
        onReloadProjects={() => onReloadProjects()} reloadingProjects={reloadingProjects} {...markActions} />
      {weeks.length > 0 && <PortfolioTimeline hidden={view !== 'timeline'} projectName={project.name} headingId={headingId}
        marks={marks} weeks={weeks} {...markActions} />}
      <ProjectPins id={pinsId} projectName={project.name} open={pinsOpen} pins={pins} target={pinEditor} onEdit={setPinEditor}
        onReloadProjects={() => onReloadProjects()} reloadingProjects={reloadingProjects} />
    </div>
  </article>
}
