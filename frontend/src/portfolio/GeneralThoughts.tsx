import { useState } from 'react'
import { ChevronUp, Ellipsis } from 'lucide-react'
import type { Thought, WorkspaceProject } from './types'
import { thoughtView, type ThoughtView } from './thoughtView'
import { ThoughtActions, ThoughtTabs, type Inspection } from './ThoughtActions'
import type { WorkspaceClient } from './workspaceData'

export function GeneralThoughts({
  notes,
  projects,
  inspection,
  client,
  merge,
  file,
  moving,
  undoFile,
  fileError,
  refresh,
}: {
  notes: Thought[]
  projects: WorkspaceProject[]
  inspection: Inspection
  client: WorkspaceClient
  merge: (note: Thought) => void
  file: (project: string, note: Thought) => void
  moving: boolean
  undoFile?: () => void
  fileError: string
  refresh: () => Promise<void>
}) {
  const [view, setView] = useState<ThoughtView>('Active')
  const [open, setOpen] = useState('')
  const [undo, setUndo] = useState<{ receipt: string; id: string; revision: number }>()
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const busy = working || moving
  async function act(note?: Thought, action?: string) {
    if (busy) return
    setWorking(true)
    setError('')
    const operation_id = crypto.randomUUID()
    try {
      const rows = note
        ? await client.commit('organize', {
            operation_id,
            action,
            project_id: null,
            thoughts: [{ id: note.id, revision: note.revision }],
          })
        : await client.commit('undo', { operation_id, receipt: undo?.receipt })
      rows.forEach(merge)
      setUndo(
        note && rows[0] ? { receipt: operation_id, id: rows[0].id, revision: rows[0].revision } : undefined,
      )
      if (!note && rows[0]) setView(thoughtView(rows[0]))
      setOpen('')
    } catch {
      try {
        await refresh()
        setError('Couldn’t confirm the change. Check the latest copy.')
      } catch {
        setError('Couldn’t refresh General. Reopen APEX to check the latest copy.')
      }
    } finally {
      setWorking(false)
    }
  }
  const list = notes.filter((t) => thoughtView(t) === view)
  return (
    <div className="general-thoughts">
      <ThoughtTabs
        value={view}
        change={(v) => {
          setView(v)
          setOpen('')
        }}
      />
      {undo && notes.some((t) => t.id === undo.id && t.revision === undo.revision) && (
        <button disabled={busy} onClick={() => void act()}>
          Undo change
        </button>
      )}
      {undoFile && (
        <button disabled={busy} onClick={undoFile}>
          Undo filing
        </button>
      )}
      {(error || fileError) && <div role="alert">{error || fileError}</div>}
      {!list.length && (
        <p>
          {view === 'Active'
            ? 'Save a thought here and choose a project later.'
            : 'No ' + view.toLowerCase() + ' thoughts.'}
        </p>
      )}
      {list.map((t) => (
        <article key={t.id}>
          <button
            className="note-body"
            aria-expanded={open === t.id}
            onClick={() => setOpen(open === t.id ? '' : t.id)}
          >
            <span>{t.text}</span>
            {open === t.id ? <ChevronUp /> : <Ellipsis />}
          </button>
          <div className="thought-meta">
            {t.scheduled_at && <span>{new Date(t.scheduled_at).toLocaleString()}</span>}
            {inspection.hasDraft(t) && <span>Draft</span>}
          </div>
          {open === t.id && (
            <ThoughtActions
              busy={busy}
              note={t}
              inspection={inspection}
              projects={projects}
              file={(id) => file(id, t)}
              action={(action) => void act(t, action)}
              close={() => setOpen('')}
            />
          )}
        </article>
      ))}
    </div>
  )
}
