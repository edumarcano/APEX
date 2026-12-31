import { useContext, useLayoutEffect, useRef } from 'react'
import { createPreview } from './skyCanvas'
import { PreviewClock } from './useFlight'

export function PreviewStar({ color, id }: { color: string; id?: string }) {
  const subscribe = useContext(PreviewClock)
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx || !subscribe) return
    const paint = createPreview(ctx, color, id)
    const dialog = node.closest('dialog')
    let last = -Infinity
    return subscribe((clock) => {
      // Paint once even when paused. Throttle the close-up and skip covered dialogs.
      if (
        last !== -Infinity &&
        (clock - last < 0.03 || !dialog?.open || !node.checkVisibility({ visibilityProperty: true }))
      )
        return
      last = clock
      paint(clock)
    })
  }, [subscribe, color, id])
  return <canvas width={656} height={656} ref={canvas} aria-hidden="true" />
}
