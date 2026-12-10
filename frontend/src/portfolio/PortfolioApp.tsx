import { useId, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { projectMarks, timelineGroups, timelineWeeks } from './data'
import type { TimelineWeek } from './data'
import { LocalTime, ProjectFeedback, ProjectManagement, RepositoryCoverage, enrollmentInputId } from './ProjectManagement'
import { ProjectPins } from './ProjectPins'
import type { PinEditorTarget } from './ProjectPins'
import type { Portfolio, PortfolioProject, TimelineMark } from './types'
import { usePortfolio } from './usePortfolio'
import { useProjectPins } from './useProjectPins'
import './portfolio.css'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export default function PortfolioApp() {
  const [attempt, setAttempt] = useState(0)
  return <PortfolioAttempt key={attempt} onRetry={() => setAttempt((value) => value + 1)} />
}

function PortfolioAttempt({ onRetry }: { onRetry: () => void }) {
  const portfolio = usePortfolio()
  const { state, pending, refreshNotices, reloadProjects, applyPinMarker } = portfolio
  const [managementOpen, setManagementOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const manageButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const activeProjects = state.phase === 'ready' ? state.portfolio.projects.filter((project) => project.tracked) : []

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
      {activeProjects.length === 0 ? <div className="portfolio-empty">
        <h2>Your portfolio is empty</h2>
        <button type="button" aria-haspopup="dialog"
          onClick={(event) => openManagement(event.currentTarget, enrollmentInputId)}>Enroll a project</button>
      </div> : <PortfolioTimeline
        key={state.portfolio.mode} portfolio={state.portfolio} projects={activeProjects}
        refreshNotices={refreshNotices} onManage={openManagement} onMarker={applyPinMarker}
        onReloadProjects={() => void reloadProjects()} reloadingProjects={pending !== null}
      />}
      <ProjectManagement dialogRef={dialog} open={managementOpen} onClose={closeManagement} mode={state.portfolio.mode}
        projects={activeProjects} actions={portfolio} />
    </>}
  </main>
}

type TimelineActions = {
  refreshNotices: ReturnType<typeof usePortfolio>['refreshNotices']
  onManage: (trigger: HTMLButtonElement, focusId: string) => void
  onMarker: ReturnType<typeof usePortfolio>['applyPinMarker']
  onReloadProjects: () => void
  reloadingProjects: boolean
}

function PortfolioTimeline({ portfolio, projects, ...actions }: { portfolio: Portfolio; projects: PortfolioProject[] } & TimelineActions) {
  const { window_start: start, window_end: end, mode } = portfolio
  const weeks = timelineWeeks(start, end)
  return <section aria-label="Project timeline" style={{ '--portfolio-week-count': weeks.length } as CSSProperties}>
    <p className="portfolio-range">
      Latest eight weeks · <time dateTime={start}>{dateFormat.format(new Date(start))}</time> through{' '}
      <time dateTime={end}>{dateFormat.format(new Date(end))}</time> · Local time
    </p>
    <div className="portfolio-axis" aria-hidden="true"><span />{weeks.map((week) =>
      <span key={week.start}>{week.label}</span>)}</div>
    <div className="portfolio-projects">{projects.map((project) =>
      <ProjectRow key={project.id} project={project} start={start} end={end} weeks={weeks} mode={mode} {...actions} />)}</div>
  </section>
}

function pinCountLabel(count: number) {
  return `${count} ${count === 1 ? 'pin' : 'pins'}`
}

function ProjectRow({ project, start, end, weeks, mode, refreshNotices, onManage, onMarker, onReloadProjects, reloadingProjects }:
  { project: PortfolioProject; start: string; end: string; weeks: TimelineWeek[]; mode: Portfolio['mode'] } & TimelineActions) {
  const pins = useProjectPins(mode, project.id, (marker, change) => onMarker(mode, project.id, marker, change))
  const [pinsOpen, setPinsOpen] = useState(false)
  const [pinEditor, setPinEditor] = useState<PinEditorTarget | null>(null)
  const pinsId = useId()
  const marks = projectMarks(project, start, end)
  const groups = timelineGroups(marks, weeks)
  const headingId = `project-${project.id}`
  const pinCounts = new Map<string, number>()
  for (const { item_id } of project.pin_markers) {
    if (item_id !== null) pinCounts.set(item_id, (pinCounts.get(item_id) ?? 0) + 1)
  }

  function openPins() {
    if (pinsOpen) return
    setPinsOpen(true)
    void pins.load(null)
  }

  const markActions = {
    pinCounts, blocked: pinEditor !== null || pins.modeChanged, onPin: (item: TimelineMark['item']) => {
      setPinEditor({ kind: 'add', item: { id: item.id, title: item.title } })
      openPins()
    },
  }

  return <article className="portfolio-row" aria-labelledby={headingId}>
    <div className="portfolio-project-label">
      <h2 id={headingId}>{project.name}</h2>
      {project.repositories.map((repository) => <RepositoryCoverage key={repository.id} repository={repository}
        windowHasActivity={marks.some((mark) => mark.item.repository_id === repository.id)}
        notice={refreshNotices[repository.id]} onManage={onManage} />)}
      <button className="portfolio-pin-toggle" type="button" aria-expanded={pinsOpen} aria-controls={pinsId}
        disabled={pins.pending !== null && pins.pending !== 'list'}
        onClick={() => pinsOpen ? setPinsOpen(false) : openPins()}>Private pins ({project.pin_count})</button>
    </div>
    <div className="portfolio-track">
      {marks.length === 0 ? <p className="portfolio-quiet">No observed activity in this window</p> : <>
        <div className="portfolio-weeks">{groups.map((week) => {
          const count = [...new Set(week.marks.map((mark) => mark.item.id))].reduce((sum, id) => sum + (pinCounts.get(id) ?? 0), 0)
          const releases = week.marks.filter((mark) => mark.item.kind === 'release')
          const prEvents = week.marks.length - releases.length
          const activity = week.marks.length === 1 ? week.marks[0].label : [
            releases.length > 0 && `${releases.length} ${releases.length === 1 ? 'release' : 'releases'}`,
            prEvents > 0 && `${prEvents} PR ${prEvents === 1 ? 'event' : 'events'}`,
          ].filter(Boolean).join(' · ')
          const label = [project.name, `week of ${week.label}`, activity, ...releases.map((mark) => mark.item.title),
            count > 0 && pinCountLabel(count)].filter(Boolean).join(', ')
          return <div key={week.start} className="portfolio-week">
            {week.marks.length > 0 && <details name={headingId}>
              <summary aria-label={label}>
                {activity}
                {releases.map((mark) => <span key={mark.id} className="portfolio-release-title">{mark.item.title}</span>)}
                {count > 0 && <span className="portfolio-pin-marker">{pinCountLabel(count)}</span>}
              </summary>
              <div className="portfolio-week-detail">
                <p className="portfolio-week-label">{week.label}</p>
                <MarkList marks={week.marks} {...markActions} />
              </div>
            </details>}
          </div>
        })}</div>
        <div className="portfolio-compact">{groups.filter((week) => week.marks.length > 0).map((week) =>
          <section key={week.start}>
            <h3 className="portfolio-week-label">{week.label}</h3>
            <MarkList marks={week.marks} {...markActions} />
          </section>)}</div>
      </>}
    </div>
    <ProjectPins id={pinsId} projectName={project.name} open={pinsOpen} pins={pins} target={pinEditor} onEdit={setPinEditor}
      onReloadProjects={onReloadProjects} reloadingProjects={reloadingProjects} />
  </article>
}

function MarkList({ marks, pinCounts, blocked, onPin }: {
  marks: TimelineMark[]; pinCounts: Map<string, number>; blocked: boolean; onPin: (item: TimelineMark['item']) => void
}) {
  return <ol className="portfolio-marks">{marks.map((mark) => {
    const count = pinCounts.get(mark.item.id) ?? 0
    return <li key={mark.id}>
      <span className="portfolio-event-kind">{mark.label}</span>
      <ExternalAnchor href={mark.item.url ?? undefined} target="_blank" rel="noreferrer">{mark.item.title}</ExternalAnchor>
      <LocalTime value={mark.at} />
      <div className="portfolio-pin-actions">
        <button type="button" disabled={blocked} aria-label={`Add pin for ${mark.item.title} (${mark.label})`} onClick={(event) => {
          event.currentTarget.closest('details')?.removeAttribute('open')
          onPin(mark.item)
        }}>Add pin</button>
        {count > 0 && <span className="portfolio-pin-marker">{pinCountLabel(count)}</span>}
      </div>
    </li>
  })}</ol>
}
