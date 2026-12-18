import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

import { isResume } from './data'
import { modeHeaders, portfolioResumeUrl, requestSignal } from './requests'
import type { Portfolio, PortfolioPin, PortfolioProject, PortfolioResumeEntry } from './types'
import { ProjectModeConflict } from './useProjectSnapshot'

type ResumeRead = {
  projects: PortfolioResumeEntry[]
  failure: 'unavailable' | 'mode-changed' | null
}

type ResumeState = ResumeRead & { eligibility: string; attempt: number }

function invalidate(state: ResumeState, projectId?: string): ResumeState {
  return {
    ...state,
    projects: projectId ? state.projects.filter((entry) => entry.project_id !== projectId) : state.projects,
    attempt: state.attempt + 1,
  }
}

export function usePortfolioResume(mode: Portfolio['mode'], projects: PortfolioProject[], projectionRevision: number, visible = true) {
  const modeConflict = useContext(ProjectModeConflict)
  const reportConflict = useEffectEvent(() => modeConflict?.())
  const activeIds = projects.filter(({ tracked, focus }) => tracked && focus === 'active').map(({ id }) => id)
  const eligibility = JSON.stringify(activeIds)
  const enabled = visible && activeIds.length > 0
  const [state, setState] = useState<ResumeState>({ eligibility, projects: [], failure: null, attempt: 0 })
  const committedActiveIds = useRef(activeIds)

  if (state.eligibility !== eligibility) {
    // Drop entries and retire the old request even if the same projects become eligible again.
    setState({
      eligibility, attempt: state.attempt + 1, failure: null,
      projects: state.projects.filter(({ project_id }) => activeIds.includes(project_id)),
    })
  }

  useLayoutEffect(() => { committedActiveIds.current = activeIds })

  const { attempt } = state
  useLayoutEffect(() => {
    if (!enabled) return
    const eligibleIds = committedActiveIds.current
    const controller = new AbortController()
    const signal = requestSignal(controller.signal)
    const publish = (read: ResumeRead) => {
      setState((current) => current.attempt === attempt ? { ...current, ...read } : current)
    }
    void (async () => {
      try {
        const response = await fetch(portfolioResumeUrl, { headers: modeHeaders(mode), signal })
        if (controller.signal.aborted) return
        if (response.status === 412) {
          reportConflict()
          publish({ projects: [], failure: 'mode-changed' })
          return
        }
        if (!response.ok) throw new Error('Resume unavailable')
        const value: unknown = await response.json()
        signal.throwIfAborted()
        if (!isResume(value)) throw new Error('Invalid Resume response')
        publish({ projects: value.projects.filter(({ project_id }) => eligibleIds.includes(project_id)), failure: null })
      } catch {
        if (!controller.signal.aborted) publish({ projects: [], failure: 'unavailable' })
      }
    })()
    return () => controller.abort()
  }, [mode, enabled, projectionRevision, attempt])

  function reload(projectId?: string) {
    setState((current) => invalidate(current, projectId))
  }

  function observePin(projectId: string, pinId: string, pin: PortfolioPin | null, previous?: PortfolioPin) {
    if (!committedActiveIds.current.includes(projectId)) return
    setState((current) => {
      const leader = current.projects.find((entry) => entry.project_id === projectId)?.pin
      // The exact read may finish before Resume publishes for the new eligibility.
      const known = leader?.id === pinId && leader.revision >= (previous?.revision ?? 0) ? leader : previous
      if (!known || (pin && pin.revision <= known.revision) || (known.status !== 'next_up' && pin?.status !== 'next_up')) return current
      // Any changed Next up pin can affect the count or lead the queue.
      return invalidate(current, projectId)
    })
  }

  return {
    entries: state.projects,
    failure: state.failure,
    reload,
    observePin,
  }
}
