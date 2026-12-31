import { useEffect, useState } from 'react'
import { API_ENDPOINTS } from '../lib/api'
import { isStale, parsePortfolio } from './data'
import type { PortfolioRepository } from './types'
import { requestSignal } from './requests'

export function useSyncSummary(mode: string | undefined, revision = 0) {
  const [checkedAt, checked] = useState(0)
  const [repositories, set] = useState<PortfolioRepository[] | null>()
  useEffect(() => {
    const c = new AbortController()
    void fetch(API_ENDPOINTS.portfolio, { signal: requestSignal(c.signal), cache: 'no-store' })
      .then(async (r) => {
        const data = r.ok ? parsePortfolio(await r.json()) : null
        if (!c.signal.aborted) checked(Date.now())
        if (!c.signal.aborted)
          set(data && data.mode === mode ? data.projects.flatMap((p) => p.repositories) : null)
      })
      .catch(() => {
        if (!c.signal.aborted) set(null)
      })
    return () => c.abort()
  }, [mode, revision])
  const issues = repositories?.filter(
    (r) => r.status !== 'complete' || !r.last_usable_at || isStale(r.last_usable_at, checkedAt),
  ).length
  const status =
    repositories === undefined
      ? 'Checking…'
      : !repositories
        ? 'Unknown'
        : !repositories.length
          ? 'None linked'
          : issues
            ? issues + ' to check'
            : 'Complete'
  return { repositories, issues, status, checkedAt }
}
