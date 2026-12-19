import { ChevronDown, ChevronRight, GitMerge, Tag } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

import { activityLabels, pinCountLabel } from './data'
import { ShippingAction, type ShippingProps } from './ProjectShipping'
import type { TimelineMark } from './types'
import './projectFeed.css'

const filters = ['All events', 'Releases', 'Merges', 'Unread'] as const
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' })
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

export type FeedSession = {
  filter?: typeof filters[number]
  expanded?: ReadonlySet<string>
  top?: number
}

type FeedProps = ShippingProps & {
  pinCounts: ReadonlyMap<string, number>
  hidden: boolean
  selectedId: string | null
  onInspect: (mark: TimelineMark) => void
  session?: FeedSession
  onOrder?: (ids: string[]) => void
}

type Day = { individual: TimelineMark[]; maintenance: TimelineMark[] }

function groupDays(marks: TimelineMark[], filter: FeedSession['filter'], pins: FeedProps['pinCounts']) {
  const days = new Map<string, Day>()
  // projectMarks supplies ascending timestamps within the observation window.
  for (const mark of marks.toReversed()) {
    const release = mark.item.kind === 'release'
    if (!release && mark.label !== 'PR merged') continue
    if ((filter === 'Unread' && mark.item.acknowledged) || (filter === 'Releases' && !release) ||
        (filter === 'Merges' && release)) continue
    const date = dayFormat.format(new Date(mark.at))
    const day: Day = days.get(date) ?? { individual: [], maintenance: [] }
    if (!release && mark.item.routine === true && !pins.has(mark.item.id)) day.maintenance.push(mark)
    else day.individual.push(mark)
    days.set(date, day)
  }
  return Array.from(days)
}

export function ProjectFeed({ marks, pinCounts, hidden, selectedId, onInspect, session, onOrder, ...receipt }: FeedProps) {
  const [filter, setFilter] = useState(session?.filter ?? 'All events')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => session?.expanded ?? new Set())
  const list = useRef<HTMLDivElement>(null)
  const lastOrder = useRef<string[] | null>(null)
  const labels = activityLabels(receipt.project, marks)
  const days = groupDays(marks, filter, pinCounts)
  const visible = days.flatMap(([date, day]) => expanded.has(date) ? [...day.individual, ...day.maintenance] : day.individual)
  const shown = [...new Set(visible.filter(mark => !mark.item.acknowledged).map(mark => mark.item.id))]

  useLayoutEffect(() => {
    if (session) Object.assign(session, { filter, expanded })
  }, [session, filter, expanded])
  useLayoutEffect(() => {
    if (!hidden && list.current && session) list.current.scrollTop = session.top ?? 0
  }, [hidden, session])
  useLayoutEffect(() => {
    if (hidden || !onOrder) return
    const previous = lastOrder.current
    if (previous?.length === visible.length && visible.every((mark, index) => mark.id === previous[index])) return
    const ids = visible.map(mark => mark.id)
    lastOrder.current = ids
    onOrder(ids)
  })

  function indicator(unread: boolean) {
    return <span className="feed-marker">{unread && <span role="img" aria-label="Unread" className="feed-dot" />}</span>
  }

  function row(mark: TimelineMark) {
    const Icon = mark.item.kind === 'release' ? Tag : GitMerge
    const count = pinCounts.get(mark.item.id) ?? 0
    return <button key={mark.id} type="button" data-activity-event={mark.id} data-kind={mark.item.kind}
      aria-current={mark.id === selectedId || undefined} onClick={() => onInspect(mark)}>
      {indicator(!mark.item.acknowledged)}
      <time dateTime={mark.at}>{timeFormat.format(new Date(mark.at))}</time>
      <span className="activity-kind"><Icon size={16} aria-hidden />{mark.label}</span>
      <strong>{mark.item.title}{labels.has(mark.item.id) && <small> &middot; {labels.get(mark.item.id)}</small>}{count > 0 && <small> {pinCountLabel(count)}</small>}</strong>
    </button>
  }

  return <section className="project-feed" hidden={hidden} aria-label="Feed">
    <div className="feed-tools">
      <div role="group" aria-label="Filter events">
        {filters.map(value => <button key={value} type="button" aria-pressed={filter === value} onClick={() => {
          if (filter === value) return
          setFilter(value)
          if (list.current) list.current.scrollTop = 0
          if (session) Object.assign(session, { top: 0 })
        }}>{value}</button>)}
      </div>
      <ShippingAction {...receipt} shown={shown} feed />
    </div>
    <div className="feed-days" role="region" aria-label="Events by day" ref={list} onScroll={event => {
      if (!hidden && session) Object.assign(session, { top: event.currentTarget.scrollTop })
    }} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing ||
          !['ArrowUp', 'ArrowDown'].includes(event.key)) return
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-activity-event]'))
      const index = buttons.findIndex(button => button === event.target)
      if (index < 0) return
      event.preventDefault()
      buttons[index + (event.key === 'ArrowUp' ? -1 : 1)]?.focus()
    }}>
      {!days.length && <p>{filter === 'All events' ? 'No observed releases or merges in this window.' : 'No matching events.'}</p>}
      {days.map(([date, { individual, maintenance }]) => {
        const open = expanded.has(date)
        const Chevron = open ? ChevronDown : ChevronRight
        return <section key={date}>
          <h3>{date}</h3>
          {individual.map(row)}
          {maintenance.length > 0 && <button type="button" aria-expanded={open} onClick={() => {
            const next = new Set(expanded)
            if (open) next.delete(date)
            else next.add(date)
            setExpanded(next)
          }}>
            {indicator(maintenance.some(mark => !mark.item.acknowledged))}
            <Chevron aria-hidden size={16} />
            {maintenance.length} maintenance {maintenance.length === 1 ? 'merge' : 'merges'}
          </button>}
          {open && maintenance.map(row)}
        </section>
      })}
    </div>
  </section>
}
