import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { isProject, isRepository, parsePortfolio } from './data'
import { modeHeaders, requestSignal } from './requests'
import type { Portfolio, PortfolioPinMarker, PortfolioProject, PortfolioRepository } from './types'

type PortfolioState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; portfolio: Portfolio }
type InactiveState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; projects: PortfolioProject[] }
type Feedback = { kind: 'status' | 'error' | 'reload'; message: string }
type Operation = { kind: 'inactive' | 'reload' | 'save' } | { kind: 'refresh'; repositoryId: string }
type QueuedRefresh = { repositoryId: string; source: 'opening' | 'enrollment' }
export type RefreshNotice = { message: string; retryAt?: string }

type Change =
  | { kind: 'enroll'; name: string; repository: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'tracking'; id: string; tracked: boolean }

const staleAge = 24 * 60 * 60 * 1000

function repositoryRetryTime(repository: PortfolioRepository, notice?: RefreshNotice) {
  return Math.max(Date.parse(repository.retry_at ?? '') || 0, Date.parse(notice?.retryAt ?? '') || 0)
}

function retryAfter(response: Response) {
  const header = response.headers.get('Retry-After')
  if (!header || !/^\d+$/.test(header)) return undefined
  const time = new Date(Date.now() + Number(header) * 1000)
  return Number.isFinite(time.getTime()) ? time.toISOString() : undefined
}

async function readPortfolio(signal: AbortSignal, includeInactive = false) {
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
      message: 'This repository is already enrolled under another name. Find it in the timeline or under Inactive projects.',
    }
  }
  if (status === 404 && change.kind !== 'enroll') {
    return { kind: 'reload', message: 'This project is no longer available. Reload projects to see the current portfolio.' }
  }
  if (status === 422) {
    const message = change.kind === 'enroll' ? `${nameHelp} ${repositoryHelp}`
      : change.kind === 'rename' ? nameHelp
        : 'APEX rejected the tracking change. Reload projects before retrying.'
    return { kind: change.kind === 'tracking' ? 'reload' : 'error', message }
  }
  return {
    kind: 'reload',
    message: 'APEX could not confirm the change. Check that the backend is available and reload projects before retrying.',
  }
}

function savedMessage(change: Change, project: PortfolioProject | null) {
  if (change.kind === 'enroll') {
    return project?.tracked === false
      ? 'This project is inactive. Open Inactive projects to restore it.'
      : 'Project enrollment saved.'
  }
  if (change.kind === 'rename') return 'Project name saved.'
  return change.tracked ? 'Project restored.' : 'Project untracked.'
}

export function usePortfolio(refreshOnOpening: boolean) {
  const [state, setState] = useState<PortfolioState>({ phase: 'loading' })
  const [inactive, setInactive] = useState<InactiveState | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [pending, setPending] = useState<Operation | null>(null)
  const [refreshNotices, setRefreshNotices] = useState<Record<string, RefreshNotice | undefined>>({})
  const operation = useRef<AbortController | null>(null)
  const refreshQueue = useRef<QueuedRefresh[]>([])
  const pinProjectionVersion = useRef(0)
  const pinProjectVersions = useRef(new Map<string, number>())

  useEffect(() => {
    const controller = new AbortController()
    void readPortfolio(controller.signal).then(
      (portfolio) => {
        if (controller.signal.aborted) return
        if (refreshOnOpening && portfolio.mode === 'production') {
          refreshQueue.current = portfolio.projects.filter((project) => project.tracked).flatMap((project) =>
            project.repositories.map((repository) => ({ repositoryId: repository.id, source: 'opening' })))
        }
        setState({ phase: 'ready', portfolio })
      },
      () => {
        if (!controller.signal.aborted) setState({ phase: 'failed' })
      },
    )
    return () => {
      controller.abort()
      operation.current?.abort()
    }
  }, [refreshOnOpening])

  // A synchronous lock also covers submissions made before React renders disabled controls.
  async function run(kind: Operation, task: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPending(kind)
    try {
      await task(controller.signal)
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setPending(null)
    }
  }

  function openInactive(mode: Portfolio['mode']) {
    return run({ kind: 'inactive' }, async (signal) => {
      setInactive({ phase: 'loading' })
      try {
        const projects = await readInactive(signal, mode)
        setInactive(projects)
        if (!projects) {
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

  function applyPinMarker(mode: Portfolio['mode'], projectId: string, marker: PortfolioPinMarker, change: 'add' | 'remove') {
    pinProjectVersions.current.set(projectId, ++pinProjectionVersion.current)
    setState((current) => {
      if (current.phase !== 'ready' || current.portfolio.mode !== mode) return current
      const projects = current.portfolio.projects.map((project) => {
        if (project.id !== projectId) return project
        const exists = project.pin_markers.some((pin) => pin.id === marker.id)
        if (change === 'add') {
          return exists ? project : { ...project, pin_count: project.pin_count + 1, pin_markers: [...project.pin_markers, marker] }
        }
        return exists ? {
          ...project, pin_count: Math.max(0, project.pin_count - 1), pin_markers: project.pin_markers.filter((pin) => pin.id !== marker.id),
        } : project
      })
      return { phase: 'ready', portfolio: { ...current.portfolio, projects } }
    })
  }

  function publishPortfolio(portfolio: Portfolio, readVersion: number) {
    // A projection read can overlap a pin write. Keep confirmed markers for the affected rows.
    const changed = new Set(portfolio.projects.filter(({ id }) => (pinProjectVersions.current.get(id) ?? 0) > readVersion).map(({ id }) => id))
    setState((current) => {
      if (!changed.size || current.phase !== 'ready' || current.portfolio.mode !== portfolio.mode) return { phase: 'ready', portfolio }
      const projects = portfolio.projects.map((project) => {
        const saved = changed.has(project.id) && current.portfolio.projects.find(({ id }) => id === project.id)
        return saved ? { ...project, pin_count: saved.pin_count, pin_markers: saved.pin_markers } : project
      })
      return { phase: 'ready', portfolio: { ...portfolio, projects } }
    })
  }

  async function reload(signal: AbortSignal, saved?: string) {
    try {
      const readVersion = pinProjectionVersion.current
      const portfolio = await readPortfolio(signal)
      publishPortfolio(portfolio, readVersion)
      const modeChanged = state.phase === 'ready' && portfolio.mode !== state.portfolio.mode
      if (modeChanged) setRefreshNotices({})
      if (inactive) {
        if (modeChanged) {
          setInactive(null)
        } else {
          const projects = await readInactive(signal, portfolio.mode)
          setInactive(projects)
          if (!projects) throw new Error('Portfolio mode changed')
        }
      }
      setFeedback({ kind: 'status', message: saved ?? 'Projects reloaded.' })
    } catch {
      if (signal.aborted) return
      setFeedback({
        kind: 'reload',
        message: saved ? `${saved} The portfolio could not be fully reloaded.` : 'The portfolio could not be reloaded. Check that the APEX backend is available.',
      })
    }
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
    if (change.kind !== 'tracking' && (!change.name || [...change.name].length > 100)) {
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
        : change.kind === 'rename' ? { name: change.name } : { tracked: change.tracked }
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
        setFeedback(rejectedChange(change, response.status))
        return
      }
      const payload: unknown = await response.json().catch(() => null)
      if (signal.aborted) return
      onSaved?.()
      const project = isProject(payload) ? payload : null
      const message = savedMessage(change, project)
      if (displayedMode === 'production' && change.kind === 'enroll' && project?.tracked && project.repositories.length > 0 &&
          !state.portfolio.projects.some((current) => current.id === project.id)) {
        setState((current) => current.phase === 'ready' ? { phase: 'ready', portfolio: {
          ...current.portfolio, projects: [...current.portfolio.projects, project].sort((left, right) => left.order - right.order),
        } } : current)
        // The confirmed enrollment is safe to display while its first refresh runs.
        refreshQueue.current.unshift(...project.repositories.map((repository) => ({ repositoryId: repository.id, source: 'enrollment' as const })))
        setFeedback({ kind: 'status', message })
        return
      }
      // Remove a confirmed tracking change from its previous list even if the read fails.
      if (change.kind === 'tracking') {
        if (change.tracked) {
          setInactive((current) => current?.phase === 'ready'
            ? { ...current, projects: current.projects.filter((project) => project.id !== change.id) } : current)
        } else {
          setState((current) => current.phase === 'ready' ? {
            ...current, portfolio: { ...current.portfolio, projects: current.portfolio.projects.filter((project) => project.id !== change.id) },
          } : current)
        }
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

      let updated: PortfolioRepository
      try {
        const response = await fetch(`${API_ENDPOINTS.portfolio}/repositories/${encodeURIComponent(repositoryId)}/refresh`, {
          method: 'POST',
          headers: modeHeaders(mode),
          signal: requestSignal(signal, 30_000),
        })
        if (signal.aborted) return
        if (response.status === 429) {
          stopOpeningPass()
          showNotice({ message: 'Refresh is on cooldown.', retryAt: retryAfter(response) })
          return
        }
        if (response.status === 409) {
          showNotice({ message: 'A refresh is already in progress for this repository.' })
          return
        }
        if (response.status === 412 || response.status === 404) {
          setFeedback({ kind: 'reload', message: response.status === 412
            ? 'The portfolio mode changed. Reload projects before refreshing.'
            : 'This tracked repository is no longer available. Reload projects to see the current portfolio.' })
          return
        }
        if (!response.ok) throw new Error('Refresh unavailable')
        const result: unknown = await response.json()
        if (signal.aborted) return
        if (!isRepository(result) || result.id !== repositoryId) throw new Error('Invalid refresh result')
        updated = result
      } catch {
        if (!signal.aborted) showNotice({ message: 'APEX could not confirm the refresh. Check that the backend is available.' })
        return
      }

      if (updated.reason_code === 'rate_limited') stopOpeningPass()
      setState((current) => current.phase === 'ready' ? { phase: 'ready', portfolio: {
        ...current.portfolio,
        projects: current.portfolio.projects.map((project) => ({
          ...project,
          repositories: project.repositories.map((repo) => repo.id === repositoryId ? {
            ...updated,
            // The outcome updates coverage. The saved projection owns activity.
            latest_event_at: repo.latest_event_at,
            latest_event_title: repo.latest_event_title,
            latest_event_url: repo.latest_event_url,
          } : repo),
        })),
      } } : current)
      try {
        const readVersion = pinProjectionVersion.current
        const portfolio = await readPortfolio(signal)
        if (portfolio.mode === mode) {
          publishPortfolio(portfolio, readVersion)
        } else {
          setFeedback({ kind: 'reload', message: 'The portfolio mode changed. Reload projects before refreshing.' })
        }
      } catch {
        if (!signal.aborted) setFeedback({ kind: 'reload', message: 'The refresh result was saved. The timeline could not be reloaded.' })
      }
    })
  }

  const advanceQueue = useEffectEvent(() => {
    if (document.visibilityState !== 'visible' || state.phase !== 'ready' || state.portfolio.mode !== 'production' ||
        pending || operation.current || feedback?.kind === 'reload' || !refreshQueue.current.length) return
    const repositories = state.portfolio.projects.filter((project) => project.tracked).flatMap((project) => project.repositories)
    const now = Date.now()
    for (let queued = refreshQueue.current.shift(); queued; queued = refreshQueue.current.shift()) {
      const repository = repositories.find((repo) => repo.id === queued.repositoryId)
      if (!repository || repositoryRetryTime(repository, refreshNotices[repository.id]) > now) continue
      if (queued.source === 'opening' && repository.last_usable_at && Date.parse(repository.last_usable_at) >= now - staleAge) continue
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

  return { state, inactive, feedback, pending, refreshNotices, openInactive, closeInactive, reloadProjects, save, refresh, applyPinMarker }
}
