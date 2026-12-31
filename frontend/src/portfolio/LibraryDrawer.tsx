import { fileProblemMessage } from './fileTypes'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
  session: DraftSession
  edit: (note: Thought) => void
  close: () => void
  refresh: () => Promise<void>
  saved: (note: Thought) => void
}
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
  session,
  edit,
  close,
  refresh,
  saved,
}: Props) {
  const api = client.sources
  const modal = useRef<HTMLDialogElement>(null)
  const [wide, setWide] = useState(!!draft)
  const [query, setQuery] = useState('')
  const [used, setUsed] = useState(false)
  const [filter, setFilter] = useState('All sources')
  const [choice, choose] = useState<Selection | undefined>(
    initial ? { link: initial, alias: initial.kind === 'reference' ? initial.target : undefined } : undefined,
  )
  const [panel, setPanel] = useState<'item' | 'add' | 'link'>('item')
  const [find, setFind] = useState('')
  const [pending, setPending] = useState(draft?.links ?? [])
  const [version, reload] = useState(0)
  const [data, setData] = useState<{
    snapshot: Snapshot
    page: Page
    query: string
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
  const current = data?.version === version && data.query === query ? data : undefined
  const desk = current?.snapshot.desk
  const remote = current?.page.rows ?? []
  const refs = (current?.snapshot.references ?? []).map((ref) => {
    const source = fromReference(ref)
    const match = remote.find((row) => sameLink(row.link, source.link))
    return match ? { ...source, issue: match.issue, updated: match.updated } : source
  })
  const all = remote
    .flatMap((row) => {
      const aliases = refs.filter((ref) => sameLink(row.link, ref.link))
      return aliases.length ? aliases : [row]
    })
    .concat(refs.filter((ref) => !remote.some((row) => sameLink(row.link, ref.link))))
  const selected = choice?.alias
    ? refs.find((r) => r.saved?.id === choice.alias)
    : choice && (all.find((s) => sameLink(s.link, choice.link)) ?? current?.exact)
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
  const checked = (source: Source) => (draft ? pending.some((l) => matches(l, source)) : !!inStrip(source))
  const rows = all.filter((s) => {
    const hit =
      !s.saved ||
      remote.some((r) => sameLink(r.link, s.link)) ||
      [s.title, s.label, s.url].some((v) => v?.toLowerCase().includes(query.trim().toLowerCase()))
    return (
      hit &&
      (!used || s.saved || linked(s).length) &&
      (filter === 'All sources' || s.label.startsWith(filter))
    )
  })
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
            api.page(id, query, null, signal),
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
          setData({ snapshot, page, version, query, exact: exact?.rows[0] })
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
  }, [api, id, query, version, initial])
  async function more() {
    const signal = requests.current?.signal
    if (!current || !signal || !current.page.next) return
    setLoadingMore(true)
    try {
      const page = await api.page(id, query, current.page.next, signal)
      if (signal.aborted) return
      if (
        page.revision !== current.snapshot.desk.revision ||
        page.deskRevision !== current.snapshot.desk.desk_revision
      )
        throw new ProjectRequestError(409)
      setData({ ...current, page: { ...page, rows: [...current.page.rows, ...page.rows] } })
    } catch {
      if (!signal.aborted) setError('Results changed. Reload to continue.')
    } finally {
      if (!signal.aborted) setLoadingMore(false)
    }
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
    if (draft) {
      if (!checked(source) && pending.length >= 100) {
        setError('Remove a link before adding another.')
        return
      }
      setError('')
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
      if (current.page.next) changed()
      await refresh()
    })
  }
  function changeLink(t: Thought, source: Source) {
    void write(async () => {
      const [next] = await client.commit('thoughts', {
        operation_id: crypto.randomUUID(),
        project_id: id,
        thought_id: t.id,
        expected_revision: t.revision,
        text: t.text,
        links: toggleSource(t.links, source),
      })
      saved(next)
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
      setFilter('All sources')
      setUsed(false)
      results()
      changed()
      await refresh()
    })
  }
  const action = (s: Source) =>
    draft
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
        <h2>Library</h2>
        {!draft && (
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
              placeholder="Search Library"
              value={query}
              disabled={busy}
              onChange={(e) => {
                setQuery(e.target.value)
                choose(undefined)
                setPanel('item')
                setLoadingMore(false)
                setError('')
              }}
            />
          </label>
          <nav>
            <button aria-pressed={!used} onClick={() => setUsed(false)}>
              All
            </button>
            <button aria-pressed={used} onClick={() => setUsed(true)}>
              Saved & linked
            </button>
            <select aria-label="Source type" value={filter} onChange={(e) => setFilter(e.target.value)}>
              {['All sources', 'GitHub', 'Notion', 'Document', 'Link', 'Thread', 'Pin'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </nav>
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
                  : query || used || filter !== 'All sources'
                    ? 'No matches.'
                    : 'No sources yet. Add a link to get started.'}
              </p>
            )}
            {current?.page.next && (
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
                    const editing = [session.active, ...session.others].some(
                      (entry) => entry?.draft.thought_id === t.id,
                    )
                    return (
                      <button
                        className="shelf-bridge"
                        key={t.id}
                        aria-pressed={has}
                        disabled={busy || editing}
                        onClick={() => changeLink(t, selected)}
                      >
                        <span>{t.text}</span>
                        {editing ? 'Draft open' : has ? <Check /> : <Plus />}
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
                    {!draft && selected.available && (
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
                      disabled={busy || !!draft || t.archived}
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
        {draft ? (
          <>
            <span>{pending.length} linked · Save the thought to keep changes</span>
            <button
              className="shelf-primary"
              disabled={session.active?.draft !== draft || pending.length > 100}
              onClick={() => {
                if (pending !== draft.links) session.change(draft, { links: pending })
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
