import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { LibraryCollection, type LibrarySession } from './LibraryCollection'
import { useLynx } from './lynxContext'
import { RelatedItems } from './ProjectBrowse'
import { InspectorNavigation } from './ProjectInspector'
import { ProjectSplit } from './ProjectSplit'
import { parseProjectReferences, projectChoiceUrls, type DeskSource, type ProjectReference, type WaitingChoice } from './projectChoices'
import type { ProjectLibraryQuery, ProjectLibraryRow } from './projectLibrary'
import { useLibraryResults, type LibraryScope } from './useLibraryResults'
import type { useProjectLayout } from './useProjectLayout'
import { useProjectSnapshot } from './useProjectSnapshot'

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
  startHereId?: string | null
  waiting?: WaitingChoice | null
  searchRequest: number
  onBatch: (sources: DeskSource[]) => Promise<boolean>
  onLibrary: () => void
  onCursorConflict: () => void
  renderInspector: (row: ProjectLibraryRow, onDenied: () => void) => ReactNode
}

function identity(key: Key) {
  return key.kind + ':' + key.id
}

function backingKey(reference?: ProjectReference): Key | undefined {
  const source = reference?.source
  if (source?.kind === 'github') return { kind: 'github', id: source.item_id }
  if (source?.kind === 'pin') return { kind: 'pin', id: source.pin_id }
}

function itemQuery(key: Key): ProjectLibraryQuery {
  return { key, source: key.kind === 'pin' ? 'pins' : key.kind === 'github' ? 'github' : undefined }
}

// A saved briefing can outlive a Desk placement. An empty reference query
// can still identify a saved alias through the project's references.
function SavedAlias({ scope, id, inspect }: {
  scope: LibraryScope; id: string; inspect: (row: ProjectLibraryRow) => ReactNode
}) {
  const { projectId, mode, linkPolicy } = scope
  const read = useProjectSnapshot(projectChoiceUrls(projectId).references, mode,
    value => parseProjectReferences(value, projectId, mode, linkPolicy))
  const reference = read.snapshot?.references.find(item => item.id === id)
  const key = reference?.available && backingKey(reference)
  const result = useLibraryResults(scope, key ? itemQuery(key) : null, 1)
  if (read.pending || result.pending) return <p role="status">Loading item…</p>
  const row = result.page?.rows[0]
  if (row?.available) return inspect({ ...row, reference_id: id, in_focus: false, start_here: false, waiting: false })
  return <p role="status">Item unavailable
    {read.problem || result.failed ? <button onClick={() => read.reload()}>Retry item</button> : null}
  </p>
}

export function LibraryWorkspace(props: Props) {
  const { visit, layout, busy, searchRequest } = props
  const { citation, acknowledge } = useLynx()
  const [cited, setCited] = useState<{ requestId: number; path: Key[] }>()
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
  const open = !!cited || (compact === false ? !collapsed && !!first : mobile)
  const activePath = cited?.path ?? path
  const rootKey = cited?.path[0]
  const reference = rootKey?.kind === 'reference' ? props.items.find(item => item.id === rootKey.id) : undefined
  const backing = backingKey(reference)
  const highlighted = backing ?? rootKey ?? first?.key
  const selected = cited && activePath.length === 1 ? highlighted :
    cited || (path.length > 1 && index >= 0) ? activePath.at(-1) : undefined
  const external = useLibraryResults(cited ? { ...scope, version: scope.version + ':citation:' + cited.requestId } : scope,
    !props.managing && open && selected ? itemQuery(selected) : null, 1)
  const found = selected ? external.page?.rows.find(row => identity(row.key) === identity(selected)) : first
  const current = reference && backing && activePath.length === 1
    ? reference.available && found && { ...found, reference_id: reference.id, in_focus: true,
      start_here: props.startHereId === reference.id, waiting: props.waiting?.reference_id === reference.id }
    : found

  if (handled !== searchRequest) {
    setHandled(searchRequest)
    setMobile(false)
    setCited(undefined)
  }

  // A citation may be outside the filtered collection or on a later page.
  // Keep its drill-down separate so collection refreshes cannot replace the target.
  if (!props.managing && citation && citation.project_id === props.projectId &&
      citation.item_kind !== 'project' && citation.item_kind !== 'thought' && citation.requestId !== cited?.requestId) {
    setCited({ requestId: citation.requestId, path: [{ kind: citation.item_kind, id: citation.item_id }] })
  }

  const acknowledged = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!cited || acknowledged.current === cited.requestId) return
    acknowledged.current = cited.requestId
    advanceFrom.current = null
    backButton.current?.focus()
    acknowledge(cited.requestId)
  }, [cited, acknowledge])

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
    setCited(undefined)
    setPath(next)
    if (compact) setMobile(true)
    else setCollapsed(false)
  }

  function close() {
    advanceFrom.current = null
    setCited(undefined)
    if (compact) setMobile(false)
    else setCollapsed(true)
    const key = highlighted && identity(highlighted)
    requestAnimationFrame(() => {
      const buttons = root.current?.querySelectorAll<HTMLButtonElement>('[data-library-key]')
      const target = Array.from(buttons ?? []).find(button => button.dataset.libraryKey === key)
      const fallback = root.current?.querySelector<HTMLInputElement>('input[type="search"]')
      if (target) target.focus()
      else fallback?.focus()
    })
  }

  function drill(next: Key[]) {
    if (!cited) return inspect(next)
    focusPanel.current = true
    setCited({ ...cited, path: next })
  }

  function back() {
    if (activePath.length > 1) drill(activePath.slice(0, -1))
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

  function inspector(row: ProjectLibraryRow) {
    return <div className="browse-scroll" key={identity(row.key)}>
      {props.renderInspector(row, denied)}
      <RelatedItems row={row} scope={scope} onInspect={key => drill([...activePath, key])} />
    </div>
  }

  return <section ref={root} className="library-workspace">
    <ProjectSplit width={layout.libraryWidth} defaultWidth={37} onWidth={libraryWidth => layout.save({ libraryWidth })}
      open={open} onCompact={setCompact} busy={busy}
      main={<LibraryCollection {...scope} session={visit.session} initialQuery={visit.query}
        presentation={layout.presentation} onPresentation={presentation => layout.save({ presentation })}
        selectedKey={open && highlighted ? identity(highlighted) : undefined} onResults={results}
        onInspect={row => inspect([row.key])} onManage={() => props.onLibrary()} />}
      panel={open && <section className="project-browse" aria-label="Library inspector">
        <InspectorNavigation focusRef={backButton} onBack={selected && activePath.length > 1 ? back : undefined} onClose={close}
          onPrevious={!cited && rows && index > 0 ? () => inspect([rows[index - 1].key]) : undefined}
          onNext={!cited && rows && index >= 0 && (index + 1 < rows.length || visit.session.hasMore) ? () => {
            if (rows[index + 1]) inspect([rows[index + 1].key])
            else {
              advanceFrom.current = identity(rows[index].key)
              visit.session.more?.()
            }
          } : undefined} />
        {current && (!cited || current.available) ? inspector(current) : external.failed ? <button onClick={external.retry}>Retry item</button> :
          cited && selected?.kind === 'reference' && !reference && external.page ?
            <SavedAlias key={scope.version + ':' + cited.requestId} scope={scope} id={selected.id} inspect={inspector} /> :
          <p role="status">{external.pending || (!selected && !rows) ? 'Loading item…' : 'Item unavailable'}</p>}
      </section>} />
  </section>
}
