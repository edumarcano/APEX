import { CircleDot, FileText, GitPullRequest, Link2, MessagesSquare, NotebookPen, Pin, Tag } from 'lucide-react'
import { Fragment, useCallback, useLayoutEffect, useRef, useState } from 'react'

import { LibraryCoverage } from './LibraryRows'
import { LocalTime } from './PortfolioTime'
import { placedReference, type DeskSource, type ProjectReference } from './projectChoices'
import { duplicateLabels, libraryLabels, type ProjectLibraryQuery, type ProjectLibraryRow } from './projectLibrary'
import { useLibraryResults, type LibraryScope } from './useLibraryResults'
import './libraryCollection.css'

const limit = 100
const shortcuts = [
  ['All work', null], ['PRs', 'pull_request'], ['Issues', 'issue'], ['Pins', 'pins'], ['Notion', 'notion'],
] as const
const scopes = { all: 'All work', issues: 'Open issues', pull_requests: 'Open PRs', pins: 'Active pins', saved: 'Saved material' }
const sources = { github: 'GitHub', pins: 'Pins', documents: 'Documents', links: 'Links', threads: 'Threads', notion: 'Notion' }
const icons = { github: CircleDot, pins: Pin, documents: FileText, links: Link2, threads: MessagesSquare, notion: NotebookPen }
const states = {
  in_focus: 'In focus', issue: 'Issues', pull_request: 'Pull requests', release: 'Releases',
  open: 'Open', draft: 'Draft', history: 'History', merged: 'Merged', closed: 'Closed',
  published: 'Published', unknown: 'Cached / unknown', active: 'Active pins', note: 'Note',
  next_up: 'Next up', done: 'Done', saved: 'Saved', review: 'Review', unavailable: 'Unavailable',
}
const sorts = { recent: 'Recent', oldest: 'Oldest', title: 'Title' }
const defaults = { scope: 'all', query: '', sort: 'recent' } as const
type Visit = {
  query: ProjectLibraryQuery
  depth: number
  pageStart: number
  selected: Set<string>
  initial?: ProjectLibraryQuery
}
export type LibrarySession = {
  more?: () => void
  hasMore?: boolean
  clearSelection?: () => void
  owner?: string
  visit?: Visit
  position?: { query: ProjectLibraryQuery; top: number; key?: string; offset?: number }
}

type Props = LibraryScope & {
  managing?: boolean
  busy: boolean
  session: LibrarySession
  initialQuery?: ProjectLibraryQuery
  searchRequest: number
  items: ProjectReference[]
  onBatch: (sources: DeskSource[]) => Promise<boolean>
  onInspect: (row: ProjectLibraryRow, ordered: ProjectLibraryRow[]) => void
  selectedKey?: string
  onManage: () => void
  onCursorConflict: () => void
  presentation: 'list' | 'table'
  onPresentation: (value: 'list' | 'table') => void
  onResults: (rows: ProjectLibraryRow[] | null, failed?: boolean) => void
}

function rowKey({ key }: ProjectLibraryRow) {
  return key.kind + ':' + key.id
}

function start(initial?: ProjectLibraryQuery): Visit {
  return { initial, query: { ...defaults, ...initial }, depth: 1, pageStart: 0, selected: new Set() }
}

export function LibraryCollection(props: Props) {
  const owner = JSON.stringify([props.projectId, props.mode])
  return <Collection key={owner} {...props} owner={owner} />
}

function Collection(props: Props & { owner: string }) {
  const { owner, session, initialQuery, searchRequest, busy, items, presentation, onResults } = props
  const [visit, setVisit] = useState(() => session.owner === owner && session.visit || start(initialQuery))
  if (initialQuery && visit.initial !== initialQuery) setVisit(start(initialQuery))
  const { query, depth, selected } = visit
  // Resume from a fresh local snapshot after curation, even when a note changed without a Desk revision.
  const results = useLibraryResults(props, props.managing ? null : query, depth, query.query ? 180 : 0, () => {
    setVisit(current => ({ ...current, selected: new Set() }))
    props.onCursorConflict()
  })
  const { page, pending } = results
  const rows = page?.rows
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const advance = useRef<number | null>(null)
  const [wide, setWide] = useState(true)
  const table = wide && presentation === 'table'
  const eligible = new Map<string, DeskSource>()
  const placed = new Set<string>()
  for (const row of rows ?? []) {
    const { kind, id } = row.key
    if (kind === 'notion') continue
    if (row.in_focus || placedReference(items, { kind, id })) placed.add(rowKey(row))
    else if (row.available && row.state !== 'unavailable' && row.state !== 'done') eligible.set(rowKey(row), { kind, id })
  }
  const duplicates = duplicateLabels(rows ?? [])
  const chosen = [...eligible.keys()].filter(key => selected.has(key))
  if (rows && !pending && chosen.length !== selected.size) setVisit({ ...visit, selected: new Set(chosen) })
  // Cursor replay can end on an earlier page if a refresh removed results.
  const lastStart = rows?.length && rows.length <= visit.pageStart
    ? Math.floor((rows.length - 1) / 25) * 25 : visit.pageStart
  const additions = (rows ?? []).slice(lastStart).map(rowKey).filter(key => eligible.has(key) && !selected.has(key))
  const filtered = query.scope !== 'all' || query.state || query.source

  useLayoutEffect(() => {
    const element = list.current!
    function measure() {
      if (element.clientWidth) setWide(element.clientWidth >= 640)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (searchRequest) search.current?.focus()
  }, [searchRequest])

  useLayoutEffect(() => {
    const position = session.owner === owner && session.position?.query === visit.query ? session.position : undefined
    Object.assign(session, { owner, visit, position })
  }, [session, owner, visit])

  useLayoutEffect(() => {
    Object.assign(session, { clearSelection: () => setVisit(current => ({ ...current, selected: new Set<string>() })) })
    return () => { delete session.clearSelection }
  }, [session])

  const loadNext = useCallback(() => {
    if (!page?.next_cursor || pending) return
    setVisit(current => ({ ...current, depth: depth + 1, pageStart: page.rows.length }))
  }, [page, pending, depth])

  useLayoutEffect(() => {
    const hasMore = !!page?.next_cursor && !pending
    Object.assign(session, { hasMore, more: hasMore ? loadNext : undefined })
    return () => {
      Object.assign(session, { hasMore: false, more: undefined })
    }
  }, [session, page, pending, loadNext])

  useLayoutEffect(() => {
    // Retain inspection while appending a page, notifying the parent that Next is busy.
    if (results.failed) onResults(null, true)
    else onResults(rows && pending ? rows.slice() : rows ?? null)
  }, [onResults, rows, pending, results.failed])

  useLayoutEffect(() => {
    if (!rows || pending) return
    const element = list.current!
    const titles = Array.from(element.querySelectorAll<HTMLButtonElement>('[data-library-key]'))
    const position = session.position
    if (advance.current !== null) {
      titles[advance.current]?.focus()
      advance.current = null
    } else if (position?.query === query) {
      const anchor = titles.find(title => title.dataset.libraryKey === position.key)
      element.scrollTop = anchor ? element.scrollTop + anchor.getBoundingClientRect().top -
        element.getBoundingClientRect().top - (position.offset ?? 0) : position.top
    } else element.scrollTop = 0
  }, [session, rows, pending, table, query])

  function change(patch: ProjectLibraryQuery) {
    advance.current = null
    setVisit({ ...start(visit.initial), query: { ...query, ...patch } })
  }

  function filter(name: 'scope' | 'source' | 'state' | 'sort', label: string, options: Record<string, string>) {
    return <select aria-label={label} value={query[name] ?? ''}
      onChange={event => change({ [name]: event.target.value || null })}>
      {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  }

  function more() {
    if (!page?.next_cursor || pending) return
    advance.current = page.rows.length
    loadNext()
  }

  async function add() {
    const saved = await props.onBatch(chosen.map(key => eligible.get(key)!))
    if (saved) setVisit(current => current.selected === selected ? { ...current, selected: new Set() } : current)
  }

  return <section className="library-collection" aria-label="Library">
    <div className="library-tools">
      <input type="search" ref={search} aria-label="Search collection" placeholder="Search Library"
        value={query.query} maxLength={200} onChange={event => change({ query: event.target.value })} />
      <div className="library-presentation">
        {(['list', 'table'] as const).map(value => <button key={value} type="button"
          disabled={!wide} aria-pressed={(table ? 'table' : 'list') === value} onClick={() => props.onPresentation(value)}>
          {value === 'list' ? 'List' : 'Table'}
        </button>)}
      </div>
      {page && <LibraryCoverage compact page={page} kind={query.scope === 'issues' ? 'issue' :
        query.scope === 'pull_requests' ? 'pull_request' : undefined} />}
      <button type="button" aria-haspopup="dialog" onClick={props.onManage}>+ Sources</button>
    </div>
    <div className="library-tools library-filters">
      {shortcuts.map(([label, value]) => {
        const source = value === 'pins' || value === 'notion' ? value : null
        const state = value === 'issue' || value === 'pull_request' ? value : null
        return <button key={label} type="button"
          aria-pressed={query.scope === 'all' && (query.source ?? null) === source && (query.state ?? null) === state}
          onClick={() => change({ scope: 'all', source, state })}>{label}</button>
      })}
      {filter('sort', 'Sort', sorts)}
      <label><input type="checkbox" checked={!!query.group_by_source}
        onChange={event => change({ group_by_source: event.target.checked })} /> Group by source</label>
      {filter('scope', 'Scope', scopes)}
      {filter('source', 'Source', { '': 'All sources', ...sources })}
      {filter('state', 'State or kind', { '': 'All states', ...states })}
      {filtered && <button type="button" onClick={() => change({ scope: 'all', source: null, state: null })}>Search everything</button>}
    </div>
    {selected.size > 0 && <div className="library-tools library-bulk">
      <span role="status">{selected.size} selected · Limit {limit}</span>
      <button type="button" disabled={busy || pending || !additions.length || selected.size + additions.length > limit}
        onClick={() => setVisit({ ...visit, selected: new Set([...selected, ...additions]) })}>Select page</button>
      {rows && rows.length > 0 && !pending && <small>{lastStart + 1}–{rows.length}</small>}
      <button type="button" disabled={busy || !selected.size}
        onClick={() => setVisit({ ...visit, selected: new Set() })}>Clear</button>
      <button type="button" disabled={busy || pending || !chosen.length} onClick={add}>Add to focus</button>
    </div>}
    <div ref={list} className="library-scroll" onScroll={event => {
      if (!rows || pending) return
      const element = event.currentTarget
      const top = element.getBoundingClientRect().top
      const anchor = Array.from(element.querySelectorAll<HTMLElement>('[data-library-key]'))
        .find(title => title.getBoundingClientRect().bottom > top)
      Object.assign(session, { position: { query, top: element.scrollTop, key: anchor?.dataset.libraryKey,
        offset: anchor && anchor.getBoundingClientRect().top - top } })
    }} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing ||
          !['ArrowUp', 'ArrowDown'].includes(event.key) || window.getSelection()?.toString()) return
      const titles = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-library-key]'))
      const index = titles.indexOf(event.target as HTMLButtonElement)
      if (index < 0) return
      event.preventDefault()
      const next = index + (event.key === 'ArrowUp' ? -1 : 1)
      if (next === titles.length) more()
      else titles[next]?.focus()
    }}>
      {results.failed && <p role="alert">Library could not load. <button type="button" onClick={results.retry}>Retry</button></p>}
      {page && rows && <>
        <small>{page.total} local results</small>
        {!rows.length && <p>{filtered || query.query ? 'No local matches. Try another search or filter.' : 'No local items yet.'}</p>}
        {!!rows.length && <div role={table ? 'table' : 'list'} aria-label="Library results">
          {table && <div role="row" className="library-columns">
            {['Title', 'Source', 'State', 'Updated'].map(name => <span key={name} role="columnheader">{name}</span>)}
          </div>}
          {rows.map((row, index) => {
            const key = rowKey(row)
            const Icon = row.item_kind === 'pull_request' ? GitPullRequest : row.item_kind === 'release' ? Tag : icons[row.source]
            const context = [row.repository?.full_name, row.number_label, row.anchor_title,
              duplicates.get(row)].filter(Boolean).join(' · ')
            const cell = table ? 'cell' : undefined
            return <Fragment key={key}>
              {query.group_by_source && rows[index - 1]?.source !== row.source &&
                <div role={table ? 'row' : 'listitem'} className="library-group">
                  <strong role={cell} aria-colspan={table ? 4 : undefined}>{sources[row.source]}</strong>
                </div>}
              <div role={table ? 'row' : 'listitem'} className={table ? 'library-columns' : 'library-line'}>
                <div role={cell} className="library-title">
                  <input type="checkbox" aria-label={['Select ' + row.title, context].filter(Boolean).join(' · ')}
                    checked={selected.has(key)} disabled={busy || pending || !eligible.has(key) || selected.size >= limit && !selected.has(key)}
                    onChange={event => {
                      const next = new Set(selected)
                      if (event.target.checked) next.add(key)
                      else next.delete(key)
                      setVisit({ ...visit, selected: next })
                    }} />
                  <button type="button" data-library-key={key} aria-current={props.selectedKey === key || undefined}
                    onClick={() => props.onInspect(row, rows)}>
                    <Icon aria-hidden size={17} />
                    <span><span className="library-summary">{row.title}</span>{context && <small>{context}</small>}</span>
                  </button>
                </div>
                <span role={cell}><span className="hud-pill">{row.item_kind === 'pull_request' ? 'PR' :
                  row.item_kind === 'issue' ? 'Issue' : row.item_kind === 'release' ? 'Release' : libraryLabels[row.source]}</span></span>
                <span role={cell} className="library-states">
                  {row.draft && <span className="hud-pill">Draft</span>}
                  <span className={row.state === 'open' ? 'hud-pill hud-pill-open' : 'hud-pill'}>{states[row.state]}</span>
                  {placed.has(key) && <span className="hud-pill">In focus</span>}
                  {row.start_here && <span className="hud-pill hud-pill-active">Start here</span>}
                  {row.waiting && <span className="hud-pill hud-pill-waiting">Waiting</span>}
                  {!row.available && row.state !== 'unavailable' && row.source !== 'notion' && <span className="hud-pill">Unavailable</span>}
                </span>
                <span role={cell} className="library-date">{row.updated_at ? <>{row.time_kind !== 'updated' && row.time_kind + ' '}
                  <LocalTime value={row.updated_at} dateOnly /></> : 'Time unknown'}</span>
              </div>
            </Fragment>
          })}
        </div>}
        {page.next_cursor && <button type="button" disabled={pending} onClick={more}>Load more</button>}
      </>}
      {pending && <p role="status">Loading Library…</p>}
    </div>
  </section>
}
