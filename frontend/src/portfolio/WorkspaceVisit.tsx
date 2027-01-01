import { CrestContext, useCrestActivity } from './crest'
import type { ChatMemory } from '../hooks/useLynxThread'
import type { ConversationAttachment } from '../types/runs'
import { DeferredPresentation } from '../components/DeferredPresentation'
import { ProjectHistory } from './ProjectHistory'
import { LibraryDrawer } from './LibraryDrawer'
import { useVisitFeedback } from './useVisitFeedback'
import { DueList, type Reminder } from './Reminders'
import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { ProjectFlight } from './ProjectFlight'
import { CreateLocalProject } from './ProjectManagement'
import { GeneralThoughts } from './GeneralThoughts'
import { resumeThought, thoughtView } from './thoughtView'
import { type Inspection } from './ThoughtActions'
import { ProjectBoard } from './ProjectBoard'
import { ThoughtComposer } from './ThoughtComposer'
import { useThoughtDrafts } from './useThoughtDrafts'
import { projectRequest } from './projectChoices'
import { API_ENDPOINTS } from '../lib/api'
import { PreviewStar } from './PreviewStar'
import type { SkyProject } from './sky'
import type { Board, Thought, ThoughtDraft, ThoughtLink, WorkspaceProject } from './types'
import { workspaceClient, type WorkspaceClient } from './workspaceData'
import { WorkspaceError, workspaceRequest } from './requests'
import './visit.css'

const loadChat = () => import('./WorkspaceChat')
type Initial = {
  client: WorkspaceClient
  projects: WorkspaceProject[]
  revision: number
  drafts: ThoughtDraft[]
  general: Thought[]
  scheduled: Thought[]
}
type State = Initial | 'loading' | 'changed' | 'failed' | { upgrade: WorkspaceClient['mode'] }

export default function WorkspaceVisit() {
  const activity = useCrestActivity()
  const { beginSync } = activity
  const [state, setState] = useState<State>('loading')
  const conflict = useCallback(() => setState('changed'), [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const { mode } = await (
        await projectRequest(API_ENDPOINTS.portfolio + '/workspace/mode', signal)
      ).json()
      if (mode !== 'production' && mode !== 'sandbox' && mode !== 'demo') throw Error('Unknown profile')
      const client = workspaceClient(
        mode,
        () => {
          if (!signal.aborted) setState('changed')
        },
        beginSync,
      )
      const collection = await client.projects(signal).catch((error) => {
        if (!(error instanceof WorkspaceError) || error.status !== 409) throw error
        if (!signal.aborted) setState({ upgrade: mode })
      })
      if (!collection || signal.aborted) return
      const [drafts, general, scheduled] = await Promise.all([
        client.drafts(signal),
        client.thoughts(null, signal, true),
        client.scheduled(signal),
      ])
      if (!signal.aborted) setState({ client, ...collection, drafts, general, scheduled })
    }
    void load().catch(() => {
      if (!signal.aborted) setState((current) => (current === 'changed' ? current : 'failed'))
    })
    return () => controller.abort()
  }, [beginSync])
  if (typeof state !== 'string' && 'upgrade' in state) return <Upgrade mode={state.upgrade} />
  if (typeof state !== 'string')
    return (
      <CrestContext value={activity}>
        <Session {...state} conflict={conflict} />
      </CrestContext>
    )
  return (
    <main className="workspace-message">
      <p role="status">
        {
          {
            loading: 'Opening workspace…',
            changed: 'The active mode changed. Reload to continue.',
            failed: 'Couldn’t load this workspace.',
          }[state]
        }
      </p>
      {state !== 'loading' && <button onClick={() => location.reload()}>Reload</button>}
    </main>
  )
}
type UpgradePreview = {
  proof: string
  choose: boolean
  pins: number
  references: number
  projects: { id: string; name: string; placement: 'focus' | 'deck' | 'archived' }[]
}

function Upgrade({ mode }: { mode: WorkspaceClient['mode'] }) {
  const [preview, setPreview] = useState<UpgradePreview>()
  const [focus, choose] = useState('')
  const [issue, fail] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    void workspaceRequest(mode, 'upgrade', 'POST', undefined, c.signal)
      .then((data) => {
        if (c.signal.aborted) return
        if (
          !data ||
          typeof data !== 'object' ||
          !('proof' in data) ||
          typeof data.proof !== 'string' ||
          !('projects' in data) ||
          !Array.isArray(data.projects)
        )
          throw Error()
        setPreview(data as UpgradePreview)
      })
      .catch(() => {
        if (!c.signal.aborted) fail(true)
      })
    return () => c.abort()
  }, [mode])
  async function apply() {
    if (!preview || busy || (preview.choose && !focus)) return
    setBusy(true)
    const query = new URLSearchParams({ confirm: preview.proof })
    if (focus) query.set('focus', focus)
    try {
      const data = await workspaceRequest(mode, 'upgrade?' + query, 'POST')
      if (!data || typeof data !== 'object' || !('ready' in data) || data.ready !== true) throw Error()
      location.reload()
    } catch {
      fail(true)
    }
  }
  return (
    <main className="workspace-message">
      <section className="upgrade-review">
        <h1>Bring your projects into APEX</h1>
        {issue ? (
          <>
            <p role="alert">Could not verify the upgrade. Reload to check your profile before continuing.</p>
            <button onClick={() => location.reload()}>Reload</button>
          </>
        ) : !preview ? (
          <p role="status">Checking your projects...</p>
        ) : (
          <>
            <p>
              {preview.pins} pins become thoughts. Done goes to the archive. {preview.references} references
              stay linked.
            </p>
            {preview.choose && <p>Choose one project to start in focus.</p>}
            {preview.projects.map((project) => (
              <label key={project.id}>
                {preview.choose && project.placement !== 'archived' && (
                  <input
                    type="radio"
                    name="focus"
                    checked={focus === project.id}
                    disabled={busy}
                    onChange={() => choose(project.id)}
                  />
                )}
                {project.name}
                <span>
                  {focus === project.id || project.placement === 'focus'
                    ? 'In focus'
                    : project.placement === 'archived'
                      ? 'Archived'
                      : 'On deck'}
                </span>
              </label>
            ))}
            <p>
              A recovery copy keeps the original order, roles and status. Your external files stay in place.
            </p>
            <button disabled={busy || (preview.choose && !focus)} onClick={apply}>
              {busy ? 'Upgrading...' : 'Upgrade workspace'}
            </button>
          </>
        )}
      </section>
    </main>
  )
}

function toStar(p: WorkspaceProject): SkyProject {
  return {
    id: p.id,
    name: p.name,
    placement: p.placement,
    color: p.color ?? '#ffc16d',
    activity: p.activity
      ? {
          saved: p.activity.saved,
          daysSinceEdit: p.activity.days_since_edit,
          active: p.activity.active,
          weeks: p.activity.weeks,
        }
      : { saved: 0, daysSinceEdit: 60, active: 0, weeks: 0 },
  }
}

function Session({
  client: api,
  projects: initial,
  revision: initialRevision,
  drafts,
  general,
  scheduled,
  conflict,
}: Initial & { conflict: () => void }) {
  const [sessions] = useState(() => new Map<string, ChatMemory>())
  const [chat, setChat] = useState<{ id?: string; item?: ConversationAttachment }>()
  const closeChat = () => setChat(undefined)
  const [past, setPast] = useState<string>()
  useEffect(() => {
    api.clock.begin()
    const events = ['keydown', 'pointerdown', 'wheel', 'pointermove']
    for (const event of events) window.addEventListener(event, api.clock.activity, { passive: true })
    return () => {
      for (const event of events) window.removeEventListener(event, api.clock.activity)
    }
  }, [api])
  useEffect(() => {
    const controller = new AbortController()
    const active = new Set(initial.filter((p) => p.placement !== 'archived').map((p) => p.id))
    void api.sources.refreshDue(active, controller.signal).catch(() => {
      // Offline startup keeps the last local snapshot available.
    })
    return () => controller.abort()
  }, [api, initial])
  const [reminders, setReminders] = useState(scheduled)
  const [visits, setVisits] = useState<Record<string, string>>({})
  const [{ projects, revision }, setCollection] = useState({ projects: initial, revision: initialRevision })
  const { feedback, enter, leave, startCommit } = useVisitFeedback()
  const generation = useRef(0)
  const reload = useCallback(async () => {
    const ticket = ++generation.current
    const snapshot = await api.projects()
    if (ticket === generation.current)
      setCollection((old) => (snapshot.revision >= old.revision ? snapshot : old))
    return snapshot
  }, [api])
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'visible') void reload().catch(startCommit().failed)
    }
    const timer = setInterval(resume, 3600000)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [reload, startCommit])
  const arrangement = useMemo(
    () => ({
      revision,
      reload: async () => {
        await reload()
      },
      save: async (expected: number, order: import('./arrangement').Order) => {
        const version = await api.arrange(expected, order.focus, order.deck)
        const ids = [...order.focus, ...order.deck]
        setCollection((old) => {
          if (old.revision !== expected) return old
          const byId = new Map(old.projects.map((p) => [p.id, p]))
          const live = ids.map((id, i) => {
            const project = byId.get(id)!
            const placement = i < order.focus.length ? ('focus' as const) : ('deck' as const)
            const position = i < order.focus.length ? i : i - order.focus.length
            return {
              ...project,
              placement,
              position,
              revision:
                project.revision + Number(project.placement !== placement || project.position !== position),
            }
          })
          return {
            revision: version,
            projects: [...live, ...old.projects.filter((p) => p.placement === 'archived')],
          }
        })
        return version
      },
    }),
    [revision, reload, api],
  )
  const [receipt, setReceipt] = useState<{ id: string; project: string }>()
  const client = useMemo<WorkspaceClient>(
    () => ({
      ...api,
      async commit(path, body) {
        const effect = startCommit()
        try {
          return await api.commit(path, body, (id) => {
            const project =
              id ?? (path === 'undo' && receipt?.id === body.receipt ? (receipt?.project ?? null) : null)
            effect.saved(project, project ? visits[project] : undefined)
            void reload().catch(effect.failed)
          })
        } catch (error) {
          effect.failed()
          throw error
        }
      },
    }),
    [api, reload, visits, startCommit, receipt],
  )
  const [boards, setBoards] = useState<Record<string, Board>>({})
  const [filters, setFilters] = useState<Record<string, string>>({})
  const reads = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const pending = reads.current
    return () => {
      for (const c of pending.values()) c.abort()
    }
  }, [])
  const [notes, setNotes] = useState<Record<string, Thought[]>>({ '': general })
  const stars = useMemo(
    () =>
      projects.map((p) => ({
        ...toStar(p),
        cue: notes[p.id] ? resumeThought(notes[p.id])?.text : (p.bookmark ?? undefined),
      })),
    [projects, notes],
  )
  function filter(id: string) {
    const current = filters[id]
    return current === 'unsorted' || boards[id]?.groups.some((g) => g.id === current) ? current : ''
  }
  const [loadError, setLoadError] = useState<string>()
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState('')
  const merge = useCallback((thought: Thought) => {
    setReminders((old) => [
      ...(thought.scheduled_at && thoughtView(thought) === 'Active' ? [thought] : []),
      ...old.filter((t) => t.id !== thought.id),
    ])
    setNotes((old) => {
      const next = { ...old }
      for (const key of Object.keys(next)) next[key] = next[key].filter((t) => t.id !== thought.id)
      const key = thought.project_id ?? ''
      next[key] = [thought, ...(next[key] ?? [])]
      return next
    })
  }, [])
  const visit = useCallback(
    (id: string) => {
      reads.current.get(id)?.abort()
      const controller = new AbortController()
      reads.current.set(id, controller)
      setLoadError(undefined)
      void client.board(id, controller.signal).then(
        (board) => {
          if (controller.signal.aborted) return
          setReminders((old) => [
            ...old.filter((t) => t.project_id !== id),
            ...board.thoughts.filter((t) => thoughtView(t) === 'Active' && t.scheduled_at),
          ])
          setBoards((old) => ({ ...old, [id]: board }))
          setNotes((old) => ({ ...old, [id]: board.thoughts }))
        },
        () => {
          if (!controller.signal.aborted) setLoadError(id)
        },
      )
    },
    [client],
  )
  const session = useThoughtDrafts(client, drafts, (thought) => {
    merge(thought)
    if (thought.project_id) visit(thought.project_id)
  })
  async function move(project: string, thought?: Thought) {
    if (moving || (!thought && !receipt)) return
    setMoving(true)
    setError('')
    const operation_id = crypto.randomUUID()
    try {
      const results = thought
        ? await client.commit('file', {
            operation_id,
            project_id: project,
            thoughts: [{ id: thought.id, revision: thought.revision }],
          })
        : await client.commit('undo', { operation_id, receipt: receipt!.id })
      for (const result of results) {
        session(result.project_id).followMove(result)
        merge(result)
      }
      visit(project)
      setReceipt(thought ? { id: operation_id, project } : undefined)
    } catch {
      setError('Couldn’t confirm this change. Reload to check the latest copy.')
    } finally {
      setMoving(false)
    }
  }
  async function remind(t: Thought, reminder: Reminder | { intent: Thought['intent'] }) {
    const [saved] = await client.commit('thoughts', {
      operation_id: crypto.randomUUID(),
      project_id: t.project_id,
      thought_id: t.id,
      expected_revision: t.revision,
      text: t.text,
      ...reminder,
    })
    merge(saved)
    if (t.project_id) visit(t.project_id)
  }
  const [library, setLibrary] = useState<{
    id: string
    source?: ThoughtLink
    draft?: ThoughtDraft
    target?: Thought
  }>()
  const [reveal, setReveal] = useState<{ project: string; id: string; editing: boolean }>()
  function editor(id: string | null, history = false, inline?: Thought, close?: () => void) {
    const writing = session(id, history, inline?.id ?? null)
    return (
      <ThoughtComposer
        ask={(item) => setChat({ id: id ?? undefined, item })}
        attach={id && !history ? () => setLibrary({ id, draft: writing.active?.draft }) : undefined}
        inline={inline}
        close={close}
        titles={id ? boards[id]?.link_titles : undefined}
        home={id === null}
        visit={id ? visits[id] : undefined}
        session={writing}
        groups={id ? boards[id]?.groups : undefined}
        group={!history && id && filter(id) !== 'unsorted' ? filter(id) || null : null}
        projects={projects}
        thoughts={notes[id ?? ''] ?? []}
      />
    )
  }
  function inspection(id: string | null): Inspection {
    return {
      editor: (t, close) => editor(id, false, t, close),
      hasDraft: (t) => !!session(id, false, t.id).active,
      update: remind,
      visit: id ? visits[id] : undefined,
      ask: (t) =>
        setChat({
          id: id ?? undefined,
          item: {
            project_id: id ?? '',
            item_kind: 'thought',
            item_id: t.id,
            title: t.text,
            revision: t.revision,
          },
        }),
      link: id
        ? (t) => {
            const draft = session(id, false, t.id).active?.draft
            setLibrary(draft ? { id, draft } : { id, target: t })
          }
        : undefined,
    }
  }
  function closePast() {
    setPast(undefined)
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('.history-launch')?.focus({ preventScroll: true }),
    )
  }
  const inbox = notes[''].filter((t) => thoughtView(t) === 'Active')
  return (
    <>
      {chat && (
        <DeferredPresentation
          load={loadChat}
          componentProps={{
            ...chat,
            api: client,
            changed: (id, rows) => {
              if (id) visit(id)
              else rows.forEach(merge)
            },
            sessions,
            editor: (origin, history, draftId) => {
              const scope = session(origin, history)
              const match = [scope.active, ...scope.others].find((e) => e?.draft.id === draftId)
              return session(origin, history, match?.draft.thought_id ?? null)
            },
            projects: projects.filter((p) => p.placement !== 'archived'),
            close: closeChat,
            conflict,
          }}
          fallback={
            <button className="projects-settings-error" onClick={closeChat}>
              Cancel opening Lynx
            </button>
          }
          renderError={(retry) => (
            <div className="projects-settings-error" role="alert">
              Lynx unavailable.
              <button onClick={retry}>Retry</button>
              <button onClick={closeChat}>Close</button>
            </div>
          )}
        />
      )}
      <ProjectFlight
        projects={stars}
        workspace={{
          conflict,
          mode: api.mode,
          ask: (id) => setChat({ id }),
          count: inbox.length,
          past,
          showPast: setPast,
          closePast,
          history: (id) => (
            <ProjectHistory
              key={id}
              client={api}
              id={id}
              notes={notes[id] ?? []}
              capture={editor(id, true)}
              session={session(id)}
              browse={(source) => setLibrary({ id, source })}
              recover={(note, text) => {
                session(id).start(text, note)
                setPast(undefined)
                setReveal({ project: id, id: note.id, editing: true })
              }}
            />
          ),
          browse: (id) => setLibrary({ id }),
          library: (id) =>
            library?.id === id && (
              <LibraryDrawer
                key={id}
                id={id}
                name={projects.find((p) => p.id === id)?.name ?? ''}
                client={client}
                notes={notes[id] ?? []}
                ask={(item) => setChat({ id, item })}
                initial={library.source}
                draft={library.draft}
                session={session(id, false, library.draft ? library.draft.thought_id : undefined)}
                targetThought={library.target}
                draftTitles={(titles) =>
                  setBoards((old) => ({
                    ...old,
                    [id]: { ...old[id], link_titles: { ...old[id].link_titles, ...titles } },
                  }))
                }
                onReferenceChange={() => startCommit().saved(id, visits[id])}
                edit={(note) => {
                  setPast(undefined)
                  setReveal({ project: id, id: note.id, editing: false })
                }}
                close={() => setLibrary(undefined)}
                refresh={async () => {
                  visit(id)
                  await reload()
                }}
                saved={(note) => {
                  merge(note)
                  visit(id)
                }}
              />
            ),
          arrangement,
          feedback,
          leave: () => {
            setReveal(undefined)
            setPast(undefined)
            api.clock.begin()
            return leave()
          },
          visit: (id) => {
            setPast(undefined)
            api.clock.begin()
            const token = enter(id)
            setVisits((old) => ({ ...old, [id]: token }))
            visit(id)
          },
          reminders: (
            <DueList
              thoughts={reminders.filter(
                (t) =>
                  !t.project_id || projects.some((p) => p.id === t.project_id && p.placement !== 'archived'),
              )}
              save={remind}
              projectName={(t) =>
                t.project_id ? (projects.find((p) => p.id === t.project_id)?.name ?? 'Project') : 'General'
              }
            />
          ),
          manage: {
            projects,
            revision,
            client: api,
            preview: (color, id) => <PreviewStar color={color} id={id} />,
            refresh: async () => {
              const latest = await reload()
              const archived = new Set(
                latest.projects.filter((p) => p.placement === 'archived').map((p) => p.id),
              )
              setReminders((old) => old.filter((t) => !t.project_id || !archived.has(t.project_id)))
            },
          },
          composer: editor,
          create: (formed) => (
            <CreateLocalProject
              first={!projects.some((p) => p.placement !== 'archived')}
              preview={(color) => <PreviewStar color={color} />}
              create={async (name, operation, color, logo) => {
                const saved = await client.create(name, operation, color, logo)
                const { projects: latest } = await reload()
                const project = latest.find((p) => p.id === saved.id)
                if (!project || project.placement === 'archived') throw new Error('Project unavailable')
                formed(toStar(project))
              }}
            />
          ),
          general: (
            <GeneralThoughts
              notes={notes['']}
              projects={projects}
              inspection={inspection(null)}
              client={client}
              merge={merge}
              file={(id, t) => void move(id, t)}
              moving={moving}
              fileError={error}
              undoFile={receipt ? () => void move(receipt.project) : undefined}
              refresh={async () => {
                const current = await client.thoughts(null, undefined, true)
                setNotes((old) => ({ ...old, '': current }))
              }}
            />
          ),
          overview: ({ id }) =>
            !boards[id] ? (
              <div className="flight-work">
                {loadError === id ? <button onClick={() => visit(id)}>Retry thoughts</button> : 'Opening…'}
              </div>
            ) : (
              <ProjectBoard
                browse={(source) => setLibrary({ id, source })}
                reminders={<DueList thoughts={notes[id]} visit={visits[id]} save={remind} />}
                key={id}
                id={id}
                client={client}
                board={boards[id]}
                erased={(thoughtId) => {
                  session(id).forgetThought(thoughtId)
                  setNotes((old) => ({ ...old, [id]: old[id].filter((t) => t.id !== thoughtId) }))
                  void reload().catch(startCommit().failed)
                }}
                refresh={() => visit(id)}
                filter={filter(id)}
                setFilter={(value) => setFilters((old) => ({ ...old, [id]: value }))}
                develop={(sources) => {
                  session(id).start(
                    '',
                    undefined,
                    id,
                    filter(id) === 'unsorted' ? null : filter(id) || null,
                    sources,
                  )
                  document
                    .querySelector<HTMLTextAreaElement>('.flight-reading > .thought-composer textarea')
                    ?.focus()
                }}
                notes={notes[id]}
                inspection={inspection(id)}
                reveal={reveal?.project === id ? reveal : undefined}
                consumed={() => setReveal(undefined)}
                inbox={
                  <>
                    {loadError === id && <button onClick={() => visit(id)}>Refresh failed · Retry</button>}
                    {receipt?.project === id && (
                      <button disabled={moving} onClick={() => void move(id)}>
                        Undo filing
                      </button>
                    )}
                    {error && <p role="alert">{error}</p>}
                    {inbox.length > 0 && (
                      <details>
                        <summary>Bring from General · {inbox.length}</summary>
                        {inbox.map((t) => (
                          <button key={t.id} disabled={moving} onClick={() => void move(id, t)}>
                            {t.text}
                          </button>
                        ))}
                      </details>
                    )}
                  </>
                }
              />
            ),
        }}
      />
    </>
  )
}
