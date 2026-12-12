import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import { ApexLogo } from '../components/ApexLogo'
import { CelestialBackground } from '../components/CelestialBackground'
import { DeferredPresentation } from '../components/DeferredPresentation'
import { IssueLinkContext } from './issueDetail'
import type { ActivityEntry, ActivityProps } from './PortfolioActivity'
import { ProjectReferences } from './ProjectReferences'
import { ProjectsHome, type HomePosition, type OpenProjectView } from './ProjectsHome'
import type { ProjectsHome as HomeSnapshot } from './projectChoices'
import type { Portfolio } from './types'
import { usePortfolio } from './usePortfolio'
import './portfolio.css'
import './orbit.css'

const loadActivity = () => import('./PortfolioActivity')

type Destination = {
  entry: ActivityEntry
  mode: Portfolio['mode']
  position: HomePosition
  repairId?: string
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
    setActivityRequested(true)
    setDestination({ entry, mode, position, repairId })
    if (portfolio.state.phase === 'ready' && portfolio.state.portfolio.mode === mode) portfolio.syncProjection()
  }
  const back = () => {
    setReturnPosition(destination?.position)
    setDestination(null)
  }

  function openPin(id: string) {
    setDestination((current) => current?.entry.kind === 'project'
      ? { ...current, entry: { ...current.entry, pinRequest: { id } } } : current)
  }

  return <main className="portfolio projects-shell">
    {!destination && <div className="orbit-sky"><CelestialBackground isLaunch /></div>}
    <div className="projects-frame">
      {destination && <div className="projects-identity">
        <span className="projects-mark" aria-hidden="true"><ApexLogo status="idle" /></span>
        <span>APEX</span>
      </div>}
      <IssueLinkContext value={portfolio.recordRepositoryLinks}>
        {destination ? <ProjectView destination={destination} portfolio={portfolio} onBack={back} onPin={openPin} /> :
          <ProjectsHome onOpen={open} returnPosition={returnPosition} linkPolicy={portfolio} onHomeReady={onHomeReady} />}
      </IssueLinkContext>
    </div>
  </main>
}

function ProjectView({ destination: { entry, mode, repairId }, portfolio, onBack, onPin }: {
  destination: Destination; portfolio: ActivityProps['portfolio']; onBack: () => void; onPin: (id: string) => void
}) {
  const backButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => backButton.current?.focus(), [])
  const props: ActivityProps = { entry, expectedMode: mode, onBack, portfolio }

  return <>
    <header className="projects-header projects-detail-header">
      <button ref={backButton} type="button" onClick={onBack}>Back to Projects</button>
      {entry.kind !== 'manage' && <h1>{entry.kind === 'project' ? entry.name : entry.kind === 'resume' ? 'Resume' : 'Timeline'}</h1>}
    </header>
    {entry.kind === 'project' && <ProjectReferences key={JSON.stringify([entry.projectId, mode])}
      projectId={entry.projectId} mode={mode} repairId={repairId}
      onPin={onPin} onBack={onBack} linkPolicy={portfolio} />}
    <DeferredPresentation load={loadActivity} componentProps={props}
      fallback={<p role="status">Loading portfolio activity…</p>}
      renderError={(retry) => <div role="alert"><p>Portfolio activity could not be opened.</p>
        <button type="button" onClick={retry}>Retry activity</button></div>} />
  </>
}
