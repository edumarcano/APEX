import { ConfirmChange } from './ConfirmChange'
import { EraseButton } from './EraseButton'
import { ProjectHistory } from './ProjectHistory'
import { CatalogSources } from './CatalogSources'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  ImagePlus,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react'
import { starColors } from './starColors'
import type { WorkspaceProject, Board } from './types'
import type { WorkspaceClient, ProjectChange } from './workspaceData'
import { WorkspaceError } from './requests'
import './catalog.css'

export type CatalogProps = {
  projects: WorkspaceProject[]
  revision: number
  client: WorkspaceClient
  preview: (color: string, id: string) => ReactNode
  create: () => void
  close: () => void
  open: (project: WorkspaceProject) => void
  refresh: () => Promise<void>
}
const labels = { focus: 'In focus', deck: 'On deck', archived: 'Archived' }
const tint = (color: string): CSSProperties => ({ '--tint': color }) as CSSProperties

async function pixels(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error()
  const bytes = new DataView(await file.slice(0, 24).arrayBuffer())
  if (
    bytes.getUint32(0) !== 0x89504e47 ||
    bytes.getUint32(4) !== 0x0d0a1a0a ||
    Math.max(bytes.getUint32(16), bytes.getUint32(20)) > 4096
  )
    throw new Error()
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    const scale = 64 / Math.max(image.width, image.height)
    const w = image.width * scale,
      h = image.height * scale
    ctx.drawImage(image, (64 - w) / 2, (64 - h) / 2, w, h)
    return Array.from(ctx.getImageData(0, 0, 64, 64).data, (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    )
  } finally {
    image.close()
  }
}

function Logo({ value }: { value: string }) {
  return (
    <canvas
      aria-hidden="true"
      width="64"
      height="64"
      ref={(canvas) => {
        const ctx = canvas?.getContext('2d')
        if (!ctx) return
        const img = ctx.createImageData(64, 64)
        for (let i = 0; i < img.data.length; i++) img.data[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16)
        ctx.putImageData(img, 0, 0)
      }}
    />
  )
}

function ArchivedReading({
  project,
  client,
  back,
}: Pick<CatalogProps, 'client'> & { project: WorkspaceProject; back: () => void }) {
  const [past, setPast] = useState(false)
  const [board, setBoard] = useState<Board | null>()
  const [query, setQuery] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void client.board(project.id, controller.signal, true).then(
      (b) => {
        if (!controller.signal.aborted) setBoard(b)
      },
      () => {
        if (!controller.signal.aborted) setBoard(null)
      },
    )
    return () => controller.abort()
  }, [client, project.id])
  if (past)
    return (
      <section className="catalog-reading archive-history">
        <button onClick={() => setPast(false)}>
          <ArrowLeft />
          {project.name}
        </button>
        <ProjectHistory client={client} id={project.id} notes={board?.thoughts ?? []} archived />
      </section>
    )
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  return (
    <section className="catalog-reading">
      <button onClick={back}>
        <ArrowLeft />
        Projects
      </button>
      <h2>{project.name}</h2>
      <small>Archived · Read only</small>
      <button onClick={() => setPast(true)}>History</button>
      <input
        type="search"
        aria-label="Search saved work"
        placeholder="Search saved work"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {board ? (
        <>
          {board.references
            .filter((r) => matches(r.title))
            .map((r) => (
              <p key={r.id}>{r.title}</p>
            ))}
          {board.thoughts
            .filter((t) => matches(t.text))
            .map((t) => (
              <article key={t.id}>
                <small>
                  {[
                    t.bookmarked && 'Pick up here',
                    board.groups.find((g) => g.id === t.group_id)?.name,
                    t.archived && 'Archived thought',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {t.text}
              </article>
            ))}
          {!board.references.some((r) => matches(r.title)) &&
            !board.thoughts.some((t) => matches(t.text)) && (
              <p>{query ? 'No matches' : 'No saved work yet'}</p>
            )}
        </>
      ) : (
        <p role="status">{board === null ? 'Unable to load saved work.' : 'Opening…'}</p>
      )}
    </section>
  )
}

export function ProjectCatalog({
  projects,
  revision,
  client,
  preview,
  create,
  close,
  open,
  refresh,
}: CatalogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [archive, setArchive] = useState(projects[0]?.placement === 'archived')
  const [selected, setSelected] = useState<string | undefined>(projects[0]?.id)
  const [detail, setDetail] = useState(false)
  const [sources, setSources] = useState(false)
  const sourceDirty = useRef(false)
  const [reading, setReading] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [replacement, setReplacement] = useState('')
  const [draft, setDraft] = useState<{
    project: WorkspaceProject
    name: string
    color: string | null
    logo?: string | null
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedLogo, setLogo] = useState<{ key: string; value: string | null }>()
  const attempt = useRef<{ key: string; id: string } | null>(null)
  const selectedProject =
    projects.find((p) => p.id === selected) ?? projects.find((p) => (p.placement === 'archived') === archive)
  const project = draft?.project ?? selectedProject
  const archived = project?.placement === 'archived'
  const color = (draft ? draft.color : project?.color) ?? '#ffc16d'
  const logoKey = project?.id + ':' + project?.revision
  const logo =
    draft?.logo !== undefined ? draft.logo : savedLogo?.key === logoKey ? savedLogo.value : undefined
  const deck = projects.filter((p) => p.placement === 'deck')
  const replace =
    project?.placement === 'focus' &&
    deck.length > 0 &&
    projects.filter((p) => p.placement === 'focus').length === 1
  const dirty =
    draft &&
    (draft.name !== draft.project.name || draft.color !== draft.project.color || draft.logo !== undefined)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    if (!project) return
    const c = new AbortController()
    void client.logo(project.id, c.signal).then(
      (value) => {
        if (!c.signal.aborted) setLogo({ key: logoKey, value })
      },
      () => {
        if (!c.signal.aborted) setError('Couldn’t load the project logo.')
      },
    )
    return () => c.abort()
  }, [project, logoKey, client])
  function reset() {
    setChoosing(false)
    setDraft(undefined)
    setError('')
    setReplacement('')
    setReading(false)
    sourceDirty.current = false
    setSources(false)
  }
  const [pendingLeave, setPendingLeave] = useState<() => void>()
  function leave(action: () => void) {
    if (busy) return
    function proceed() {
      setPendingLeave(undefined)
      reset()
      action()
    }
    if (dirty || sourceDirty.current) setPendingLeave(() => proceed)
    else proceed()
  }
  function select(id: string) {
    leave(() => {
      setSelected(id)
      setDetail(true)
    })
  }
  function edit(values: Partial<NonNullable<typeof draft>>) {
    if (!project) return
    setChoosing(false)
    setReplacement('')
    setDraft({ ...(draft ?? { project, name: project.name, color: project.color }), ...values })
  }
  async function submit(change: ProjectChange) {
    if (busy || !project) return
    setBusy(true)
    setError('')
    const key = JSON.stringify([project.id, project.revision, revision, change])
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
    try {
      await client.manage(project, revision, change, attempt.current.id)
      await refresh()
      reset()
      if (change.action === 'archive' || change.action === 'restore') setArchive(change.action === 'archive')
      attempt.current = null
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 409) {
        await refresh().catch(() => {})
        setError(
          draft
            ? 'The collection changed. Cancel edits to review the latest version.'
            : 'The collection changed. Review the latest version and try again.',
        )
      } else setError('Couldn’t confirm the change. Retry to check it.')
    } finally {
      setBusy(false)
    }
  }
  const goBack = () => leave(() => setDetail(false))
  const exit = () => leave(close)
  const groups = archive ? (['archived'] as const) : (['focus', 'deck'] as const)
  const visible = projects.filter(
    (p) =>
      (p.placement === 'archived') === archive && p.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const palette = starColors.includes(color) ? starColors : [...starColors, color]
  // Keep the same snapshot when switching between summary and expanded sources.
  const [inventoryVersion, retry] = useState(0)
  const [inventory, setInventory] = useState<{
    id: string
    inventoryVersion: number
    data?: Awaited<ReturnType<WorkspaceClient['sources']['inventory']>>
  }>()
  const sourceId = !archived && project?.id
  const sourcesApi = client.sources
  useEffect(() => {
    if (!sourceId) return
    const controller = new AbortController()
    void sourcesApi.inventory(sourceId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setInventory({ id: sourceId, inventoryVersion, data })
      },
      () => {
        if (!controller.signal.aborted) setInventory({ id: sourceId, inventoryVersion })
      },
    )
    return () => controller.abort()
  }, [sourceId, sourcesApi, inventoryVersion])
  const snapshot = inventory && inventory.id === sourceId && inventory.inventoryVersion === inventoryVersion ? inventory : undefined
  const sourceView = project && !archived && (
    <CatalogSources
      key={project.id}
      api={client.sources}
      inventory={{
        data: snapshot?.data,
        failed: !!snapshot && !snapshot.data,
        reload: () => retry((n) => n + 1),
      }}
      project={project}
      expanded={sources}
      busy={busy}
      setBusy={setBusy}
      refresh={refresh}
      markDirty={(value) => {
        sourceDirty.current = value
      }}
      back={() => leave(() => {})}
      show={() => setSources(true)}
    />
  )
  return (
    <dialog
      ref={dialog}
      className="project-catalog"
      aria-label="Projects"
      data-detail={detail}
      onCancel={(e) => {
        e.preventDefault()
        if (reading) setReading(false)
        else if (draft || choosing || sources) leave(() => {})
        else exit()
      }}
    >
      {pendingLeave && <ConfirmChange title="Discard changes?" message="Your unsaved project changes will be lost."
        action="Discard changes" cancelLabel="Keep editing" cancel={() => setPendingLeave(undefined)} accept={pendingLeave} />}
      <div className="catalog-shell">
        <button className="catalog-close" aria-label="Close Projects" onClick={exit}>
          <X />
        </button>
        <aside>
          <div className="catalog-heading">
            {archive ? (
              <button
                onClick={() =>
                  leave(() => {
                    setArchive(false)
                    setSelected(projects.find((p) => p.placement !== 'archived')?.id)
                  })
                }
              >
                <ArrowLeft />
                Archived
              </button>
            ) : (
              <>
                <h2>Projects</h2>
                <button aria-label="New project" onClick={() => leave(create)}>
                  <Plus />
                </button>
              </>
            )}
          </div>
          <label>
            <Search />
            <input
              type="search"
              aria-label="Find a project"
              placeholder="Find a project"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="catalog-list">
            {groups.map((group) => {
              const rows = visible.filter((p) => p.placement === group)
              return (
                rows.length > 0 && (
                  <section key={group}>
                    <h3>
                      {labels[group]} <span>{rows.length}</span>
                    </h3>
                    {rows.map((p) => (
                      <button
                        key={p.id}
                        aria-current={p.id === project?.id}
                        style={tint(p.color ?? '#ffc16d')}
                        onClick={() => select(p.id)}
                      >
                        <i />
                        <span>{p.name}</span>
                      </button>
                    ))}
                  </section>
                )
              )
            })}
            {!visible.length && (
              <p>{query ? 'No matching projects' : archive ? 'Nothing archived' : 'No live projects'}</p>
            )}
          </div>
          {!archive && (
            <button
              className="catalog-archive"
              onClick={() =>
                leave(() => {
                  setArchive(true)
                  setSelected(projects.find((p) => p.placement === 'archived')?.id)
                })
              }
            >
              <Archive />
              Archived<span>{projects.filter((p) => p.placement === 'archived').length}</span>
            </button>
          )}
        </aside>
        {!project || archived !== archive ? (
          <section className="catalog-empty">{archive ? 'No archived projects' : 'Choose a project'}</section>
        ) : sources && sourceView ? (
          sourceView
        ) : reading ? (
          <ArchivedReading project={project} client={client} back={() => setReading(false)} />
        ) : (
          <section className="catalog-inspector" style={tint(color)}>
            <button className="catalog-back" aria-label="Back to list" onClick={goBack}>
              <ArrowLeft />
            </button>
            <div className="catalog-scroll" key={project.id}>
              <div className="catalog-hero">
                {preview(color, project.id)}
                {draft ? (
                  <input
                    aria-label="Project name"
                    maxLength={100}
                    value={draft.name}
                    onChange={(e) => edit({ name: e.target.value })}
                  />
                ) : (
                  <h2>
                    <span>{project.name}</span>
                    {!archived && (
                      <button
                        aria-label="Rename project"
                        onClick={() => {
                          edit({})
                          requestAnimationFrame(() =>
                            dialog.current?.querySelector<HTMLInputElement>('.catalog-hero input')?.select(),
                          )
                        }}
                      >
                        <Pencil />
                      </button>
                    )}
                  </h2>
                )}
                <small>{labels[project.placement]}</small>
              </div>
              <fieldset disabled={busy}>
                <h3>Star color</h3>
                <div className="catalog-colors">
                  {palette.map((value, i) => (
                    <button
                      key={value}
                      disabled={archived}
                      aria-label={
                        [
                          'Turquoise',
                          'Blue',
                          'Sky',
                          'Violet',
                          'Rose',
                          'Coral',
                          'Orange',
                          'Gold',
                          'Green',
                          'Current color',
                        ][i]
                      }
                      aria-pressed={color === value}
                      style={tint(value)}
                      onClick={() => edit({ color: value })}
                    >
                      {value === color && <Check />}
                    </button>
                  ))}
                </div>
                <div className="catalog-row">
                  {logo ? <Logo value={logo} /> : <ImagePlus />}Project logo
                  {!archived && (
                    <>
                      <input
                        hidden
                        id="project-png"
                        type="file"
                        accept="image/png"
                        onChange={async (e) => {
                          const file = e.target.files?.[0]
                          e.target.value = ''
                          if (!file) return
                          setBusy(true)
                          setError('')
                          try {
                            edit({ logo: await pixels(file) })
                          } catch {
                            setError('Choose a PNG up to 5 MB and 4096 pixels per side.')
                          } finally {
                            setBusy(false)
                          }
                        }}
                      />
                      <button
                        disabled={logo === undefined}
                        onClick={() =>
                          dialog.current?.querySelector<HTMLInputElement>('#project-png')?.click()
                        }
                      >
                        {logo ? 'Replace' : 'Add PNG'}
                        <ChevronRight />
                      </button>
                      {logo && <button onClick={() => edit({ logo: null })}>Remove</button>}
                    </>
                  )}
                </div>
                {!draft && (
                  <>
                    <div className="catalog-row">
                      <button
                        onClick={() => void submit({ action: project.completed_at ? 'reopen' : 'complete' })}
                      >
                        {project.completed_at ? 'Reopen project' : 'Mark complete'}
                      </button>
                      {project.completed_at && (
                        <small>Completed {new Date(project.completed_at).toLocaleDateString()}</small>
                      )}
                    </div>
                    {!choosing && sourceView}
                    {replace && choosing && (
                      <label className="catalog-row">
                        Move into focus
                        <select
                          ref={(node) => {
                            if (node && document.activeElement !== node) node.focus()
                          }}
                          aria-label="Replacement project"
                          value={replacement}
                          onChange={(e) => setReplacement(e.target.value)}
                        >
                          <option value="">Choose a project</option>
                          {deck.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
              </fieldset>
            </div>
            {error && <p role="alert">{error}</p>}
            <footer>
              {draft ? (
                <>
                  <button disabled={busy} onClick={() => leave(() => {})}>
                    Cancel
                  </button>
                  <button
                    disabled={busy || !dirty || !draft.name.trim()}
                    onClick={() =>
                      void submit({
                        action: 'edit',
                        name: draft.name.trim(),
                        color: draft.color,
                        logo: draft.logo,
                      })
                    }
                  >
                    Save changes
                  </button>
                </>
              ) : (
                <>
                  <button
                    disabled={busy || (replace && choosing && !replacement)}
                    onClick={() =>
                      replace && !choosing
                        ? setChoosing(true)
                        : void submit(
                            archived
                              ? { action: 'restore' }
                              : { action: 'archive', replacement: replacement || undefined },
                          )
                    }
                  >
                    <Archive />
                    {archived ? 'Restore' : choosing ? 'Confirm archive' : 'Archive'}
                  </button>
                  {archived && (
                    <EraseButton client={client} project={project.id} busy={busy} setBusy={setBusy}
                      erased={() => window.location.reload()} />
                  )}
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (choosing) {
                        reset()
                        return
                      }
                      if (archived) setReading(true)
                      else {
                        close()
                        open(project)
                      }
                    }}
                  >
                    {choosing ? 'Cancel' : archived ? 'Read project' : 'Open project'}
                    {!choosing && <ArrowRight />}
                  </button>
                </>
              )}
            </footer>
          </section>
        )}
      </div>
    </dialog>
  )
}
