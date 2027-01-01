import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Search } from 'lucide-react'
import type { LynxScope, LynxItem } from '../types/runs'
import type { WorkspaceClient } from './workspaceData'
import type { WorkspaceProject } from './types'
import { fromReference } from './workspaceSources'

type Props = {
  api: WorkspaceClient
  projects: WorkspaceProject[]
  scope: LynxScope
  target?: LynxItem
  archived: boolean
  close: () => void
  attach?: (item: LynxItem) => void
}

async function lookup(
  api: WorkspaceClient,
  project: string,
  query: string,
  archived: boolean,
  signal: AbortSignal,
  target?: LynxItem,
) {
  const items: LynxItem[] = []
  const kind = target?.item_kind
  if (target?.item_kind === 'notion') return [{ ...target, title: await api.memory(target.item_id, signal) }]
  if (!kind || kind === 'thought') {
    const thoughts = project
      ? (await api.board(project, signal)).thoughts
      : await api.thoughts(null, signal, true)
    for (const t of thoughts.filter((t) => !t.archived || (project && archived)))
      items.push({
        project_id: project,
        item_kind: 'thought',
        item_id: t.id,
        revision: t.revision,
        title: t.completed ? 'Completed · ' + t.text : t.text,
      })
  }
  if (project && (!kind || kind === 'reference')) {
    const { references } = await api.sources.snapshot(project, signal)
    for (const r of references)
      if (r.available && r.source.kind !== 'pin') {
        items.push({
          project_id: project,
          item_kind: 'reference',
          item_id: r.id,
          title: fromReference(r).title,
        })
      }
  }
  if (project && (!kind || kind === 'github')) {
    const { rows } = await api.sources.page(project, query, null, signal, target?.item_id)
    for (const r of rows)
      if (r.available)
        items.push({ project_id: project, item_kind: 'github', item_id: r.link.target, title: r.title })
  }
  if (kind === 'project') {
    const current = (await api.projects(signal)).projects.find(
      (p) => p.id === project && p.placement !== 'archived',
    )
    if (current && target?.item_id === project) items.push({ ...target, title: current.name })
  }
  return items.filter((i) =>
    target
      ? i.item_id === target.item_id
      : i.item_kind === 'github' || i.title?.toLowerCase().includes(query.trim().toLowerCase()),
  )
}

export function ChatSources({ api, projects, scope, target, archived, close, attach }: Props) {
  const [project, setProject] = useState(
    target?.project_id ??
      (scope.kind === 'project' ? scope.project_id : scope.kind === 'all' ? projects[0]?.id : ''),
  )
  const [query, setQuery] = useState('')
  const [preview, setPreview] = useState<LynxItem>()
  const [page, setPage] = useState<{ project: string; query: string; items: LynxItem[]; failed?: boolean }>()
  const panel = useRef<HTMLDivElement>(null)
  const allowed =
    target?.item_kind === 'notion' ||
    (scope.kind === 'general'
      ? project === '' && (!target || target.item_kind === 'thought')
      : !!project &&
        projects.some((p) => p.id === project) &&
        (scope.kind === 'all' || scope.project_id === project))
  useEffect(() => {
    const controller = new AbortController()
    if (!allowed || project === undefined) return
    const timer = window.setTimeout(
      () => {
        void lookup(api, project, query, archived, controller.signal, target)
          .then((items) => {
            if (!controller.signal.aborted) setPage({ project, query, items })
          })
          .catch(() => {
            if (!controller.signal.aborted) setPage({ project, query, items: [], failed: true })
          })
      },
      query && !target ? 200 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [api, project, allowed, query, archived, target])
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('input,button:last-child')?.focus()
  }, [preview])
  const current = !allowed
    ? { items: [], failed: true }
    : page && page.project === project && page.query === query
      ? page
      : undefined
  const item = target ? current?.items[0] : allowed ? preview : undefined
  return (
    <div className="chat-sources" ref={panel}>
      <button type="button" onClick={() => (preview ? setPreview(undefined) : close())}>
        <ArrowLeft /> {preview ? 'Results' : 'Conversation'}
      </button>
      {!target && !item && (
        <>
          {scope.kind === 'all' && (
            <select aria-label="Look in project" value={project} onChange={(e) => setProject(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <label>
            <Search />
            <input
              autoFocus
              aria-label="Find an attachment"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={project ? 'Find thoughts, issues or references' : 'Find a saved thought'}
            />
          </label>
        </>
      )}
      {item ? (
        <>
          <small>
            {item.item_kind === 'notion' ? (
              'Notion excerpt'
            ) : (
              <>
                {item.item_kind} · {projects.find((p) => p.id === project)?.name ?? 'General'}
              </>
            )}
          </small>
          <p>{item.title}</p>
          {attach && (
            <button className="attach-confirm" onClick={() => attach(item)}>
              Attach to question
            </button>
          )}
        </>
      ) : !current ? (
        <p>{project === undefined ? 'No projects available' : 'Looking up…'}</p>
      ) : current.failed || !current.items.length ? (
        <p>{target || current.failed ? 'Source unavailable' : 'No matches'}</p>
      ) : (
        current.items.map((row) => (
          <button key={row.item_kind + row.item_id} onClick={() => setPreview(row)}>
            <small>{row.item_kind}</small>
            <span>{row.title}</span>
          </button>
        ))
      )}
    </div>
  )
}
