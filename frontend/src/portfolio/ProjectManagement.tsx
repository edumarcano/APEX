import { LogoPicker } from './ProjectLogo'
import { starColors } from './starColors'
import { useState, type SubmitEvent } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { isStale } from './data'
import { OpenWorkCoverageNote } from './OpenWorkCoverageNote'
import { LocalTime } from './PortfolioTime'
import { openWorkKinds, type CoverageStatus, type PortfolioRepository } from './types'
import type { RefreshNotice, usePortfolio } from './usePortfolio'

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

type ManagementActions = Pick<ReturnType<typeof usePortfolio>,
  'inactive' | 'feedback' | 'pending' | 'refreshNotices' | 'openInactive' | 'closeInactive' | 'reloadProjects' | 'save' | 'refresh'>
type FeedbackProps = Pick<ManagementActions, 'feedback' | 'pending' | 'reloadProjects'>

export const enrollmentInputId = 'portfolio-enrollment-name'
function repositoryCoverageId(id: string) {
  return `portfolio-repository-${id}`
}

export function ProjectFeedback({ feedback, pending, reloadProjects }: FeedbackProps) {
  return <div className="portfolio-feedback">
    <p role="status">{pending?.kind === 'save' ? 'Saving project…' : pending?.kind === 'reload' ? 'Reloading projects…'
      : feedback?.kind === 'status' ? feedback.message : ''}</p>
    {feedback && feedback.kind !== 'status' && <div>
      <p role="alert">{feedback.message}</p>
      {feedback.kind === 'reload' && <button type="button" disabled={pending !== null} onClick={() => void reloadProjects()}>Reload projects</button>}
    </div>}
  </div>
}

export function ProjectManagement({ actions, visible }: { actions: ReturnType<typeof usePortfolio>; visible: boolean }) {
  const [editing, setEditing] = useState<string>()
  const { state } = actions
  if (state.phase === 'loading') return <p role="status">Loading projects...</p>
  if (state.phase === 'failed') return <div role="alert">
    Projects could not be loaded. <button type="button" onClick={actions.retryInitialRead}>Retry</button>
  </div>
  const { mode, window_end } = state.portfolio
  const projects = state.portfolio.projects.filter(project => project.tracked)
  const asOf = Date.parse(window_end)
  const { inactive, feedback, pending, refreshNotices, openInactive, closeInactive, save, refresh } = actions
  const blocked = pending !== null || feedback?.kind === 'reload'
  const fieldsDisabled = blocked && pending?.kind !== 'refresh'

  function enroll(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const name = String(fields.get('name') ?? '').trim()
    const repository = String(fields.get('repository') ?? '').trim()
    void save({ kind: 'enroll', name, repository }, () => form.reset())
  }

  return <div className="portfolio settings-projects">
    {visible && <ProjectFeedback {...actions} />}
    <div>
      <section aria-labelledby="enroll-project" className="portfolio-enrollment">
        <h3 id="enroll-project">Enroll a project</h3>
        <form onSubmit={enroll}>
          <fieldset className="portfolio-fields" disabled={fieldsDisabled}>
            <label>Display name<input id={enrollmentInputId} name="name" required /></label>
            <label>GitHub repository<input name="repository" required placeholder="owner/repo" spellCheck={false} autoCapitalize="none" /></label>
            <button className="hud-button hud-primary" disabled={blocked}>Enroll project</button>
          </fieldset>
        </form>
      </section>
      {projects.length > 0 && <section aria-labelledby="tracked-projects">
        <h3 id="tracked-projects">Tracked projects</h3>
        {projects.map((project) => <section key={`${mode}:${project.id}`} aria-label={project.name} className="portfolio-managed-project">
          <h4>{project.name} <span className="portfolio-focus-label">{project.focus === 'paused' ? 'Paused' : 'Active'}</span></h4>
          <div className="settings-project-actions">
            <button type="button" aria-expanded={editing === project.id}
              onClick={() => setEditing(editing === project.id ? undefined : project.id)}>
              {editing === project.id ? 'Cancel rename' : 'Rename'}
            </button>
            <button type="button" disabled={blocked} onClick={() => void save({
              kind: 'focus', id: project.id, focus: project.focus === 'paused' ? 'active' : 'paused',
            })}>{project.focus === 'paused' ? 'Resume' : 'Pause'}</button>
            <button type="button" className="hud-button hud-destructive" disabled={blocked}
              onClick={() => void save({ kind: 'tracking', id: project.id, tracked: false })}>Untrack</button>
          </div>
          {editing === project.id && <form key={project.name} onSubmit={event => {
            event.preventDefault()
            const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
            if (name === project.name) setEditing(undefined)
            else void save({ kind: 'rename', id: project.id, name }, () => setEditing(undefined))
          }}>
            <fieldset className="portfolio-fields" disabled={fieldsDisabled}>
              <label>Display name<input name="name" required defaultValue={project.name} /></label>
              <button className="hud-button" disabled={blocked}>Save name</button>
            </fieldset>
          </form>}
          {project.repositories.map((repository) => <RepositoryManagement key={repository.id} repository={repository}
            asOf={asOf} blocked={blocked} refreshing={pending?.kind === 'refresh' && pending.repositoryId === repository.id}
            notice={refreshNotices[repository.id]} onRefresh={mode === 'production' ? () => void refresh(repository) : undefined} />)}
        </section>)}
      </section>}
      <div className="portfolio-inactive">
        <button type="button" aria-expanded={inactive !== null} aria-controls="inactive-projects" disabled={pending !== null}
          onClick={() => inactive ? closeInactive() : void openInactive(mode)}>
          Restore untracked projects
        </button>
        <div id="inactive-projects" hidden={!inactive}>
          {inactive?.phase === 'loading' && <p role="status">Loading inactive projects…</p>}
          {inactive?.phase === 'failed' && <>
            <p role="alert">Inactive projects could not be loaded. Check that the APEX backend is available.</p>
            <button type="button" disabled={pending !== null} onClick={() => void openInactive(mode)}>Retry inactive projects</button>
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
    </div>
  </div>
}

export function RepositoryCoverage({ repository, windowHasActivity, asOf, notice, onManage }: {
  repository: PortfolioRepository
  windowHasActivity: boolean
  asOf: number
  notice?: RefreshNotice
  onManage: (trigger: HTMLButtonElement, focusId: string) => void
}) {
  const { status, latest_event_at, latest_event_title, latest_event_url } = repository
  const stale = repository.last_usable_at && isStale(repository.last_usable_at, asOf)
  const openWorkNeedsAttention = repository.open_work && Object.values(repository.open_work).some(({ coverage }) =>
    coverage.status !== 'complete' || (coverage.last_usable_at && isStale(coverage.last_usable_at, asOf)))
  const label = status !== 'complete' ? coverageLabels[status] : notice ? 'Refresh needs attention'
    : stale ? 'Saved coverage is stale' : openWorkNeedsAttention ? 'Open work coverage' : null
  return <div className="portfolio-row-coverage">
    <div className="portfolio-coverage-summary">
      <ExternalAnchor href={repository.url ?? undefined} target="_blank" rel="noreferrer">{repository.full_name}</ExternalAnchor>
      {label ?
        <button type="button" aria-haspopup="dialog" data-status={stale && status === 'complete' ? 'stale' : status} className="portfolio-coverage-action"
          aria-label={`${label} for ${repository.full_name}. View coverage`}
          onClick={(event) => onManage(event.currentTarget, repositoryCoverageId(repository.id))}>{label}</button> : <span>Collected</span>}
    </div>
    {stale && label !== 'Saved coverage is stale' && <span data-status="stale">Saved coverage is stale.</span>}
    {status === 'failed' && windowHasActivity && <span>Showing saved activity.</span>}
    {!windowHasActivity && latest_event_at && <div>
      <span>Last known activity </span>
      {latest_event_title && <ExternalAnchor href={latest_event_url ?? undefined} target="_blank" rel="noreferrer">{latest_event_title}</ExternalAnchor>}
      <div><LocalTime value={latest_event_at} /></div>
    </div>}
  </div>
}

function RepositoryManagement({ repository, asOf, blocked, refreshing, notice, onRefresh }: {
  repository: PortfolioRepository
  asOf: number
  blocked: boolean
  refreshing: boolean
  notice?: RefreshNotice
  onRefresh?: () => void
}) {
  const { status, reason_code, last_attempt_at, last_usable_at, last_complete_at } = repository
  const reason = coverageReasons.get(reason_code)
  const retryAt = notice?.retryAt ?? repository.retry_at

  return <div className="portfolio-repository-management">
    <h5 id={repositoryCoverageId(repository.id)} tabIndex={-1}>{repository.full_name}</h5>
    <span className="settings-sync-pill" data-status={status}>{coverageLabels[status]}</span>
    {(status === 'partial' || status === 'failed') && <p>{reason ??
      (status === 'partial' ? 'Some source activity may be missing.' : 'GitHub activity could not be refreshed.')}</p>}
    <ul className="portfolio-feed-notes">{openWorkKinds.map((kind) => <OpenWorkCoverageNote key={kind}
      kind={kind} coverage={repository.open_work?.[kind].coverage} asOf={asOf} showComplete />)}</ul>
    {(last_attempt_at || last_usable_at || last_complete_at) && <details>
      <summary>Collection times</summary>
      {last_attempt_at && <p>Last attempt <LocalTime value={last_attempt_at} /></p>}
      {last_usable_at && <p>Last usable check <LocalTime value={last_usable_at} /></p>}
      {last_complete_at && <p>Last complete check <LocalTime value={last_complete_at} /></p>}
    </details>}
    {notice && <p role="status">{notice.message}</p>}
    {retryAt && <p>Retry after <LocalTime value={retryAt} /></p>}
    {onRefresh && <button type="button" disabled={blocked} aria-label={`Refresh ${repository.full_name}`}
      onClick={onRefresh}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>}
  </div>
}


export function CreateLocalProject({ create, first, preview }: {
  create: (name: string, operation: string, color: string, logo?: string) => Promise<void>
  first: boolean
  preview: (color: string) => import('react').ReactNode
}) {
  const [name, setName] = useState('')
  const [color, setColor] = useState(starColors[7])
  const [logo, setLogo] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState<{ name: string; id: string; color: string; logo: string | null }>()
  const [state, setState] = useState<'ready' | 'pending' | 'failed'>('ready')

  const busy = reading || state === 'pending'
  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!name.trim() || busy) return
    const operation = attempt?.name === name && attempt.color === color && attempt.logo === logo
      ? attempt : { name, color, logo, id: crypto.randomUUID() }
    setAttempt(operation)
    setState('pending')
    try {
      await create(name.trim(), operation.id, color, logo ?? undefined)
      setLogo(null)
      setError('')
      setState('ready')
      setName('')
      setColor(starColors[(starColors.indexOf(color) + 1) % starColors.length])
      setAttempt(undefined)
    } catch {
      setState('failed')
    }
  }

  return <form className="local-creation" aria-busy={busy} onSubmit={submit}>
    <div className="new-star">
      {preview(color)}
      <input aria-label="Project name" placeholder="Project name" maxLength={100} value={name}
        disabled={state === 'pending'} onChange={e => setName(e.target.value)} />
      <p style={{ color }}>New project · {first ? 'Starts in focus' : 'Starts on deck'}</p>
    </div>
    <div className="new-properties">
      <h2>Star color</h2>
      <div>{starColors.map((value, i) => <button type="button" key={value} aria-pressed={value === color}
        aria-label={['Turquoise','Blue','Sky','Violet','Rose','Coral','Orange','Gold','Green'][i]}
        style={{ backgroundColor: value }} disabled={state === 'pending'} onClick={() => setColor(value)}>
        {value === color && '✓'}
      </button>)}</div>
      <fieldset disabled={busy}>
        <LogoPicker value={logo} busy={setReading} error={setError}
          change={(value) => { setLogo(value); setError('') }} />
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {state === 'failed' && <p role="alert">Couldn’t confirm creation. Retry with the same details.</p>}
      <footer><button type="button" disabled={busy} onClick={e => e.currentTarget.closest('dialog')?.close()}>Cancel</button>
        <button disabled={!name.trim() || busy}>Create project</button></footer>
    </div>
  </form>
}
