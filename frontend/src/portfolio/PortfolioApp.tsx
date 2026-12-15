import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { ApexLogo } from '../components/ApexLogo'
import { CelestialBackground } from '../components/CelestialBackground'
import { DeferredPresentation } from '../components/DeferredPresentation'
import type { LibrarySearch } from './DeskLibrary'
import { IssueLinkContext } from './issueDetail'
import type { ActivityEntry, ActivityProps } from './PortfolioActivity'
import type { DeskProps, DeskUndo } from './ProjectDesk'
import { ProjectsHome, type HomePosition, type OpenProjectView } from './ProjectsHome'
import type { ProjectsHome as HomeSnapshot } from './projectChoices'
import type { Portfolio } from './types'
import { usePortfolio } from './usePortfolio'
import './portfolio.css'
import './orbit.css'

const loadActivity = () => import('./PortfolioActivity')
const loadDesk = () => import('./ProjectDesk')

const views = {
  desk: { label: 'Desk', path: 'M3 4h18v16H3z M3 10h18 M10 10v10' },
  library: { label: 'Library', path: 'M4 4v16 M9 4v16 M14 5l6 14' },
  activity: { label: 'Activity', path: 'M2 12h5l3-8 4 16 3-8h5' },
}
type View = keyof typeof views
type Session = { search?: LibrarySearch; undo?: DeskUndo | null; activityView?: 'workspace' | 'timeline' }
type Destination = {
  mode: Portfolio['mode']
  position: HomePosition
} & (
  | { entry: Exclude<ActivityEntry, { kind: 'project' }>; view: 'global' }
  | { entry: Extract<ActivityEntry, { kind: 'project' }>; view: View; repairId?: string }
)

export default function PortfolioApp() {
  const [destination, setDestination] = useState<Destination | null>(null)
  const [sessions, setSessions] = useState(new Map<string, Session>())
  const [returnPosition, setReturnPosition] = useState<HomePosition>()
  const [homeMode, setHomeMode] = useState<Portfolio['mode']>()
  const [openingCollection, setOpeningCollection] = useState(false)
  const [activityRequested, setActivityRequested] = useState(false)
  const portfolio = usePortfolio({
    enabled: openingCollection || activityRequested, expectedMode: homeMode,
    onUntrack: id => setSessions(previous => {
      const next = new Map(previous)
      next.delete(id)
      return next
    }),
  })
  const onHomeReady = useCallback((home: HomeSnapshot) => {
    const tracked = new Set(home.projects.map(project => project.id))
    setSessions(previous => new Map([...previous].filter(([id]) => homeMode === home.mode && tracked.has(id))))
    setHomeMode(home.mode)
    setOpeningCollection(home.mode === 'production' && home.projects.length > 0)
  }, [homeMode])

  const open: OpenProjectView = (entry, mode, position, repairId) => {
    const needsActivity = entry.kind !== 'project' || !!entry.pinRequest
    if (needsActivity) setActivityRequested(true)
    setDestination(entry.kind === 'project'
      ? { entry, mode, position, repairId, view: repairId ? 'library' : entry.pinRequest ? 'activity' : 'desk' }
      : { entry, mode, position, view: 'global' })
    if (needsActivity && portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === mode) portfolio.syncProjection()
  }
  const back = () => {
    setReturnPosition(destination?.position)
    setDestination(null)
  }

  function navigate(view: View, repairId?: string) {
    if (!destination || destination.view === 'global') return
    if (view === 'activity' && destination.view !== view) {
      setActivityRequested(true)
      if (portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === homeMode) portfolio.syncProjection()
    }
    setDestination({ ...destination, entry: { ...destination.entry, pinRequest: undefined }, view, repairId })
  }

  const projectId = destination?.entry.kind === 'project' ? destination.entry.projectId : undefined
  function remember(update: Session) {
    if (projectId) setSessions(previous => new Map(previous).set(projectId, { ...previous.get(projectId), ...update }))
  }

  return <main className="portfolio projects-shell">
    <div className="orbit-sky"><CelestialBackground isLaunch /></div>
    <div className="projects-frame">
      <IssueLinkContext value={portfolio.recordRepositoryLinks}>
        {destination ? <ProjectView destination={destination} portfolio={portfolio} onBack={back} navigate={navigate}
          session={projectId ? sessions.get(projectId) : undefined} remember={remember} /> :
          <ProjectsHome onOpen={open} returnPosition={returnPosition} linkPolicy={portfolio} onHomeReady={onHomeReady} />}
      </IssueLinkContext>
    </div>
  </main>
}

function ProjectView({ destination, portfolio, onBack, navigate, session, remember }: {
  destination: Destination; portfolio: ActivityProps['portfolio']; onBack: () => void
  navigate: (view: View, repairId?: string) => void; session?: Session; remember: (update: Session) => void
}) {
  const { entry, mode, view } = destination
  const header = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const current = header.current
    current?.closest('main')?.scrollTo?.(0, 0)
    current?.querySelector<HTMLButtonElement>(view === 'global' ? 'button' : 'button[aria-current]')?.focus()
  }, [view])
  const props: ActivityProps = { entry, expectedMode: mode, onBack, portfolio,
    initialView: entry.kind === 'project' && !entry.pinRequest ? session?.activityView : undefined,
    onView: view === 'activity' ? activityView => remember({ activityView }) : undefined }
  const desk: DeskProps | null = view === 'desk' || view === 'library'
    ? { projectId: entry.projectId, mode, repairId: destination.repairId, linkPolicy: portfolio, onBack,
      library: view === 'library', onLibrary: id => navigate('library', id), onDesk: () => navigate('desk'),
      search: session?.search, onSearch: search => remember({ search }),
      undo: session?.undo ?? null, setUndo: undo => remember({ undo }) } : null

  return <>
    <header ref={header} className="projects-header projects-detail-header">
      <button type="button" className="projects-identity" onClick={onBack}>
        <span className="projects-mark" aria-hidden="true"><ApexLogo status="idle" /></span>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
          <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.5" fill="none" />
        </svg>Orbit
      </button>
      {entry.kind !== 'manage' && <h1 title={entry.kind === 'project' ? entry.name : undefined}>
        {entry.kind === 'project' ? entry.name : entry.kind === 'resume' ? 'Resume' : 'Timeline'}
      </h1>}
      {view !== 'global' && <nav aria-label="Project views">
        {(Object.keys(views) as View[]).map(key => {
          const { path, label } = views[key]
          return <button key={key} type="button" aria-current={key === view ? 'page' : undefined}
            onClick={() => { if (key !== view) navigate(key) }}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24">
              <path d={path} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" fill="none" />
            </svg>
            {label}
          </button>
        })}
      </nav>}
    </header>
    {desk ? <DeferredPresentation key={JSON.stringify([desk.mode, desk.projectId])} load={loadDesk} componentProps={desk}
      fallback={<p role="status">Opening Desk…</p>}
      renderError={(retry) => <div role="alert">Desk unavailable. <button onClick={retry}>Retry Desk</button></div>} /> :
    <DeferredPresentation key="activity" load={loadActivity} componentProps={props}
      fallback={<p role="status">Loading portfolio activity…</p>}
      renderError={(retry) => <div role="alert"><p>Portfolio activity could not be opened.</p>
        <button type="button" onClick={retry}>Retry activity</button></div>} />}
  </>
}
