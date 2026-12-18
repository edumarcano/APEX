import { CircleDot, FileText, GitPullRequest, Link2, MessagesSquare, NotebookPen, Pin, Tag } from 'lucide-react'
import type { ReactNode } from 'react'

import { LocalTime } from './PortfolioTime'
import type { ProjectLibraryPage, ProjectLibraryRow } from './projectLibrary'
import type { OpenWorkKind } from './types'

const icons = { github: CircleDot, pins: Pin, documents: FileText, links: Link2, threads: MessagesSquare, notion: NotebookPen }
const labels = { github: 'GitHub', pins: 'Pin', documents: 'Document', links: 'Link', threads: 'Thread', notion: 'Notion' }

export function LibraryRows({ rows, onInspect, action, onMore }: {
  rows: ProjectLibraryRow[]
  onInspect: (row: ProjectLibraryRow, index: number) => void
  action: (row: ProjectLibraryRow, index: number) => ReactNode
  onMore?: () => void
}) {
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
              {row.key.kind === 'reference' && ' · ' + row.key.id.slice(-8)}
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

export function LibraryCoverage({ page, kind }: { page: ProjectLibraryPage; kind: OpenWorkKind }) {
  const feeds = Object.entries(page.coverage).map(([id, coverage]) => ({
    name: page.repository_links[id].url?.replace(/^https:\/\/github.com\//, '') ?? 'Disconnected repository',
    feed: coverage[kind]!,
  }))
  if (!feeds.length) return <small>No repository coverage</small>
  const dates = feeds.flatMap(({ feed }) => feed.last_usable_at ? [feed.last_usable_at] : [])
  const oldest = dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  return <details>
    <summary>{feeds.every(({ feed }) => feed.status === 'complete') ? 'Complete' : 'Incomplete'} coverage
      {oldest && <> · Oldest check <LocalTime value={oldest} /></>}
    </summary>
    {feeds.map(({ name, feed }, index) => <p key={index}>{name} · {feed.status.replace('_', ' ')}
      {feed.last_usable_at && <> · {feed.confirmed_count} confirmed · Last usable <LocalTime value={feed.last_usable_at} /></>}
    </p>)}
  </details>
}
