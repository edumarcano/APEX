import { useLayoutEffect, useRef, useState } from 'react'

import { isResume } from './data'
import { modeHeaders, portfolioResumeUrl, requestSignal } from './requests'
import type { Portfolio, PortfolioPin, PortfolioProject, PortfolioResumeEntry } from './types'

type ResumeRead = {
  eligibility: string
  projects: PortfolioResumeEntry[]
  failure: 'unavailable' | 'mode-changed' | null
}

type ResumeState = { read: ResumeRead | null; attempt: number }

function invalidate(state: ResumeState, projectId?: string): ResumeState {
  const { read, attempt } = state
  return {
    read: projectId && read ? { ...read, projects: read.projects.filter((entry) => entry.project_id !== projectId) } : read,
    attempt: attempt + 1,
  }
}

export function usePortfolioResume(mode: Portfolio['mode'], projects: PortfolioProject[], projectionRevision: number) {
  const activeIds = projects.filter(({ tracked, focus }) => tracked && focus === 'active').map(({ id }) => id)
  const eligibility = JSON.stringify(activeIds)
  const enabled = activeIds.length > 0
  const [{ read, attempt }, setState] = useState<ResumeState>({ read: null, attempt: 0 })
  const committedActiveIds = useRef(activeIds)

  useLayoutEffect(() => { committedActiveIds.current = activeIds })

  useLayoutEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const signal = requestSignal(controller.signal)
    const publish = (read: ResumeRead) => {
      setState((current) => current.attempt === attempt ? { ...current, read } : current)
    }
    void (async () => {
      try {
        const response = await fetch(portfolioResumeUrl, { headers: modeHeaders(mode), signal })
        if (controller.signal.aborted) return
        if (response.status === 412) {
          publish({ eligibility, projects: [], failure: 'mode-changed' })
          return
        }
        if (!response.ok) throw new Error('Resume unavailable')
        const value: unknown = await response.json()
        signal.throwIfAborted()
        if (!isResume(value)) throw new Error('Invalid Resume response')
        publish({ eligibility, projects: value.projects, failure: null })
      } catch {
        if (!controller.signal.aborted) publish({ eligibility, projects: [], failure: 'unavailable' })
      }
    })()
    return () => controller.abort()
  }, [mode, enabled, eligibility, projectionRevision, attempt])

  function reload(projectId?: string) {
    setState((current) => invalidate(current, projectId))
  }

  function observePin(projectId: string, pinId: string, pin: PortfolioPin | null, previous?: PortfolioPin) {
    if (!committedActiveIds.current.includes(projectId)) return
    setState((current) => {
      const leader = current.read?.projects.find((entry) => entry.project_id === projectId)?.pin
      // The exact read may finish before Resume publishes for the new eligibility.
      const known = leader?.id === pinId && leader.revision >= (previous?.revision ?? 0) ? leader : previous
      if (!known || (pin && pin.revision <= known.revision) || (known.status !== 'next_up' && pin?.status !== 'next_up')) return current
      // Any changed Next up pin can affect the count or lead the queue.
      return invalidate(current, projectId)
    })
  }

  return {
    entries: read?.projects.filter(({ project_id }) => activeIds.includes(project_id)) ?? [],
    failure: read?.eligibility === eligibility ? read.failure : null,
    reload,
    observePin,
  }
}
