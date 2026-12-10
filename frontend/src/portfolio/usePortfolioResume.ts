import { useLayoutEffect, useRef, useState } from 'react'

import { isResume } from './data'
import { modeHeaders, portfolioResumeUrl, requestSignal } from './requests'
import type { Portfolio, PortfolioProject, PortfolioResumeEntry } from './types'

type ResumeRead = {
  eligibility: string
  projects: PortfolioResumeEntry[]
  failure: 'unavailable' | 'mode-changed' | null
}

export function usePortfolioResume(mode: Portfolio['mode'], projects: PortfolioProject[], projectionRevision: number) {
  const activeIds = projects.filter(({ tracked, focus }) => tracked && focus === 'active').map(({ id }) => id)
  const eligibility = JSON.stringify(activeIds)
  const enabled = activeIds.length > 0
  const [read, setRead] = useState<ResumeRead | null>(null)
  const [attempt, setAttempt] = useState(0)
  const inFlight = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    inFlight.current = controller
    const signal = requestSignal(controller.signal)
    void (async () => {
      try {
        const response = await fetch(portfolioResumeUrl, { headers: modeHeaders(mode), signal })
        if (controller.signal.aborted) return
        if (response.status === 412) {
          setRead({ eligibility, projects: [], failure: 'mode-changed' })
          return
        }
        if (!response.ok) throw new Error('Resume unavailable')
        const value: unknown = await response.json()
        signal.throwIfAborted()
        if (!isResume(value)) throw new Error('Invalid Resume response')
        setRead({ eligibility, projects: value.projects, failure: null })
      } catch {
        if (!controller.signal.aborted) setRead({ eligibility, projects: [], failure: 'unavailable' })
      }
    })()
    return () => controller.abort()
  }, [mode, enabled, eligibility, projectionRevision, attempt])

  function reload(projectId?: string) {
    inFlight.current?.abort()
    if (projectId) setRead((current) => current && {
      ...current, projects: current.projects.filter((entry) => entry.project_id !== projectId),
    })
    setAttempt((value) => value + 1)
  }

  const current = read?.eligibility === eligibility ? read : null
  return {
    entries: current?.projects.filter(({ project_id }) => activeIds.includes(project_id)) ?? [],
    failure: current?.failure ?? null,
    reload,
  }
}
