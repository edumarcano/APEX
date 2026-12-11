import { useLayoutEffect, useRef, useState } from 'react'

import { ApexLogo } from '../components/ApexLogo'
import { DeferredPresentation } from '../components/DeferredPresentation'
import type { ActivityEntry, ActivityProps } from './PortfolioActivity'
import { ProjectReferences } from './ProjectReferences'
import { ProjectsHome, type OpenProjectView } from './ProjectsHome'
import type { Portfolio } from './types'
import './portfolio.css'

const loadActivity = () => import('./PortfolioActivity')

type Destination = {
  entry: ActivityEntry
  mode: Portfolio['mode']
  trigger: string
  repairId?: string
}

export default function PortfolioApp() {
  const [destination, setDestination] = useState<Destination | null>(null)
  const [returnFocus, setReturnFocus] = useState<string>()

  const open: OpenProjectView = (entry, mode, trigger, repairId) => setDestination({ entry, mode, trigger, repairId })
  const back = () => {
    setReturnFocus(destination?.trigger)
    setDestination(null)
  }

  function openPin(id: string) {
    setDestination((current) => current?.entry.kind === 'project'
      ? { ...current, entry: { ...current.entry, pinRequest: { id } } } : current)
  }

  return <main className="portfolio projects-shell">
    <div className="projects-frame">
      <div className="projects-identity">
        <span className="projects-mark" aria-hidden="true"><ApexLogo status="idle" /></span>
        <span>APEX</span>
      </div>
      {destination ? <ProjectView destination={destination} onBack={back} onPin={openPin} /> :
        <ProjectsHome onOpen={open} returnFocus={returnFocus} />}
    </div>
  </main>
}

function ProjectView({ destination: { entry, mode, repairId }, onBack, onPin }: {
  destination: Destination; onBack: () => void; onPin: (id: string) => void
}) {
  const backButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => backButton.current?.focus(), [])
  const props: ActivityProps = { entry, expectedMode: mode, onBack }

  return <>
    <header className="projects-header projects-detail-header">
      <button ref={backButton} type="button" onClick={onBack}>Back to Projects</button>
      {entry.kind !== 'manage' && <h1>{entry.kind === 'project' ? entry.name : entry.kind === 'resume' ? 'Resume' : 'Timeline'}</h1>}
    </header>
    {entry.kind === 'project' && <ProjectReferences projectId={entry.projectId} mode={mode} repairId={repairId} onPin={onPin} onBack={onBack} />}
    <DeferredPresentation load={loadActivity} componentProps={props}
      fallback={<p role="status">Loading portfolio activity…</p>}
      renderError={(retry) => <div role="alert"><p>Portfolio activity could not be opened.</p>
        <button type="button" onClick={retry}>Retry activity</button></div>} />
  </>
}
