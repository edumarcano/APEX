import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { LibraryCollection, type LibrarySession } from './LibraryCollection'
import { RelatedItems } from './ProjectBrowse'
import { ProjectSplit } from './ProjectSplit'
import type { DeskSource, ProjectReference } from './projectChoices'
import type { ProjectLibraryQuery, ProjectLibraryRow } from './projectLibrary'
import { useLibraryResults, type LibraryScope } from './useLibraryResults'
import type { useProjectLayout } from './useProjectLayout'

type Key = ProjectLibraryRow['key']
export type LibraryVisit = {
  session: LibrarySession
  query?: ProjectLibraryQuery
  managing?: boolean
  path?: Key[]
  collapsed?: boolean
  mobile?: boolean
}

type Props = LibraryScope & {
  managing: boolean
  visit: LibraryVisit
  layout: ReturnType<typeof useProjectLayout>
  busy: boolean
  items: ProjectReference[]
  searchRequest: number
  onBatch: (sources: DeskSource[]) => Promise<boolean>
  onLibrary: () => void
  onCursorConflict: () => void
  renderInspector: (row: ProjectLibraryRow, onDenied: () => void) => ReactNode
}

function identity(key: Key) {
  return key.kind + ':' + key.id
}

export function LibraryWorkspace(props: Props) {
  const { visit, layout, busy, searchRequest } = props
  const [rows, setRows] = useState<ProjectLibraryRow[] | null>(null)
  const [path, setPath] = useState<Key[]>(visit.path ?? [])
  const [collapsed, setCollapsed] = useState(visit.collapsed ?? false)
  const [compact, setCompact] = useState<boolean>()
  const [mobile, setMobile] = useState(visit.mobile ?? false)
  const [revision, refresh] = useState(0)
  const [handled, setHandled] = useState(0)
  const root = useRef<HTMLElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const previousIndex = useRef(0)
  const focusPanel = useRef(false)
  const advanceFrom = useRef<string | null>(null)
  const scope = { ...props, version: props.version + ':' + revision }
  const index = rows?.findIndex(row => path[0] && identity(row.key) === identity(path[0])) ?? -1
  const first = rows?.[index] ?? rows?.[0]
  const open = compact === false ? !collapsed && !!first : mobile
  const selected = path.length > 1 && index >= 0 ? path.at(-1) : undefined
  const external = useLibraryResults(scope, !props.managing && open && selected
    ? { key: selected, source: selected.kind === 'pin' ? 'pins' : 'github' } : null, 1)
  const current = selected ? external.page?.rows.find(row => identity(row.key) === identity(selected)) : first

  if (handled !== searchRequest) {
    setHandled(searchRequest)
    setMobile(false)
  }

  useLayoutEffect(() => {
    Object.assign(visit, { collapsed, path, mobile })
    if (index >= 0) previousIndex.current = index
  }, [visit, path, collapsed, index, mobile])

  const results = useCallback((next: ProjectLibraryRow[] | null, failed = false) => {
    setRows(next)
    if (!next) {
      advanceFrom.current = null
      if (failed) setMobile(false)
      return
    }
    if (advanceFrom.current) {
      const index = next.findIndex(row => identity(row.key) === advanceFrom.current)
      if (index >= 0 && next[index + 1]) {
        setPath([next[index + 1].key])
        advanceFrom.current = null
        return
      }
    }
    const lastIndex = previousIndex.current
    setPath(previous => {
      if (previous[0] && next.some(row => identity(row.key) === identity(previous[0]))) return previous
      const nearest = next[Math.min(lastIndex, next.length - 1)]
      return nearest ? [nearest.key] : []
    })
    if (!next.length) setMobile(false)
  }, [])

  const denied = useCallback(() => {
    setRows(null)
    setMobile(false)
    setCollapsed(true)
    refresh(value => value + 1)
  }, [])

  function inspect(next: Key[]) {
    advanceFrom.current = null
    focusPanel.current = true
    setPath(next)
    if (compact) setMobile(true)
    else setCollapsed(false)
  }

  function close() {
    advanceFrom.current = null
    if (compact) setMobile(false)
    else setCollapsed(true)
    const key = first && identity(first.key)
    requestAnimationFrame(() => {
      const buttons = root.current?.querySelectorAll<HTMLButtonElement>('[data-library-key]')
      const target = Array.from(buttons ?? []).find(button => button.dataset.libraryKey === key)
      const fallback = root.current?.querySelector<HTMLInputElement>('input[type="search"]')
      if (target) target.focus()
      else fallback?.focus()
    })
  }

  function back() {
    if (path.length > 1) inspect(path.slice(0, -1))
    else close()
  }

  useLayoutEffect(() => {
    if (open && focusPanel.current) {
      backButton.current?.focus()
      focusPanel.current = false
    }
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') || window.getSelection()?.toString()) return
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        back()
      } else if (event.key.toLowerCase() === 'b' && first && !(event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input,textarea,select,[role="textbox"]')))) {
        event.preventDefault()
        if (open) close()
        else inspect(path)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  return <section ref={root} className="library-workspace">
    <ProjectSplit width={layout.libraryWidth} defaultWidth={37} onWidth={libraryWidth => layout.save({ libraryWidth })}
      open={open} onCompact={setCompact} busy={busy}
      main={<LibraryCollection {...scope} session={visit.session} initialQuery={visit.query}
        presentation={layout.presentation} onPresentation={presentation => layout.save({ presentation })}
        selectedKey={open && first ? identity(first.key) : undefined} onResults={results}
        onInspect={row => inspect([row.key])} onManage={() => props.onLibrary()} />}
      panel={open && <section className="project-browse" aria-label="Library inspector">
        <nav aria-label="Inspection">
          <button ref={backButton} onClick={back}>Back</button>
          {!selected && rows && <>
            <button disabled={index <= 0} onClick={() => inspect([rows[index - 1].key])}>Previous</button>
            <button disabled={index < 0 || index + 1 >= rows.length && !visit.session.hasMore} onClick={() => {
              if (rows[index + 1]) inspect([rows[index + 1].key])
              else {
                advanceFrom.current = identity(rows[index].key)
                visit.session.more?.()
              }
            }}>Next</button>
          </>}
        </nav>
        {current ? <div className="browse-scroll" key={identity(current.key)}>
          {props.renderInspector(current, denied)}
          <RelatedItems row={current} scope={scope} onInspect={key => inspect([...path, key])} />
        </div> : external.failed ? <button onClick={external.retry}>Retry item</button> :
          <p role="status">{external.pending || !rows ? 'Loading item…' : 'Item unavailable'}</p>}
      </section>} />
  </section>
}
