import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { isProject, isRepository, isStale, matchesRepositoryLinks, mergeRepositoryLinks, parsePortfolio, repositoryLink, sameRepositoryLink } from './data'
import { githubRequestDeadline, modeHeaders, requestSignal } from './requests'
import { openWorkKinds } from './types'
import type { CollectionCoverage, Portfolio, PortfolioPinMarker, PortfolioProject, PortfolioRepository, ProjectFocus, RepositoryLinks } from './types'

type PortfolioState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; portfolio: Portfolio }
type InactiveState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; projects: PortfolioProject[] }
type Feedback = { kind: 'status' | 'error' | 'reload'; message: string }
type Operation = { kind: 'inactive' | 'reload' | 'save' } | { kind: 'refresh'; repositoryId: string }
type QueuedRefresh = { repositoryId: string; source: 'opening' | 'enrollment' }
export type RefreshNotice = { message: string; retryAt?: string }
type PinMarkerChange = {
  mode: Portfolio['mode']; projectId: string; marker: PortfolioPinMarker; kind: 'add' | 'remove'
}
type ProjectionChange = (portfolio: Portfolio) => Portfolio

type Change =
  | { kind: 'enroll'; name: string; repository: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'tracking'; id: string; tracked: boolean }
  | { kind: 'focus'; id: string; focus: ProjectFocus }

function repositoryRetryTime(repository: PortfolioRepository, notice?: RefreshNotice) {
  return Math.max(Date.parse(repository.retry_at ?? '') || 0, Date.parse(notice?.retryAt ?? '') || 0)
}

function feedDue(coverage: CollectionCoverage, now: number) {
  return (!coverage.last_usable_at || isStale(coverage.last_usable_at, now)) &&
    (Date.parse(coverage.retry_at ?? '') || 0) <= now
}

export function repositoryDue(repository: PortfolioRepository, now: number) {
  const openWork = repository.open_work
  return feedDue(repository, now) || (openWork && openWorkKinds.some((kind) => feedDue(openWork[kind].coverage, now)))
}

function retryAfter(response: Response) {
  const header = response.headers.get('Retry-After')
  if (!header || !/^\d+$/.test(header)) return undefined
  const time = new Date(Date.now() + Number(header) * 1000)
  return Number.isFinite(time.getTime()) ? time.toISOString() : undefined
}

export async function readPortfolio(signal: AbortSignal, includeInactive = false) {
  const url = includeInactive ? `${API_ENDPOINTS.portfolio}?include_inactive=true` : API_ENDPOINTS.portfolio
  const response = await fetch(url, { signal: requestSignal(signal) })
  if (!response.ok) throw new Error('Portfolio unavailable')
  const portfolio = parsePortfolio(await response.json())
  if (!portfolio) throw new Error('Invalid portfolio')
  signal.throwIfAborted()
  return portfolio
}

async function readInactive(signal: AbortSignal, mode: Portfolio['mode']): Promise<InactiveState | null> {
  const portfolio = await readPortfolio(signal, true)
  if (portfolio.mode !== mode) return null
  return { phase: 'ready', projects: portfolio.projects.filter((project) => !project.tracked) }
}

const nameHelp = 'Enter a display name of 1 to 100 characters.'
const repositoryHelp = 'Enter a GitHub repository as owner/repo.'

function rejectedChange(change: Change, status: number): Feedback {
  if (status === 412) {
    return { kind: 'reload', message: 'The portfolio mode changed. Reload projects before saving.' }
  }
  if (status === 409 && change.kind === 'enroll') {
    return {
      kind: 'error',
      message: 'This repository is already enrolled under another name. Find it under Tracked projects or Restore untracked projects.',
    }
  }
  if (status === 404 && change.kind !== 'enroll') {
    return { kind: 'reload', message: 'This project is no longer available. Reload projects to see the current portfolio.' }
  }
  if (status === 422) {
    if (change.kind === 'enroll') return { kind: 'error', message: `${nameHelp} ${repositoryHelp}` }
    if (change.kind === 'rename') return { kind: 'error', message: nameHelp }
    return { kind: 'reload', message: 'APEX rejected the project change. Reload projects before retrying.' }
  }
  return {
    kind: 'reload',
    message: 'APEX could not confirm the change. Check that the backend is available and reload projects before retrying.',
  }
}

function savedMessage(change: Change, project: PortfolioProject | null) {
  if (change.kind === 'enroll') {
    return project?.tracked === false
      ? 'This project is inactive. Open Restore untracked projects to restore it.'
      : 'Project enrollment saved.'
  }
  if (change.kind === 'rename') return 'Project name saved.'
  if (change.kind === 'focus') return change.focus === 'paused' ? 'Project paused.' : 'Project set to active.'
  return change.tracked ? 'Project restored.' : 'Project untracked.'
}

function withPinMarker(portfolio: Portfolio, { mode, projectId, marker, kind }: PinMarkerChange): Portfolio {
  if (portfolio.mode !== mode) return portfolio
  const projects = portfolio.projects.map((project) => {
    if (project.id !== projectId) return project
    const exists = project.pin_markers.some((pin) => pin.id === marker.id)
    if (kind === 'add') {
      return exists ? project : { ...project, pin_count: project.pin_count + 1, pin_markers: [...project.pin_markers, marker] }
    }
    return exists ? {
      ...project, pin_count: Math.max(0, project.pin_count - 1), pin_markers: project.pin_markers.filter((pin) => pin.id !== marker.id),
    } : project
  })
  return { ...portfolio, projects }
}

export function usePortfolio({ enabled = true, refreshOnOpen = true, expectedMode, onUntrack, onModeConflict }: {
  enabled?: boolean
  refreshOnOpen?: boolean
  expectedMode?: Portfolio['mode']
  onModeConflict?: () => void
  onUntrack?: (projectId: string) => void
} = {}) {
  const [state, setState] = useState<PortfolioState>({ phase: 'loading' })
  const [initialAttempt, setInitialAttempt] = useState(0)
  const [managementRevision, setManagementRevision] = useState(0)
  const [projectionRevision, setProjectionRevision] = useState(0)
  const [lastSuccessfulReload, setLastSuccessfulReload] = useState(0)
  const [inactive, setInactive] = useState<InactiveState | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [pending, setPending] = useState<Operation | null>(null)
  const [refreshNotices, setRefreshNotices] = useState<Record<string, RefreshNotice | undefined>>({})
  const [repositoryLinksByMode, setRepositoryLinksByMode] = useState<Partial<Record<Portfolio['mode'], RepositoryLinks>>>({})
  const linkObservations = useRef(repositoryLinksByMode)
  const projectionMode = useRef<Portfolio['mode'] | undefined>(undefined)
  const operation = useRef<AbortController | null>(null)
  const reloadAttempt = useRef(0)
  const refreshQueue = useRef<QueuedRefresh[]>([])
  const openingScheduled = useRef(false)
  const changesDuringRead = useRef<ProjectionChange[] | null>(null)

  const initialModeConflict = useEffectEvent(() => onModeConflict?.())

  const recordRepositoryLinks = useCallback((mode: Portfolio['mode'], observed: RepositoryLinks) => {
    const previous = linkObservations.current[mode] ?? {}
    const latest = mergeRepositoryLinks(previous, observed)
    if (latest !== previous) {
      linkObservations.current = { ...linkObservations.current, [mode]: latest }
      setRepositoryLinksByMode(linkObservations.current)
    }
    return latest
  }, [])

  const recordProjectionLinks = useCallback((mode: Portfolio['mode'], repositories: PortfolioRepository[]) => {
    recordRepositoryLinks(mode, Object.fromEntries(repositories.map((repo) => [repo.id, repositoryLink(repo)])))
  }, [recordRepositoryLinks])

  function observeOpenWorkLinks(mode: Portfolio['mode'], observed: RepositoryLinks) {
    return projectionMode.current === mode && matchesRepositoryLinks(observed, recordRepositoryLinks(mode, observed))
  }

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void readPortfolio(controller.signal).then(
      (portfolio) => {
        if (controller.signal.aborted) return
        if (expectedMode && expectedMode !== portfolio.mode) {
          initialModeConflict()
          return
        }
        if (refreshOnOpen && !openingScheduled.current && portfolio.mode === 'production') {
          openingScheduled.current = true
          refreshQueue.current = portfolio.projects.filter((project) => project.tracked).flatMap((project) =>
            project.repositories.map((repository) => ({ repositoryId: repository.id, source: 'opening' })))
        }
        recordProjectionLinks(portfolio.mode, portfolio.projects.flatMap(({ repositories }) => repositories))
        projectionMode.current = portfolio.mode
        setPending(null)
        setInactive(null)
        setFeedback(null)
        setRefreshNotices({})
        setState({ phase: 'ready', portfolio })
      },
      () => {
        if (!controller.signal.aborted) setState({ phase: 'failed' })
      },
    )
    return () => {
      controller.abort()
      operation.current?.abort()
      operation.current = null
      projectionMode.current = undefined
      refreshQueue.current = []
    }
  }, [enabled, expectedMode, initialAttempt, recordProjectionLinks, refreshOnOpen])

  function retryInitialRead() {
    setState({ phase: 'loading' })
    setInitialAttempt((value) => value + 1)
  }

  // A synchronous lock also covers submissions made before React renders disabled controls.
  async function run(kind: Operation, task: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPending(kind)
    try {
      await task(controller.signal)
    } finally {
      if (operation.current === controller) {
        operation.current = null
        if (!controller.signal.aborted) setPending(null)
      }
    }
  }

  function openInactive(mode: Portfolio['mode']) {
    return run({ kind: 'inactive' }, async (signal) => {
      setInactive({ phase: 'loading' })
      try {
        const projects = await readInactive(signal, mode)
        setInactive(projects)
        if (!projects) {
          if (onModeConflict) return onModeConflict()
          setFeedback({ kind: 'reload', message: 'The portfolio mode changed. Reload projects to see the current portfolio.' })
        }
      } catch {
        if (!signal.aborted) setInactive({ phase: 'failed' })
      }
    })
  }

  function closeInactive() {
    if (!operation.current) setInactive(null)
  }

  function applyProjectionChange(change: ProjectionChange) {
    changesDuringRead.current?.push(change)
    setState((current) => current.phase === 'ready' ? { phase: 'ready', portfolio: change(current.portfolio) } : current)
  }

  function applyPinMarker(mode: Portfolio['mode'], projectId: string, marker: PortfolioPinMarker, kind: PinMarkerChange['kind']) {
    applyProjectionChange((portfolio) => withPinMarker(portfolio, { mode, projectId, marker, kind }))
  }

  function applyAcknowledgements(mode: Portfolio['mode'], projectId: string, ids: ReadonlySet<string>) {
    if (projectionMode.current !== mode) return false
    if (ids.size) applyProjectionChange((portfolio) => portfolio.mode !== mode ? portfolio : {
      ...portfolio, projects: portfolio.projects.map((project) => project.id !== projectId ? project : {
        ...project, has_caught_up: true,
        items: project.items.map((item) => ids.has(item.id) && !item.acknowledged ? { ...item, acknowledged: true } : item),
      }),
    })
    return true
  }

  async function readAndPublishPortfolio(signal: AbortSignal, expectedMode?: Portfolio['mode']) {
    const changes: ProjectionChange[] = []
    changesDuringRead.current = changes
    try {
      const portfolio = await readPortfolio(signal)
      if (expectedMode === undefined || expectedMode === portfolio.mode) {
        recordProjectionLinks(portfolio.mode, portfolio.projects.flatMap(({ repositories }) => repositories))
        projectionMode.current = portfolio.mode
        // A read can return a snapshot taken before a concurrent local write was confirmed.
        setState({ phase: 'ready', portfolio: changes.reduce((current, change) => change(current), portfolio) })
        setProjectionRevision((value) => value + 1)
      }
      return portfolio
    } finally {
      if (changesDuringRead.current === changes) changesDuringRead.current = null
    }
  }

  async function reload(signal: AbortSignal, saved?: string, announce = true) {
    const attempt = ++reloadAttempt.current
    try {
      const portfolio = await readAndPublishPortfolio(signal)
      const modeChanged = state.phase === 'ready' && portfolio.mode !== state.portfolio.mode
      if (modeChanged && onModeConflict) return onModeConflict()
      if (modeChanged) setRefreshNotices({})
      if (inactive) {
        if (modeChanged) {
          setInactive(null)
        } else {
          const projects = await readInactive(signal, portfolio.mode)
          setInactive(projects)
          if (!projects && onModeConflict) return onModeConflict()
          if (!projects) throw new Error('Portfolio mode changed')
        }
      }
      setLastSuccessfulReload(attempt)
      if (announce || feedback?.kind === 'reload') setFeedback({ kind: 'status', message: saved ?? 'Projects reloaded.' })
    } catch {
      if (signal.aborted) return
      setFeedback({
        kind: 'reload',
        message: saved ? `${saved} The portfolio could not be fully reloaded.` : 'The portfolio could not be reloaded. Check that the APEX backend is available.',
      })
    }
  }

  function syncProjection() {
    if (state.phase === 'ready') void run({ kind: 'reload' }, (signal) => reload(signal, undefined, false))
  }

  function getReloadAttempt() {
    return reloadAttempt.current
  }

  function reloadProjects() {
    return run({ kind: 'reload' }, (signal) => {
      refreshQueue.current = []
      return reload(signal)
    })
  }

  function save(change: Change, onSaved?: () => void) {
    if (state.phase !== 'ready' || feedback?.kind === 'reload') return
    if (operation.current) return
    if ('name' in change && (!change.name || [...change.name].length > 100)) {
      setFeedback({ kind: 'error', message: nameHelp })
      return
    }
    if (change.kind === 'enroll' && !change.repository) {
      setFeedback({ kind: 'error', message: repositoryHelp })
      return
    }
    const displayedMode = state.portfolio.mode
    return run({ kind: 'save' }, async (signal) => {
      setFeedback(null)
      const endpoint = `${API_ENDPOINTS.portfolio}/projects`
      const url = change.kind === 'enroll' ? endpoint : `${endpoint}/${encodeURIComponent(change.id)}`
      const body = change.kind === 'enroll' ? { name: change.name, repository: change.repository }
        : change.kind === 'rename' ? { name: change.name }
          : change.kind === 'focus' ? { focus: change.focus } : { tracked: change.tracked }
      let response: Response
      try {
        response = await fetch(url, {
          method: change.kind === 'enroll' ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json', ...modeHeaders(displayedMode) },
          body: JSON.stringify(body),
          signal: requestSignal(signal),
        })
      } catch {
        if (!signal.aborted) setFeedback(rejectedChange(change, 0))
        return
      }
      if (signal.aborted) return
      if (!response.ok) {
        if (response.status === 412 && onModeConflict) return onModeConflict()
        setFeedback(rejectedChange(change, response.status))
        return
      }
      if (change.kind === 'tracking' && !change.tracked) onUntrack?.(change.id)
      const payload: unknown = await response.json().catch(() => null)
      if (signal.aborted) return
      setManagementRevision(value => value + 1)
      onSaved?.()
      const project = isProject(payload) ? payload : null
      const message = savedMessage(change, project)
      // Remove confirmed restorations from the inactive list even if the read fails.
      const restoredId = change.kind === 'tracking' && change.tracked ? change.id
        : change.kind === 'enroll' && project?.tracked ? project.id : null
      if (restoredId) {
        setInactive((current) => current?.phase === 'ready'
          ? { ...current, projects: current.projects.filter((project) => project.id !== restoredId) } : current)
      }
      if (displayedMode === 'production' && change.kind === 'enroll' && project?.tracked && project.repositories.length > 0 &&
          !state.portfolio.projects.some((current) => current.id === project.id)) {
        recordProjectionLinks(displayedMode, project.repositories)
        setState((current) => current.phase === 'ready' ? { phase: 'ready', portfolio: {
          ...current.portfolio, projects: [...current.portfolio.projects, project].sort((left, right) => left.order - right.order),
        } } : current)
        // The confirmed enrollment is safe to display while its first refresh runs.
        refreshQueue.current.unshift(...project.repositories.map((repository) => ({ repositoryId: repository.id, source: 'enrollment' as const })))
        setFeedback({ kind: 'status', message })
        return
      }
      // Remove confirmed untracks from the timeline even if the read fails.
      if (change.kind === 'tracking' && !change.tracked) {
        setState((current) => current.phase === 'ready' ? {
          ...current, portfolio: { ...current.portfolio, projects: current.portfolio.projects.filter((project) => project.id !== change.id) },
        } : current)
      }
      if (change.kind === 'focus' && project?.id === change.id && project.focus === change.focus) {
        setState((current) => current.phase === 'ready' ? {
          ...current, portfolio: { ...current.portfolio, projects: current.portfolio.projects.map((entry) =>
            entry.id === project.id ? { ...entry, focus: project.focus } : entry) },
        } : current)
      }
      await reload(signal, message)
    })
  }

  function refresh(repository: PortfolioRepository) {
    if (state.phase !== 'ready' || state.portfolio.mode !== 'production' || feedback?.kind === 'reload') return
    if (operation.current) return
    if (repositoryRetryTime(repository, refreshNotices[repository.id]) > Date.now()) {
      setRefreshNotices((current) => ({
        ...current, [repository.id]: { ...current[repository.id], message: 'Refresh is on cooldown.' },
      }))
      return
    }
    return run({ kind: 'refresh', repositoryId: repository.id }, async (signal) => {
      const repositoryId = repository.id
      const mode = state.portfolio.mode
      const showNotice = (notice?: RefreshNotice) => setRefreshNotices((current) => ({ ...current, [repositoryId]: notice }))
      const stopOpeningPass = () => {
        refreshQueue.current = refreshQueue.current.filter(({ source }) => source !== 'opening')
      }
      refreshQueue.current = refreshQueue.current.filter((queued) => queued.repositoryId !== repositoryId)
      showNotice()

      let updated: PortfolioRepository | undefined
      try {
        const response = await fetch(`${API_ENDPOINTS.portfolio}/repositories/${encodeURIComponent(repositoryId)}/refresh`, {
          method: 'POST',
          headers: modeHeaders(mode),
          signal: requestSignal(signal, githubRequestDeadline),
        })
        if (signal.aborted) return
        if (response.status === 429) {
          const result: unknown = await response.json().catch(() => null)
          if (signal.aborted) return
          if (!(result && typeof result === 'object' && 'scope' in result && result.scope === 'repository')) {
            stopOpeningPass()
          }
          showNotice({ message: 'Refresh is on cooldown.', retryAt: retryAfter(response) })
        } else if (response.status === 409) {
          showNotice({ message: 'A refresh is already in progress for this repository.' })
          return
        } else if (response.status === 412 || response.status === 404) {
          if (response.status === 412 && onModeConflict) return onModeConflict()
          setFeedback({ kind: 'reload', message: response.status === 412
            ? 'The portfolio mode changed. Reload projects before refreshing.'
            : 'This tracked repository is no longer available. Reload projects to see the current portfolio.' })
          return
        } else {
          if (!response.ok) throw new Error('Refresh unavailable')
          const result: unknown = await response.json()
          if (signal.aborted) return
          if (!isRepository(result) || result.id !== repositoryId) throw new Error('Invalid refresh result')
          updated = result
        }
      } catch {
        if (!signal.aborted) showNotice({ message: 'APEX could not confirm the refresh. Check that the backend is available.' })
        return
      }

      if (updated) {
        const outcome = updated
        recordProjectionLinks(mode, [outcome])
        if (outcome.reason_code === 'rate_limited' ||
            Object.values(outcome.open_work ?? {}).some(({ coverage }) => coverage.reason_code === 'rate_limited')) {
          stopOpeningPass()
        }
        setState((current) => current.phase === 'ready' ? { phase: 'ready', portfolio: {
          ...current.portfolio,
          projects: current.portfolio.projects.map((project) => ({
            ...project,
            repositories: project.repositories.map((repo) => repo.id === repositoryId ? {
              ...outcome,
              // Keep saved evidence until the projection returns, but drop stale links.
              latest_event_at: repo.latest_event_at,
              latest_event_title: repo.latest_event_title,
              latest_event_url: sameRepositoryLink(repositoryLink(outcome), repositoryLink(repo)) ? repo.latest_event_url : null,
            } : repo),
            items: sameRepositoryLink(repositoryLink(outcome), repositoryLink(repository)) ? project.items : project.items.map((item) =>
              item.repository_id === repositoryId ? { ...item, url: null } : item),
          })),
        } } : current)
      }
      try {
        const portfolio = await readAndPublishPortfolio(signal, mode)
        if (portfolio.mode !== mode) {
          if (onModeConflict) return onModeConflict()
          setFeedback({ kind: 'reload', message: 'The portfolio mode changed. Reload projects before refreshing.' })
        }
      } catch {
        if (!signal.aborted && updated) {
          setProjectionRevision(value => value + 1)
          setFeedback({ kind: 'reload', message: 'The refresh result was saved. The portfolio could not be reloaded.' })
        }
      }
    })
  }

  const advanceQueue = useEffectEvent(() => {
    if (document.visibilityState !== 'visible' || state.phase !== 'ready' || state.portfolio.mode !== 'production' ||
        !enabled || (expectedMode !== undefined && expectedMode !== state.portfolio.mode) ||
        pending || operation.current || feedback?.kind === 'reload' || !refreshQueue.current.length) return
    const repositories = state.portfolio.projects.filter((project) => project.tracked).flatMap((project) => project.repositories)
    const now = Date.now()
    for (let queued = refreshQueue.current.shift(); queued; queued = refreshQueue.current.shift()) {
      const repository = repositories.find((repo) => repo.id === queued.repositoryId)
      if (!repository || repositoryRetryTime(repository, refreshNotices[repository.id]) > now) continue
      if (queued.source === 'opening' && !repositoryDue(repository, now)) continue
      void refresh(repository)
      break
    }
  })

  useEffect(() => {
    const advance = () => advanceQueue()
    advance()
    document.addEventListener('visibilitychange', advance)
    return () => document.removeEventListener('visibilitychange', advance)
  })

  const repositoryLinks = state.phase === 'ready' ? repositoryLinksByMode[state.portfolio.mode] ?? {} : {}
  return { state, projectionRevision, inactive, feedback, pending, refreshNotices, repositoryLinks, observeOpenWorkLinks,
    managementRevision, repositoryLinksByMode, recordRepositoryLinks, retryInitialRead, syncProjection,
    openInactive, closeInactive, reloadProjects, getReloadAttempt, lastSuccessfulReload, save, refresh, applyPinMarker, applyAcknowledgements }
}
