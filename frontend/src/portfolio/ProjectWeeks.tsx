import { GitMerge, GitPullRequest, GitPullRequestClosed, Tag } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

import { activityLabels, pinCountLabel, timelineGroups, type TimelineWeek } from './data'
import type { PortfolioProject, TimelineMark } from './types'
import './projectWeeks.css'

type Position = { left: number; top: number }
export type WeeksSession = {
  expanded?: Set<number>
  position?: Position
  beforeInspection?: Position
}

type Props = {
  project: PortfolioProject
  marks: TimelineMark[]
  weeks: TimelineWeek[]
  pinCounts: ReadonlyMap<string, number>
  hidden: boolean
  selectedId: string | null
  onInspect: (mark: TimelineMark) => void
  session?: WeeksSession
  onOrder?: (ids: string[]) => void
}

const headings = ['This week', 'Last week', 'Two weeks ago', 'Three weeks ago']
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const target = event.target as HTMLElement
  const columns = Array.from(event.currentTarget.querySelectorAll('section'))
  const index = columns.findIndex(column => column.contains(target))
  let next: HTMLElement | null | undefined
  switch (event.key) {
    case 'ArrowLeft': next = columns[index - 1]; break
    case 'ArrowRight': next = columns[index + 1]; break
    case 'Home': next = columns[0]; break
    case 'End': next = columns.at(-1); break
    case 'ArrowDown':
    case 'ArrowUp': {
      const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, summary'))
        .filter(row => !row.matches('details:not([open]) button'))
      next = event.key === 'ArrowDown'
        ? rows.find(row => target.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
        : rows.findLast(row => target.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING)
      break
    }
    default: return
  }
  if (next) {
    event.preventDefault()
    event.stopPropagation()
    next.focus()
  }
}

export function ProjectWeeks({ project, marks, weeks, pinCounts, hidden, selectedId, onInspect, session, onOrder }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const saved = useRef<WeeksSession>(session ?? {})
  const [expanded, setExpanded] = useState(() => session?.expanded ?? new Set<number>())
  const lastOrder = useRef<string[]>(undefined)
  const labels = activityLabels(project, marks)
  const groups = timelineGroups(marks, weeks).reverse().map(week => {
    const routine = new Set(week.marks.filter(mark => mark.label === 'PR merged' && mark.item.routine &&
      !pinCounts.has(mark.item.id)).map(mark => mark.item.id))
    const newest = week.marks.reverse()
    return {
      ...week, count: routine.size,
      events: newest.filter(mark => !routine.has(mark.item.id)),
      maintenance: newest.filter(mark => routine.has(mark.item.id)),
    }
  })

  useLayoutEffect(() => {
    if (hidden || !onOrder) {
      lastOrder.current = undefined
      return
    }
    const ids = groups.flatMap(group => expanded.has(group.start) ? group.events.concat(group.maintenance) : group.events)
      .map(mark => mark.id)
    const previous = lastOrder.current
    if (previous?.length === ids.length && ids.every((id, index) => id === previous[index])) return
    lastOrder.current = ids
    onOrder(ids)
  })

  useLayoutEffect(() => {
    if (hidden) return
    const root = viewport.current!
    const state = saved.current
    const restore = selectedId ? state.position : state.beforeInspection ?? state.position
    if (restore) {
      root.scrollLeft = restore.left
      root.scrollTop = restore.top
    }
    if (!selectedId) {
      state.position = restore
      state.beforeInspection = undefined
      return
    }
    state.beforeInspection ??= { left: root.scrollLeft, top: root.scrollTop }
    function reveal() {
      root.querySelector('[aria-current="true"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(root)
    return () => observer.disconnect()
  }, [hidden, selectedId])

  function row(mark: TimelineMark) {
    const release = mark.item.kind === 'release'
    const merge = mark.label === 'PR merged'
    const Icon = release ? Tag : merge ? GitMerge : mark.label === 'PR closed' ? GitPullRequestClosed : GitPullRequest
    const pins = pinCounts.get(mark.item.id)
    return <button key={mark.id} type="button" data-activity-event={mark.id}
      data-kind={release ? 'release' : merge ? 'merge' : 'pr'} aria-current={mark.id === selectedId || undefined}
      onClick={() => {
        const root = viewport.current!
        saved.current.beforeInspection ??= { left: root.scrollLeft, top: root.scrollTop }
        onInspect(mark)
      }}>
      <Icon size={16} aria-hidden="true" />
      <span>
        <small>{mark.label} · <time dateTime={mark.at}>{date.format(new Date(mark.at))}</time></small>
        {mark.item.title}
        {labels.has(mark.item.id) && <small>{labels.get(mark.item.id)}</small>}
        {!!pins && <small>{pinCountLabel(pins)}</small>}
      </span>
    </button>
  }

  return <div ref={viewport} className="project-weeks" hidden={hidden} role="region"
    aria-label={`${project.name} timeline`} tabIndex={0} onKeyDown={navigate}
    onScroll={event => {
      const root = event.currentTarget
      if (!hidden && !root.closest('[hidden]')) saved.current.position = { left: root.scrollLeft, top: root.scrollTop }
    }}>
    {!marks.length ? <p className="portfolio-quiet">No observed activity in this window</p> :
      groups.map((week, index) => {
        const heading = headings[index] ?? week.label
        return <section key={week.start} tabIndex={-1} aria-label={week.label}>
          <h3>{heading}{headings[index] && <span className="sr-only">, {week.label}</span>}</h3>
          {week.events.map(row)}
          {week.count > 0 && <details open={expanded.has(week.start)}>
            <summary onClick={event => {
              event.preventDefault()
              const next = new Set(expanded)
              if (!next.delete(week.start)) next.add(week.start)
              saved.current.expanded = next
              setExpanded(next)
            }}>{week.count} maintenance {week.count === 1 ? 'merge' : 'merges'}</summary>
            {week.maintenance.map(row)}
          </details>}
        </section>
      })}
  </div>
}
