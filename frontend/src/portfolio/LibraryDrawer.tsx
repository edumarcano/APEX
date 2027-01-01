import { fileProblemMessage } from './fileTypes'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleDot,
  FileText,
  Link2,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  X,
} from 'lucide-react'
import { ExternalAnchor } from '../components/ExternalAnchor'
import { loadDesktopPlatform } from '../platform'
import { isNativeDesktop } from '../platform/services'
import { LibraryReader } from './LibraryReader'
import { issueProblem, type IssueDetail, type IssueSource } from './issueDetail'
import { ProjectRequestError } from './projectChoices'
import { fromReference, sameLink, type Source, type SourceClient } from './workspaceSources'
import type { ProjectLibraryQuery } from './projectLibrary'
import type { Thought, ThoughtDraft, ThoughtLink } from './types'
import type { DraftSession } from './useThoughtDrafts'
import type { WorkspaceClient } from './workspaceData'
import './libraryDrawer.css'

type Props = {
  ask?: (item: import('../types/runs').LynxItem) => void
  id: string
  name: string
  client: WorkspaceClient
  notes: Thought[]
  initial?: ThoughtLink
  draft?: ThoughtDraft
  draftTitles?: (labels: Record<string, string>) => void
  targetThought?: Thought
  onReferenceChange?: () => void
  session: DraftSession
  edit: (note: Thought) => void
  close: () => void
  refresh: () => Promise<void>
  saved: (note: Thought) => void
}
const views = { browse: 'Browse', issues: 'Issues', linked: 'Saved & linked', activity: 'Activity' }
type View = keyof typeof views
const kinds = { Issue: 'issue', 'Pull request': 'pull_request', Release: 'release' } as const
const localTypes = ['Document', 'Notion', 'Link', 'Thread', 'Pin']
const allTypes = 'All types'

type Snapshot = Awaited<ReturnType<SourceClient['snapshot']>>
type Page = Awaited<ReturnType<SourceClient['page']>>
type Selection = { link: ThoughtLink; alias?: string }
const key = (s: Source) => (s.saved ? 'ref:' + s.saved.id : 'item:' + s.link.target)
function SourceIcon({ source }: { source: Source }) {
  return (
    <i>
      {source.link.kind === 'item' ? <CircleDot /> : source.label === 'Document' ? <FileText /> : <Link2 />}
    </i>
  )
}

function IssuePreview({ issue, api, reload }: { issue: IssueSource; api: SourceClient; reload: () => void }) {
  const [result, setResult] = useState<IssueDetail | string>()
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function read() {
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const detail = await api.detail(issue, controller.signal)
      if (!controller.signal.aborted) setResult(detail)
    } catch (e) {
      if (!controller.signal.aborted) {
        if (e instanceof ProjectRequestError && e.status === 409) reload()
        else setResult(issueProblem(e))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return typeof result === 'object' ? (
    <>
      <p>{result.body || 'No description'}</p>
    </>
  ) : (
    <>
      {result && <p role="alert">{result}</p>}
      <button disabled={busy} onClick={() => void read()}>
        {busy ? 'Reading…' : result ? 'Retry description' : 'Read description from GitHub'}
      </button>
    </>
  )
}

export function LibraryDrawer({
  ask,
  id,
  name,
  client,
  notes,
  initial,
  draft,
  targetThought,
  draftTitles,
  onReferenceChange,
  session,
  edit,
  close,
  refresh,
  saved,
}: Props) {
  const api = client.sources
  const modal = useRef<HTMLDialogElement>(null)
  // Keep the revision that the picks were based on, even if the board refreshes.
  const [target] = useState(targetThought)
  const linking = draft ?? target
  const [wide, setWide] = useState(!!linking)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<View>('browse')
  const [repository, setRepository] = useState('')
  const [filter, setFilter] = useState(allTypes)
  const [take, setTake] = useState(25)
  const [choice, choose] = useState<Selection | undefined>(
    initial ? { link: initial, alias: initial.kind === 'reference' ? initial.target : undefined } : undefined,
  )
  const [panel, setPanel] = useState<'item' | 'add' | 'link'>('item')
  const [find, setFind] = useState('')
  const labels = useRef<Record<string, string>>({})
  const [pending, setPending] = useState(linking?.links ?? [])
  const picks = view === 'linked' ? pending : undefined
  const filters = useMemo<ProjectLibraryQuery>(() => ({
    drawer: view,
    repository_id: repository || undefined,
    scope: view === 'issues' && filter === 'Open' ? 'issues' : 'all',
    state: filter === 'Closed' ? 'closed' : kinds[filter as keyof typeof kinds],
    pending_items: picks?.filter((link) => link.kind === 'item').map((link) => link.target),
  }), [view, repository, filter, picks])
  const localOnly = localTypes.includes(filter)
  const types = view === 'issues' ? ['Open', 'Closed', 'Any state']
    : view === 'activity' ? [allTypes, 'Pull request', 'Release']
      : [allTypes, 'Issue', ...localTypes, ...(view === 'linked' ? ['Pull request', 'Release'] : [])]
  const [version, reload] = useState(0)
  const [data, setData] = useState<{
    snapshot: Snapshot
    page: Page
    query: string
    filters: ProjectLibraryQuery
    version: number
    exact?: Source
  }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const snapshotCache = useRef<{ id: string; version: number; snapshot: Snapshot } | undefined>(undefined)
  const requests = useRef<AbortController | null>(null)
  const active = useRef(true)
  const search = useRef<HTMLInputElement>(null)
  const detail = useRef<HTMLElement>(null)
  const current = data?.version === version && data.query === query && data.filters === filters ? data : undefined
  const desk = current?.snapshot.desk
  const remote = localOnly ? [] : current?.page.rows ?? []
  const refs = (current?.snapshot.references ?? []).map((ref) => {
    const source = fromReference(ref)
    const match = remote.find((row) => sameLink(row.link, source.link))
    return match ? { ...source, label: match.label, issue: match.issue, updated: match.updated } : source
  })
  const github = remote.map((row) => {
    const aliases = refs.filter((ref) => sameLink(row.link, ref.link))
    return aliases.length ? aliases : [row]
  })
  const selected = choice?.alias
    ? refs.find((r) => r.saved?.id === choice.alias)
    : choice && (refs.find((s) => sameLink(s.link, choice.link)) ?? remote.find((s) => sameLink(s.link, choice.link)) ?? current?.exact)
  const issue =
    selected?.issue ??
    (selected?.saved?.source.kind === 'github' &&
    selected.saved.item_kind === 'issue' &&
    selected.saved.repository &&
    selected.url
      ? {
          projectId: id,
          itemId: selected.link.target,
          mode: api.mode,
          repository: selected.saved.repository,
          url: selected.url,
        }
      : undefined)
  const inStrip = (source: Source) =>
    desk?.items.find((r) =>
      source.saved ? r.id === source.saved.id : sameLink(fromReference(r).link, source.link),
    )
  function matches(link: ThoughtLink, source: Source) {
    if (sameLink(link, source.link)) return true
    return (
      link.kind === 'reference' &&
      refs.some((ref) => ref.saved?.id === link.target && sameLink(ref.link, source.link))
    )
  }
  const linked = (source: Source) => notes.filter((t) => t.links.some((link) => matches(link, source)))
  function toggleSource(links: ThoughtLink[], source: Source) {
    return links.some((l) => matches(l, source))
      ? links.filter((l) => !matches(l, source))
      : [...links, source.link]
  }
  const checked = (source: Source) => (linking ? pending.some((l) => matches(l, source)) : !!inStrip(source))
  const words = query.trim().toLowerCase().split(/\s+/)
  const local = view === 'issues' || view === 'activity' ? [] : refs.filter((s) =>
    s.link.kind === 'reference' && (filter === allTypes || s.label === filter) &&
    words.every((word) => !/^#\d+$/.test(word) &&
      [s.title, s.label, s.url].some((v) => v?.toLowerCase().includes(word))),
  ).map((s) => [s])
  const groups = [...local, ...github]
  if (view === 'browse') groups.sort((a, b) => Number(b.some(inStrip)) - Number(a.some(inStrip)))
  const rows = groups.slice(0, take).flat()
  const total = local.length + (localOnly ? 0 : current?.page.total ?? 0)
  const repositories = Object.entries(data?.page.repositories ?? {}).filter(([, link]) => link.url)
  const incomplete = !localOnly && filter !== 'Release' && Object.entries(current?.page.coverage ?? {})
    .some(([repo, feeds]) => (!repository || repo === repository) &&
      ((view !== 'activity' && filter !== 'Pull request' && feeds.issue?.status !== 'complete') ||
        ((view === 'activity' || view === 'linked') && filter !== 'Issue' && feeds.pull_request?.status !== 'complete')))
  const editing = (t: Thought) => [session.active, ...session.others].some((entry) => entry?.draft.thought_id === t.id)
  const blocked = target && (editing(target) || target.archived || target.project_id !== id ||
    notes.find((note) => note.id === target.id)?.revision !== target.revision)
  const count = desk?.items.length ?? 0
  const changed = () => {
    setError('')
    setLoadingMore(false)
    reload((v) => v + 1)
  }
  useLayoutEffect(() => {
    active.current = true
    const node = modal.current!
    node.showModal()
    if (!initial) search.current?.focus()
    return () => {
      active.current = false
      node.close()
    }
  }, [initial])
  useLayoutEffect(() => {
    if (choice || panel === 'add') {
      detail.current?.focus()
      detail.current?.scrollTo?.(0, 0)
    }
  }, [choice, panel])
  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    const signal = controller.signal
    const timer = setTimeout(
      async () => {
        try {
          const cached = snapshotCache.current
          const [snapshot, page, exact] = await Promise.all([
            cached?.id === id && cached.version === version ? cached.snapshot : api.snapshot(id, signal),
            api.page(id, query, null, signal, undefined, filters),
            initial?.kind === 'item' && !query ? api.page(id, '', null, signal, initial.target) : undefined,
          ])
          if (signal.aborted) return
          if (
            [page, exact].some(
              (p) =>
                p &&
                (p.revision !== snapshot.desk.revision || p.deskRevision !== snapshot.desk.desk_revision),
            )
          )
            throw new ProjectRequestError(409)
          snapshotCache.current = { id, version, snapshot }
          setData({ snapshot, page, version, query, filters, exact: exact?.rows[0] })
        } catch {
          if (!signal.aborted) setError('Couldn’t load the latest Library.')
        }
      },
      query ? 140 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, id, query, version, initial, filters])
  async function more() {
    if (groups.length >= take + 25 || !current?.page.next) {
      setTake(take + 25)
      return
    }
    const signal = requests.current?.signal
    if (!current || !signal || !current.page.next) return
    setLoadingMore(true)
    try {
      const page = await api.page(id, query, current.page.next, signal, undefined, filters)
      if (signal.aborted) return
      if (
        page.revision !== current.snapshot.desk.revision ||
        page.deskRevision !== current.snapshot.desk.desk_revision
      )
        throw new ProjectRequestError(409)
      setTake(take + 25)
      setData({ ...current, page: { ...page, rows: [...current.page.rows, ...page.rows] } })
    } catch {
      if (!signal.aborted) setError('Results changed. Reload to continue.')
    } finally {
      if (!signal.aborted) setLoadingMore(false)
    }
  }
  function resetResults() {
    choose(undefined)
    setPanel('item')
    setFind('')
    setLoadingMore(false)
    setError('')
    setTake(25)
  }
  function switchView(next: View) {
    setView(next)
    setFilter(next === 'issues' ? 'Open' : allTypes)
    setRepository('')
    resetResults()
  }
  function results() {
    choose(undefined)
    setPanel('item')
    setFind('')
    requestAnimationFrame(() => search.current?.focus())
  }
  function back() {
    if (busy) return
    if (panel === 'link') {
      setPanel('item')
      setFind('')
    } else if (choice || panel === 'add') results()
    else close()
  }
  async function write(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      if (active.current)
        setError(
          fileProblemMessage(e) ??
            (e instanceof ProjectRequestError && e.status === 409
              ? 'The project changed. Reload before continuing.'
              : e instanceof ProjectRequestError && e.status === 422
                ? 'Check the link and title.'
                : 'Couldn’t confirm the change. Reload to check.'),
        )
    } finally {
      if (active.current) setBusy(false)
    }
  }
  function act(source: Source) {
    if (!current || !desk || busy) return
    if (linking) {
      if (!checked(source) && pending.length >= 100) {
        setError('Remove a link before adding another.')
        return
      }
      setError('')
      labels.current[source.link.kind + ':' + source.link.target] = source.title
      setPending(toggleSource(pending, source))
      return
    }
    void write(async () => {
      const next = await api.place(id, desk, source, inStrip(source)?.id)
      // Placement returns the authoritative order, including any newly created alias.
      // Preserve the selected preview and search while the project board catches up.
      const references = new Map(current.snapshot.references.map((r) => [r.id, r]))
      for (const ref of next.items) references.set(ref.id, ref)
      const snapshot = { desk: next, references: [...references.values()] }
      snapshotCache.current = { id, version, snapshot }
      setData({ ...current, snapshot })
      onReferenceChange?.()
      if (current.page.next) changed()
      await refresh()
    })
  }
  function changeLinks(t: Thought, links: ThoughtLink[]) {
    if (editing(t) || links.length > 100) return
    void write(async () => {
      const [next] = await client.commit('thoughts', {
        operation_id: crypto.randomUUID(),
        project_id: id,
        thought_id: t.id,
        expected_revision: t.revision,
        text: t.text,
        links,
      })
      saved(next)
      if (target) close()
      else if (view === 'linked') changed()
    })
  }
  function add(title?: string, url?: string) {
    if (!desk) return
    void write(async () => {
      const source = url
        ? { kind: 'link' as const, locator: url }
        : await (
            await loadDesktopPlatform()
          ).pickProjectFile({ mode: api.mode, projectId: id, expectedRevision: desk.revision })
      if (!source || !active.current) return
      await api.add(id, desk.revision, source, title)
      setQuery('')
      onReferenceChange?.()
      switchView('browse')
      results()
      changed()
      await refresh()
    })
  }
  const action = (s: Source) =>
    target && !draft
      ? checked(s) ? 'Unlink from thought' : 'Link to thought'
      : draft
      ? checked(s)
        ? 'Remove from draft'
        : 'Link to draft'
      : checked(s)
        ? 'Remove from References'
        : 'Bring to project'
  const linkedNotes = selected ? linked(selected) : []
  const choices = notes.filter((n) => !n.archived && n.text.toLowerCase().includes(find.trim().toLowerCase()))
  return (
    <dialog
      className="source-library"
      ref={modal}
      aria-label="Library"
      data-wide={wide}
      data-detail={!!choice || panel === 'add'}
      onKeyDown={(e) => {
        if (
          e.key.toLowerCase() === 'l' &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !busy &&
          !(e.target as HTMLElement).closest('input,select,textarea')
        ) {
          e.preventDefault()
          close()
        }
      }}
      onCancel={(e) => {
        e.preventDefault()
        back()
      }}
      onClick={(e) => {
        if (e.target === modal.current && !busy) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom) close()
        }
      }}
    >
      <div className="shelf-heading">
        {wide && <span>{name} /</span>}
        <h2>{draft ? 'Link to draft' : target ? 'Link to thought' : 'Library'}</h2>
        {!linking && (
          <button
            title="Add source"
            aria-label="Add source"
            disabled={busy}
            onClick={() => {
              choose(undefined)
              setPanel('add')
            }}
          >
            <Plus />
          </button>
        )}
        <button
          className="shelf-expand"
          aria-label={wide ? 'Collapse Library' : 'Expand Library'}
          onClick={() => setWide(!wide)}
        >
          {wide ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button aria-label="Close Library" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      {error && (
        <div role="alert">
          {error}
          <button
            onClick={() => {
              changed()
              void refresh().catch(() => {})
            }}
          >
            Reload
          </button>
        </div>
      )}
      <div className="shelf-body">
        <section className="shelf-browser">
          <label>
            <Search />
            <input
              ref={search}
              type="search"
              maxLength={200}
              aria-label="Search Library"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && rows[0]) {
                  event.preventDefault()
                  choose({ link: rows[0].link, alias: rows[0].saved?.id })
                  setPanel('item')
                }
              }}
              placeholder="Title, #57 or repository"
              value={query}
              disabled={busy}
              onChange={(e) => {
                setQuery(e.target.value)
                resetResults()
              }}
            />
          </label>
          <nav aria-label="Library views">
            {(Object.keys(views) as View[]).map((tab) => (
              <button key={tab} disabled={busy} aria-pressed={tab === view} onClick={() => switchView(tab)}>
                {views[tab]}
              </button>
            ))}
          </nav>
          <div className="shelf-filters">
            <select aria-label={view === 'issues' ? 'Issue status' : 'Source type'} disabled={busy}
              value={filter} onChange={(e) => { setFilter(e.target.value); resetResults() }}>
              {types.map((x) => <option key={x}>{x}</option>)}
            </select>
            {(view === 'issues' || view === 'activity') && (
              <select aria-label="Repository" disabled={busy} value={repository}
                onChange={(e) => { setRepository(e.target.value); resetResults() }}>
                <option value="">All repos</option>
                {repositories.map(([repo, link]) => (
                  <option key={repo} value={repo}>{link.url?.replace('https://github.com/', '')}</option>
                ))}
              </select>
            )}
            <small role="status">{current && total + ' found'}</small>
          </div>
          {incomplete && <small className="shelf-warning">Cached coverage is incomplete. Some results may be missing.</small>}
          {filter === 'Closed' && <small>Previously cached issues absent from a complete open issue check.</small>}
          <div className="shelf-rows">
            {rows.map((s) => (
              <div key={key(s)} aria-current={!!selected && key(selected) === key(s)}>
                <button
                  disabled={busy}
                  onClick={() => {
                    choose({ link: s.link, alias: s.saved?.id })
                    setPanel('item')
                    setFind('')
                  }}
                >
                  <SourceIcon source={s} />
                  <span>
                    <strong>{s.title}</strong>
                    <small>
                      {s.label}
                      {inStrip(s) && ' \u00b7 Reference'}
                      {linked(s).length ? ' · ' + linked(s).length + ' linked' : ''}
                    </small>
                  </span>
                </button>
                <button
                  aria-label={action(s) + ' · ' + s.title}
                  disabled={busy || loadingMore || (!s.available && !checked(s))}
                  aria-pressed={checked(s)}
                  onClick={() => act(s)}
                >
                  {checked(s) ? <Check /> : <Plus />}
                </button>
              </div>
            ))}
            {!rows.length && !error && (
              <p>
                {!current
                  ? 'Opening…'
                  : query || view !== 'browse' || filter !== allTypes
                    ? 'No matches.'
                    : 'No sources yet. Add a link to get started.'}
              </p>
            )}
            {current && !rows.length && !error && (query || repository || filter !== allTypes) && (
              <button onClick={() => { setQuery(''); switchView(view) }}>Clear filters</button>
            )}
            {current && take < total && (
              <button disabled={loadingMore || busy} onClick={() => void more()}>
                Load more
              </button>
            )}
          </div>
        </section>
        <section className="shelf-inspector" ref={detail} tabIndex={-1}>
          {(choice || panel === 'add') && (
            <button className="shelf-back" data-panel={panel} onClick={back}>
              <ArrowLeft />
              {panel === 'link' ? 'Back to item' : 'Results'}
            </button>
          )}
          {panel === 'add' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const fd = new FormData(e.currentTarget)
                add(String(fd.get('title')).trim() || undefined, String(fd.get('url')).trim())
              }}
            >
              <h3>Add a source</h3>
              <input name="title" placeholder="Title (optional)" aria-label="Title" maxLength={512} />
              <input
                name="url"
                placeholder="Web or Notion link"
                aria-label="URL"
                type="url"
                pattern="https?://.+"
                maxLength={2048}
                required
              />
              <button className="shelf-primary" disabled={busy || !desk}>
                Save to Library
              </button>
              {isNativeDesktop() && (
                <button type="button" disabled={busy || !desk} onClick={() => add()}>
                  {api.mode === 'production' ? 'Attach file' : 'Attach sample file'}
                </button>
              )}
            </form>
          ) : !selected ? (
            <p>{choice ? (current ? 'Source unavailable' : 'Opening…') : 'Choose a source to preview.'}</p>
          ) : (
            <>
              <div className="shelf-meta">
                <SourceIcon source={selected} />
                {selected.label}
              </div>
              <h3>{selected.title}</h3>
              {panel === 'link' ? (
                <>
                  <input
                    type="search"
                    placeholder="Find a thought"
                    aria-label="Find a thought"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                  />
                  {choices.map((t) => {
                    const has = linkedNotes.includes(t)
                    const draftOpen = editing(t)
                    const atLimit = !has && t.links.length >= 100
                    return (
                      <button
                        className="shelf-bridge"
                        key={t.id}
                        aria-pressed={has}
                        disabled={busy || draftOpen || atLimit}
                        onClick={() => changeLinks(t, toggleSource(t.links, selected))}
                      >
                        <span>{t.text}</span>
                        {draftOpen ? 'Draft open' : atLimit ? 'Link limit' : has ? <Check /> : <Plus />}
                      </button>
                    )
                  })}
                  {!choices.length && <p>No matching thoughts.</p>}
                </>
              ) : (
                <>
                  {!selected.available ? (
                    <p>Source unavailable</p>
                  ) : (
                    <>
                      {selected.updated && (
                        <small>Last updated {new Date(selected.updated).toLocaleDateString()}</small>
                      )}
                      {issue && (
                        <IssuePreview key={JSON.stringify(issue)} issue={issue} api={api} reload={changed} />
                      )}
                      {selected.saved &&
                      desk &&
                      (selected.saved.source.kind === 'local_file' || selected.label === 'Notion') ? (
                        <LibraryReader
                          key={JSON.stringify([id, selected.saved.id, desk.revision])}
                          api={api}
                          reference={selected.saved}
                          revision={desk.revision}
                          reload={changed}
                        />
                      ) : (
                        selected.saved?.source.kind === 'link' && <p>{selected.saved.source.locator}</p>
                      )}
                    </>
                  )}
                  <button
                    className="shelf-primary"
                    aria-pressed={checked(selected)}
                    disabled={busy || loadingMore || (!selected.available && !checked(selected))}
                    onClick={() => act(selected)}
                  >
                    {checked(selected) ? <Check /> : <Plus />}
                    {action(selected)}
                  </button>
                  <div className="shelf-actions">
                    {ask && selected.available && selected.saved?.source.kind !== 'pin' && (
                      <button onClick={() => ask({project_id: id, title: selected.title,
                        item_kind: selected.saved ? 'reference' : 'github',
                        item_id: selected.saved?.id ?? selected.link.target})}>Ask Lynx</button>
                    )}
                    {!linking && selected.available && (
                      <button onClick={() => setPanel('link')}>
                        <Link2 />
                        Link to thought
                      </button>
                    )}
                    {selected.available && selected.url && (
                      <ExternalAnchor href={selected.url} target="_blank" rel="noopener noreferrer">
                        <ArrowUpRight />
                        Open externally
                      </ExternalAnchor>
                    )}
                  </div>
                  {linkedNotes.length > 0 && <h4>Linked thoughts</h4>}
                  {linkedNotes.map((t) => (
                    <button
                      key={t.id}
                      className="shelf-bridge"
                      disabled={busy || !!linking || t.archived}
                      onClick={() => {
                        close()
                        edit(t)
                      }}
                    >
                      <span>
                        {t.archived ? 'Archived · ' : ''}
                        {t.text}
                      </span>
                      <ArrowUpRight />
                    </button>
                  ))}
                </>
              )}
            </>
          )}
        </section>
      </div>
      <footer>
        {target && !draft ? (
          <>
            <span>
              <strong>{target.text}</strong>
              {blocked ? editing(target) ? 'Finish the open edit first.' : 'Thought changed. Reopen Library.' : pending.length + ' linked'}
            </span>
            <button disabled={busy} onClick={close}>Cancel</button>
            <button className="shelf-primary" disabled={busy || blocked || pending.length > 100}
              onClick={() => {
                if (pending.length === target.links.length && pending.every((l) => target.links.some((t) => sameLink(l, t)))) close()
                else changeLinks(target, pending)
              }}>
              Apply
            </button>
          </>
        ) : draft ? (
          <>
            <span>{pending.length} linked · Save the thought to keep changes</span>
            <button onClick={close}>Cancel</button>
            <button
              className="shelf-primary"
              disabled={session.active?.draft !== draft || pending.length > 100}
              onClick={() => {
                if (pending !== draft.links) {
                  draftTitles?.(labels.current)
                  session.change(draft, { links: pending })
                }
                close()
              }}
            >
              Done
            </button>
          </>
        ) : (
          <span>
            {count} project reference{count === 1 ? '' : 's'}
          </span>
        )}
      </footer>
    </dialog>
  )
}
