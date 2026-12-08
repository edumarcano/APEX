import { useState } from 'react'
import type { SubmitEvent } from 'react'

import { projectMarks, timelineGroups } from './data'
import type { CoverageStatus, Portfolio, PortfolioProject, TimelineMark } from './types'
import { usePortfolio } from './usePortfolio'
import './portfolio.css'

const coverageLabels: Record<CoverageStatus, string> = {
  never_checked: 'Never checked', complete: 'Collected', partial: 'Partial coverage', failed: 'Check failed',
}
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export default function PortfolioApp() {
  const [attempt, setAttempt] = useState(0)
  return <PortfolioAttempt key={attempt} onRetry={() => setAttempt((value) => value + 1)} />
}

function PortfolioAttempt({ onRetry }: { onRetry: () => void }) {
  const { state, inactive, feedback, pending, openInactive, closeInactive, reloadProjects, save } = usePortfolio()
  const blocked = pending !== null || feedback?.kind === 'reload'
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
          <fieldset className="portfolio-fields" disabled={blocked}>
            <label>Display name<input name="name" required /></label>
            <label>GitHub repository<input name="repository" required placeholder="owner/repo" spellCheck={false} autoCapitalize="none" /></label>
            <button>Enroll project</button>
          </fieldset>
        </form>
        <p role="status">{pending === 'save' ? 'Saving project…' : pending === 'reload' ? 'Reloading projects…'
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
        portfolio={state.portfolio} projects={activeProjects} blocked={blocked}
        onRename={(id, name) => void save({ kind: 'rename', id, name })}
        onUntrack={(id) => void save({ kind: 'tracking', id, tracked: false })}
      />}
    </>}
  </main>
}

type ProjectActions = {
  blocked: boolean
  onRename: (id: string, name: string) => void
  onUntrack: (id: string) => void
}

function PortfolioTimeline({ portfolio, projects, ...actions }: { portfolio: Portfolio; projects: PortfolioProject[] } & ProjectActions) {
  const start = Date.parse(portfolio.window_start)
  const span = Date.parse(portfolio.window_end) - start
  return <section aria-label="Project timeline">
    <p className="portfolio-range">{dateFormat.format(start)} – {dateFormat.format(start + span)} · Local time · ◆ Releases · ● Pull requests</p>
    <div className="portfolio-axis" aria-hidden="true"><span />{Array.from({ length: 8 }, (_, week) =>
      <span key={week}>{dateFormat.format(start + span * week / 8)}</span>)}</div>
    <div className="portfolio-projects">{projects.map((project) =>
      <ProjectRow key={project.id} project={project} start={portfolio.window_start} end={portfolio.window_end} {...actions} />)}</div>
  </section>
}

function ProjectRow({ project, start, end, blocked, onRename, onUntrack }: { project: PortfolioProject; start: string; end: string } & ProjectActions) {
  const marks = projectMarks(project, start, end)
  const groups = timelineGroups(marks, start, end)
  const headingId = `project-${project.id}`

  function rename(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
    if (name !== project.name) onRename(project.id, name)
  }

  return <article className="portfolio-row" aria-labelledby={headingId}>
    <div className="portfolio-project-label">
      <h2 id={headingId}>{project.name}</h2>
      {project.repositories.map((repository) => <div key={repository.id} className="portfolio-coverage">
        <a href={repository.url} target="_blank" rel="noreferrer">{repository.full_name}</a>
        <span data-status={repository.status}>{coverageLabels[repository.status]}</span>
        {repository.status === 'partial' && <span>Some source activity may be missing.</span>}
        {repository.status === 'failed' && <span>Showing last known activity.</span>}
        {repository.last_usable_at && <span>Observed {dateFormat.format(new Date(repository.last_usable_at))}</span>}
        {repository.last_attempt_at && <details>
          <summary>Collection times</summary>
          <p>Attempted {dateTimeFormat.format(new Date(repository.last_attempt_at))}</p>
          {repository.last_usable_at && <p>Observed {dateTimeFormat.format(new Date(repository.last_usable_at))}</p>}
          {repository.last_complete_at && <p>Last complete check {dateTimeFormat.format(new Date(repository.last_complete_at))}</p>}
        </details>}
      </div>)}
      <details className="portfolio-row-actions">
        <summary aria-label={`Manage project ${project.name}`}>Manage project</summary>
        <form key={project.name} onSubmit={rename}>
          <fieldset className="portfolio-fields" disabled={blocked}>
            <label>Display name<input name="name" required defaultValue={project.name} /></label>
            <button>Save name</button>
            <button type="button" onClick={() => onUntrack(project.id)}>Untrack</button>
          </fieldset>
        </form>
      </details>
    </div>
    <div className="portfolio-track">
      {marks.length === 0 ? <p className="portfolio-quiet">No observed activity in this window</p> : <>
        <div className="portfolio-weeks">{groups.map((group, week) => <div key={week} className="portfolio-week">
          {group.length > 0 && <details>
            <summary aria-label={`${project.name}, week of ${dateFormat.format(Date.parse(start) + (Date.parse(end) - Date.parse(start)) * week / 8)}, ${group.length} events`}>
              {group.some((mark) => mark.item.kind === 'release') ? '◆ ' : '● '}{group.length === 1 ? group[0].label : `${group.length} events`}
            </summary>
            <MarkList marks={group} />
          </details>}
        </div>)}</div>
        <div className="portfolio-compact"><MarkList marks={marks} /></div>
      </>}
    </div>
  </article>
}

function MarkList({ marks }: { marks: TimelineMark[] }) {
  return <ol className="portfolio-marks">{marks.map((mark) => <li key={mark.id}>
    <span className="portfolio-event-kind">{mark.label}</span>
    <a href={mark.item.url} target="_blank" rel="noreferrer">{mark.item.title}</a>
    <time dateTime={mark.at}>{dateTimeFormat.format(new Date(mark.at))}</time>
  </li>)}</ol>
}
