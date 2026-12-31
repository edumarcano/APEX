import { useCallback, useEffect, useRef, useState } from 'react'
import { getDesktopServicesStatus, isNativeDesktop, retryDesktopServices, subscribeDesktopServicesState } from '../platform/services'
import type { DesktopServicesStatus } from '../platform/contracts'

export function useDesktopStatus() {
  const native = isNativeDesktop()
  const [status, setStatus] = useState<DesktopServicesStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const requestSequence = useRef(0)
  const mounted = useRef(false)
  const statusRef = useRef<DesktopServicesStatus | null>(null)
  const applyStatus = (next: DesktopServicesStatus | null) => {
    if (!next || !mounted.current) return
    const current = statusRef.current
    if (current && (next.generation < current.generation || (next.generation === current.generation && next.revision < current.revision))) return
    statusRef.current = next
    setStatus(next)
    setError(null)
  }

  const refresh = useCallback(async () => {
    if (!native) return
    const requestId = ++requestSequence.current
    try {
      const next = await getDesktopServicesStatus()
      if (mounted.current && requestId === requestSequence.current) applyStatus(next)
    } catch {
      if (mounted.current && requestId === requestSequence.current) setError('Desktop service status could not be loaded. Try again.')
    }
  }, [native])

  useEffect(() => {
    let active = true
    let unlisten: (() => void) | undefined
    mounted.current = true
    void Promise.resolve().then(() => { if (active) void refresh() })
    const onSaved = () => { if (active) void refresh() }
    window.addEventListener('desktop-preferences-saved', onSaved)
    void subscribeDesktopServicesState(onSaved)
      .then(stop => { if (active) unlisten = stop; else stop() }).catch(() => undefined)
    return () => {
      active = false
      mounted.current = false
      requestSequence.current += 1
      unlisten?.()
      window.removeEventListener('desktop-preferences-saved', onSaved)
    }
  }, [refresh])

  const retry = async () => {
    const requestId = ++requestSequence.current
    setRetrying(true)
    try {
      const next = await retryDesktopServices()
      if (mounted.current && requestId === requestSequence.current) applyStatus(next)
    } catch {
      if (mounted.current && requestId === requestSequence.current) setError('Desktop services could not be retried. Try again.')
    } finally {
      if (mounted.current) setRetrying(false)
    }
  }

  return { native, status, error, retrying, retry }
}
