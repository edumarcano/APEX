import { useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { loadDesktopPlatform } from '../platform'
import type { DesktopProjectScope, DesktopFileSource } from '../platform/contracts'
import { fileProblemMessage } from './fileTypes'

export function OpenDocument({
  scope,
  source,
  referenceId,
  actionId,
  blocked,
  onRelink,
  onStale,
}: {
  scope: DesktopProjectScope
  source: DesktopFileSource
  referenceId: string
  actionId?: string
  blocked?: boolean
  onRelink?: () => void
  onStale?: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (scope.mode !== 'production') return <small>External files are unavailable in sample projects.</small>
  async function open() {
    if (busy || blocked) return
    setBusy(true)
    setError('')
    try {
      const desktop = await loadDesktopPlatform()
      if (!trigger.current) return
      await desktop.openProjectFile({ ...scope, referenceId, bindingId: source.binding_id })
    } catch (e) {
      if (!trigger.current) return
      if (e === 'stale' && onStale) onStale()
      else
        setError(fileProblemMessage(e) ?? 'Couldn’t open this document. Check the saved file and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        className="open-reader"
        id={actionId}
        ref={trigger}
        disabled={busy || blocked}
        onClick={() => void open()}
      >
        <ArrowUpRight />
        {busy ? 'Opening…' : 'Open ' + source.filename}
      </button>
      {error && (
        <>
          <p role="alert">{error}</p>
          {onRelink && (
            <button type="button" disabled={blocked} onClick={onRelink}>
              Relink file
            </button>
          )}
        </>
      )}
    </>
  )
}
