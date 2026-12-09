import { useEffect, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { isProject, parsePortfolio } from './data'
import type { Portfolio, PortfolioProject } from './types'

type PortfolioState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; portfolio: Portfolio }
type InactiveState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; projects: PortfolioProject[] }
type Feedback = { kind: 'status' | 'error' | 'reload'; message: string }
type Operation = 'inactive' | 'reload' | 'save'

type Change =
  | { kind: 'enroll'; name: string; repository: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'tracking'; id: string; tracked: boolean }

function requestSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(10_000)])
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

export function usePortfolio() {
  const [state, setState] = useState<PortfolioState>({ phase: 'loading' })
  const [inactive, setInactive] = useState<InactiveState | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [pending, setPending] = useState<Operation | null>(null)
  const operation = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void readPortfolio(controller.signal).then(
      (portfolio) => {
        if (!controller.signal.aborted) setState({ phase: 'ready', portfolio })
      },
      () => {
        if (!controller.signal.aborted) setState({ phase: 'failed' })
      },
    )
    return () => {
      controller.abort()
      operation.current?.abort()
    }
  }, [])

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
    return run('inactive', async (signal) => {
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

  async function reload(signal: AbortSignal, saved?: string) {
    try {
      const portfolio = await readPortfolio(signal)
      setState({ phase: 'ready', portfolio })
      if (inactive) {
        if (state.phase === 'ready' && portfolio.mode !== state.portfolio.mode) {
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
    return run('reload', (signal) => reload(signal))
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
    return run('save', async (signal) => {
      setFeedback(null)
      const endpoint = `${API_ENDPOINTS.portfolio}/projects`
      const url = change.kind === 'enroll' ? endpoint : `${endpoint}/${encodeURIComponent(change.id)}`
      const body = change.kind === 'enroll' ? { name: change.name, repository: change.repository }
        : change.kind === 'rename' ? { name: change.name } : { tracked: change.tracked }
      let response: Response
      try {
        response = await fetch(url, {
          method: change.kind === 'enroll' ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-APEX-Portfolio-Mode': displayedMode },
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
      await reload(signal, savedMessage(change, isProject(payload) ? payload : null))
    })
  }

  return { state, inactive, feedback, pending, openInactive, closeInactive, reloadProjects, save }
}
