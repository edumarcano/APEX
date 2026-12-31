import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronDown, GitFork, ListFilter, Pencil, X } from 'lucide-react'
import type { Moment, WorkspaceClient } from './workspaceData'
import type { Thought, ThoughtLink } from './types'
import type { DraftSession } from './useThoughtDrafts'
import './projectHistory.css'

type Props = {
  id: string
  client: WorkspaceClient
  notes: Thought[]
  archived?: boolean
  session?: DraftSession
  capture?: ReactNode
  browse?: (source: ThoughtLink) => void
  recover?: (note: Thought, text: string) => void
}

function traceNodes(rows: Moment[], start: string) {
  const edges = new Map<string, Set<string>>()
  function connect(a: string, b: string) {
    if (!edges.has(a)) edges.set(a, new Set())
    edges.get(a)!.add(b)
  }
  for (const row of rows)
    for (const link of row.links) {
      connect(row.node, link)
      connect(link, row.node)
    }
  const found = new Set([start])
  for (const node of found) for (const next of edges.get(node) ?? []) found.add(next)
  return found
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
function identity(row: Moment) {
  return JSON.stringify([row.node, row.event])
}
function Details({
  row,
  note,
  session,
  browse,
  recover,
  trace,
  all,
}: Pick<Props, 'session' | 'browse' | 'recover'> & {
  row: Moment
  note?: Thought
  trace?: () => void
  all: Moment[]
}) {
  const [selection, setSelection] = useState<number>()
  const [compare, setCompare] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const moment = body.current?.parentElement
    const list = moment?.closest('.history-list')
    if (!moment || !list) return
    const extra = moment.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 30
    const space = moment.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (extra > 0 && space > 0) list.scrollTop += Math.min(extra, space)
  }, [compare, selection])
  const choices = row.versions
  const version =
    choices.find((v) => v.number === selection) ?? choices.find((v) => v.decision) ?? choices.at(-1)
  const earlier = version && note && version.number !== note.text_version
  const editing =
    note && [session?.active, ...(session?.others ?? [])].some((e) => e?.draft.thought_id === note.id)
  const prior = all
    .findLast(
      (m) => m.node === row.node && m.versions.length && m.versions.at(-1)!.number < (version?.number ?? 0),
    )
    ?.versions.at(-1)
  const contrast = earlier ? note?.text : (choices.at(-2)?.text ?? prior?.text)
  const [kind, ...pieces] = row.node.split(':')
  return (
    <div className="moment-detail" ref={body}>
      {choices.length > 1 && (
        <div className="moment-versions">
          {choices.map((v) => (
            <button key={v.number} aria-pressed={version === v} onClick={() => setSelection(v.number)}>
              v{v.number}
              {v.decision ? ' · Decision' : ''}
            </button>
          ))}
        </div>
      )}
      {version && (
        <div className="moment-text">
          <div>
            {compare && contrast !== undefined && <small>Version {version.number}</small>}
            <p>{version.text}</p>
          </div>
          {compare && contrast !== undefined && (
            <div>
              <small>{earlier ? 'Current' : 'Previous'}</small>
              <p>{contrast}</p>
            </div>
          )}
        </div>
      )}
      {!version && <p>{new Date(row.at).toLocaleString()}</p>}
      <div className="moment-actions">
        {trace && (
          <button onClick={trace}>
            <GitFork />
            Trace this idea
          </button>
        )}
        {version && contrast !== undefined && (
          <button aria-pressed={compare} onClick={() => setCompare(!compare)}>
            {compare ? 'Hide comparison' : 'Compare'}
          </button>
        )}
        {earlier &&
          recover &&
          !note.archived &&
          (editing ? (
            <span>Finish the open edit to use this version.</span>
          ) : (
            <button onClick={() => recover(note, version.text)}>Use this version</button>
          ))}
        {browse && (kind === 'item' || kind === 'reference') && (
          <button onClick={() => browse({ kind, target: pieces.join(':') })}>
            Open in Library
            <ArrowUpRight />
          </button>
        )}
      </div>
    </div>
  )
}

export function ProjectHistory({
  id,
  client,
  notes,
  archived = false,
  capture,
  session,
  browse,
  recover,
}: Props) {
  const [rows, setRows] = useState<Moment[]>()
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  const [newest, order] = useState(true)
  const [expanded, expand] = useState<string>()
  const [thread, setThread] = useState<string>()
  const [detail, setDetail] = useState<string>()
  const list = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const captureWindow = useRef<HTMLDialogElement>(null)
  const position = useRef(0)
  useEffect(() => {
    const c = new AbortController()
    void client.history(id, c.signal, archived).then(
      (result) => {
        if (!c.signal.aborted) {
          setRows(result)
          setError(false)
        }
      },
      () => {
        if (!c.signal.aborted) setError(true)
      },
    )
    return () => c.abort()
  }, [client, id, archived, attempt, notes])
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true })
    if (list.current) list.current.scrollTop = thread ? 0 : position.current
  }, [thread])
  const active = thread ? detail : expanded
  const linked = useMemo(
    () =>
      rows && active
        ? traceNodes(rows, rows.find((r) => identity(r) === active)?.node ?? '')
        : new Set<string>(),
    [rows, active],
  )
  const groups = useMemo(() => {
    const visible = thread ? traceNodes(rows ?? [], thread) : null
    const sessions = new Map<string, Moment[]>()
    for (const row of rows ?? []) {
      if (visible && !visible.has(row.node)) continue
      const key = thread ? identity(row) : (row.visit ?? identity(row))
      if (!sessions.has(key)) sessions.set(key, [])
      sessions.get(key)!.push(row)
    }
    const result = Array.from(sessions.values()).sort(
      (a, b) => Date.parse(a.at(-1)!.at) - Date.parse(b.at(-1)!.at),
    )
    return !thread && newest ? result.reverse().map((group) => group.reverse()) : result
  }, [rows, thread, newest])
  return (
    <section className="project-history" aria-label="Project history">
      <div className="history-tools">
        <h2 tabIndex={-1} ref={title}>
          History
        </h2>
        {thread ? (
          <button className="history-all" onClick={() => setThread(undefined)}>
            <ArrowLeft />
            All history
          </button>
        ) : (
          <button
            className="history-order"
            onClick={() => {
              order(!newest)
              if (list.current) list.current.scrollTop = 0
            }}
          >
            <ListFilter />
            {newest ? 'Newest first' : 'Oldest first'}
          </button>
        )}
        {capture && (
          <button
            aria-label="Capture in History"
            title="Capture in History (N)"
            className="history-new"
            onClick={() => {
              captureWindow.current?.showModal()
              captureWindow.current?.querySelector('textarea')?.focus()
            }}
          >
            <Pencil />
          </button>
        )}
      </div>
      <div className="history-list" ref={list} tabIndex={0}>
        {error ? (
          <button onClick={() => retry((v) => v + 1)}>Couldn’t load History · Retry</button>
        ) : !rows ? (
          <p role="status">Opening…</p>
        ) : !groups.length ? (
          <p>No saved changes yet.</p>
        ) : (
          groups.flatMap((group) =>
            group.map((row, index) => {
              const key = identity(row)
              const open = key === active
              const date = new Date(!thread && newest ? group.at(-1)!.at : group[0].at)
              const thought = row.node.startsWith('thought:')
                ? notes.find((t) => t.id === row.node.slice(8))
                : undefined
              const trace = !thread && open && rows.some((r) => r.node !== row.node && linked.has(r.node))
              const labels = [
                row.kind,
                ...new Set(row.actions),
                row.versions.length > 1 && row.versions.length + ' versions',
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <div key={key} className="history-moment" data-kind={row.kind}>
                  {!index && (
                    <time dateTime={date.toISOString()}>
                      {day.format(date)}
                      <span>
                        {date.getFullYear() !== new Date().getFullYear() ? date.getFullYear() + ' · ' : ''}
                        {time.format(date)}
                      </span>
                    </time>
                  )}
                  <div>
                    <button
                      className="moment-toggle"
                      aria-expanded={open}
                      onClick={() => (thread ? setDetail : expand)(open ? undefined : key)}
                    >
                      <span>
                        <small>{labels}</small>
                        <strong>{row.title}</strong>
                      </span>
                      <ChevronDown />
                    </button>
                    {open && (
                      <Details
                        row={row}
                        note={thought}
                        session={session}
                        browse={browse}
                        recover={recover}
                        all={rows}
                        trace={
                          trace
                            ? () => {
                                position.current = list.current?.scrollTop ?? 0
                                setDetail(key)
                                setThread(row.node)
                              }
                            : undefined
                        }
                      />
                    )}
                  </div>
                </div>
              )
            }),
          )
        )}
      </div>
      {capture && (
        <dialog className="live-capture" ref={captureWindow} aria-label="History thought">
          <button aria-label="Close" onClick={() => captureWindow.current?.close()}>
            <X />
          </button>
          <h2>New thought</h2>
          {capture}
        </dialog>
      )}
    </section>
  )
}
