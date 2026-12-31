import { OpenDocument } from './OpenDocument'
import { fileType, fileProblemMessage } from './fileTypes'
import { useId, useLayoutEffect, useRef, useState } from 'react'

import { DeferredPresentation } from '../components/DeferredPresentation'
import { loadDesktopPlatform } from '../platform'
import type { DesktopFilePreview, DesktopFileSource, DesktopProjectScope } from '../platform/contracts'
import { isNativeDesktop } from '../platform/services'

const loadContent = () => import('./ProjectFileContent')

type View = { phase: 'closed' | 'loading' } | { phase: 'ready'; preview: DesktopFilePreview } |
  { phase: 'failed'; problem: unknown }

export function ProjectFileAction({ source, scope, referenceId, actionId, blocked, onRelink }: {
  source: DesktopFileSource; scope: DesktopProjectScope; referenceId: string; actionId?: string
  blocked?: boolean; onRelink?: () => void
}) {
  const [view, setView] = useState<View>({ phase: 'closed' })
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const titleId = useId()

  useLayoutEffect(() => () => request.current?.abort(), [])

  if (!isNativeDesktop()) return <><span>{source.filename}</span><small>Preview in the Windows desktop app.</small></>

  if (fileType(source.filename) === 'external') {
    return <OpenDocument key={source.binding_id} scope={scope} source={source} referenceId={referenceId}
      blocked={blocked} actionId={actionId} onRelink={onRelink} />
  }

  function close() {
    request.current?.abort()
    request.current = null
    dialog.current?.close()
    setView({ phase: 'closed' })
    trigger.current?.focus()
  }

  async function open() {
    if (blocked || request.current) return
    dialog.current?.showModal()
    const controller = new AbortController()
    request.current = controller
    setView({ phase: 'loading' })
    try {
      const desktop = await loadDesktopPlatform()
      if (controller.signal.aborted) return
      const preview = await desktop.previewProjectFile({ ...scope, referenceId, bindingId: source.binding_id })
      if (!controller.signal.aborted) setView({ phase: 'ready', preview })
    } catch (problem) {
      if (!controller.signal.aborted) setView({ phase: 'failed', problem })
    }
  }

  return <>
    <button ref={trigger} type="button" id={actionId} aria-haspopup="dialog" aria-disabled={blocked}
      aria-label={`Preview ${source.filename}`} onClick={() => void open()}>{source.filename}</button>
    <dialog ref={dialog} className="portfolio-management projects-file-preview" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close() }}>
      <div className="portfolio-management-header projects-actions">
        <h2 id={titleId}>{source.filename}</h2>
        <button type="button" onClick={close}>Close preview</button>
      </div>
      <div className="portfolio-management-body">
        {view.phase === 'loading' && <p role="status">Opening file…</p>}
        {view.phase === 'failed' && <>
          <p role="alert">{view.problem === 'stale' ? 'The project reference changed. Reload Projects.' :
            fileProblemMessage(view.problem) ??
                'The file could not be opened. Relink it if it moved or came from an imported profile.'}</p>
          {onRelink && !blocked && view.problem !== 'stale' && <button type="button" onClick={() => {
            close()
            onRelink()
          }}>Relink file</button>}
        </>}
        {view.phase === 'ready' && <DeferredPresentation load={loadContent} componentProps={{ preview: view.preview }}
          fallback={<p role="status">Preparing preview…</p>}
          renderError={(retry) => <><p role="alert">The preview could not be displayed.</p>
            <button type="button" onClick={retry}>Retry preview</button></>} />}
      </div>
    </dialog>
  </>
}
