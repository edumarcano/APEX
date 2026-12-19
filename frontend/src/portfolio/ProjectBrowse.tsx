import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { BrowsePlacement } from './BrowsePlacement'
import { LibraryCoverage, LibraryRows } from './LibraryRows'
import { placedReference, type DeskRole, type DeskSource, type ProjectReference } from './projectChoices'
import { duplicateLabels, type ProjectLibraryQuery, type ProjectLibraryRow } from './projectLibrary'
import { useLibraryResults, type LibraryScope } from './useLibraryResults'
import './projectBrowse.css'

const collections = { all: 'All', issues: 'Issues', pull_requests: 'PRs', pins: 'Pins', saved: 'Saved' }
type Scope = keyof typeof collections
type Key = ProjectLibraryRow['key']
type Position = { key: Key; index: number }
type Collection = {
  query: ProjectLibraryQuery
  depth: number
  position?: Position
}
type Visit = {
  scope: Scope
  tabs: Partial<Record<Scope, Collection>>
  path: Key[]
  desk?: string
  advance?: boolean
}

export type BrowseSession = {
  visit?: Visit
  owner?: string
  scroll?: WeakMap<ProjectLibraryQuery, number>
  openPins?: () => void
  inspect?: (item: ProjectReference, onReturn?: () => void) => void
  back?: () => boolean
}

type Props = LibraryScope & {
  pinRequest?: { id: string }
  session: BrowseSession
  busy: boolean
  visible: boolean
  searchRequest: number
  items: ProjectReference[]
  startHereId?: string | null
  waitingId?: string | null
  initialQuery?: ProjectLibraryQuery
  onPlace: (source: DeskSource, role?: DeskRole, beforeId?: string) => void
  onLibrary?: (query: ProjectLibraryQuery) => void
  renderInspector: (row: ProjectLibraryRow) => ReactNode
}

function same(key: Key, row: ProjectLibraryRow) {
  return row.key.kind === key.kind && row.key.id === key.id
}

function collection(scope: Scope, initial?: ProjectLibraryQuery): Collection {
  return { query: { scope, query: '', sort: 'recent', ...initial }, depth: 1 }
}

function deskKey({ source, id }: ProjectReference): Key {
  if (source.kind === 'github') return { kind: 'github', id: source.item_id }
  if (source.kind === 'pin') return { kind: 'pin', id: source.pin_id }
  return { kind: 'reference', id }
}

export function RelatedItems({ row, scope, onInspect }: {
  row: ProjectLibraryRow; scope: LibraryScope; onInspect: (key: Key) => void
}) {
  const related = useLibraryResults(scope, row.source === 'github' && row.available
    ? { source: 'pins', query: ((row.repository?.full_name ?? '') + (row.number_label ?? '')).slice(0, 200) } : null, Infinity)
  const pins = related.page?.rows.filter(pin => pin.anchor_id === row.key.id)
  const duplicates = duplicateLabels(pins ?? [])
  return <>
    {row.anchor_id && <button type="button" onClick={() => {
      onInspect({ kind: 'github', id: row.anchor_id! })
    }}>Related · {row.anchor_title}</button>}
    {pins?.map(pin => <button type="button" key={pin.key.id} onClick={() => {
      onInspect(pin.key)
    }}>Related pin · {pin.title}{duplicates.has(pin) && ' · ' + duplicates.get(pin)}</button>)}
    {related.failed && <button type="button" onClick={related.retry}>Retry related pins</button>}
  </>
}

export function ProjectBrowse(props: Props) {
  const owner = JSON.stringify([props.projectId, props.mode])
  return <Browse key={owner} {...props} owner={owner} />
}

function Browse(props: Props & { owner: string }) {
  const { owner, session, visible, searchRequest, initialQuery, items, busy, onPlace, onLibrary } = props
  const [visit, setVisit] = useState<Visit>(() => {
    if (props.pinRequest) return { scope: 'pins', tabs: { ...session.visit?.tabs, pins: collection('pins') },
      path: [{ kind: 'pin', id: props.pinRequest.id }] }
    if (session.owner === owner && session.visit) return session.visit
    const scope = initialQuery?.scope ?? (onLibrary ? 'issues' : 'all')
    return { scope, tabs: { [scope]: collection(scope, initialQuery) }, path: [] }
  })
  const { scope, tabs, path, desk } = visit
  const tab = tabs[scope]!
  const { query, depth } = tab
  const list = useRef<HTMLDivElement>(null)
  const scroll = useRef(session.scroll ?? new WeakMap<ProjectLibraryQuery, number>())
  const search = useRef<HTMLInputElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const restore = useRef<Position | number | 'search' | 'inspect' | null>(null)
  const returnDesk = useRef<(() => void) | undefined>(undefined)
  const [handled, setHandled] = useState(0)
  const lastRequest = useRef(0)
  if (visible && handled !== searchRequest) {
    setHandled(searchRequest)
    if (path.length) setVisit({ scope, tabs, path: [] })
  }
  // Crossing the Notion review boundary must recheck visibility before restoring titles or counts.
  const reviewing = path[0]?.kind === 'notion'
  const results = useLibraryResults({ ...props, version: JSON.stringify([props.version, reviewing]) },
    visible ? query : null, depth, query.query ? 180 : 0)
  const rows = results.page?.rows ?? []
  const root = path[0]
  const selected = path.at(-1)
  const selectedRow = selected && rows.find(row => same(selected, row))
  const lookup = selected && !selectedRow && (desk || path.length > 1 || selected.kind === 'pin')
  const external = useLibraryResults(props, visible && lookup ? desk && path.length === 1
    ? { key: selected, state: 'in_focus' }
    : { key: selected, source: selected.kind === 'pin' ? 'pins' : 'github' } : null, 1)
  const found = selectedRow ?? (selected && external.page?.rows.find(value => same(selected, value)))
  const exact = desk && path.length === 1 ? items.find(item => item.id === desk) : undefined
  const row = desk && path.length === 1
    ? exact?.available && found && same(deskKey(exact), found)
      ? { ...found, reference_id: exact.id, in_focus: true, start_here: props.startHereId === desk, waiting: props.waitingId === desk }
      : undefined
    : found
  const index = root ? rows.findIndex(value => same(root, value)) : -1

  function update(next: Collection, nextPath = path) {
    setVisit({ ...visit, tabs: { ...tabs, [scope]: next }, path: nextPath })
  }

  function choose(next: Scope) {
    setVisit({ scope: next, tabs: { ...tabs, [next]: tabs[next] ?? collection(next) }, path: [] })
  }

  function inspect(entry: ProjectLibraryRow, index: number) {
    restore.current = 'inspect'
    update({ ...tab, position: { key: entry.key, index } }, [entry.key])
  }

  function back() {
    if (!path.length) return false
    if (path.length > 1) {
      restore.current = 'inspect'
      update(tab, path.slice(0, -1))
    } else {
      setVisit({ scope, tabs, path: [] })
      if (desk) returnDesk.current?.()
      else restore.current = tab.position ?? 'search'
    }
    return true
  }

  function more(inspectNext = false) {
    if (!results.page?.next_cursor || results.pending) return
    restore.current = inspectNext ? 'inspect' : rows.length
    setVisit({ ...visit, advance: inspectNext,
      tabs: { ...tabs, [scope]: { ...tab, depth: depth + 1 } } })
  }

  if (visit.advance && !results.pending && results.page) {
    const next = index >= 0 && rows[index + 1]
    if (next) {
      const position = { key: next.key, index: index + 1 }
      setVisit({ scope, tabs: { ...tabs, [scope]: { ...tab, position } }, path: [next.key] })
    } else setVisit({ ...visit, advance: undefined })
  }

  useLayoutEffect(() => {
    Object.assign(session, {
      owner, visit, back, scroll: scroll.current,
      openPins() {
        choose('pins')
        restore.current = 'search'
      },
      inspect(item: ProjectReference, onReturn?: () => void) {
        returnDesk.current = onReturn
        restore.current = 'inspect'
        setVisit({ scope, tabs, path: [deskKey(item)], desk: item.id })
      },
    })
    return () => {
      delete session.back
      delete session.inspect
      delete session.openPins
    }
  })

  useLayoutEffect(() => {
    if (!visible) return
    if (lastRequest.current !== searchRequest) {
      lastRequest.current = searchRequest
      restore.current = 'search'
    }
    const target = restore.current
    if (target === 'search') {
      search.current?.focus()
      search.current?.select()
      restore.current = null
    }
    if (path.length) {
      if (target === 'inspect' && !results.pending) {
        backButton.current?.focus()
        restore.current = null
      }
      return
    }
    if (!list.current || !results.page || results.pending) return
    list.current.scrollTop = scroll.current.get(query) ?? 0
    if (!busy && target !== null && typeof target !== 'string') {
      const exact = typeof target === 'number' ? target : rows.findIndex(value => same(target.key, value))
      const at = Math.min(exact < 0 && typeof target !== 'number' ? target.index : exact, rows.length - 1)
      const button = list.current.querySelector<HTMLButtonElement>('[data-result="' + at + '"]')
      const destination = button ?? search.current
      destination?.focus()
      restore.current = null
    }
  })

  function action(entry: ProjectLibraryRow, index: number) {
    const { kind, id } = entry.key
    if (kind === 'notion' || !entry.available || entry.state === 'done') return null
    const source = { kind, id }
    if (entry.in_focus || placedReference(items, source)) return <small>In focus</small>
    return <BrowsePlacement title={entry.title} items={items} disabled={busy || !visible}
      onPlace={before => {
        const next = rows[index + 1] ?? entry
        restore.current = { key: next.key, index: rows.indexOf(next) }
        onPlace(source, undefined, before)
      }} />
  }

  const error = results.failed ? results : external.failed ? external : null
  const recovery = error && <p role="alert">Couldn’t load local results. <button type="button" onClick={error.retry}>Retry</button></p>
  const canAdvance = index >= 0 && (index < rows.length - 1 || !!results.page?.next_cursor)
  return <section className="project-browse" hidden={!visible} aria-label={onLibrary ? 'Browse' : 'Library'}>
    {selected ? <>
      <nav aria-label="Inspection">
        <button type="button" ref={backButton} onClick={back}>Back</button>
        {!desk && path.length === 1 && <>
          <button type="button" disabled={index <= 0} onClick={() => inspect(rows[index - 1], index - 1)}>Previous</button>
          <button type="button" disabled={!canAdvance || results.pending}
            onClick={() => rows[index + 1] ? inspect(rows[index + 1], index + 1) : more(true)}>Next</button>
        </>}
      </nav>
      <div className="browse-scroll" key={selected.kind + ':' + selected.id}>
        {recovery ?? (row ? <>
          {props.renderInspector(row)}
          {visible && <RelatedItems row={row} scope={props} onInspect={key => {
            restore.current = 'inspect'
            update(tab, [...path, key])
          }} />}
        </> : <p role="status">{results.pending || external.pending ? 'Loading item…' : 'Item no longer in these results.'}</p>)}
      </div>
    </> : <>
      <nav aria-label="Collections">
        {(Object.keys(collections) as Scope[]).map(value => (value !== 'all' || !onLibrary) &&
          <button key={value} type="button" aria-pressed={scope === value} onClick={() => choose(value)}>{collections[value]}</button>)}
      </nav>
      <div className="browse-controls">
        <input type="search" maxLength={200} ref={search} aria-label="Search collection" placeholder="Search" value={query.query}
          onChange={event => update(collection(scope, { ...query, query: event.target.value }))} />
        <select aria-label="Sort by" value={query.sort} onChange={event =>
          update(collection(scope, { ...query, sort: event.target.value as ProjectLibraryQuery['sort'] }))}>
          <option value="recent">Recent</option><option value="oldest">Oldest</option><option value="title">Title</option>
        </select>
      </div>
      <div className="browse-summary">
        <span role="status">{results.pending ? 'Searching…' : results.page && results.page.total + ' local results'}</span>
        <div className="browse-links">
          {results.page && (scope === 'issues' || scope === 'pull_requests') &&
            <LibraryCoverage compact page={results.page} kind={scope === 'issues' ? 'issue' : 'pull_request'} />}
          {onLibrary && <button type="button" onClick={() => onLibrary(query)}>Full Library</button>}
        </div>
      </div>
      <div ref={list} className="browse-scroll" onScroll={event => {
        if (results.page) scroll.current.set(query, event.currentTarget.scrollTop)
      }}>
        {recovery}
        {results.page && <>
          {rows.length ? <LibraryRows rows={rows} action={action} onInspect={inspect} onMore={() => more()} /> :
            <p>{query.query ? 'No local matches. Try another search.' : 'No local results in this collection.'}</p>}
          {results.page.next_cursor && <button type="button" disabled={results.pending} onClick={() => more()}>Load more</button>}
        </>}
      </div>
      <div hidden data-browse-preview="" className="desk-preview" role="status" />
    </>}
  </section>
}
