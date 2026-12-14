import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { ApexLogo } from '../components/ApexLogo'
import { CelestialBackground } from '../components/CelestialBackground'
import { DeferredPresentation } from '../components/DeferredPresentation'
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

type Destination = {
  entry: ActivityEntry
  mode: Portfolio['mode']
  position: HomePosition
  repairId?: string
  activity?: boolean
}

export default function PortfolioApp() {
  const [destination, setDestination] = useState<Destination | null>(null)
  const [returnPosition, setReturnPosition] = useState<HomePosition>()
  const [homeMode, setHomeMode] = useState<Portfolio['mode']>()
  const [openingCollection, setOpeningCollection] = useState(false)
  const [activityRequested, setActivityRequested] = useState(false)
  const portfolio = usePortfolio({ enabled: openingCollection || activityRequested, expectedMode: homeMode })
  const onHomeReady = useCallback((home: HomeSnapshot) => {
    setHomeMode(home.mode)
    setOpeningCollection(home.mode === 'production' && home.projects.length > 0)
  }, [])

  const open: OpenProjectView = (entry, mode, position, repairId) => {
    const needsActivity = entry.kind !== 'project' || !!entry.pinRequest
    if (needsActivity) setActivityRequested(true)
    setDestination({ entry, mode, position, repairId })
    if (needsActivity && portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === mode) portfolio.syncProjection()
  }
  const back = () => {
    if (destination?.activity) {
      setDestination({ ...destination, activity: false, repairId: undefined })
      return
    }
    setReturnPosition(destination?.position)
    setDestination(null)
  }

  function openActivity() {
    setActivityRequested(true)
    if (portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === homeMode) portfolio.syncProjection()
    setDestination((current) => current && { ...current, activity: true })
  }

  const desk = destination?.entry.kind === 'project' && !destination.entry.pinRequest && !destination.activity
  return <main className="portfolio projects-shell">
    {(!destination || desk) && <div className="orbit-sky"><CelestialBackground isLaunch /></div>}
    <div className="projects-frame">
      {destination && <div className="projects-identity">
        <span className="projects-mark" aria-hidden="true"><ApexLogo status="idle" /></span>
        <span>APEX</span>
      </div>}
      <IssueLinkContext value={portfolio.recordRepositoryLinks}>
        {destination ? <ProjectView destination={destination} portfolio={portfolio} onBack={back} onActivity={openActivity} /> :
          <ProjectsHome onOpen={open} returnPosition={returnPosition} linkPolicy={portfolio} onHomeReady={onHomeReady} />}
      </IssueLinkContext>
    </div>
  </main>
}

function ProjectView({ destination: { entry, mode, repairId, activity }, portfolio, onBack, onActivity }: {
  destination: Destination; portfolio: ActivityProps['portfolio']; onBack: () => void; onActivity: () => void
}) {
  const backButton = useRef<HTMLButtonElement>(null)
  const [undo, setUndo] = useState<DeskUndo | null>(null)
  useLayoutEffect(() => backButton.current?.focus(), [activity])
  const props: ActivityProps = { entry, expectedMode: mode, onBack, portfolio }
  const desk: DeskProps | null = entry.kind === 'project' && !entry.pinRequest && !activity
    ? { projectId: entry.projectId, mode, repairId, linkPolicy: portfolio, onActivity, onBack,
      returning: activity === false, undo, setUndo } : null

  return <>
    <header className="projects-header projects-detail-header">
      <button ref={backButton} type="button" onClick={onBack}>{activity ? 'Back to Desk' : 'Back to Projects'}</button>
      {entry.kind !== 'manage' && <h1>{entry.kind === 'project' ? entry.name : entry.kind === 'resume' ? 'Resume' : 'Timeline'}</h1>}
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
