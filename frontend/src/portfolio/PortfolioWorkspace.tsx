import { useContext, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { feedLabels, isOpenWorkPage, matchesRepositoryLinks, repositoryLink, sameRepositoryLink } from './data'
import { OpenWorkCoverageNote } from './OpenWorkCoverageNote'
import { IssueAction } from './IssueAction'
import { ActivityLine, type PinActions } from './ProjectActivity'
import { ProjectShipping } from './ProjectShipping'
import { modeHeaders, requestSignal } from './requests'
import { openWorkKinds, type OpenWorkKind, type OpenWorkPage, type Portfolio, type PortfolioProject, type RepositoryLinks, type TimelineMark } from './types'
import { ProjectModeConflict } from './useProjectSnapshot'

const previewSize = 2

type LinkObservations = {
  repositoryLinks: RepositoryLinks
  observeRepositoryLinks: (received: RepositoryLinks) => boolean
}

export function PortfolioWorkspace({ project, mode, asOf, marks, hidden, repositoryLinks, observeRepositoryLinks,
  onReloadProjects, reloadingProjects, onAcknowledged, getReloadAttempt, lastSuccessfulReload, ...actions }: {
  project: PortfolioProject; mode: Portfolio['mode']; asOf: number; marks: TimelineMark[]; hidden: boolean
  onReloadProjects: (focusManagement?: boolean) => void; reloadingProjects: boolean
  onAcknowledged: (ids: ReadonlySet<string>) => boolean
  getReloadAttempt: () => number; lastSuccessfulReload: number
} & PinActions & LinkObservations) {
  return <div className="portfolio-workspace-content" hidden={hidden}>
    <section aria-label="In flight" className="portfolio-workspace-column">
      <h3>In flight</h3>
      {project.repositories.length === 0 && <p className="portfolio-workspace-muted">No repository linked.</p>}
      {project.repositories.length > 0 && openWorkKinds.map((kind) => <OpenWorkFeed
        key={kind} project={project} kind={kind} mode={mode} asOf={asOf}
        repositoryLinks={repositoryLinks} observeRepositoryLinks={observeRepositoryLinks}
        onReloadProjects={() => onReloadProjects()} reloadingProjects={reloadingProjects} {...actions} />)}
    </section>
    <ProjectShipping project={project} mode={mode} marks={marks} onAcknowledged={onAcknowledged}
      getReloadAttempt={getReloadAttempt} lastSuccessfulReload={lastSuccessfulReload}
      onReloadProjects={onReloadProjects} reloadingProjects={reloadingProjects} {...actions} />
  </div>
}

type FeedRead = {
  revision: string
  page: OpenWorkPage | null
  phase: 'ready' | 'loading' | 'failed' | 'cache-changed' | 'mode-changed'
}

function OpenWorkFeed({ project, mode, kind, asOf, repositoryLinks, observeRepositoryLinks, onReloadProjects, reloadingProjects, ...actions }: {
  project: PortfolioProject; mode: Portfolio['mode']; kind: OpenWorkKind; asOf: number
  onReloadProjects: () => void; reloadingProjects: boolean
} & PinActions & LinkObservations) {
  const invalidate = useContext(ProjectModeConflict)
  const [read, setRead] = useState<FeedRead | null>(null)
  const [disclosure, setDisclosure] = useState<'initial' | 'expanded' | 'collapsed'>('initial')
  const inFlight = useRef<AbortController | null>(null)
  const listId = useId()
  const expanded = disclosure === 'expanded'
  const revision = JSON.stringify([mode, project.id, kind, project.repositories.map((repo) => {
    const preview = repo.open_work?.[kind]
    return [repo.id, preview?.coverage, preview?.items.map(({ id }) => id)]
  })])
  const linksVersion = JSON.stringify(Object.keys(repositoryLinks).sort().map((id) => [id, repositoryLinks[id].revision, repositoryLinks[id].url]))
  // Reuse pages only while both the feed projection and the shared repository links agree.
  const current = read?.revision === revision && (!read.page || matchesRepositoryLinks(read.page.repository_links, repositoryLinks)) ? read : null
  if (read && !current) setRead(null)
  const page = current?.page ?? null

  const cancelRead = useCallback(() => {
    inFlight.current?.abort()
    inFlight.current = null
  }, [])
  useLayoutEffect(() => cancelRead, [cancelRead, revision, linksVersion])
  const ensureFirstPage = useEffectEvent(() => {
    if (!page && current?.phase !== 'cache-changed') void loadMore()
  })
  useEffect(() => {
    if (expanded) ensureFirstPage()
  }, [expanded, revision, linksVersion])

  const label = feedLabels[kind].toLowerCase()
  const previews = project.repositories.flatMap((repo) => repo.open_work?.[kind].items ?? [])
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at) || right.id.localeCompare(left.id))
  const cachedItems = page?.items ?? previews
  const items = expanded ? cachedItems : cachedItems.slice(0, previewSize)
  const coverageFor = (repo: PortfolioProject['repositories'][number]) => page ? page.coverage[repo.id] : repo.open_work?.[kind].coverage
  const cachedCount = project.repositories.reduce((sum, repo) => sum + (coverageFor(repo)?.cached_count ?? 0), 0)
  const canExpand = cachedCount > previewSize || Boolean(page?.next_cursor)
  const blockedRepositories = new Set(project.repositories.filter((repo) =>
    repositoryLinks[repo.id].url === null || (!page && !sameRepositoryLink(repositoryLinks[repo.id], repositoryLink(repo)))).map(({ id }) => id))

  async function loadMore() {
    if (inFlight.current || page?.next_cursor === null) return
    const controller = new AbortController()
    inFlight.current = controller
    const ownsRead = () => inFlight.current === controller && !controller.signal.aborted
    setRead({ revision, page, phase: 'loading' })
    try {
      const params = new URLSearchParams({ kind })
      if (page?.next_cursor) params.set('cursor', page.next_cursor)
      const response = await fetch(`${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(project.id)}/open-work?${params}`, {
        headers: modeHeaders(mode), signal: requestSignal(controller.signal),
      })
      if (!ownsRead()) return
      if (response.status === 412) {
        invalidate?.()
        setRead({ revision, page, phase: 'mode-changed' })
        return
      }
      if (!response.ok) throw new Error('Open work unavailable')
      const value: unknown = await response.json()
      if (!ownsRead()) return
      const repositoryIds = new Set(project.repositories.map(({ id }) => id))
      if (!isOpenWorkPage(value, kind, repositoryIds)) throw new Error('Invalid open work')
      const linksCurrent = observeRepositoryLinks(value.repository_links)
      const samePageSnapshot = !page || (matchesRepositoryLinks(page.repository_links, value.repository_links) &&
        project.repositories.every(({ id }) => value.coverage[id].last_attempt_at === page.coverage[id].last_attempt_at))
      if (!linksCurrent || !samePageSnapshot) {
        setRead({ revision, page: null, phase: 'cache-changed' })
        return
      }
      const merged = new Map(page?.items.map((item) => [item.id, item]))
      for (const item of value.items) merged.set(item.id, item)
      setRead({ revision, page: { ...value, items: [...merged.values()] }, phase: 'ready' })
    } catch {
      if (ownsRead()) setRead({ revision, page, phase: 'failed' })
    } finally {
      if (inFlight.current === controller) inFlight.current = null
    }
  }

  const phase = current?.phase ?? 'loading'
  const moreDisabled = phase === 'loading' || page?.next_cursor === null
  const moreLabel = {
    loading: `Loading ${label}…`,
    ready: page?.next_cursor === null ? `All saved ${label} shown` : `Load more ${label}`,
    failed: `Retry ${label}`,
    'cache-changed': `Reload saved ${label}`,
    'mode-changed': `Retry ${label}`,
  }[phase]

  return <div className="portfolio-open-feed" role="group" aria-label={feedLabels[kind]}>
    <ul id={listId} className="portfolio-activity-list" hidden={items.length === 0}>{items.map((item) => <ActivityLine key={item.id}
      item={blockedRepositories.has(item.repository_id) ? { ...item, url: null } : item}
      label={`${kind === 'issue' ? 'Issue' : item.draft ? 'Draft PR' : 'Open PR'} #${item.number}`}
      context={item.confirmed ? undefined : 'Previously seen'} compact {...actions}>
      {kind === 'issue' && item.url && !blockedRepositories.has(item.repository_id) &&
        <IssueAction title={item.title} number={item.number} source={{ mode, projectId: project.id, itemId: item.id,
          repository: { id: item.repository_id, link: repositoryLinks[item.repository_id] }, url: item.url }} />}
    </ActivityLine>)}</ul>
    <ul className="portfolio-feed-notes">{project.repositories.map((repo) => <OpenWorkCoverageNote key={repo.id}
      kind={kind} coverage={coverageFor(repo)} asOf={asOf} repository={project.repositories.length > 1 ? repo.full_name : undefined} />)}</ul>
    {expanded && phase === 'failed' && <p role="alert">Saved {label} could not be loaded.</p>}
    {expanded && phase === 'cache-changed' && <p role="status">Saved {label} changed. Reload the list to see the latest results.</p>}
    {expanded && phase === 'mode-changed' && <>
      <p role="alert">The portfolio mode changed. Reload projects to inspect open work.</p>
      <button type="button" disabled={reloadingProjects} onClick={onReloadProjects}>Reload projects</button>
    </>}
    <div className="portfolio-feed-actions">
      <button className="portfolio-more" type="button" hidden={disclosure === 'initial' && !canExpand}
        aria-expanded={expanded} aria-controls={listId} aria-disabled={!expanded && !canExpand}
        onFocus={() => { if (disclosure === 'initial') setDisclosure('collapsed') }}
        onClick={(event) => {
          if (expanded) {
            cancelRead()
            setRead(page ? { revision, page, phase: 'ready' } : null)
            setDisclosure('collapsed')
            event.currentTarget.focus()
          } else if (canExpand) {
            setDisclosure('expanded')
          }
        }}>{expanded ? `Show fewer ${label}` : `Show more ${label}`}</button>
      <button className="portfolio-more" type="button" hidden={!expanded}
        aria-disabled={moreDisabled} onClick={() => { if (!moreDisabled) void loadMore() }}>{moreLabel}</button>
    </div>
  </div>
}
