import { EraseButton } from './EraseButton'
import { createPortal } from 'react-dom'
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Ellipsis, ChevronUp, FileText, Bookmark, Plus, Search, SquareCheck, X } from 'lucide-react'
import type { Board, Thought, ThoughtLink } from './types'
import type { WorkspaceClient } from './workspaceData'
import './board.css'
import { thoughtView, resumeThought, type ThoughtView } from './thoughtView'
import { ThoughtActions, ThoughtTabs, type Inspection } from './ThoughtActions'

type Props = {
  id: string
  board: Board
  notes: Thought[]
  client: WorkspaceClient
  erased?: (id: string) => void
  refresh: () => void
  filter: string
  setFilter: (v: string) => void
  inbox: ReactNode
  reminders?: ReactNode
  browse?: (source: ThoughtLink) => void
  inspection?: Inspection
  reveal?: { id: string; editing: boolean }
  consumed?: () => void
  develop: (notes: Thought[]) => void
}
function timestamp(t: Thought) {
  return Date.parse(t.edited_at ?? t.created_at ?? '') || 0
}
function age(t: Thought) {
  const when = timestamp(t)
  if (!when) return ''
  const days = Math.floor((Date.now() - when) / 86400000)
  return days < 1
    ? 'Today'
    : days === 1
      ? 'Yesterday'
      : days < 7
        ? days + ' days ago'
        : Math.floor(days / 7) + (days < 14 ? ' week ago' : ' weeks ago')
}
export function ProjectBoard({
  id,
  board,
  notes,
  client,
  refresh,
  erased,
  filter,
  setFilter,
  inbox,
  reminders,
  inspection,
  reveal,
  consumed,
  browse,
  develop,
}: Props) {
  const [searching, setSearching] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [intent, setIntent] = useState('')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<ThoughtView>('Active')
  const archive = view === 'Archived'
  const [open, setOpen] = useState<{ id: string; editing: boolean }>()
  function inspect(t: Thought, editing = false) {
    setSelecting(false)
    select([])
    setOpen({ id: t.id, editing })
  }
  function locate(t: Thought, editing = false) {
    setFilter('')
    setQuery('')
    setIntent('')
    setView(thoughtView(t))
    inspect(t, editing)
  }
  const [selectedIds, select] = useState<string[]>([])
  const [receipt, setReceipt] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [jumpTarget, setJumpTarget] = useState<Element | null>(null)
  const [jump, setJump] = useState(false)
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<Thought[]>([])
  const removal = useRef<HTMLDialogElement>(null)
  const creation = useRef<HTMLDialogElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const cue = useRef<HTMLElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLDivElement>(null)

  // Clip only the writing that slides behind the sticky controls. The sky stays visible.
  useLayoutEffect(() => {
    const board = scroll.current!
    setJumpTarget(board.closest('.flight-page')?.querySelector('.bookmark-action') ?? null)
    const tools = toolbar.current!
    const list = rows.current!
    function clipRows() {
      const overlap = tools.getBoundingClientRect().bottom - list.getBoundingClientRect().top
      list.style.clipPath = overlap > 0 ? `inset(${overlap}px 0 0)` : ''
    }
    function measure() {
      const inset = (parseFloat(getComputedStyle(tools).top) || 0) + tools.offsetHeight
      list.style.setProperty('--toolbar-inset', `${inset}px`)
      clipRows()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(board)
    observer.observe(tools)
    observer.observe(list)
    board.addEventListener('scroll', clipRows)
    measure()
    return () => {
      observer.disconnect()
      board.removeEventListener('scroll', clipRows)
    }
  }, [])
  const resume = resumeThought(notes)
  const marked = resume?.bookmarked ? resume : undefined
  const showRequested = useEffectEvent(() => {
    const t = reveal && notes.find((n) => n.id === reveal.id)
    if (!t || !reveal) return
    locate(t, reveal.editing)
    consumed?.()
  })
  useLayoutEffect(() => {
    if (!reveal) return
    const frame = requestAnimationFrame(showRequested)
    return () => cancelAnimationFrame(frame)
  }, [reveal, notes])
  useLayoutEffect(() => {
    if (!open) return
    const row = rows.current?.querySelector<HTMLElement>('article[data-open]')
    if (!row) return
    const container = scroll.current!
    const top = row.getBoundingClientRect().top
    const start = toolbar.current!.getBoundingClientRect().bottom + 4
    if (top < start || top > container.getBoundingClientRect().bottom - 60) container.scrollTop += top - start
    if (!open.editing) row.querySelector<HTMLButtonElement>('.note-body')?.focus({ preventScroll: true })
  }, [open])
  const [title, ...detail] = resume?.text.trim().split('\n') ?? []
  const counts = new Map<string, number>()
  for (const t of notes) {
    if (thoughtView(t) !== view) continue
    const key = t.group_id ?? 'unsorted'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const groups = [{ id: 'unsorted', name: 'Unsorted' }, ...board.groups]
  const group = board.groups.find((g) => g.id === filter)
  const source = notes.filter((t) => thoughtView(t) === view).sort((a, b) => timestamp(b) - timestamp(a))
  const byId = new Map(source.map((t) => [t.id, t]))
  const selection = selectedIds.flatMap((id) => byId.get(id) ?? [])
  const shown = source.filter(
    (t) =>
      (!intent || intent === t.intent) &&
      (t !== marked || open?.id === t.id || selecting || !!filter || !!query || !!intent) &&
      (!filter || (t.group_id ?? 'unsorted') === filter) &&
      t.text.toLowerCase().includes(query.trim().toLowerCase()),
  )
  async function change(action: string, items: Thought[] = [], extra: Record<string, string | null> = {}) {
    if (busy) return
    setBusy(true)
    setError('')
    const operation_id = crypto.randomUUID()
    try {
      if (action === 'undo') await client.commit('undo', { operation_id, receipt })
      else
        await client.commit('organize', {
          operation_id,
          action,
          project_id: id,
          thoughts: items.map(({ id, revision }) => ({ id, revision })),
          ...extra,
        })
      setOpen(undefined)
      setReceipt(action === 'undo' ? undefined : operation_id)
      if (action === 'remove') setFilter('')
      if (action === 'group') setName('')
      select([])
      refresh()
    } catch {
      setError('Couldn’t confirm the change. Check the latest copy and try again.')
      select([])
      refresh()
    } finally {
      setBusy(false)
    }
  }
  function toggle(t: Thought) {
    const ids = selection.map((s) => s.id)
    select(ids.includes(t.id) ? ids.filter((id) => id !== t.id) : [...ids, t.id])
  }
  function back() {
    scroll.current?.scrollTo({
      top: 0,
      behavior:
        scroll.current?.closest('[data-still=true]') || matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'instant'
          : 'smooth',
    })
    cue.current?.focus({ preventScroll: true })
  }
  return (
    <>
      {jump &&
        marked &&
        jumpTarget &&
        createPortal(
          <button className="board-jump" aria-label="Return to bookmark" onClick={back}>
            <Bookmark fill="currentColor" />
          </button>,
          jumpTarget,
        )}
      <div
        ref={scroll}
        className="flight-work project-board"
        onScroll={(e) => setJump(e.currentTarget.scrollTop >= (cue.current?.offsetHeight ?? Infinity))}
      >
        {resume ? (
          <section ref={cue} tabIndex={-1} className={marked ? 'flight-bookmark' : 'recent-cue'}>
            {marked && (
              <>
                <i />
                <button
                  aria-label="Remove bookmark"
                  className="remove-mark"
                  disabled={busy}
                  onClick={() => void change('unbookmark', [marked])}
                >
                  <Bookmark fill="currentColor" />
                </button>
              </>
            )}
            <div>
              {marked ? 'Pick up here' : 'Last thought'} <small>{age(resume)}</small>
            </div>
            <h2>
              <button onClick={() => locate(resume)}>{title}</button>
            </h2>
            {detail.length > 0 && <p>{detail.join(' ')}</p>}
          </section>
        ) : (
          <h2 className="recent-cue">What’s on your mind?</h2>
        )}
        {board.references.length > 0 && (
          <div className="flight-refs" tabIndex={0}>
            References{' '}
            {board.references.map((r) => (
              <button key={r.id} onClick={() => browse?.({ kind: 'reference', target: r.id })}>
                <FileText />
                {r.available ? r.title : 'Unavailable reference'}
              </button>
            ))}
          </div>
        )}
        <div className="flight-columns">
          <aside>
            <h2>Groups</h2>
            {groups.map((g) => (
              <button
                key={g.id}
                aria-pressed={g.id === filter}
                onClick={() => setFilter(filter === g.id ? '' : g.id)}
              >
                {g.name}
                <small>{counts.get(g.id) ?? 0}</small>
              </button>
            ))}
            <button
              className="group-action add-group"
              aria-label="New group"
              onClick={() => creation.current?.showModal()}
            >
              <Plus />
            </button>
            {group && (
              <button
                className="group-action"
                onClick={() => {
                  setPreview(notes.filter((t) => t.group_id === group.id))
                  removal.current?.showModal()
                }}
              >
                Remove group
              </button>
            )}
          </aside>
          <section>
            <div ref={toolbar} className="board-tools">
              <ThoughtTabs
                value={view}
                change={(v) => {
                  setView(v)
                  setOpen(undefined)
                  setSelecting(false)
                  select([])
                }}
              />
              <button
                aria-label="Search thoughts"
                aria-pressed={searching}
                onClick={() => {
                  setSearching(!searching)
                  setQuery('')
                }}
              >
                <Search />
              </button>
              <button
                className="board-select"
                aria-pressed={selecting}
                onClick={() => {
                  setOpen(undefined)
                  setSelecting(!selecting)
                  select([])
                }}
              >
                {selecting ? 'Done' : 'Select'}
              </button>
              {searching && (
                <input
                  autoFocus
                  type="search"
                  placeholder="Search thoughts"
                  aria-label="Search thoughts"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              )}
              <nav aria-label="Thought type">
                {['', 'note', 'thinking', 'decided'].map((v, i) => (
                  <button key={v} aria-pressed={intent === v} onClick={() => setIntent(v)}>
                    {['All', 'Notes', 'Thinking', 'Decided'][i]}
                  </button>
                ))}
                {filter && (
                  <button
                    aria-label="Clear group filter"
                    onClick={() => {
                      setFilter('')
                    }}
                  >
                    {group?.name ?? 'Unsorted'} <X />
                  </button>
                )}
                {reminders}
              </nav>
              {receipt && (
                <button disabled={busy} onClick={() => void change('undo')}>
                  Undo
                </button>
              )}
              {selection.length > 0 && (
                <div className="selection-bar">
                  <button onClick={() => select([])} aria-label="Clear selection">
                    <X />
                    {selection.length}
                  </button>
                  {archive ? (
                    <button disabled={busy} onClick={() => void change('restore', selection)}>
                      Restore
                    </button>
                  ) : (
                    <>
                      <select
                        disabled={busy}
                        value=""
                        aria-label="Move selected"
                        onChange={(e) =>
                          void change('move', selection, {
                            group_id: e.target.value === 'unsorted' ? null : e.target.value,
                          })
                        }
                      >
                        <option value="" disabled>
                          Move to…
                        </option>
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                      <button
                        disabled={busy || selection.length > 100}
                        onClick={() => {
                          develop(selection)
                          select([])
                        }}
                      >
                        Develop idea
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => void change(view === 'Completed' ? 'reopen' : 'complete', selection)}
                      >
                        {view === 'Completed' ? 'Reopen selected' : 'Complete selected'}
                      </button>
                      <button disabled={busy} onClick={() => void change('archive', selection)}>
                        Archive selected
                      </button>
                    </>
                  )}
                </div>
              )}
              {error && <span role="alert">{error}</span>}
            </div>
            <div className="thought-rows" ref={rows}>
              {shown.map((t) => (
                <article
                  key={t.id}
                  data-open={open?.id === t.id || undefined}
                  data-selecting={selecting}
                  data-intent={t.intent}
                >
                  <button
                    aria-label={'Select ' + t.text.slice(0, 40)}
                    aria-pressed={selection.some((s) => s.id === t.id)}
                    onClick={() => toggle(t)}
                  >
                    <SquareCheck />
                  </button>
                  <div>
                    <button
                      className="note-body"
                      aria-expanded={open?.id === t.id}
                      onClick={() =>
                        selecting ? toggle(t) : open?.id === t.id ? setOpen(undefined) : inspect(t)
                      }
                    >
                      {t.text}
                    </button>
                    <div className="thought-meta">
                      {t.intent !== 'note' && (
                        <span>
                          {t.intent === 'thinking' ? 'Thinking' : 'Decided ? v' + t.decision_version}
                        </span>
                      )}
                      <span>{board.groups.find((g) => g.id === t.group_id)?.name ?? 'Unsorted'}</span>
                      <span>{age(t)}</span>
                      {inspection?.hasDraft(t) && <span>Draft</span>}
                      {(t.scheduled_at || t.next_visit_after) && (
                        <span className="row-reminder">
                          {t.next_visit_after ? 'Next visit' : new Date(t.scheduled_at!).toLocaleString()}
                        </span>
                      )}
                      {t.links.map((l) => {
                        const target = l.kind === 'thought' ? notes.find((n) => n.id === l.target) : undefined
                        const label =
                          l.kind === 'thought'
                            ? target?.text.slice(0, 60)
                            : (board.link_titles?.[l.kind + ':' + l.target] ??
                              (l.kind === 'reference'
                                ? board.references.find((r) => r.id === l.target && r.available)?.title
                                : undefined))
                        return (
                          <button
                            key={l.kind + l.target}
                            className="source-chip"
                            title={label}
                            disabled={l.kind === 'thought' && !target}
                            onClick={() => (target ? locate(target) : browse?.(l))}
                          >
                            {label ?? (l.kind === 'thought' ? 'Unavailable thought' : 'Source details')}
                          </button>
                        )
                      })}
                    </div>
                    {open?.id === t.id && (
                      <ThoughtActions
                        note={t}
                        groups={board.groups}
                        inspection={inspection}
                        busy={busy}
                        startEditing={open.editing}
                        action={(action, group_id) =>
                          void change(
                            action,
                            action === 'bookmark' && marked && marked !== t ? [t, marked] : [t],
                            action === 'move' ? { group_id: group_id ?? null } : undefined,
                          )
                        }
                        close={() => setOpen(undefined)}
                        develop={() => develop([t])}
                      />
                    )}
                  </div>
                  {archive && (
                    <EraseButton
                      client={client}
                      project={id}
                      note={t}
                      busy={busy}
                      setBusy={setBusy}
                      erased={() => {
                        erased?.(t.id)
                        select([])
                        setReceipt(undefined)
                        refresh()
                      }}
                    />
                  )}
                  {!selecting && (
                    <button
                      aria-label={'Actions for ' + t.text.slice(0, 40)}
                      aria-expanded={open?.id === t.id}
                      onClick={() => (open?.id === t.id ? setOpen(undefined) : inspect(t))}
                    >
                      {open?.id === t.id ? <ChevronUp /> : <Ellipsis />}
                    </button>
                  )}
                </article>
              ))}
              {!shown.length && (
                <p>
                  {query
                    ? 'No matches'
                    : archive
                      ? 'No archived thoughts'
                      : view === 'Completed'
                        ? 'No completed thoughts'
                        : marked
                          ? 'No other thoughts here yet'
                          : 'No thoughts here yet'}
                </p>
              )}
              {view === 'Active' && <div className="visit-thoughts">{inbox}</div>}
            </div>
          </section>
        </div>
        <dialog ref={creation} aria-label="New group">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              creation.current?.close()
              void change('group', [], { name: name.trim() })
            }}
          >
            <input
              required
              maxLength={64}
              value={name}
              aria-label="Group name"
              placeholder="Group name"
              onChange={(e) => setName(e.target.value)}
            />
            <button disabled={busy || !name.trim()}>Create group</button>
            <button type="button" onClick={() => creation.current?.close()}>
              Cancel
            </button>
          </form>
        </dialog>
        <dialog ref={removal} aria-label="Remove group">
          <h2>{group?.name}</h2>
          <p>
            {preview.length} thoughts will move to Unsorted, including{' '}
            {preview.filter((t) => t.archived).length} archived.
          </p>
          {preview.map((t) => (
            <p key={t.id}>{t.text.slice(0, 100)}</p>
          ))}
          <button onClick={() => removal.current?.close()}>Cancel</button>
          <button
            disabled={!group || busy}
            onClick={() => {
              removal.current?.close()
              void change('remove', preview, { group_id: filter })
            }}
          >
            Remove group
          </button>
        </dialog>
      </div>
    </>
  )
}
