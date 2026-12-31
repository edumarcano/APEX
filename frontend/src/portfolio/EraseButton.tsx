import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Thought } from './types'
import type { WorkspaceClient } from './workspaceData'

type Preview = Awaited<ReturnType<WorkspaceClient['erasure']>>

export function EraseButton({ client, project, note, busy, setBusy, erased }: {
  client: WorkspaceClient
  project: string
  note?: Thought
  busy: boolean
  setBusy: (busy: boolean) => void
  erased: () => void
}) {
  const [preview, setPreview] = useState<Preview>()
  const [failed, setFailed] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [preview])

  async function run() {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      if (!preview) {
        setPreview(await client.erasure(project, note))
        return
      }
      await preview.confirm()
      setPreview(undefined)
      erased()
    } catch {
      setPreview(undefined)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button disabled={busy} onClick={run}>Delete permanently</button>
      {failed && <span role="alert">Could not confirm deletion. Refresh the archive.</span>}
      {preview && createPortal(
        <dialog className="erase-review" ref={dialog} aria-label="Confirm permanent deletion"
          onCancel={(e) => {
            e.preventDefault()
            if (!busy) setPreview(undefined)
          }}>
          <h2>Delete {preview.title}?</h2>
          <p>{preview.summary}</p>
          {!note && <p>This includes project settings, groups and cached items. Project chats will no longer open.
            APEX will reload and clear unsent chat text.</p>}
          <p>External originals and separate chat records stay intact. This cannot be undone.</p>
          <div>
            <button disabled={busy} onClick={() => setPreview(undefined)}>Cancel</button>
            <button disabled={busy} onClick={run}>Delete permanently</button>
          </div>
        </dialog>, document.body,
      )}
    </>
  )
}
