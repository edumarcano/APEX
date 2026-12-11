import type { ReactNode } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { pinCountLabel } from './data'
import { LocalTime } from './PortfolioTime'
import type { TimelineMark } from './types'

export type PinActions = {
  pinCounts: ReadonlyMap<string, number>
  blocked: boolean
  onPin: (item: Pick<TimelineMark['item'], 'id' | 'title'>) => void
}

type Activity = {
  item: { id: string; title: string; url: string | null }
  label: string
  at?: string
  context?: string
  children?: ReactNode
}

export function ActivityLine({ item, label, at, context, children, pinCounts, blocked, onPin, compact = false, unseen = false }: Activity & PinActions & {
  compact?: boolean; unseen?: boolean
}) {
  const count = pinCounts.get(item.id) ?? 0
  return <li>
    <span className="portfolio-event-kind">{label}</span>
    {unseen && <span className="portfolio-unseen">New</span>}
    <span className="portfolio-item-title">
      <ExternalAnchor href={item.url ?? undefined} target="_blank" rel="noreferrer">{item.title}</ExternalAnchor>
    </span>
    {at && <LocalTime value={at} dateOnly={compact} />}
    {context && <span className="portfolio-item-context">{context}</span>}
    <div className="portfolio-pin-actions">
      {children}
      <button type="button" disabled={blocked} aria-label={`Add pin for ${item.title} (${label})`} onClick={(event) => {
        if (!compact) event.currentTarget.closest('.portfolio-week')?.querySelector('details')?.removeAttribute('open')
        onPin(item)
      }}>Add pin</button>
      {count > 0 && <span className="portfolio-pin-marker">{pinCountLabel(count)}</span>}
    </div>
  </li>
}

export function MarkList({ marks, compact, highlightUnseen, ...actions }: {
  marks: TimelineMark[]; compact?: boolean; highlightUnseen?: boolean
} & PinActions) {
  if (marks.length === 0) return null
  return <ol className={compact ? 'portfolio-activity-list' : 'portfolio-marks'}>{marks.map((mark) =>
    <ActivityLine key={mark.id} {...mark} {...actions} compact={compact} unseen={highlightUnseen && !mark.item.acknowledged} />)}</ol>
}

export function MaintenanceMerges({ marks, compact, highlightUnseen, ...actions }: {
  marks: TimelineMark[]; compact?: boolean; highlightUnseen?: boolean
} & PinActions) {
  if (marks.length === 0) return null
  const count = marks.filter((mark) => mark.label === 'PR merged').length
  return <details className="portfolio-maintenance">
    <summary>{highlightUnseen ? <span className="portfolio-unseen">{count} new</span> : count}{' '}maintenance {count === 1 ? 'merge' : 'merges'}</summary>
    <MarkList marks={marks} compact={compact} highlightUnseen={highlightUnseen} {...actions} />
  </details>
}
