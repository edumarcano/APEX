import { useId, useState } from 'react'
import type { SubmitEvent } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { projectMarks, timelineGroups } from './data'
import { ProjectPins } from './ProjectPins'
import type { PinEditorTarget } from './ProjectPins'
import type { CoverageStatus, Portfolio, PortfolioProject, PortfolioRepository, TimelineMark } from './types'
import { usePortfolio } from './usePortfolio'
import type { RefreshNotice } from './usePortfolio'
import { useProjectPins } from './useProjectPins'
import './portfolio.css'

const coverageLabels: Record<CoverageStatus, string> = {
  never_checked: 'Never checked', complete: 'Collected', partial: 'Partial coverage', failed: 'Check failed',
}
const coverageReasons = new Map([
  ['page_limit', 'The check reached the activity page limit.'],
  ['invalid_response', 'GitHub returned activity APEX could not read.'],
  ['network_error', 'APEX could not reach GitHub.'],
  ['request_failed', 'The request to GitHub failed.'],
  ['timeout', 'The GitHub check timed out.'],
  ['deadline_exceeded', 'The GitHub check ran out of time.'],
  ['rate_limited', 'GitHub limited activity requests.'],
  ['not_found', 'GitHub could not find this repository.'],
  ['identity_conflict', 'GitHub reported a repository identity conflict.'],
  ['identity_mismatch', 'GitHub reported a repository identity conflict.'],
  ['unauthorized', 'GitHub rejected the credentials for this check.'],
  ['forbidden', 'GitHub denied access to this repository.'],
  ['upstream_error', 'GitHub was unavailable.'],
])
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export default function PortfolioApp() {
  const [attempt, setAttempt] = useState(0)
  return <PortfolioAttempt key={attempt} refreshOnOpening={attempt === 0} onRetry={() => setAttempt((value) => value + 1)} />
}

function PortfolioAttempt({ refreshOnOpening, onRetry }: { refreshOnOpening: boolean; onRetry: () => void }) {
  const { state, inactive, feedback, pending, refreshNotices, openInactive, closeInactive, reloadProjects, save, refresh, applyPinMarker } = usePortfolio(refreshOnOpening)
  const blocked = pending !== null || feedback?.kind === 'reload'
  const fieldsDisabled = blocked && pending?.kind !== 'refresh'
  const activeProjects = state.phase === 'ready' ? state.portfolio.projects.filter((project) => project.tracked) : []

  function enroll(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const name = String(fields.get('name') ?? '').trim()
    const repository = String(fields.get('repository') ?? '').trim()
    void save({ kind: 'enroll', name, repository }, () => form.reset())
  }

  return <main className="portfolio">
    <header className="portfolio-header">
      <p className="portfolio-brand">APEX</p>
      <h1>Portfolio</h1>
      {state.phase === 'ready' && state.portfolio.mode !== 'production' &&
        <p>{state.portfolio.mode === 'demo' ? 'Synthetic demo data. Changes reset when the backend restarts.' : 'Sandbox data'}</p>}
    </header>
    {state.phase === 'loading' && <p role="status">Loading projects…</p>}
    {state.phase === 'failed' && <div role="alert">
      <p>Portfolio could not be loaded. Check that the APEX backend is available.</p>
      <button onClick={onRetry}>Retry</button>
    </div>}
    {state.phase === 'ready' && <>
      {activeProjects.length === 0 && <div className="portfolio-empty"><h2>Your portfolio is empty</h2></div>}
      <section aria-labelledby="enroll-project" className="portfolio-enrollment">
        <h2 id="enroll-project">Enroll a project</h2>
        <form onSubmit={enroll}>
          <fieldset className="portfolio-fields" disabled={fieldsDisabled}>
            <label>Display name<input name="name" required /></label>
            <label>GitHub repository<input name="repository" required placeholder="owner/repo" spellCheck={false} autoCapitalize="none" /></label>
            <button disabled={blocked}>Enroll project</button>
          </fieldset>
        </form>
        <p role="status">{pending?.kind === 'save' ? 'Saving project…' : pending?.kind === 'reload' ? 'Reloading projects…'
          : feedback?.kind === 'status' ? feedback.message : ''}</p>
        {feedback && feedback.kind !== 'status' && <div>
          <p role="alert">{feedback.message}</p>
          {feedback.kind === 'reload' && <button type="button" disabled={pending !== null} onClick={() => void reloadProjects()}>Reload projects</button>}
        </div>}
      </section>
      <div className="portfolio-inactive">
        <button type="button" aria-expanded={inactive !== null} aria-controls="inactive-projects" disabled={pending !== null}
          onClick={() => inactive ? closeInactive() : void openInactive(state.portfolio.mode)}>
          Inactive projects
        </button>
        <div id="inactive-projects" hidden={!inactive}>
          {inactive?.phase === 'loading' && <p role="status">Loading inactive projects…</p>}
          {inactive?.phase === 'failed' && <>
            <p role="alert">Inactive projects could not be loaded. Check that the APEX backend is available.</p>
            <button type="button" disabled={pending !== null} onClick={() => void openInactive(state.portfolio.mode)}>Retry inactive projects</button>
          </>}
          {inactive?.phase === 'ready' && (inactive.projects.length === 0
            ? <p>No inactive projects.</p>
            : <ul>{inactive.projects.map((project) => <li key={project.id}>
              <span>{project.name} {project.repositories.map((repository) => repository.full_name).join(', ')}</span>
              <button type="button" aria-label={`Restore ${project.name}`} disabled={blocked}
                onClick={() => void save({ kind: 'tracking', id: project.id, tracked: true })}>Restore</button>
            </li>)}</ul>)}
        </div>
      </div>
      {activeProjects.length > 0 && <PortfolioTimeline
        key={state.portfolio.mode} portfolio={state.portfolio} projects={activeProjects} blocked={blocked} fieldsDisabled={fieldsDisabled}
        refreshNotices={refreshNotices} refreshingId={pending?.kind === 'refresh' ? pending.repositoryId : undefined}
        onRefresh={state.portfolio.mode === 'production' ? (repository) => void refresh(repository) : undefined}
        onRename={(id, name) => void save({ kind: 'rename', id, name })}
        onUntrack={(id) => void save({ kind: 'tracking', id, tracked: false })}
        onMarker={applyPinMarker} onReloadProjects={() => void reloadProjects()} reloadingProjects={pending !== null}
      />}
    </>}
  </main>
}

type ProjectActions = {
  blocked: boolean
  fieldsDisabled: boolean
  refreshNotices: Record<string, RefreshNotice | undefined>
  refreshingId?: string
  onRefresh?: (repository: PortfolioRepository) => void
  onRename: (id: string, name: string) => void
  onUntrack: (id: string) => void
  onMarker: ReturnType<typeof usePortfolio>['applyPinMarker']
  onReloadProjects: () => void
  reloadingProjects: boolean
}

function PortfolioTimeline({ portfolio, projects, ...actions }: { portfolio: Portfolio; projects: PortfolioProject[] } & ProjectActions) {
  const start = Date.parse(portfolio.window_start)
  const span = Date.parse(portfolio.window_end) - start
  return <section aria-label="Project timeline">
    <p className="portfolio-range">{dateFormat.format(start)} – {dateFormat.format(start + span)} · Local time · ◆ Releases · ● Pull requests</p>
    <div className="portfolio-axis" aria-hidden="true"><span />{Array.from({ length: 8 }, (_, week) =>
      <span key={week}>{dateFormat.format(start + span * week / 8)}</span>)}</div>
    <div className="portfolio-projects">{projects.map((project) =>
      <ProjectRow key={project.id} project={project} start={portfolio.window_start} end={portfolio.window_end}
        mode={portfolio.mode} {...actions} />)}</div>
  </section>
}

function pinCountLabel(count: number) {
  return `${count} ${count === 1 ? 'pin' : 'pins'}`
}

function ProjectRow({ project, start, end, mode, blocked, fieldsDisabled, refreshNotices, refreshingId, onRefresh, onRename, onUntrack,
  onMarker, onReloadProjects, reloadingProjects }:
  { project: PortfolioProject; start: string; end: string; mode: Portfolio['mode'] } & ProjectActions) {
  const pins = useProjectPins(mode, project.id, (marker, change) => onMarker(mode, project.id, marker, change))
  const [pinsOpen, setPinsOpen] = useState(false)
  const [pinEditor, setPinEditor] = useState<PinEditorTarget | null>(null)
  const pinsId = useId()
  const marks = projectMarks(project, start, end)
  const groups = timelineGroups(marks, start, end)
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

  function rename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (name !== project.name) onRename(project.id, name)
  }

  return <article className="portfolio-row" aria-labelledby={headingId}>
    <div className="portfolio-project-label">
      <h2 id={headingId}>{project.name}</h2>
      {project.repositories.map((repository) => <RepositoryCoverage key={repository.id} repository={repository}
        windowHasActivity={marks.some((mark) => mark.item.repository_id === repository.id)}
        blocked={blocked} refreshing={refreshingId === repository.id} notice={refreshNotices[repository.id]} onRefresh={onRefresh} />)}
      <details className="portfolio-row-actions">
        <summary aria-label={`Manage project ${project.name}`}>Manage project</summary>
        <form key={project.name} onSubmit={rename}>
          <fieldset className="portfolio-fields" disabled={fieldsDisabled}>
            <label>Display name<input name="name" required defaultValue={project.name} /></label>
            <button disabled={blocked}>Save name</button>
            <button type="button" disabled={blocked} onClick={() => onUntrack(project.id)}>Untrack</button>
          </fieldset>
        </form>
      </details>
      <button className="portfolio-pin-toggle" type="button" aria-expanded={pinsOpen} aria-controls={pinsId}
        disabled={pins.pending !== null && pins.pending !== 'list'}
        onClick={() => pinsOpen ? setPinsOpen(false) : openPins()}>Private pins ({project.pin_count})</button>
    </div>
    <div className="portfolio-track">
      {marks.length === 0 ? <p className="portfolio-quiet">No observed activity in this window</p> : <>
        <div className="portfolio-weeks">{groups.map((group, week) => {
          const count = [...new Set(group.map((mark) => mark.item.id))].reduce((sum, id) => sum + (pinCounts.get(id) ?? 0), 0)
          const releases = group.filter((mark) => mark.item.kind === 'release').length
          const prEvents = group.length - releases
          const mixed = releases > 0 && prEvents > 0
          const activity = mixed
            ? `${releases} ${releases === 1 ? 'release' : 'releases'} · ${prEvents} PR ${prEvents === 1 ? 'event' : 'events'}`
            : group.length === 1 ? group[0].label : `${group.length} events`
          return <div key={week} className="portfolio-week">
            {group.length > 0 && <details>
              <summary aria-label={`${project.name}, week of ${dateFormat.format(Date.parse(start) + (Date.parse(end) - Date.parse(start)) * week / 8)}, ${activity}${count ? `, ${pinCountLabel(count)}` : ''}`}>
                {!mixed && (releases > 0 ? '◆ ' : '● ')}{activity}
                {count > 0 && <span className="portfolio-pin-marker">{pinCountLabel(count)}</span>}
              </summary>
              <MarkList marks={group} {...markActions} />
            </details>}
          </div>
        })}</div>
        <div className="portfolio-compact"><MarkList marks={marks} {...markActions} /></div>
      </>}
    </div>
    <ProjectPins id={pinsId} projectName={project.name} open={pinsOpen} pins={pins} target={pinEditor} onEdit={setPinEditor}
      onReloadProjects={onReloadProjects} reloadingProjects={reloadingProjects} />
  </article>
}

function RepositoryCoverage({ repository, windowHasActivity, blocked, refreshing, notice, onRefresh }: {
  repository: PortfolioRepository
  windowHasActivity: boolean
  blocked: boolean
  refreshing: boolean
  notice?: RefreshNotice
  onRefresh?: ProjectActions['onRefresh']
}) {
  const { status, reason_code, last_attempt_at, last_usable_at, last_complete_at, latest_event_at, latest_event_title, latest_event_url } = repository
  const reason = coverageReasons.get(reason_code)
  const retryAt = notice?.retryAt ?? repository.retry_at
  const incomplete = status === 'partial' || status === 'failed'

  return <div className="portfolio-coverage">
    <ExternalAnchor href={repository.url ?? undefined} target="_blank" rel="noreferrer">{repository.full_name}</ExternalAnchor>
    <span data-status={status}>{coverageLabels[status]}</span>
    {incomplete && <span>{reason ?? (status === 'partial' ? 'Some source activity may be missing.' : 'GitHub activity could not be refreshed.')}</span>}
    {status === 'failed' && windowHasActivity && <span>Showing saved activity.</span>}
    {!windowHasActivity && latest_event_at && <div>
      <span>Last known activity </span>
      {latest_event_title && <ExternalAnchor href={latest_event_url ?? undefined} target="_blank" rel="noreferrer">{latest_event_title}</ExternalAnchor>}
      <div><CoverageTime value={latest_event_at} /></div>
    </div>}
    {last_usable_at && <span>Last usable check <CoverageTime value={last_usable_at} short /></span>}
    {(last_attempt_at || last_usable_at || last_complete_at) && <details>
      <summary>Collection times</summary>
      {last_attempt_at && <p>Last attempt <CoverageTime value={last_attempt_at} /></p>}
      {last_usable_at && <p>Last usable check <CoverageTime value={last_usable_at} /></p>}
      {last_complete_at && <p>Last complete check <CoverageTime value={last_complete_at} /></p>}
    </details>}
    {notice && <span role="status">{notice.message}</span>}
    {retryAt && <span>Retry after <CoverageTime value={retryAt} /></span>}
    {onRefresh && <button type="button" disabled={blocked} aria-label={`Refresh ${repository.full_name}`}
      onClick={() => onRefresh(repository)}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>}
  </div>
}

function CoverageTime({ value, short }: { value: string; short?: boolean }) {
  return <time dateTime={value}>{(short ? dateFormat : dateTimeFormat).format(new Date(value))}</time>
}

function MarkList({ marks, pinCounts, blocked, onPin }: {
  marks: TimelineMark[]; pinCounts: Map<string, number>; blocked: boolean; onPin: (item: TimelineMark['item']) => void
}) {
  return <ol className="portfolio-marks">{marks.map((mark) => {
    const count = pinCounts.get(mark.item.id) ?? 0
    return <li key={mark.id}>
      <span className="portfolio-event-kind">{mark.label}</span>
      <ExternalAnchor href={mark.item.url ?? undefined} target="_blank" rel="noreferrer">{mark.item.title}</ExternalAnchor>
      <time dateTime={mark.at}>{dateTimeFormat.format(new Date(mark.at))}</time>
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
