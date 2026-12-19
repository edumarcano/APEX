import { CircleCheck, CircleAlert, CircleDot, FileText, GitPullRequest, Link2, MessagesSquare, NotebookPen, Pin, Tag } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'

import { LocalTime } from './PortfolioTime'
import { duplicateLabels, libraryLabels as labels, type ProjectLibraryPage, type ProjectLibraryRow } from './projectLibrary'
import type { OpenWorkKind } from './types'

const icons = { github: CircleDot, pins: Pin, documents: FileText, links: Link2, threads: MessagesSquare, notion: NotebookPen }

export function LibraryRows({ rows, onInspect, action, onMore }: {
  rows: ProjectLibraryRow[]
  onInspect: (row: ProjectLibraryRow, index: number) => void
  action: (row: ProjectLibraryRow, index: number) => ReactNode
  onMore?: () => void
}) {
  const duplicates = duplicateLabels(rows)
  return <ol className="library-results" aria-label="Results" onKeyDown={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing ||
        !['ArrowUp', 'ArrowDown'].includes(event.key) || !(event.target instanceof HTMLButtonElement)) return
    const titles = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-result]'))
    const index = titles.findIndex(title => title.closest('li')?.contains(event.target as Node))
    if (index < 0) return
    event.preventDefault()
    const next = index + (event.key === 'ArrowUp' ? -1 : 1)
    if (next === titles.length) onMore?.()
    else titles[next]?.focus()
  }}>
    {rows.map((row, index) => {
      const Icon = row.item_kind === 'pull_request' ? GitPullRequest : row.item_kind === 'release' ? Tag : icons[row.source]
      const source = row.item_kind?.replace('_', ' ') ?? labels[row.source]
      return <li key={row.key.kind + ':' + row.key.id}>
        <button type="button" data-result={index} onClick={() => onInspect(row, index)}>
          <Icon aria-hidden size={17} />
          <span>
            <strong>{row.title}</strong>
            <small>{source}
              {duplicates.has(row) && ' · ' + duplicates.get(row)}
              {row.repository && ' · ' + row.repository.full_name}{row.number_label}
              {row.anchor_title && ' · ' + row.anchor_title}
              {row.draft && ' · Draft'}
              {' · ' + row.state.replace('_', ' ')}
              {row.updated_at ? <> · {row.time_kind} <LocalTime value={row.updated_at} dateOnly /></> :
                row.source === 'github' && ' · Update unknown'}
              {row.start_here && ' · Start here'}{row.waiting && ' · Waiting'}
            </small>
          </span>
        </button>
        {action(row, index)}
      </li>
    })}
  </ol>
}

export function LibraryCoverage({ page, kind, compact }: { page: ProjectLibraryPage; kind?: OpenWorkKind; compact?: boolean }) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!visible) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      setVisible(false)
    }
    document.addEventListener('keydown', dismiss, true)
    return () => document.removeEventListener('keydown', dismiss, true)
  }, [visible])
  const kinds: OpenWorkKind[] = kind ? [kind] : ['issue', 'pull_request']
  const feeds = Object.entries(page.coverage).flatMap(([id, coverage]) => kinds.map(type => ({
    name: page.repository_links[id].url?.replace(/^https:\/\/github.com\//, '') ?? 'Disconnected repository',
    label: kind ? '' : type === 'issue' ? 'Issues' : 'PRs',
    feed: coverage[type]!,
  })))
  if (!compact && !feeds.length) return <small>No repository coverage</small>
  const dates = feeds.flatMap(({ feed }) => feed.last_usable_at ? [feed.last_usable_at] : [])
  const oldest = dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  const complete = feeds.length > 0 && feeds.every(({ feed }) => feed.status === 'complete')
  const label = !feeds.length ? 'No repository coverage' : complete ? 'Complete coverage' : 'Incomplete coverage'
  const summary = <>{label}{oldest && <> &middot; Oldest check <LocalTime value={oldest} /></>}</>
  const entries = feeds.map(({ name, label, feed }, index) => <p key={index}>{label} {name} · {feed.status.replace('_', ' ')}
    {feed.last_usable_at && <> · {feed.confirmed_count} confirmed · Last usable <LocalTime value={feed.last_usable_at} /></>}
  </p>)
  if (!compact) return <details><summary>{summary}</summary>{entries}</details>
  const Icon = complete ? CircleCheck : CircleAlert
  return <div className="browse-coverage" onMouseEnter={() => setVisible(true)}
    onMouseLeave={event => { if (!event.currentTarget.matches(':focus-within')) setVisible(false) }}
    onBlur={() => setVisible(false)}>
    <button type="button" aria-label={label} aria-describedby={visible ? id : undefined}
      onClick={() => setVisible(true)} onFocus={() => setVisible(true)}>
      <Icon size={17} aria-hidden="true" color={complete ? 'currentColor' : 'var(--hud-waiting)'} />
    </button>
    {visible && <div role="tooltip" id={id}>{summary}{entries}</div>}
  </div>
}
