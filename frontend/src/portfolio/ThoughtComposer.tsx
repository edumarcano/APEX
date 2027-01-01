import type { LynxPassage } from '../types/runs'
import { ReminderPicker } from './Reminders'
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Pencil } from 'lucide-react'
import type { DraftSession } from './useThoughtDrafts'
import type { Thought, WorkspaceProject, ThoughtGroup } from './types'

function DraftProgress() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 500)
    return () => window.clearTimeout(timer)
  }, [])
  return visible ? <small role="status">Saving draft…</small> : null
}

export function ThoughtComposer({
  home = false,
  session,
  projects,
  thoughts,
  groups = [],
  group = null,
  visit,
  ask,
  attach,
  inline,
  close,
  titles,
}: {
  inline?: Thought
  close?: () => void
  titles?: Record<string, string>
  home?: boolean
  session: DraftSession
  projects: WorkspaceProject[]
  thoughts: Thought[]
  groups?: ThoughtGroup[]
  group?: string | null
  ask?: (passage: LynxPassage) => void
  attach?: () => void
  visit?: string
}) {
  const { active, others } = session
  const draft = active?.draft
  const editing = draft?.thought_id
  const original = editing ? thoughts.find((t) => t.id === editing) : null
  const conflict = editing && original?.revision !== draft?.expected_revision
  const missing =
    draft?.project_id && !projects.some((p) => p.id === draft.project_id && p.placement !== 'archived')
  const busy = active?.status === 'saving'
  const unavailable = draft?.group_id && !groups.some((g) => g.id === draft.group_id)
  const canSave =
    draft && draft.text.trim() && !busy && !missing && !conflict && !unavailable && !original?.archived
  const field = useRef<HTMLTextAreaElement>(null)
  function share() {
    const node = field.current
    if (!ask || !node || !draft || busy) return
    const selected = node.selectionStart !== node.selectionEnd
    const start = selected ? node.selectionStart : 0
    const text = selected ? node.value.slice(start, node.selectionEnd) : node.value
    const { id, revision, origin } = draft
    ask({
      item_kind: 'text',
      text,
      target: { id, revision, origin, history: draft.context === 'history', selected, start },
    })
  }
  async function save() {
    const dialog = field.current?.closest('dialog')
    if (!draft || !canSave) return
    // A recovered unsent request starts counting visits only when the thought is saved.
    const pending =
      visit &&
      draft.next_visit_after &&
      draft.next_visit_after !== original?.next_visit_after &&
      draft.next_visit_after !== visit
    const ready = pending
      ? { ...draft, next_visit_after: visit, revision: draft.revision + 1, operation_id: crypto.randomUUID() }
      : draft
    if (await session.finish(ready)) {
      if (inline) close?.()
      else if (dialog) dialog.close()
      else if (
        field.current?.closest('.flight-reading:not([inert])') &&
        document.activeElement?.closest('.thought-composer')
      )
        field.current.focus()
    }
  }
  return (
    <div className="thought-composer" data-inline={inline ? true : undefined}>
      <div className="thought-options">
        {draft && (
          <>
            {active.status === 'failed' && (
              <span role="alert">
                Couldn’t save. <button onClick={() => session.change(draft, {})}>Retry draft</button>
              </span>
            )}
            {active.status === 'conflict' && (
              <span role="alert">The saved copy changed. Your writing is still here.</span>
            )}
            {editing && !inline && <small>Editing thought</small>}
            {conflict &&
              original &&
              !original.archived &&
              draft.project_id === original.project_id &&
              draft.base_text_version === original.text_version && (
                <button
                  disabled={busy}
                  onClick={() => session.adoptDetails(original)}
                  title="Keep your writing and replace draft details with the saved group, type, links and reminder"
                >
                  Use latest details
                </button>
              )}
            {(conflict || active.status === 'conflict') && editing && (
              <button
                disabled={busy}
                onClick={() => {
                  session.start(draft.text, undefined, draft.project_id, unavailable ? null : draft.group_id)
                  close?.()
                }}
              >
                Copy to new thought
              </button>
            )}
            {conflict && <span role="alert">Latest saved text · {original?.text ?? 'Unavailable'}</span>}
            {ask && draft.text.trim() && (
              <button disabled={busy || !!missing} onMouseDown={(e) => e.preventDefault()} onClick={share}>
                Ask Lynx
              </button>
            )}
            {active.rewrite && (
              <button
                disabled={busy}
                onClick={() => {
                  const { start, end } = active.rewrite!
                  session.undoRewrite?.()
                  requestAnimationFrame(() => {
                    field.current?.focus()
                    field.current?.setSelectionRange(start, end)
                  })
                }}
              >
                Undo rewrite
              </button>
            )}
            {!home && (
              <>
                <select
                  aria-label="Thought type"
                  disabled={busy}
                  value={draft.intent}
                  onChange={(e) => session.change(draft, { intent: e.target.value as Thought['intent'] })}
                >
                  <option value="note">Note</option>
                  <option value="thinking">Thinking</option>
                  <option value="decided">Decided</option>
                </select>
                <select
                  aria-label="Save in group"
                  disabled={busy}
                  value={draft.group_id ?? ''}
                  onChange={(e) => session.change(draft, { group_id: e.target.value || null })}
                >
                  {unavailable && (
                    <option value={draft.group_id!} disabled>
                      Unavailable
                    </option>
                  )}
                  <option value="">Unsorted</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
                {attach && (
                  <button disabled={busy} onClick={attach}>
                    + Link source
                  </button>
                )}
                {draft.links.map((l) => (
                  <button
                    key={l.kind + l.target}
                    disabled={busy}
                    title="Remove link"
                    onClick={() => session.change(draft, { links: draft.links.filter((item) => item !== l) })}
                  >
                    {l.kind === 'thought'
                      ? (thoughts.find((t) => t.id === l.target)?.text.slice(0, 60) ?? 'Unavailable thought')
                      : (titles?.[l.kind + ':' + l.target] ??
                        (l.kind === 'item' ? 'GitHub item' : 'Source'))}{' '}
                    ×
                  </button>
                ))}
              </>
            )}
            {unavailable && (
              <button disabled={busy} onClick={() => session.change(draft, { group_id: null })}>
                Group unavailable · Use Unsorted
              </button>
            )}
            {missing && <span role="alert">Destination unavailable</span>}
            {!inline && (
              <button disabled={busy} onClick={() => session.select('')}>
                New thought
              </button>
            )}
            <button
              disabled={busy}
              onClick={async () => {
                if (await session.finish(draft, true)) close?.()
              }}
            >
              Discard
            </button>
            {active.status === 'pending' && <DraftProgress />}
          </>
        )}
        {inline && (
          <button disabled={busy} onClick={close}>
            {draft ? 'Keep draft' : 'Cancel'}
          </button>
        )}
        {!draft &&
          !inline &&
          others.map(({ draft: d }) => (
            <button className="resume-writing" key={d.id} onClick={() => session.select(d.id)}>
              Resume draft · {d.text.slice(0, 38)}
            </button>
          ))}
      </div>
      <form
        className="flight-jot"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <Pencil />
        <textarea
          ref={field}
          rows={inline ? 4 : home ? 3 : 1}
          autoFocus={!!inline}
          maxLength={100000}
          aria-label={inline ? 'Edit thought' : 'Write a thought'}
          placeholder={
            home
              ? 'What do you want to remember?'
              : group
                ? 'Write in ' + groups.find((g) => g.id === group)?.name + '…'
                : 'Write a thought…'
          }
          readOnly={busy}
          value={draft?.text ?? inline?.text ?? ''}
          onChange={(e) =>
            draft
              ? session.change(draft, { text: e.target.value })
              : session.start(e.target.value, inline, undefined, group)
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              save()
            }
          }}
        />
        {home && !inline && !editing && (
          <select
            aria-label="Destination"
            disabled={busy}
            value={draft?.project_id ?? ''}
            onChange={(e) =>
              draft
                ? session.change(draft, { project_id: e.target.value || null, group_id: null })
                : session.start('', undefined, e.target.value || null)
            }
          >
            {missing && (
              <option value={draft?.project_id ?? ''} disabled>
                Unavailable
              </option>
            )}
            <option value="">General</option>
            {projects
              .filter((p) => p.placement !== 'archived')
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        )}
        {!inline?.completed && (
          <ReminderPicker
            visit={visit}
            disabled={busy}
            value={draft ?? inline ?? {}}
            change={(r) =>
              draft
                ? session.change(draft, r)
                : inline
                  ? session.start(inline.text, inline, undefined, group, [], r)
                  : session.start('', undefined, undefined, group, [], r)
            }
          />
        )}
        <button disabled={!canSave} aria-label={inline ? 'Save edit' : 'Save thought'}>
          {home || inline ? 'Save' : <ArrowUp />}
        </button>
      </form>
    </div>
  )
}
