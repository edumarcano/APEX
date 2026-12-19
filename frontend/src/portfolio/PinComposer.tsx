import { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'

import type { PinStatus } from './types'
import { empty, type Fields, type PinDrafts } from './pinDrafts'
import type { useProjectPins } from './useProjectPins'
import './pinComposer.css'

export function PinComposer({ pins, drafts, itemId, onCancel, focusRequest, activity, compact }: {
  pins: ReturnType<typeof useProjectPins>
  drafts: PinDrafts
  itemId: string | null
  onCancel?: () => void
  compact?: boolean
  focusRequest?: number
  activity?: { onSaved: () => void; statuses: Record<PinStatus, string> }
}) {
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(itemId))
  const input = useRef<HTMLTextAreaElement>(null)
  const help = useId()
  const blocked = pins.pending !== null || pins.modeChanged || draft.saving
  const retry = draft.submission && !draft.saving

  useEffect(() => {
    if (focusRequest) input.current?.focus()
  }, [focusRequest, itemId])

  function edit(fields: Partial<Fields>) {
    drafts.write(itemId, { ...draft, fields: { ...draft.fields, ...fields }, saved: false, error: retry ? draft.error : undefined })
  }

  async function save() {
    if (blocked || drafts.read(itemId).saving) return
    input.current?.focus()
    const text = draft.fields.text.trim()
    if (!retry && (!text || [...text].length > 2000)) {
      drafts.write(itemId, { ...draft, error: 'Enter 1 to 2,000 characters.' })
      return
    }
    const submission = draft.submission ?? {
      fields: draft.fields,
      change: { kind: 'add' as const, id: crypto.randomUUID(), itemId, text, status: draft.fields.status },
    }
    drafts.write(itemId, { ...draft, submission, saving: true, error: undefined, saved: false })
    const result = await pins.save(submission.change)
    const { fields } = drafts.read(itemId)
    if (result?.ok) {
      const unchanged = fields === submission.fields
      drafts.write(itemId, { fields: unchanged ? empty.fields : fields, saved: true })
      if (unchanged && input.current) activity?.onSaved()
    } else if (result && [404, 409, 412, 422].includes(result.status)) {
      const error = result.status === 422 ? 'APEX rejected the pin. Check the draft and try again.'
        : result.status === 412 ? undefined : 'This pin or its anchor is unavailable. Check the project and its saved pins.'
      drafts.write(itemId, { fields, error })
    } else {
      drafts.write(itemId, { fields, submission, error: 'Save unconfirmed. Retry saves the original pin and keeps newer edits.' })
    }
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) void save()
    } else if (event.key === 'Escape' && !draft.saving) {
      event.stopPropagation()
      if (onCancel) onCancel()
      else event.currentTarget.blur()
    }
  }

  const collapsible = compact && !onCancel && !draft.fields.text && !draft.error && !retry
  return <form className="portfolio-pin-editor pin-composer" data-collapsible={collapsible || undefined} onSubmit={(event) => {
    event.preventDefault()
    void save()
  }}>
    <label><span>Pin text</span>
      <textarea ref={input} rows={activity ? 4 : compact ? 1 : 2}
        placeholder={compact ? 'Write a private pin...' : undefined} value={draft.fields.text} spellCheck={false} autoComplete="off"
        aria-describedby={help} readOnly={!!activity && draft.saving}
        onChange={(event) => edit({ text: event.target.value })} onKeyDown={handleKey} />
    </label>
    {!activity && draft.fields.status !== 'note' && <span>Pin status is {draft.fields.status === 'next_up' ? 'Next up' : 'Done'}</span>}
    {activity && <label>Pin status
      <select value={draft.fields.status} disabled={blocked} onChange={(event) => edit({ status: event.target.value as PinStatus })}>
        {Object.entries(activity.statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>}
    <div className="portfolio-pin-actions">
      <button disabled={blocked}>{retry ? 'Retry save' : 'Save pin'}</button>
      {onCancel && <button type="button" disabled={draft.saving} onClick={onCancel}>Cancel</button>}
      <span id={help} className="portfolio-pin-meta">Enter to save · Shift+Enter for a new line</span>
    </div>
    {draft.error && <p role="alert">{draft.error}</p>}
    {(draft.saving || draft.saved) && <span role="status">{draft.saving ? 'Saving pin…' : 'Pin saved.'}</span>}
  </form>
}
