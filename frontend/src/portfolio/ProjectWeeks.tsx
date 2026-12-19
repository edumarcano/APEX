import { ChevronDown, ChevronRight, GitMerge, GitPullRequest, GitPullRequestClosed, Tag } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

import { activityLabels, pinCountLabel, timelineGroups, type TimelineWeek } from './data'
import type { PortfolioProject, TimelineMark } from './types'
import './projectWeeks.css'

type Position = { left: number; top: number }
export type WeeksSession = {
  collapsed?: Set<number>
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
  const sections = Array.from(event.currentTarget.querySelectorAll('section'))
  const index = sections.findIndex(section => section.contains(target))
  let next: HTMLElement | null | undefined
  switch (event.key) {
    case 'ArrowLeft': next = sections[index - 1]; break
    case 'ArrowRight': next = sections[index + 1]; break
    case 'Home': next = sections[0]; break
    case 'End': next = sections.at(-1); break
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
  const [collapsed, setCollapsed] = useState(() => session?.collapsed ?? new Set<number>())
  const [expanded, setExpanded] = useState(() => session?.expanded ?? new Set<number>())
  const lastOrder = useRef<string[]>(undefined)
  const labels = activityLabels(project, marks)
  const groups = timelineGroups(marks, weeks).reverse().map((week, index) => {
    const opened = new Map(week.marks.filter(mark => mark.label === 'PR opened').map(mark => [mark.item.id, mark.at]))
    const terminal = new Set(week.marks.filter(mark => mark.label === 'PR merged' || mark.label === 'PR closed')
      .map(mark => mark.item.id))
    const events: TimelineMark[] = []
    const maintenance: TimelineMark[] = []
    for (const mark of week.marks.toReversed()) {
      if (mark.label === 'PR opened' && terminal.has(mark.item.id)) continue
      if (mark.label === 'PR merged' && mark.item.routine && !pinCounts.has(mark.item.id)) maintenance.push(mark)
      else events.push(mark)
    }
    return { ...week, heading: headings[index], opened, events, maintenance }
  }).filter(week => week.marks.length)

  useLayoutEffect(() => {
    if (hidden || !onOrder) {
      lastOrder.current = undefined
      return
    }
    const ids = groups.filter(group => !collapsed.has(group.start))
      .flatMap(group => expanded.has(group.start) ? group.events.concat(group.maintenance) : group.events)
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

  function row(mark: TimelineMark, openedAt?: string) {
    const release = mark.item.kind === 'release'
    const merge = mark.label === 'PR merged'
    const Icon = release ? Tag : merge ? GitMerge : mark.label === 'PR closed' ? GitPullRequestClosed : GitPullRequest
    const pins = pinCounts.get(mark.item.id)
    return <button key={mark.id} type="button" data-activity-event={mark.id}
      data-kind={release ? 'release' : merge ? 'merge' : mark.label === 'PR closed' ? 'closed' : 'opened'} aria-current={mark.id === selectedId || undefined}
      onClick={() => {
        const root = viewport.current!
        saved.current.beforeInspection ??= { left: root.scrollLeft, top: root.scrollTop }
        onInspect(mark)
      }}>
      <Icon size={16} aria-hidden="true" />
      <span>
        <small><span className="activity-kind">{mark.label}</span>{' '}
          {openedAt && mark.label !== 'PR opened' && <><time dateTime={openedAt}>{date.format(new Date(openedAt))}</time> &ndash; </>}
          <time dateTime={mark.at}>{date.format(new Date(mark.at))}</time></small>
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
    {!groups.length ? <p className="portfolio-quiet">No observed activity in this window</p> :
      groups.map(week => {
        const open = !collapsed.has(week.start)
        const Chevron = open ? ChevronDown : ChevronRight
        const count = week.maintenance.length
        const renderEvent = (mark: TimelineMark) => row(mark, week.opened.get(mark.item.id))
        return <section key={week.start} tabIndex={-1} aria-label={week.label}>
          <h3><button type="button" aria-expanded={open} onClick={() => {
            const next = new Set(collapsed)
            if (!next.delete(week.start)) next.add(week.start)
            saved.current.collapsed = next
            setCollapsed(next)
          }}>
            <Chevron size={16} aria-hidden />
            {week.heading && <strong>{week.heading}</strong>}
            <span>{week.label}</span>
          </button></h3>
          {open && week.events.map(renderEvent)}
          {open && count > 0 && <details open={expanded.has(week.start)}>
            <summary onClick={event => {
              event.preventDefault()
              const next = new Set(expanded)
              if (!next.delete(week.start)) next.add(week.start)
              saved.current.expanded = next
              setExpanded(next)
            }}>{count} maintenance {count === 1 ? 'merge' : 'merges'}</summary>
            {expanded.has(week.start) && week.maintenance.map(renderEvent)}
          </details>}
        </section>
      })}
  </div>
}
