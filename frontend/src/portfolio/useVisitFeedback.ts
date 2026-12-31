import { useRef, useState, useCallback } from 'react'

type Feedback = { id: string | null; kind: 'saved' | 'error' }
type Visit = { token: string; id: string; changed: boolean }

export function useVisitFeedback() {
  const current = useRef<Visit | null>(null)
  const [feedback, signal] = useState<Feedback>()
  function enter(id: string) {
    const token = crypto.randomUUID()
    current.current = { token, id, changed: false }
    signal(undefined)
    return token
  }
  function leave() {
    const changed = current.current?.changed ?? false
    current.current = null
    signal(undefined)
    return changed
  }
  const startCommit = useCallback(() => {
    const origin = current.current
    return {
      saved(id: string | null, token?: string) {
        if (current.current !== origin) return
        if (origin) {
          if (origin.id !== id || origin.token !== token) return
          origin.changed = true
        }
        signal({ id, kind: 'saved' })
      },
      failed() {
        if (current.current === origin) signal({ id: origin?.id ?? null, kind: 'error' })
      },
    }
  }, [])
  return { enter, leave, feedback, startCommit }
}
