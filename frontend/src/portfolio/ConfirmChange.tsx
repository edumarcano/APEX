import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export function ConfirmChange({ title, message, action, cancel, accept, cancelLabel = 'Cancel' }: {
  title: string
  message: string
  action: string
  cancelLabel?: string
  cancel: () => void
  accept: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(
    <dialog className="erase-review" ref={dialog} aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }}>
      <h2>{title}</h2>
      <p>{message}</p>
      <div>
        <button onClick={cancel}>{cancelLabel}</button>
        <button onClick={accept}>{action}</button>
      </div>
    </dialog>, document.body,
  )
}
