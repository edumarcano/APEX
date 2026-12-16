import type { PinStatus } from './types'
import type { PinChange } from './useProjectPins'

type Submission = Extract<PinChange, { kind: 'add' }>
export type Fields = { text: string; status: PinStatus }
type Draft = {
  fields: Fields
  submission?: { change: Submission; fields: Fields }
  saving?: boolean
  error?: string
  saved?: boolean
}

export const empty: Draft = { fields: { text: '', status: 'note' } }

// A save may finish after the user has moved to another anchor or view.
export function createPinDrafts() {
  const drafts = new Map<string | null, Draft>()
  const listeners = new Set<() => void>()
  return {
    edits: new Map<string, Fields & { revision: number }>(),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    read(itemId: string | null) {
      return drafts.get(itemId) ?? empty
    },
    write(itemId: string | null, draft: Draft) {
      drafts.set(itemId, draft)
      for (const listener of listeners) listener()
    },
  }
}

export type PinDrafts = ReturnType<typeof createPinDrafts>
