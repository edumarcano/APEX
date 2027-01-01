import type { ThoughtView } from './thoughtView'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowUpRight,
  Bookmark,
  CircleCheck,
  Ellipsis,
  Link2,
  Pencil,
  RotateCcw,
} from 'lucide-react'
import type { Thought, ThoughtGroup, WorkspaceProject } from './types'
import { ReminderPicker, type Reminder } from './Reminders'
import './thoughtActions.css'

export function ThoughtTabs({ value, change }: { value: ThoughtView; change: (v: ThoughtView) => void }) {
  return (
    <div className="thought-tabs" role="group" aria-label="Thought status">
      {(['Active', 'Completed', 'Archived'] as const).map((v) => (
        <button
          key={v}
          aria-label={v === 'Archived' ? 'Archive' : v}
          aria-pressed={value === v}
          onClick={() => change(v)}
        >
          {v}
        </button>
      ))}
    </div>
  )
}

export type Inspection = {
  editor: (note: Thought, close: () => void) => ReactNode
  hasDraft: (note: Thought) => boolean
  ask: (note: Thought) => void
  link?: (note: Thought) => void
  visit?: string
  update: (note: Thought, patch: Reminder | { intent: Thought['intent'] }) => Promise<void>
}
type Props = {
  note: Thought
  busy: boolean
  inspection?: Inspection
  action: (action: string, group?: string | null) => void
  groups?: ThoughtGroup[]
  develop?: () => void
  file?: (id: string) => void
  projects?: WorkspaceProject[]
  startEditing?: boolean
  close: () => void
}
export function ThoughtActions({
  note,
  busy,
  inspection,
  action,
  groups,
  develop,
  file,
  projects,
  startEditing,
  close,
}: Props) {
  const [editing, setEditing] = useState(!!startEditing)
  const [more, setMore] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const node = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = node.current
    if (!el) return
    const container = el.closest('.project-board,dialog')
    if (!container) return
    const extra = el.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom + 24
    if (extra > 0) container.scrollTop += extra
  }, [editing, more])
  async function update(patch: Parameters<Inspection['update']>[1]) {
    if (!inspection || saving || busy) return
    setSaving(true)
    setError(false)
    try {
      await inspection.update(note, patch)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }
  const disabled = busy || saving
  const pending = inspection?.hasDraft(note)
  return (
    <div
      ref={node}
      className="thought-actions"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !(e.target as HTMLElement).closest('dialog.reminder-picker')) {
          e.preventDefault()
          e.stopPropagation()
          if (editing) setEditing(false)
          else if (more) setMore(false)
          else close()
        }
      }}
    >
      {note.archived ? (
        <button disabled={disabled} onClick={() => action('restore')}>
          <RotateCcw /> Restore
        </button>
      ) : editing && inspection ? (
        inspection.editor(note, () => setEditing(false))
      ) : (
        <>
          <div className="thought-command">
            <button disabled={disabled} onClick={() => action(note.completed ? 'reopen' : 'complete')}>
              {note.completed ? <RotateCcw /> : <CircleCheck />}
              {note.completed ? 'Reopen' : 'Complete'}
            </button>
            <button disabled={disabled} onClick={() => setEditing(true)}>
              <Pencil />
              {pending ? 'Resume edit' : 'Edit'}
            </button>
            {inspection?.link && (
              <button disabled={disabled} onClick={() => inspection.link?.(note)}>
                <Link2 /> Link source
              </button>
            )}
            {groups && !note.completed && (
              <button disabled={disabled} onClick={() => action(note.bookmarked ? 'unbookmark' : 'bookmark')}>
                <Bookmark fill={note.bookmarked ? 'currentColor' : 'none'} />
                {note.bookmarked ? 'Unbookmark' : 'Pick up here'}
              </button>
            )}
            <button aria-expanded={more} onClick={() => setMore(!more)}>
              <Ellipsis /> More
            </button>
          </div>
          <div className="thought-fields">
            {groups && (
              <>
                <select
                  disabled={disabled}
                  aria-label="Change thought type"
                  value={note.intent}
                  onChange={(e) => void update({ intent: e.target.value as Thought['intent'] })}
                >
                  <option value="note">Note</option>
                  <option value="thinking">Thinking</option>
                  <option value="decided">Decided</option>
                </select>
                <select
                  disabled={disabled}
                  aria-label="Move thought"
                  value={note.group_id ?? ''}
                  onChange={(e) => action('move', e.target.value || null)}
                >
                  <option value="">Unsorted</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </>
            )}
            {!note.completed && (
              <ReminderPicker
                disabled={disabled}
                visit={inspection?.visit}
                value={note}
                change={(r) => void update(r)}
              />
            )}
            {file && projects?.some((p) => p.placement !== 'archived') && (
              <select
                disabled={disabled}
                aria-label="File in project"
                value=""
                onChange={(e) => file(e.target.value)}
              >
                <option value="" disabled>
                  File in project…
                </option>
                {projects
                  .filter((p) => p.placement !== 'archived')
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            )}
          </div>
          {more && (
            <div className="thought-command extra">
              <button onClick={() => inspection?.ask(note)}>
                <ArrowUpRight /> Ask Lynx
              </button>
              {develop && <button onClick={develop}>Develop idea</button>}
              <button disabled={disabled} onClick={() => action('archive')}>
                <Archive /> Archive
              </button>
            </div>
          )}
          {error && <span role="alert">Couldn’t update this thought. Check the latest details.</span>}
        </>
      )}
    </div>
  )
}
