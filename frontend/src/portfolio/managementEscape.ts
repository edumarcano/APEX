import type { KeyboardEvent } from 'react'

export function managementEscape(event: KeyboardEvent) {
  return event.key === 'Escape' && !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing &&
    event.keyCode !== 229 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
    !(event.target instanceof Element && (event.target.closest('select') ||
      event.target.closest('dialog') !== event.currentTarget.closest('dialog')))
}
