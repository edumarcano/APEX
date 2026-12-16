import { useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useRef, useState } from 'react'
import type { CSSProperties, Ref } from 'react'

import { projectMarks, repositoryLink, sameRepositoryLink, timelineWeeks, type TimelineWeek } from './data'
import { OpenWorkCoverageNote } from './OpenWorkCoverageNote'
import type { PinActions } from './ProjectActivity'
import { ProjectFeedback, ProjectManagement, RepositoryCoverage, enrollmentInputId } from './ProjectManagement'
import type { PinDrafts } from './pinDrafts'
import { ProjectPins, type PinEditorTarget } from './ProjectPins'
import { PortfolioTimeline } from './PortfolioTimeline'
import { LocalTime } from './PortfolioTime'
import { PortfolioWorkspace } from './PortfolioWorkspace'
import { openWorkKinds, type Portfolio, type PortfolioPin, type PortfolioProject, type PortfolioResumeEntry, type RepositoryLinks } from './types'
import { usePortfolio } from './usePortfolio'
import { usePortfolioResume } from './usePortfolioResume'
import { useProjectPins } from './useProjectPins'
import './portfolio.css'

export type ActivityEntry = { kind: 'manage' | 'resume' | 'timeline' } | {
  kind: 'project'; projectId: string; name: string; pinRequest?: { id: string }
}

type ActivityViewProps = {
  drafts?: PinDrafts
  entry?: ActivityEntry
  initialView?: View
  onView?: (view: View) => void
  expectedMode?: Portfolio['mode']
  onBack?: () => void
}

export type ActivityProps = ActivityViewProps & { portfolio: ReturnType<typeof usePortfolio> }

export function StandalonePortfolioActivity() {
  const portfolio = usePortfolio()
  return <PortfolioActivity portfolio={portfolio} />
}

type View = 'workspace' | 'timeline'
type ProjectPinNavigation = { open: (pin: PortfolioPin) => void }
type ProjectActions = Pick<ReturnType<typeof usePortfolio>, 'getReloadAttempt' | 'lastSuccessfulReload'> & {
  refreshNotices: ReturnType<typeof usePortfolio>['refreshNotices']
  onManage: (trigger: HTMLButtonElement, focusId: string) => void
  onMarker: ReturnType<typeof usePortfolio>['applyPinMarker']
  onAcknowledged: ReturnType<typeof usePortfolio>['applyAcknowledgements']
  onReloadProjects: (focusManagement?: boolean) => void
  repositoryLinks: RepositoryLinks
  observeOpenWorkLinks: ReturnType<typeof usePortfolio>['observeOpenWorkLinks']
  reloadingProjects: boolean
  projectionRevision: number
}

export default function PortfolioActivity({ portfolio, entry, drafts, expectedMode, onBack, initialView, onView }: ActivityProps) {
  const { state, pending, projectionRevision, refreshNotices, reloadProjects, applyPinMarker, repositoryLinks, observeOpenWorkLinks } = portfolio
  const [managementOpen, setManagementOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const manageButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const tracked = state.phase === 'ready' ? state.portfolio.projects.filter((project) => project.tracked &&
    (entry?.kind !== 'project' || project.id === entry.projectId)) : []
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

  const showManagement = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal()
  }, [])

  if (state.phase === 'ready' && expectedMode && state.portfolio.mode !== expectedMode) return <div role="alert">
    <p>The Portfolio mode changed. Reload Projects to continue.</p>
    <button type="button" onClick={onBack}>Reload Projects</button>
  </div>
  if (state.phase === 'ready' && entry?.kind === 'manage') {
    return <ProjectManagement dialogRef={showManagement} open onClose={() => onBack?.()} mode={state.portfolio.mode}
      asOf={Date.parse(state.portfolio.window_end)} projects={projects} actions={portfolio} />
  }

  const Container = entry ? 'div' : 'main'
  return <Container className={entry ? undefined : 'portfolio'}>
    {!entry && <header className="portfolio-header">
      <p className="portfolio-brand">APEX</p>
      <div className="portfolio-heading-actions">
        <h1>Portfolio</h1>
        {state.phase === 'ready' && <button ref={manageButton} type="button" aria-haspopup="dialog"
          onClick={(event) => openManagement(event.currentTarget)}>Manage projects</button>}
      </div>
      {state.phase === 'ready' && state.portfolio.mode !== 'production' &&
        <p>{state.portfolio.mode === 'demo' ? 'Synthetic demo data. Changes reset when the backend restarts.' : 'Sandbox data'}</p>}
    </header>}
    {state.phase === 'loading' && <p role="status">Loading projects…</p>}
    {state.phase === 'failed' && <div role="alert">
      <p>Portfolio could not be loaded. Check that the APEX backend is available.</p>
      <button onClick={portfolio.retryInitialRead}>Retry</button>
    </div>}
    {state.phase === 'ready' && <>
      {!managementOpen && <ProjectFeedback {...portfolio} />}
      {projects.length === 0 ? entry ? <p>No projects to show.</p> : <div className="portfolio-empty">
        <h2>Your portfolio is empty</h2>
        <button type="button" aria-haspopup="dialog"
          onClick={(event) => openManagement(event.currentTarget, enrollmentInputId)}>Enroll a project</button>
      </div> : <PortfolioViews
        key={state.portfolio.mode} portfolio={state.portfolio} projects={projects} drafts={drafts} entry={entry} initialView={initialView} onView={onView}
        refreshNotices={refreshNotices} onManage={openManagement} onMarker={applyPinMarker} onAcknowledged={portfolio.applyAcknowledgements}
        onReloadProjects={(focusManagement) => {
          if (focusManagement) manageButton.current?.focus()
          void reloadProjects()
        }} reloadingProjects={pending !== null}
        getReloadAttempt={portfolio.getReloadAttempt} lastSuccessfulReload={portfolio.lastSuccessfulReload}
        repositoryLinks={repositoryLinks} observeOpenWorkLinks={observeOpenWorkLinks} projectionRevision={projectionRevision}
      />}
      <ProjectManagement dialogRef={dialog} open={managementOpen} onClose={closeManagement} mode={state.portfolio.mode}
        asOf={Date.parse(state.portfolio.window_end)} projects={projects} actions={portfolio} />
    </>}
  </Container>
}

function PortfolioViews({ portfolio, projects, entry, drafts, initialView: requestedView, onView, ...actions }: ActivityViewProps & {
  portfolio: Portfolio; projects: PortfolioProject[]
} & ProjectActions) {
  const initialView = entry?.kind === 'timeline' ? 'timeline' : requestedView ?? 'workspace'
  const [view, setView] = useState<View>(initialView)
  function changeView(next: View) {
    setView(next)
    onView?.(next)
  }
  const [timelineOpened, setTimelineOpened] = useState(initialView === 'timeline')
  const projectNavigation = useRef(new Map<string, ProjectPinNavigation>())
  const { window_start: start, window_end: end, mode } = portfolio
  const weeks = timelineOpened ? timelineWeeks(start, end) : []
  const showResume = !entry || entry.kind === 'resume'
  const resume = usePortfolioResume(mode, projects, actions.projectionRevision, showResume)
  const projectNames = new Map(projects.map(({ id, name }) => [id, name]))
  const nextSteps = new Map(resume.entries.map((entry) => [entry.project_id, entry]))

  return <>
    <div className="portfolio-view-bar">
      <div role="group" aria-label="Portfolio view" className="portfolio-view-switch">
        <button type="button" aria-pressed={view === 'workspace'} onClick={() => changeView('workspace')}>Workspace</button>
        <button type="button" aria-pressed={view === 'timeline'} onClick={() => {
          setTimelineOpened(true)
          changeView('timeline')
        }}>Timeline</button>
      </div>
      <p className="portfolio-range">
        {view === 'workspace' ? 'Shipping window (eight weeks)' : 'Latest eight weeks'} · <LocalTime value={start} dateOnly={view === 'timeline'} /> through{' '}
        <LocalTime value={end} dateOnly={view === 'timeline'} /> · Local time
      </p>
    </div>
    {showResume && view === 'workspace' && (resume.entries.length > 0 || resume.failure) && <section className="portfolio-resume" aria-label="Resume">
      <h2>Resume</h2>
      {resume.failure === 'mode-changed' && <>
        <p role="alert">The portfolio mode changed. Reload projects to see the current Resume queue.</p>
        <button type="button" disabled={actions.reloadingProjects} onClick={() => actions.onReloadProjects()}>Reload projects</button>
      </>}
      {resume.failure === 'unavailable' && <>
        <p role="alert">The Resume queue could not be loaded.</p>
        <button type="button" onClick={() => resume.reload()}>Retry Resume</button>
      </>}
      {resume.entries.length > 0 && <ul>{resume.entries.map((entry) => <li key={entry.project_id}>
        <button className="portfolio-resume-item" type="button"
          onClick={() => projectNavigation.current.get(entry.project_id)?.open(entry.pin)}>
          <span className="portfolio-resume-meta">
            <strong>{projectNames.get(entry.project_id)}</strong>{' '}
            <span>{entry.total} next up</span>
          </span>{' '}
          <span className="portfolio-pin-preview">{entry.pin.text}</span>
        </button>
      </li>)}</ul>}
    </section>}
    <section aria-label={view === 'workspace' ? 'Project workspace' : 'Project timeline'} data-view={view}
      style={{ '--portfolio-week-count': weeks.length } as CSSProperties}>
      {view === 'timeline' && <div className="portfolio-axis" aria-hidden="true"><span />{weeks.map((week) =>
        <span key={week.start}>{week.label}</span>)}</div>}
      <div className="portfolio-projects">{projects.map((project) => <ProjectRow key={project.id}
        project={project} view={view} start={start} end={end} weeks={weeks} mode={mode} {...actions}
        drafts={drafts} pinRequest={entry?.kind === 'project' ? entry.pinRequest : undefined}
        ref={(handle) => {
          if (handle) projectNavigation.current.set(project.id, handle)
          else projectNavigation.current.delete(project.id)
        }}
        nextStep={nextSteps.get(project.id)} onResumeChanged={() => resume.reload(project.id)}
        onPinObserved={(pinId, pin, previous) => resume.observePin(project.id, pinId, pin, previous)} />)}</div>
    </section>
  </>
}

function ProjectRow({ project, view, start, end, weeks, mode, refreshNotices, onManage, onMarker, onAcknowledged, onReloadProjects, reloadingProjects, drafts, pinRequest,
  getReloadAttempt, lastSuccessfulReload, repositoryLinks, observeOpenWorkLinks, projectionRevision, ref, nextStep, onResumeChanged, onPinObserved }:
  {
    project: PortfolioProject; view: View; start: string; end: string; weeks: TimelineWeek[]; mode: Portfolio['mode']
    ref: Ref<ProjectPinNavigation>; nextStep: PortfolioResumeEntry | undefined
    drafts?: PinDrafts
    pinRequest?: { id: string }
    onResumeChanged: () => void
    onPinObserved: (pinId: string, pin: PortfolioPin | null, previous?: PortfolioPin) => void
  } & ProjectActions) {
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
  const projectLinks = Object.fromEntries(project.repositories.map((repo) => [repo.id, repositoryLinks[repo.id] ?? repositoryLink(repo)]))
  const unconfirmedLinks = project.repositories.filter((repo) => !sameRepositoryLink(projectLinks[repo.id], repositoryLink(repo)))
  const suppressedRepositories = new Set([...unconfirmedLinks, ...project.repositories.filter(({ url }) => url === null)].map(({ id }) => id))
  const pins = useProjectPins({
    mode, projectId: project.id, readVersion: JSON.stringify([projectionRevision, projectLinks]), visible: pinsOpen && !collapsed,
    onMarker: (marker, change) => onMarker(mode, project.id, marker, change), onResumeChanged, onPinObserved,
  })
  const marks = projectMarks(project, start, end).map((mark) => suppressedRepositories.has(mark.item.repository_id)
    ? { ...mark, item: { ...mark.item, url: null } } : mark)
  const asOf = Date.parse(end)
  const pinCounts = new Map<string, number>()
  for (const { item_id } of project.pin_markers) {
    if (item_id !== null) pinCounts.set(item_id, (pinCounts.get(item_id) ?? 0) + 1)
  }

  function openPins() {
    setPinsOpen(true)
    if (!pinsOpen || pins.focused || pins.list.filter !== 'all') void pins.load('all')
  }

  function openFocusedPin(id: string, pin?: PortfolioPin) {
    if (pinEditor || (pins.pending && pins.pending !== 'list' && pins.pending !== 'focus')) {
      document.getElementById(`${pinsId}-heading`)?.focus()
      return
    }
    if (collapsed) setDisclosure({ focus: project.focus, open: true })
    setPinsOpen(true)
    void pins.focusPin(id, pin)
    const alreadySelected = pins.focused?.id === id && pins.focused.phase === 'ready'
    document.getElementById(`${pinsId}-${alreadySelected ? 'selected' : 'heading'}`)?.focus()
  }
  useImperativeHandle(ref, () => ({ open: (pin) => openFocusedPin(pin.id, pin) }))
  const openRequestedPin = useEffectEvent((id: string) => openFocusedPin(id))
  useEffect(() => {
    if (!pinRequest) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) openRequestedPin(pinRequest.id)
    })
    return () => { cancelled = true }
  }, [pinRequest])

  function sourceRepository(url: string) {
    // A pin read can overlap a refresh that invalidates its repository link.
    const source = url.toLowerCase()
    return project.repositories.find((repo) => {
      if (!repo.url || suppressedRepositories.has(repo.id)) return false
      const repository = repo.url.toLowerCase().replace(/\/$/, '')
      return source === repository || source.startsWith(`${repository}/`)
    })
  }

  const markActions: PinActions = {
    pinCounts, blocked: pinEditor !== null || pins.modeChanged || (pins.pending !== null && pins.pending !== 'list' && pins.pending !== 'focus'), onPin: (item) => {
      setPinEditor({ kind: 'add', item: { id: item.id, title: item.title } })
      openPins()
    },
  }

  return <article className="portfolio-row" aria-labelledby={headingId} data-collapsed={collapsed}>
    <div className="portfolio-project-label">
      <h2 id={headingId} tabIndex={-1}>{project.name}</h2>
      {view === 'workspace' && nextStep && <button className="portfolio-project-next" type="button" onClick={() => openFocusedPin(nextStep.pin.id, nextStep.pin)}>
        <span className="portfolio-resume-meta">Next up</span>{' '}
        <span className="portfolio-pin-preview">{nextStep.pin.text}</span>
      </button>}
      {project.repositories.map((repository) => <RepositoryCoverage key={repository.id}
        repository={suppressedRepositories.has(repository.id) ? { ...repository, url: null, latest_event_url: null } : repository} asOf={asOf}
        windowHasActivity={marks.some((mark) => mark.item.repository_id === repository.id)}
        notice={refreshNotices[repository.id]} onManage={onManage} />)}
      {unconfirmedLinks.length > 0 && <button type="button" className="portfolio-more" aria-disabled={reloadingProjects} onClick={(event) => {
        if (reloadingProjects) return
        if (document.activeElement === event.currentTarget) document.getElementById(headingId)?.focus()
        onReloadProjects()
      }}>Reload project links</button>}
      {paused && <button type="button" className="portfolio-paused-toggle" aria-expanded={!collapsed} aria-controls={bodyId}
        aria-label={`${collapsed ? 'Expand' : 'Collapse'} paused project ${project.name}`}
        onClick={() => setDisclosure({ focus: project.focus, open: collapsed })}>Paused <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span></button>}
      <button className="portfolio-pin-toggle" type="button" aria-expanded={pinsOpen} aria-controls={pinsId} hidden={collapsed}
        disabled={pins.pending !== null && pins.pending !== 'list' && pins.pending !== 'focus'}
        onClick={() => pinsOpen ? setPinsOpen(false) : openPins()}>Private pins ({project.pin_count})</button>
    </div>
    {collapsed && <ul className="portfolio-feed-notes portfolio-paused-coverage">{project.repositories.flatMap((repo) => openWorkKinds.map((kind) =>
      <OpenWorkCoverageNote key={`${repo.id}:${kind}`} kind={kind} coverage={repo.open_work?.[kind].coverage} asOf={asOf}
        repository={project.repositories.length > 1 ? repo.full_name : undefined} />))}</ul>}
    <div id={bodyId} className="portfolio-project-body" hidden={collapsed}>
      <PortfolioWorkspace hidden={view !== 'workspace'} project={project} mode={mode} asOf={asOf} marks={marks}
        repositoryLinks={projectLinks} observeRepositoryLinks={(links) => observeOpenWorkLinks(mode, links)}
        onReloadProjects={onReloadProjects} reloadingProjects={reloadingProjects}
        getReloadAttempt={getReloadAttempt} lastSuccessfulReload={lastSuccessfulReload}
        onAcknowledged={(ids) => onAcknowledged(mode, project.id, ids)} {...markActions} />
      {weeks.length > 0 && <PortfolioTimeline hidden={view !== 'timeline'} projectName={project.name} headingId={headingId}
        marks={marks} weeks={weeks} {...markActions} />}
      <ProjectPins drafts={drafts} id={pinsId} projectName={project.name} open={pinsOpen && !collapsed} pins={pins} target={pinEditor}
        onEdit={setPinEditor} mode={mode} sourceRepository={sourceRepository}
        onReloadProjects={() => onReloadProjects()} reloadingProjects={reloadingProjects} />
    </div>
  </article>
}
