import { useEffect, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { parsePortfolio, projectMarks, timelineGroups } from './data'
import type { CoverageStatus, Portfolio, PortfolioProject, TimelineMark } from './types'
import './portfolio.css'

type PortfolioState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; portfolio: Portfolio }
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
  const [state, setState] = useState<PortfolioState>({ phase: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 10_000)
    void (async () => {
      try {
        const response = await fetch(API_ENDPOINTS.portfolio, { signal: controller.signal })
        if (!response.ok) throw new Error('Portfolio unavailable')
        const portfolio = parsePortfolio(await response.json())
        if (!portfolio) throw new Error('Invalid portfolio')
        if (active && !controller.signal.aborted) setState({ phase: 'ready', portfolio })
      } catch {
        if (active) setState({ phase: 'failed' })
      } finally {
        window.clearTimeout(timeout)
      }
    })()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [])

  return <main className="portfolio">
    <header className="portfolio-header">
      <p className="portfolio-brand">APEX</p>
      <h1>Portfolio</h1>
      {state.phase === 'ready' && state.portfolio.mode !== 'production' &&
        <p>{state.portfolio.mode === 'demo' ? 'Synthetic demo data' : 'Sandbox data'}</p>}
    </header>
    {state.phase === 'loading' && <p role="status">Loading projects…</p>}
    {state.phase === 'failed' && <div role="alert">
      <p>Portfolio could not be loaded. Check that the APEX backend is available.</p>
      <button onClick={onRetry}>Retry</button>
    </div>}
    {state.phase === 'ready' && (state.portfolio.projects.length === 0
      ? <div className="portfolio-empty"><h2>Your portfolio is empty</h2><p>Repository enrollment will arrive in the next Portfolio update.</p></div>
      : <PortfolioTimeline portfolio={state.portfolio} />)}
  </main>
}

function PortfolioTimeline({ portfolio }: { portfolio: Portfolio }) {
  const start = Date.parse(portfolio.window_start)
  const span = Date.parse(portfolio.window_end) - start
  return <section aria-label="Project timeline">
    <p className="portfolio-range">{dateFormat.format(start)} – {dateFormat.format(start + span)} · Local time · ◆ Releases · ● Pull requests</p>
    <div className="portfolio-axis" aria-hidden="true"><span />{Array.from({ length: 8 }, (_, week) =>
      <span key={week}>{dateFormat.format(start + span * week / 8)}</span>)}</div>
    <div className="portfolio-projects">{portfolio.projects.map((project) =>
      <ProjectRow key={project.id} project={project} start={portfolio.window_start} end={portfolio.window_end} />)}</div>
  </section>
}

function ProjectRow({ project, start, end }: { project: PortfolioProject; start: string; end: string }) {
  const marks = projectMarks(project, start, end)
  const groups = timelineGroups(marks, start, end)
  const headingId = `project-${project.id}`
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
