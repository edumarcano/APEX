import type { LynxPassage } from '../types/runs'
import type { Reminder } from './Reminders'
import { useEffect, useRef, useState } from 'react'
import type { Thought, ThoughtDraft } from './types'
import type { WorkspaceClient } from './workspaceData'
import { WorkspaceError } from './requests'

type Status = 'pending' | 'protected' | 'failed' | 'saving' | 'conflict'
type Rewrite = { message: string; before: string; start: number; end: number }
type Entry = { draft: ThoughtDraft; status: Status; rewrite?: Rewrite }
export function useThoughtDrafts(
  client: WorkspaceClient,
  recovered: ThoughtDraft[],
  saved: (thought: Thought) => void,
) {
  const [entries, setEntries] = useState<Entry[]>(() =>
    recovered.map((draft) => ({ draft, status: 'protected' })),
  )
  const [selected, setSelected] = useState<Record<string, string>>({})
  function replace(draft: ThoughtDraft, status: Status, rewrite?: Rewrite) {
    setEntries((rows) => [{ draft, status, rewrite }, ...rows.filter((e) => e.draft.id !== draft.id)])
  }
  function status(d: ThoughtDraft, next: Status, from: Status) {
    setEntries((rows) =>
      rows.map((e) =>
        e.draft.id === d.id && e.draft.revision === d.revision && e.status === from
          ? { ...e, status: next }
          : e,
      ),
    )
  }
  function select(origin: string | null, id: string, history = false, thought?: string | null) {
    setSelected((old) => ({ ...old, [JSON.stringify([origin, history, thought ?? null])]: id }))
  }
  // Keep the first write immediate and only the latest revision behind it.
  const writing = useRef(new Set<string>())
  const waiting = useRef(new Map<string, ThoughtDraft>())
  useEffect(() => {
    const queued = waiting.current
    function flush() {
      for (const draft of queued.values()) {
        queued.delete(draft.id)
        void client.preserve(draft).then(
          () => status(draft, 'protected', 'pending'),
          () => status(draft, 'failed', 'pending'),
        )
      }
    }
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', hidden)
      flush()
    }
  }, [client])
  async function preserve(draft: ThoughtDraft) {
    const { id } = draft
    if (writing.current.has(id)) {
      waiting.current.set(id, draft)
      return
    }
    writing.current.add(id)
    try {
      let next: ThoughtDraft | undefined = draft
      while (next) {
        try {
          await client.preserve(next)
          status(next, 'protected', 'pending')
        } catch {
          status(next, 'failed', 'pending')
        }
        next = waiting.current.get(id)
        waiting.current.delete(id)
      }
    } finally {
      writing.current.delete(id)
    }
  }
  function write(draft: ThoughtDraft, rewrite?: Rewrite) {
    replace(draft, 'pending', rewrite)
    select(draft.origin, draft.id, draft.context === 'history', draft.thought_id)
    void preserve(draft)
  }
  function start(
    origin: string | null,
    text: string,
    original?: Thought,
    destination = origin,
    group: string | null = null,
    sources: Thought[] = [],
    reminder?: Reminder,
    history = false,
  ) {
    write({
      id: crypto.randomUUID(),
      revision: 1,
      operation_id: crypto.randomUUID(),
      context: history
        ? 'history'
        : original
          ? 'edit'
          : sources.length
            ? 'develop'
            : origin
              ? 'project'
              : 'home',
      origin,
      project_id: destination,
      text,
      thought_id: original?.id ?? null,
      expected_revision: original?.revision ?? null,
      base_text_version: original?.text_version ?? null,
      group_id: original ? original.group_id : group,
      links: original?.links ?? sources.map((t) => ({ kind: 'thought', target: t.id })),
      intent: original?.intent ?? 'note',
      scheduled_at: original?.scheduled_at ?? null,
      next_visit_after: original?.next_visit_after ?? null,
      ...reminder,
    })
  }
  function change(
    d: ThoughtDraft,
    patch: Partial<
      Pick<
        ThoughtDraft,
        'scheduled_at' | 'next_visit_after' | 'text' | 'intent' | 'links' | 'project_id' | 'group_id'
      >
    >,
  ) {
    write({ ...d, ...patch, revision: d.revision + 1, operation_id: crypto.randomUUID() })
  }
  async function finish(d: ThoughtDraft, discard = false) {
    waiting.current.delete(d.id)
    replace(d, 'saving')
    try {
      if (discard) await client.discard(d)
      else {
        try {
          await client.preserve(d)
        } catch (error) {
          // A lost acknowledgement may have left only a tombstone. The same operation
          // returns its receipt, while a changed or discarded draft fails atomically.
          if (!(error instanceof WorkspaceError) || error.status !== 409) throw error
        }
        const { id, revision, project_id, thought_id, expected_revision, text, links, intent, scheduled_at } =
          d
        const [thought] = await client.commit('thoughts', {
          operation_id: d.operation_id ?? id,
          draft: { id, revision },
          project_id,
          group_id: d.group_id,
          next_visit_after: d.next_visit_after ?? null,
          thought_id,
          expected_revision,
          text,
          links,
          intent,
          scheduled_at,
        })
        saved(thought)
      }
      setEntries((rows) => rows.filter((e) => e.draft.id !== d.id))
      return true
    } catch (e) {
      status(d, e instanceof WorkspaceError && e.status === 409 ? 'conflict' : 'failed', 'saving')
      return false
    }
  }
  function context(origin: string | null, history = false, editor?: string | null) {
    const drafts = entries.filter(
      ({ draft: d }) =>
        d.origin === origin &&
        (history
          ? d.context === 'history'
          : d.context === 'edit' || d.context === 'develop' || d.context === (origin ? 'project' : 'home')),
    )
    // The capture and each inline edit own separate selections. Unscoped callers
    // (history and source pickers) also need to see other pending edits.
    const visible = editor === undefined ? drafts : drafts.filter(e => e.draft.thought_id === editor)
    const active = visible.find(e => e.draft.id === selected[JSON.stringify([origin,history,editor ?? null])])
      ?? (editor ? visible[0] : editor === undefined ? drafts.find(e => e.draft.thought_id &&
          e.draft.id === selected[JSON.stringify([origin,history,e.draft.thought_id])]) : undefined)
    const undo = active?.rewrite
    return {
      active,
      undoRewrite: undo ? () => change(active.draft, { text: undo.before }) : undefined,
      suggest(passage: LynxPassage, replacement: string, message: string) {
        const target = passage.target
        if (!target || !active || active.status === 'saving' || active.status === 'conflict') return
        const d = active.draft
        const { start, revision } = target
        const end = start + passage.text.length
        if (target.id !== d.id || revision !== d.revision || d.text.slice(start, end) !== passage.text) return
        const text = d.text.slice(0, start) + replacement + d.text.slice(end)
        if (!replacement.trim() || text.length > 100000 || text === d.text) return
        return () =>
          write(
            { ...d, text, revision: revision + 1, operation_id: crypto.randomUUID() },
            { message, before: d.text, start, end },
          )
      },
      adoptDetails(note: Thought) {
        const draft = active?.draft
        if (!draft || active?.status === 'saving' || note.archived || draft.thought_id !== note.id ||
            draft.base_text_version !== note.text_version || draft.project_id !== note.project_id) return
        write({
          ...draft, revision: draft.revision + 1, operation_id: crypto.randomUUID(),
          expected_revision: note.revision, group_id: note.group_id, intent: note.intent,
          links: note.links, scheduled_at: note.scheduled_at, next_visit_after: note.next_visit_after ?? null,
        })
      },
      forgetThought(id: string) {
        for (const { draft } of entries) {
          if (draft.thought_id === id) waiting.current.delete(draft.id)
        }
        setEntries((rows) => rows.filter(({ draft }) => draft.thought_id !== id))
      },
      followMove(thought: Thought) {
        setEntries((rows) =>
          rows.map((entry) => {
            const d = entry.draft
            if (d.context !== 'edit' || d.thought_id !== thought.id) return entry
            return {
              ...entry,
              draft: {
                ...d,
                origin: thought.project_id,
                project_id: thought.project_id,
                expected_revision:
                  d.expected_revision === thought.revision - 1 ? thought.revision : d.expected_revision,
              },
            }
          }),
        )
      },
      others: visible.filter((e) => e !== active),
      select: (id: string) => select(origin, id, history, editor),
      start: (
        text: string,
        original?: Thought,
        destination = origin,
        group: string | null = null,
        sources: Thought[] = [],
        reminder?: Reminder,
      ) => start(origin, text, original, destination, group, sources, reminder, history),
      change,
      finish,
    }
  }
  return context
}
export type DraftSession = ReturnType<ReturnType<typeof useThoughtDrafts>>
