import type { Thought } from './types'
export type ThoughtView = 'Active' | 'Completed' | 'Archived'
export const thoughtView = (t: Thought): ThoughtView =>
  t.archived ? 'Archived' : t.completed ? 'Completed' : 'Active'

export function resumeThought(notes: Thought[]) {
  let latest: Thought | undefined
  for (const t of notes) {
    if (thoughtView(t) !== 'Active') continue
    if (t.bookmarked) return t
    if (
      !latest ||
      Date.parse(t.edited_at ?? t.created_at ?? '') > Date.parse(latest.edited_at ?? latest.created_at ?? '')
    )
      latest = t
  }
  return latest
}
