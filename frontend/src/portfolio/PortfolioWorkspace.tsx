import { useEffect, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { feedLabels, isOpenWorkPage } from './data'
import { OpenWorkCoverageNote } from './OpenWorkCoverageNote'
import { ActivityLine, MaintenanceMerges, MarkList, type PinActions } from './ProjectActivity'
import { modeHeaders, requestSignal } from './requests'
import { openWorkKinds, type OpenWorkKind, type OpenWorkPage, type Portfolio, type PortfolioProject, type TimelineMark } from './types'

const previewSize = 2

export function PortfolioWorkspace({ project, mode, asOf, marks, hidden, onReloadProjects, reloadingProjects, ...actions }: {
  project: PortfolioProject; mode: Portfolio['mode']; asOf: number; marks: TimelineMark[]; hidden: boolean
  onReloadProjects: () => void; reloadingProjects: boolean
} & PinActions) {
  const shipped = marks.filter((mark) => mark.item.kind === 'release' || mark.label === 'PR merged').reverse()
  const releases = shipped.filter((mark) => mark.item.kind === 'release')
  const merges = shipped.filter((mark) => mark.label === 'PR merged')
  const isRoutine = (mark: TimelineMark) => mark.item.routine === true && !actions.pinCounts.has(mark.item.id)
  const individuals = merges.filter((mark) => !isRoutine(mark))
  const additional = [...releases.slice(1), ...individuals.slice(previewSize)]

  return <div className="portfolio-workspace-content" hidden={hidden}>
    <section aria-label="In flight" className="portfolio-workspace-column">
      <h3>In flight</h3>
      {project.repositories.length === 0 && <p className="portfolio-workspace-muted">No repository linked.</p>}
      {/* Reset pages when the projection changes this feed or invalidates its repository links. */}
      {project.repositories.length > 0 && openWorkKinds.map((kind) => <OpenWorkFeed
        key={JSON.stringify([kind, project.repositories.map((repo) => [repo.id, repo.url, repo.open_work?.[kind]])])}
        project={project} kind={kind} mode={mode} asOf={asOf}
        onReloadProjects={onReloadProjects} reloadingProjects={reloadingProjects} {...actions} />)}
    </section>
    <section aria-label="Shipped" className="portfolio-workspace-column">
      <h3>Shipped</h3>
      {shipped.length === 0 && <p className="portfolio-workspace-muted">No observed releases or merges in this window.</p>}
      <MarkList marks={[...releases.slice(0, 1), ...individuals.slice(0, previewSize)]} compact {...actions} />
      {additional.length > 0 && <details>
        <summary>More releases and merges ({additional.length})</summary>
        <MarkList marks={additional} compact {...actions} />
      </details>}
      <MaintenanceMerges marks={merges.filter(isRoutine)} compact {...actions} />
    </section>
  </div>
}

function OpenWorkFeed({ project, mode, kind, asOf, onReloadProjects, reloadingProjects, ...actions }: {
  project: PortfolioProject; mode: Portfolio['mode']; kind: OpenWorkKind; asOf: number
  onReloadProjects: () => void; reloadingProjects: boolean
} & PinActions) {
  const [page, setPage] = useState<OpenWorkPage | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [request, setRequest] = useState<'idle' | 'loading' | 'failed' | 'cache-changed' | 'mode-changed'>('idle')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const label = feedLabels[kind].toLowerCase()
  const previews = project.repositories.flatMap((repo) => repo.open_work?.[kind].items ?? [])
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at) || right.id.localeCompare(left.id))
  const cachedItems = page?.items ?? previews
  const items = expanded ? cachedItems : cachedItems.slice(0, previewSize)
  const coverageFor = (repo: PortfolioProject['repositories'][number]) => page ? page.coverage[repo.id] : repo.open_work?.[kind].coverage
  const cachedCount = project.repositories.reduce((sum, repo) => sum + (coverageFor(repo)?.cached_count ?? 0), 0)

  async function loadMore() {
    if (controller.current) return
    if (page && request === 'idle' && (!expanded || page.next_cursor === null)) {
      setExpanded(!expanded)
      return
    }
    const current = new AbortController()
    controller.current = current
    setRequest('loading')
    try {
      const params = new URLSearchParams({ kind })
      if (page?.next_cursor) params.set('cursor', page.next_cursor)
      const response = await fetch(`${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(project.id)}/open-work?${params}`, {
        headers: modeHeaders(mode), signal: requestSignal(current.signal),
      })
      if (response.status === 412) {
        if (!current.signal.aborted) setRequest('mode-changed')
        return
      }
      if (!response.ok) throw new Error('Open work unavailable')
      const value: unknown = await response.json()
      if (current.signal.aborted) return
      const repositoryIds = new Set(project.repositories.map(({ id }) => id))
      if (!isOpenWorkPage(value, kind, repositoryIds)) throw new Error('Invalid open work')
      if (page && project.repositories.some(({ id }) => value.coverage[id].last_attempt_at !== page.coverage[id].last_attempt_at)) {
        setPage(null)
        setExpanded(false)
        setRequest('cache-changed')
        return
      }
      const merged = new Map(page?.items.map((item) => [item.id, item]))
      for (const item of value.items) merged.set(item.id, item)
      setPage({ ...value, items: [...merged.values()] })
      setExpanded(true)
      setRequest('idle')
    } catch {
      if (!current.signal.aborted) setRequest('failed')
    } finally {
      controller.current = null
    }
  }

  const moreLabel = request === 'loading' ? `Loading ${label}…` : request === 'failed' || request === 'mode-changed' ? `Retry ${label}`
    : !expanded ? `Show more ${label}` : page?.next_cursor ? `Load more ${label}` : `Show fewer ${label}`

  return <div className="portfolio-open-feed" role="group" aria-label={feedLabels[kind]}>
    {items.length > 0 && <ul className="portfolio-activity-list">{items.map((item) => <ActivityLine key={item.id}
      item={item} label={`${kind === 'issue' ? 'Issue' : item.draft ? 'Draft PR' : 'Open PR'} #${item.number}`}
      context={item.confirmed ? undefined : 'Previously seen'} compact {...actions} />)}</ul>}
    <ul className="portfolio-feed-notes">{project.repositories.map((repo) => <OpenWorkCoverageNote key={repo.id}
      kind={kind} coverage={coverageFor(repo)} asOf={asOf} repository={project.repositories.length > 1 ? repo.full_name : undefined} />)}</ul>
    {request === 'failed' && <p role="alert">Saved {label} could not be loaded.</p>}
    {request === 'cache-changed' && <p role="status">Saved {label} changed. Open the list again to see the latest results.</p>}
    {request === 'mode-changed' && <>
      <p role="alert">The portfolio mode changed. Reload projects to inspect open work.</p>
      <button type="button" disabled={reloadingProjects} onClick={onReloadProjects}>Reload projects</button>
    </>}
    {(page || cachedCount > previewSize) && <button className="portfolio-more" type="button"
      aria-disabled={request === 'loading'} onClick={() => void loadMore()}>{moreLabel}</button>}
  </div>
}
