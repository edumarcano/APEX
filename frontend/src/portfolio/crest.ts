import { createContext, useCallback, useContext, useEffect, useState } from 'react'

type Activity = 'sync' | 'lynx' | 'stopping'
type Failure = 'syncError' | 'lynxError'
type Notice = { kind: Failure | 'saved' | 'error' }
export type BeginSync = () => (failed?: boolean) => void

function useNotice(notice?: Notice) {
  const [expired, setExpired] = useState<Notice>()
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setExpired(notice), notice.kind === 'saved' ? 1400 : 2600)
    return () => clearTimeout(timer)
  }, [notice])
  return expired === notice ? undefined : notice?.kind
}

export function useCrestActivity() {
  const [syncs, setSyncs] = useState(0)
  const [lynx, setLynx] = useState<Exclude<Activity, 'sync'>>()
  const [failure, setFailure] = useState<Notice>()
  const fail = useCallback((kind: Failure) => setFailure({ kind }), [])
  const beginSync = useCallback<BeginSync>(() => {
    setSyncs((count) => count + 1)
    return (failed) => {
      setSyncs((count) => count - 1)
      if (failed) fail('syncError')
    }
  }, [fail])
  return { beginSync, setLynx, fail, failure, lynx, syncs }
}

export const CrestContext = createContext<ReturnType<typeof useCrestActivity> | null>(null)

export function useCrestSignal(feedback?: Notice) {
  const activity = useContext(CrestContext)
  const failure = useNotice(activity?.failure)
  const local = useNotice(feedback)
  // A temporary result can interrupt work without consuming the underlying activity.
  return failure ?? local ?? activity?.lynx ?? (activity?.syncs ? 'sync' : undefined)
}

export const crestLabels = {
  sync: 'Syncing',
  lynx: 'Lynx thinking',
  stopping: 'Stopping Lynx',
  saved: 'Saved',
  error: 'Error',
  syncError: 'Sync failed',
  lynxError: 'Lynx failed',
}
