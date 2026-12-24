import { useRef, useState } from 'react'

import type { usePortfolio } from './usePortfolio'
import { useLynx } from './lynxContext'
import { DeferredPresentation } from '../components/DeferredPresentation'

const loadSettings = () => import('../UnifiedSettings')

export type SyncState = 'idle' | 'busy' | 'warning'
const status = { busy: 'Sync in progress', warning: 'Sync needs attention' }

export function HeaderTools({ sync, portfolio, onRequest }: {
  sync: SyncState
  portfolio?: ReturnType<typeof usePortfolio>
  onRequest?: () => void
}) {
  const [settings, setSettings] = useState(false)
  const lynx = useLynx()
  const gear = useRef<HTMLButtonElement>(null)
  function close() {
    setSettings(false)
    gear.current?.focus()
  }
  return <>
    <div className="projects-tools">
      <button type="button" className="projects-lynx" aria-haspopup="dialog" aria-keyshortcuts="Control+k"
        onClick={() => lynx.open()}>Lynx</button>
      {sync !== 'idle' && <span className="projects-sync" role="img" aria-label={status[sync]} title={status[sync]} data-sync={sync} />}
      <button ref={gear} type="button" aria-label="Settings" title="Settings" aria-haspopup="dialog" onClick={() => { onRequest?.(); setSettings(true) }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinejoin="round" aria-hidden="true">
          <path d="M10 2h4l.7 2.7 2.2 1.2 2.6-.7 2 3.5-2 2V13l2 2.3-2 3.5-2.6-.7-2.2 1.2L14 22h-4l-.7-2.7-2.2-1.2-2.6.7-2-3.5 2-2.3v-2.3l-2-2 2-3.5 2.6.7 2.2-1.2Z" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
      </button>
    </div>
    {settings && <DeferredPresentation load={loadSettings} componentProps={{ onClose: close, portfolio }}
      fallback={<p className="sr-only" role="status">Opening Settings…</p>}
      renderError={retry => <div className="projects-settings-error" role="alert">Settings unavailable.
        <button onClick={retry}>Retry</button><button onClick={close}>Close</button>
      </div>} />}
  </>
}
