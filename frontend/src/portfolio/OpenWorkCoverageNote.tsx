import { feedLabels, isStale } from './data'
import { LocalTime } from './PortfolioTime'
import type { OpenWorkCoverage, OpenWorkKind } from './types'

export function OpenWorkCoverageNote({ kind, coverage, asOf, showComplete = false, repository }: {
  kind: OpenWorkKind; coverage?: OpenWorkCoverage; asOf: number; showComplete?: boolean; repository?: string
}) {
  const status = coverage?.status ?? 'never_checked'
  const lastUsable = coverage?.last_usable_at
  const stale = lastUsable && isStale(lastUsable, asOf)
  let message: string
  if (!coverage || status === 'never_checked') {
    message = 'Never checked. Open work is unknown.'
  } else if (status === 'failed') {
    message = coverage.cached_count ? 'Check failed. Showing saved items' : 'Check failed. Open work is unknown.'
  } else if (status === 'partial') {
    message = `Partial coverage. ${coverage.confirmed_count} confirmed${coverage.cached_count > coverage.confirmed_count
      ? `, ${coverage.cached_count - coverage.confirmed_count} previously seen` : ''}.`
  } else if (!coverage.cached_count) {
    message = stale ? 'Stale check found no open items' : 'Confirmed no open items.'
  } else if (stale) {
    message = 'Stale coverage. Showing saved items'
  } else if (showComplete) {
    message = `${coverage.cached_count} open.`
  } else {
    return null
  }
  return <li data-status={status}>
    <span className="portfolio-feed-label">{feedLabels[kind]}{repository && ` · ${repository}`}</span>{' '}
    {message}{lastUsable && (stale || (status === 'failed' && Boolean(coverage?.cached_count))) && <>
      {' · '}Last usable check <LocalTime value={lastUsable} />
    </>}
  </li>
}
