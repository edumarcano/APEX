import { ArrowLeft, Grid2x2, Pause, Play } from 'lucide-react'
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react'

import { crestLabels } from './crest'
import { ApexLogo } from '../components/ApexLogo'
import { CelestialBackground } from '../components/CelestialBackground'
import { DeferredPresentation } from '../components/DeferredPresentation'
import type { LibrarySearch } from './DeskLibrary'
import { HeaderTools, type SyncState } from './HeaderTools'
import { IssueLinkContext } from './issueDetail'
import { LynxContext, type LynxCitation, type LynxItem } from './lynxContext'
import { createPinDrafts, type PinDrafts } from './pinDrafts'
import type { ActivitySession } from './ActivityWorkspace'
import type { ActivityEntry, ActivityProps } from './PortfolioActivity'
import type { DeskProps, DeskSession, DeskUndo } from './ProjectDesk'
import { ProjectsHome, type HomePosition } from './ProjectsHome'
import type { ProjectsHome as HomeSnapshot, ProjectReference } from './projectChoices'
import type { Portfolio } from './types'
import { usePortfolio } from './usePortfolio'
import { ProjectModeConflict } from './useProjectSnapshot'
import './portfolio.css'
import './orbit.css'

// Import only the project route so the standalone workspace stays out of the app.
const loadActivity = () => import('./PortfolioActivity').then(({ default: Activity }) => ({ default: Activity }))
const loadDesk = () => import('./ProjectDesk')
const loadLynx = () => import('../components/LynxDrawer')

const views = {
  desk: { label: 'Desk', path: 'M3 4h18v16H3z M3 10h18 M10 10v10' },
  library: { label: 'Library', path: 'M4 4v16 M9 4v16 M14 5l6 14' },
  activity: { label: 'Activity', path: 'M2 12h5l3-8 4 16 3-8h5' },
}
type View = keyof typeof views
type ProjectOption = { id: string; name: string }
type Session = { workspace?: DeskSession; drafts?: PinDrafts; search?: LibrarySearch; undo?: DeskUndo | null; activity?: ActivitySession }
type Destination = {
  mode: Portfolio['mode']
  position: HomePosition
} & (
  | { entry: Exclude<ActivityEntry, { kind: 'project' }>; view: 'management' }
  | { entry: Extract<ActivityEntry, { kind: 'project' }>; view: View; repairId?: string; drafts: PinDrafts }
)

export default function PortfolioApp({ workspace = false }: { workspace?: boolean } = {}) {
  const [recovery, setRecovery] = useState<{ position?: HomePosition; pending: boolean }>()
  if (workspace || new URLSearchParams(window.location.search).get('workspace') === 'review') {
    return <DeferredPresentation load={() => import('./WorkspaceVisit')} componentProps={{}}
      fallback={<main role="status">Opening workspace…</main>}
      renderError={retry => <main><button onClick={retry}>Retry workspace</button></main>} />
  }
  if (recovery?.pending) return <main className="portfolio projects-shell">
    <div role="alert">The Portfolio mode changed. <button onClick={() => setRecovery({ ...recovery, pending: false })}>
      Reload Projects</button></div>
  </main>
  return <PortfolioSession initialPosition={recovery?.position} onModeChange={position =>
    setRecovery({ position: position && { ...position, undo: undefined, drawer: null }, pending: true })} />
}

function PortfolioSession({ initialPosition, onModeChange }: {
  initialPosition?: HomePosition; onModeChange: (position?: HomePosition) => void
}) {
  const [halo, setHalo] = useState<HTMLElement | null>(null)
  const [destination, setDestination] = useState<Destination | null>(null)
  const [drawer, setDrawer] = useState<{ mode: Portfolio['mode']; project?: ProjectOption; item?: LynxItem }>()
  const [citation, setCitation] = useState<LynxCitation>()
  const [notice, setNotice] = useState('')
  const citationId = useRef(0)
  const homePosition = useRef<((trigger: string) => HomePosition | undefined) | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [sessions, setSessions] = useState(new Map<string, Session>())
  const [returnPosition, setReturnPosition] = useState(initialPosition)
  const [homeSnapshot, setHomeSnapshot] = useState<HomeSnapshot>()
  const homeMode = homeSnapshot?.mode
  const openingCollection = homeSnapshot?.mode === 'production'
    ? homeSnapshot.projects.length > 0
    : !!homeSnapshot?.projects.some(project => project.focus === 'active' && project.shortlist_position !== null)
  const [activityRequested, setActivityRequested] = useState(false)
  const portfolio = usePortfolio({
    enabled: openingCollection || activityRequested, expectedMode: homeMode,
    onModeConflict: () => onModeChange(),
    onUntrack: id => {
      setSessions(previous => {
        const next = new Map(previous)
        next.set(id, { activity: { feed: {}, weeks: {} }, workspace: { layout: {}, browse: {}, collection: { session: {} } } })
        return next
      })
      setDestination(current => current && current.view !== 'management' && current.entry.projectId === id
        ? { ...current, drafts: createPinDrafts() } : current)
    },
  })
  const onHomeReady = useCallback((home: HomeSnapshot) => {
    const tracked = new Set(home.projects.map(project => project.id))
    setSessions(previous => new Map([...previous].filter(([id]) => homeMode === home.mode && tracked.has(id))))
    setHomeSnapshot(home)
  }, [homeMode])

  const open = (entry: ActivityEntry, mode: Portfolio['mode'], position: HomePosition, repairId?: string, view?: View) => {
    setCitation(undefined)
    const drafts = entry.kind === 'project' && mode === homeMode
      ? sessions.get(entry.projectId)?.drafts ?? createPinDrafts() : createPinDrafts()
    if (entry.kind === 'project') setSessions(previous =>
      new Map(previous).set(entry.projectId, { ...previous.get(entry.projectId), drafts,
        activity: previous.get(entry.projectId)?.activity ?? { feed: {}, weeks: {} },
        workspace: previous.get(entry.projectId)?.workspace ?? { layout: {}, browse: {}, collection: { session: {} } } }))
    const needsActivity = entry.kind !== 'project'
    if (needsActivity) setActivityRequested(true)
    setDestination(entry.kind === 'project'
      ? { entry, mode, position, drafts, repairId, view: view ?? (repairId ? 'library' : 'desk') }
      : { entry, mode, position, view: 'management' })
    if (needsActivity && portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === mode) portfolio.syncProjection()
  }
  const back = () => {
    setCitation(undefined)
    setReturnPosition(destination?.position)
    setDestination(null)
  }

  function navigate(view: View, repairId?: string) {
    if (!destination || destination.view === 'management') return
    if (view === 'activity' && destination.view !== view) {
      setActivityRequested(true)
      if (portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === homeMode) portfolio.syncProjection()
    }
    setDestination({ ...destination, entry: { ...destination.entry, pinRequest: undefined }, view, repairId })
  }

  const projectId = destination?.entry.kind === 'project' ? destination.entry.projectId : undefined
  const projects = portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === homeMode
    ? portfolio.state.portfolio.projects.filter(project => project.tracked)
    : homeSnapshot?.projects ?? []
  function openLynx(item?: LynxItem) {
    if (!homeMode || drawer || destination?.view === 'management') return
    const id = projectId ?? item?.project_id
    const project = projects.find(p => p.id === id)
    if ((id && !project) || (item && item.project_id !== id)) {
      setNotice('This project is no longer available.')
      return
    }
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setNotice('')
    setDrawer({ mode: homeMode, project: project && { id: project.id, name: project.name }, item })
  }
  function closeLynx() {
    setDrawer(undefined)
    const target = opener.current
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus({ preventScroll: true })
      else document.querySelector<HTMLElement>('.projects-tools .projects-lynx')?.focus()
    })
  }
  function followCitation(item: LynxItem) {
    const project = projects.find(p => p.id === item.project_id)
    const position = destination?.position ?? homePosition.current?.('projects-heading')
    if (!project || !position || !drawer || position.mode !== drawer.mode || homeMode !== drawer.mode) {
      closeLynx()
      setNotice('The cited project is no longer available.')
      return
    }
    setDrawer(undefined)
    const view = item.item_kind === 'project' ? 'desk' : 'library'
    if (projectId === project.id) navigate(view)
    else open({ kind: 'project', projectId: project.id, name: project.name }, drawer.mode, position, undefined, view)
    if (view === 'library') setCitation({ ...item, requestId: ++citationId.current })
  }
  const acknowledge = useCallback((requestId: number) => {
    setCitation(current => current?.requestId === requestId ? undefined : current)
  }, [])
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
          event.isComposing || event.repeat || event.key.toLowerCase() !== 'k' ||
          document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      openLynx()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  })
  function remember(update: Session) {
    if (projectId) setSessions(previous => new Map(previous).set(projectId, { ...previous.get(projectId), ...update }))
  }

  const sync: SyncState = portfolio.state.phase === 'failed' || portfolio.feedback?.kind === 'reload' ||
    Object.values(portfolio.refreshNotices).some(Boolean) ? 'warning' :
    portfolio.pending || ((openingCollection || activityRequested) && portfolio.state.phase === 'loading') ? 'busy' : 'idle'

  return <main className="portfolio projects-shell">
    <div className="orbit-sky"><CelestialBackground lynxOpen={!!drawer} hoverHalo={destination ? null : halo}
      mode={destination ? 'workspace' : 'home'} /></div>
    <LynxContext value={{ open: openLynx, citation, acknowledge }}>
      <div className="projects-frame" inert={!!drawer}>
        {notice && <div role="alert">{notice} <button onClick={() => setNotice('')}>Dismiss</button></div>}
        <IssueLinkContext value={portfolio.recordRepositoryLinks}>
          <ProjectModeConflict value={() => onModeChange(destination?.position)}>
            {destination ? <ProjectView key={projectId} destination={destination} sync={sync}
              projects={projects}
              onSwitch={project => open({ kind: 'project', projectId: project.id, name: project.name }, destination.mode, destination.position)}
              portfolio={portfolio} onBack={back} navigate={navigate} requestPortfolio={() => setActivityRequested(true)}
              session={projectId ? sessions.get(projectId) : undefined} remember={remember} /> :
              <ProjectsHome positionRef={homePosition} onHalo={setHalo} projectSettings={portfolio} requestPortfolio={() => setActivityRequested(true)}
                portfolio={portfolio.state.phase === 'ready' ? portfolio.state.portfolio : undefined}
                sync={sync} onOpen={open} returnPosition={returnPosition} linkPolicy={portfolio} onHomeReady={onHomeReady} />}
          </ProjectModeConflict>
        </IssueLinkContext>
      </div>
    </LynxContext>
    {drawer && <DeferredPresentation load={loadLynx} componentProps={{
      checkSource: async (item: LynxItem, signal: AbortSignal) => {
        if (drawer.mode !== homeMode || !projects.some(project => project.id === item.project_id)) return false
        const { sourceAvailable } = await import('./lynxSource')
        signal.throwIfAborted()
        return sourceAvailable(item, drawer.mode, signal, portfolio)
      },
      ...drawer, onClose: closeLynx, onCitation: followCitation, onModeConflict: () => onModeChange(destination?.position),
    }} fallback={<button className="projects-settings-error" onClick={closeLynx}>Cancel opening Lynx</button>}
      renderError={retry => <div className="projects-settings-error" role="alert">Lynx unavailable.
        <button onClick={retry}>Retry</button><button onClick={closeLynx}>Close</button>
      </div>} />}
  </main>
}

function ProjectView({ destination, requestPortfolio, portfolio, onBack, navigate, session, remember, sync, projects, onSwitch }: {
  requestPortfolio: () => void
  sync: SyncState; projects: ProjectOption[]; onSwitch: (project: ProjectOption) => void
  destination: Destination; portfolio: ActivityProps['portfolio']; onBack: () => void
  navigate: (view: View, repairId?: string) => void; session?: Session; remember: (update: Session) => void
}) {
  const { entry, mode, view } = destination
  const selected = entry.kind === 'project' ? projects.find(project => project.id === entry.projectId) : undefined
  const header = useRef<HTMLElement>(null)
  const help = useRef<HTMLDialogElement>(null)
  const [search, requestSearch] = useState<{ view: View; id: number }>()
  if (search && search.view !== view) requestSearch(undefined)
  const [captureRequest, setCaptureRequest] = useState<{ id: number; item?: ProjectReference }>({ id: 0 })
  useLayoutEffect(() => {
    const current = header.current
    current?.closest('main')?.scrollTo?.(0, 0)
    if (view === 'desk' && captureRequest.id) return
    current?.querySelector<HTMLButtonElement>(view === 'management' ? 'button' : 'button[aria-current]')?.focus()
  }, [view, captureRequest])
  function capture(item?: ProjectReference) {
    setCaptureRequest(value => ({ id: value.id + 1, item }))
    if (view !== 'desk') navigate('desk')
  }
  useLayoutEffect(() => {
    if (view === 'management') return
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || !['n', '/', '?', '1', '2', '3'].includes(event.key.toLowerCase()) || event.repeat || event.isComposing ||
          event.ctrlKey || event.altKey || event.metaKey || (event.shiftKey && event.key !== '?') || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
          window.getSelection()?.toString() || (event.target instanceof HTMLElement &&
            (event.target.isContentEditable || event.target.closest('input,textarea,select,[role="textbox"]')))) return
      event.preventDefault()
      if (event.key === '?') help.current?.showModal()
      else if (event.key === '/') {
        if (view === 'activity') navigate('library')
        requestSearch(value => ({ view: view === 'desk' ? 'desk' : 'library', id: (value?.id ?? 0) + 1 }))
      } else if (event.key.toLowerCase() === 'n') capture()
      else {
        const next = (Object.keys(views) as View[])[Number(event.key) - 1]
        if (next !== view) {
          setCaptureRequest({ id: 0 })
          navigate(next)
        }
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  const desk: DeskProps | null = view !== 'management'
    ? { projectId: entry.projectId, mode, drafts: destination.drafts, pinRequest: entry.pinRequest, captureRequest, onCapture: capture,
      workspace: session?.workspace ?? { layout: {}, browse: {}, collection: { session: {} } }, searchRequest: search?.id ?? 0,
      onCollection: query => {
        if (session?.workspace) remember({ workspace: { ...session.workspace, collection: query ? { query: { ...query }, session: {} } : { ...session.workspace.collection, managing: false } } })
        navigate('library')
      },
      onMarker: (marker, kind) => portfolio.applyPinMarker(mode, entry.projectId, marker, kind),
      projectionRevision: portfolio.projectionRevision, repairId: destination.repairId, linkPolicy: portfolio,
      library: view === 'library', onLibrary: id => {
        if (session?.workspace) remember({ workspace: { ...session.workspace,
          collection: { ...session.workspace.collection, managing: true } } })
        navigate('library', id)
      }, onDesk: () => navigate('desk'),
      search: session?.search, onSearch: search => remember({ search }),
      undo: session?.undo ?? null, setUndo: undo => remember({ undo }) } : null

  const props: ActivityProps = { entry, expectedMode: mode, onBack, portfolio,
    projectActivity: desk && session?.activity ? { desk, session: session.activity } : undefined }

  return <>
    <header ref={header} className="projects-header projects-detail-header">
      <div className="projects-navigation">
        <div className="projects-identity">
          <button type="button" onClick={onBack} aria-label="Home" title="Home">
            <span className="projects-mark" aria-hidden="true"><ApexLogo status="success" /></span>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
              <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.5" fill="none" />
            </svg><span>Home</span>
          </button>
          {entry.kind === 'project' && <>
            <h1 className="sr-only">{selected?.name ?? entry.name}</h1>
            <select aria-label="Switch project" title={selected?.name} value={selected?.id ?? ''} onChange={event => {
              const project = projects.find(item => item.id === event.currentTarget.value)
              if (project && project.id !== entry.projectId) onSwitch(project)
            }}>
              {!selected && <option value="" disabled>Choose a project</option>}
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </>}
        </div>
        {view !== 'management' && <>
          <nav aria-label="Project views">
            {(Object.keys(views) as View[]).map(key => {
              const { path, label } = views[key]
              return <button key={key} type="button" aria-current={key === view ? 'page' : undefined}
                onClick={() => { if (key !== view) { setCaptureRequest({ id: 0 }); navigate(key) } }}>
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24">
                  <path d={path} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" fill="none" />
                </svg>
                {label}
              </button>
            })}
          </nav>
          <button type="button" className="projects-capture" aria-keyshortcuts="n" onClick={() => capture()}>New pin <kbd>N</kbd></button>
        </>}
      </div>
      {view !== 'management' && <HeaderTools sync={sync} portfolio={portfolio} onRequest={requestPortfolio} />}
    </header>
    {view !== 'management' && <button type="button" className="sr-only focus:not-sr-only" aria-label="Project shortcuts"
      aria-keyshortcuts="?" onClick={() => help.current?.showModal()}>Project shortcuts</button>}
    {view !== 'management' && <dialog ref={help} aria-label="Project shortcuts" className="portfolio-management">
      <div className="portfolio-management-body">
        <h2>Project shortcuts</h2>
        <p>1 Desk &middot; 2 Library &middot; 3 Activity</p>
        <p>B Toggle the panel &middot; / Search &middot; N New pin</p>
        <p>Up and Down move between results. Enter inspects a result.</p>
        <p>Escape closes the current interaction. Ctrl or Cmd + Z undoes a Desk change.</p>
        <button onClick={() => help.current?.close()}>Close shortcuts</button>
      </div>
    </dialog>}
    {desk && view !== 'activity' ? <DeferredPresentation key={JSON.stringify([desk.mode, desk.projectId])} load={loadDesk} componentProps={desk}
      fallback={<p role="status">Opening Desk…</p>}
      renderError={(retry) => <div role="alert">Desk unavailable. <button onClick={retry}>Retry Desk</button></div>} /> :
    <DeferredPresentation key="activity" load={loadActivity} componentProps={props}
      fallback={<p role="status">Loading portfolio activity…</p>}
      renderError={(retry) => <div role="alert"><p>Portfolio activity could not be opened.</p>
        <button type="button" onClick={retry}>Retry activity</button></div>} />}
  </>
}

export function FlightHeader({ inside, still, locked, navigate, toggle, signal, controls }: {
  controls?: ReactNode
  signal?: keyof typeof crestLabels
  inside: boolean
  still: boolean
  locked: boolean
  navigate: () => void
  toggle: () => void
}) {
  return (
    <header data-crest={signal}>
      <button onClick={navigate}>
        {inside ? <ArrowLeft /> : <Grid2x2 />}
        {inside ? 'Home' : 'Projects'}
      </button>
      <ApexLogo status={signal === 'error' || signal === 'syncError' || signal === 'lynxError' ? 'error' : 'success'} className="flight-seal" />
      <span className="flight-word" role="status" data-signal={signal}>{signal ? crestLabels[signal] : 'APEX'}</span>
      <div className="flight-actions">
        {controls}
        <button disabled={locked} aria-label={still ? 'Resume motion' : 'Pause motion'} onClick={toggle}>
          {still ? <Play /> : <Pause />}
        </button>
      </div>
    </header>
  )
}
