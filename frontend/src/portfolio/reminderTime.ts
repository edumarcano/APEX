import type { Thought } from './types'
export type Reminder = { scheduled_at: string | null; next_visit_after: string | null }
export const cleared: Reminder = { scheduled_at: null, next_visit_after: null }

export function localMinute(instant: Date) {
  return new Date(instant.getTime() - instant.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export function scheduledTime(value: string) {
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf()) || localMinute(date) !== value) return null
  return date.toISOString()
}
export function due(t: Thought, now: number, visit?: string) {
  if (t.archived) return false
  if (t.scheduled_at) return Date.parse(t.scheduled_at) <= now
  return Boolean(visit && t.project_id && t.next_visit_after && t.next_visit_after !== visit)
}
