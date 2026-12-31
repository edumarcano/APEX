import { ConfirmChange } from './ConfirmChange'
import { fileProblemMessage } from './fileTypes'
import { useEffect, useState, type CSSProperties } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  FileText,
  GitBranch,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { loadDesktopPlatform } from '../platform'
import { isNativeDesktop } from '../platform/services'
import { ProjectRequestError, type ProjectReference } from './projectChoices'
import { fromReference, type SourceClient } from './workspaceSources'
import type { PortfolioRepository, WorkspaceProject } from './types'

type Inventory = Awaited<ReturnType<SourceClient['inventory']>>
type Editor = 'repository' | 'link' | ProjectReference

function FilePermission({projectId, referenceId, bindingId}: {
  projectId: string
  referenceId: string
  bindingId: string
}) {
  const [allowed, setAllowed] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void loadDesktopPlatform().then(platform => platform.lynxFilePermission({
      mode: 'production', projectId, referenceId, bindingId,
    })).then(value => { if (active) setAllowed(value) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [projectId, referenceId, bindingId])
  async function toggle() {
    if (busy || allowed === undefined) return
    setBusy(true)
    try {
      const platform = await loadDesktopPlatform()
      setAllowed(await platform.lynxFilePermission({
        mode: 'production', projectId, referenceId, bindingId, allow: !allowed,
      }))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return failed ? <small role="status">Lynx access unavailable. Reopen to check.</small> :
    <label><input type="checkbox" checked={allowed ?? false}
      disabled={busy || allowed === undefined} onChange={toggle}/> Allow Lynx to read</label>
}

function openWork({ open_work }: PortfolioRepository) {
  if (!open_work) return null
  const details = (['issue', 'pull_request'] as const).flatMap((kind) => {
    const { cached_count: count, status } = open_work[kind].coverage
    if (status === 'never_checked') return []
    const name = kind === 'issue' ? 'issue' : 'pull request'
    if (status === 'failed' && !count)
      return [name === 'issue' ? 'Issues unavailable' : 'Pull requests unavailable']
    return [
      count + ' ' + name + (count === 1 ? '' : 's') + (status === 'complete' ? '' : ' (' + status + ')'),
    ]
  })
  return details.length ? <small>{details.join(' · ')}</small> : null
}

function coverage(repo: PortfolioRepository) {
  const states = {
    never_checked: 'Not refreshed yet',
    complete: 'Cached',
    partial: 'Partial coverage',
    failed: 'Refresh failed',
  }
  const date = repo.last_usable_at && new Date(repo.last_usable_at)
  const label = states[repo.status]
  return date
    ? label +
        ' · ' +
        date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : label
}

export function CatalogSources({
  inventory,
  api,
  project,
  expanded,
  back,
  show,
  busy,
  setBusy,
  refresh,
  markDirty,
}: {
  api: SourceClient
  inventory: { data?: Inventory; failed: boolean; reload: () => void }
  project: WorkspaceProject
  expanded: boolean
  back: () => void
  show: () => void
  busy: boolean
  setBusy: (busy: boolean) => void
  refresh: () => Promise<void>
  markDirty: (dirty: boolean) => void
}) {
  const id = project.id
  const { data, failed, reload } = inventory
  const [problem, setProblem] = useState('')
  const [removal, setRemoval] = useState<{ ref: ProjectReference; revision: number }>()
  const [editor, setEditor] = useState<Editor>()
  const [refreshing, setRefreshing] = useState('')
  function edit(next?: Editor) {
    markDirty(false)
    setProblem('')
    setEditor(next)
  }
  async function save(action: () => Promise<void>, repoId = '') {
    if (busy || !data) return
    setBusy(true)
    setRefreshing(repoId)
    setProblem('')
    try {
      await action()
      edit()
      reload()
      await refresh().catch(() => setProblem('Saved. Reopen Projects to update the project list.'))
    } catch (e) {
      const fileError = fileProblemMessage(e)
      if (fileError) {
        setProblem(fileError)
        return
      }
      const status = e instanceof ProjectRequestError ? e.status : 0
      if (status === 409 && !repoId && editor !== 'repository') {
        if (editor) {
          setProblem('Sources changed. Copy your edits, then cancel to reload the latest list.')
        } else {
          reload()
          setProblem('Sources changed. Check the latest list before editing again.')
        }
      } else
        setProblem(
          status === 422
            ? editor === 'repository'
              ? 'Enter a repository as owner/name.'
              : 'Check the link and title.'
            : status === 429
              ? 'GitHub is rate limited. Try again later.'
              : status === 409
                ? repoId
                  ? 'A refresh is already running.'
                  : 'Repository already linked. Check live and archived projects.'
                : repoId
                  ? 'GitHub unavailable. Saved work is still here.'
                  : 'Couldn’t confirm the change. Check the source list before retrying.',
        )
    } finally {
      setBusy(false)
      setRefreshing('')
    }
  }
  const repos = data?.repositories ?? []
  const files = data?.files ?? []
  const pages = files.filter((r) => fromReference(r).label === 'Notion').length
  const summary = [
    pages && pages + ' Notion ' + (pages === 1 ? 'page' : 'pages'),
    files.length - pages > 0 &&
      files.length - pages + (pages ? ' other' : files.length === 1 ? ' source' : ' sources'),
  ]
    .filter(Boolean)
    .join(' · ')
  if (!expanded)
    return (
      <div className="source-summary">
        <h3>Sources</h3>
        <button onClick={show} disabled={busy}>
          <GitBranch />
          GitHub
          <span>
            {repos.length > 1
              ? repos.length + ' repositories'
              : (repos[0]?.full_name ?? (data ? 'Link repository' : failed ? 'Unavailable' : '…'))}
          </span>
          <ChevronRight />
        </button>
        <button onClick={show} disabled={busy}>
          <Link2 />
          Links &amp; files<span>{data ? summary || 'Add source' : failed ? 'Unavailable' : '…'}</span>
          <ChevronRight />
        </button>
      </div>
    )
  const existing = typeof editor === 'object' ? editor : undefined
  const repository = editor === 'repository'
  const revision = data?.revision ?? 0
  function file(ref?: ProjectReference) {
    void save(async () => {
      const source = await (
        await loadDesktopPlatform()
      ).pickProjectFile({ mode: api.mode, projectId: id, expectedRevision: revision, referenceId: ref?.id })
      if (!source) return
      if (ref) await api.revise(id, revision, ref.id, { source })
      else await api.add(id, revision, source)
    })
  }
  return (
    <section
      className="catalog-scroll source-panel"
      style={{ '--tint': project.color ?? '#ffc16d' } as CSSProperties}
    >
      <button disabled={busy} onClick={back}>
        <ArrowLeft />
        {project.name}
      </button>
      <h2>Sources</h2>
      {failed ? (
        <button onClick={reload}>Couldn’t load sources · Retry</button>
      ) : !data ? (
        <p role="status">Opening sources…</p>
      ) : (
        <fieldset disabled={busy}>
          {editor ? (
            <form
              onChange={() => markDirty(true)}
              onSubmit={(event) => {
                event.preventDefault()
                const fields = new FormData(event.currentTarget)
                const value = String(fields.get('value')).trim()
                const title = String(fields.get('title') ?? '').trim() || undefined
                const source = { kind: 'link' as const, locator: value }
                void save(() =>
                  repository
                    ? api.attach(id, value)
                    : existing
                      ? api.revise(id, revision, existing.id, { source, title })
                      : api.add(id, revision, source, title),
                )
              }}
            >
              <h3>{repository ? 'Link GitHub repository' : existing ? 'Edit link' : 'Add link'}</h3>
              {!repository && (
                <label>
                  Title (optional)
                  <input name="title" maxLength={512} defaultValue={existing?.title} />
                </label>
              )}
              <label>
                {repository ? 'Repository' : 'Web or Notion link'}
                <input
                  name="value"
                  type={repository ? 'text' : 'url'}
                  placeholder={repository ? 'owner/repository' : 'https://'}
                  pattern={repository ? undefined : 'https?://.+'}
                  maxLength={2048}
                  required
                  defaultValue={existing?.source.kind === 'link' ? existing.source.locator : ''}
                />
              </label>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    edit()
                    reload()
                  }}
                >
                  Cancel
                </button>
                <button>
                  {repository ? 'Link repository' : existing ? 'Save changes' : 'Save to Library'}
                </button>
              </div>
            </form>
          ) : (
            <>
              <h3>GitHub</h3>
              {repos.map((r) => (
                <div className="source-line" key={r.id}>
                  <GitBranch />
                  <div>
                    <strong>{r.full_name}</strong>
                    <small>{coverage(r)}</small>
                    {openWork(r)}
                  </div>
                  <button onClick={() => void save(() => api.refreshRepository(r.id), r.id)}>
                    <RefreshCw />
                    {refreshing === r.id ? 'Refreshing…' : 'Refresh'}
                  </button>
                </div>
              ))}
              {!repos.length && (
                <button onClick={() => edit('repository')}>
                  <Plus />
                  Link repository
                </button>
              )}
              <h3>Links &amp; files</h3>
              {files.map((ref) => (
                <div className="source-line" key={ref.id}>
                  {ref.source.kind === 'local_file' ? <FileText /> : <Link2 />}
                  <div>
                    <strong>{ref.title}</strong>
                    <small>
                      {ref.source.kind === 'local_file'
                        ? ref.source.filename
                        : fromReference(ref).label === 'Notion'
                          ? 'Notion'
                          : ref.url && new URL(ref.url).hostname}
                    </small>
                    {ref.source.kind === 'local_file' && api.mode === 'production' && isNativeDesktop()
                      && /\.(md|markdown|txt)$/i.test(ref.source.filename) &&
                      <FilePermission key={ref.source.binding_id} projectId={id} referenceId={ref.id} bindingId={ref.source.binding_id}/>}
                  </div>
                  {ref.source.kind === 'local_file' ? (
                    isNativeDesktop() && <button onClick={() => file(ref)}>Relink</button>
                  ) : (
                    <button aria-label={'Edit ' + ref.title} onClick={() => edit(ref)}>
                      <Pencil />
                    </button>
                  )}
                  <button
                    aria-label={'Remove ' + ref.title}
                    onClick={() => setRemoval({ ref, revision })}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
              {removal && <ConfirmChange title={'Remove ' + removal.ref.title + '?'}
                message="Remove this reference from the Library and project. Linked thoughts will keep an unavailable link."
                action="Remove reference" cancel={() => setRemoval(undefined)} accept={() => {
                  setRemoval(undefined)
                  void save(() => api.revise(id, removal.revision, removal.ref.id))
                }} />}
              <div className="source-add">
                <button onClick={() => edit('link')}>
                  <Plus />
                  Add link
                </button>
                {isNativeDesktop() && (
                  <button onClick={() => file()}>
                    {api.mode === 'production' ? 'Attach file' : 'Attach sample file'}
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
      )}
      {problem && <p role="alert">{problem}</p>}
    </section>
  )
}
