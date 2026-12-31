import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bell, X } from 'lucide-react'
import type { Thought } from './types'

import { cleared, localMinute, scheduledTime, due, type Reminder } from './reminderTime'
export type { Reminder } from './reminderTime'
export function ReminderPicker({
  value,
  visit,
  change,
  disabled,
}: {
  value: Partial<Reminder>
  visit?: string
  change: (r: Reminder) => void
  disabled?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [date, setDate] = useState('')
  const current = value.next_visit_after
    ? 'Next visit'
    : value.scheduled_at
      ? new Date(value.scheduled_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : ''
  function choose(reminder: Reminder) {
    change(reminder)
    dialog.current?.close()
  }
  const instant = scheduledTime(date)
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        className="reminder-trigger"
        aria-label="Set reminder"
        title={current || 'Remind me'}
        onClick={() => {
          setDate(value.scheduled_at ? localMinute(new Date(value.scheduled_at)) : '')
          dialog.current?.showModal()
        }}
      >
        <Bell />
        {current && <span>{current}</span>}
      </button>
      <dialog ref={dialog} aria-label="Set reminder" className="reminder-picker">
        <button type="button" aria-label="Close reminder" onClick={() => dialog.current?.close()}>
          <X />
        </button>
        <h2>Remind me</h2>
        {visit && (
          <button type="button" onClick={() => choose({ ...cleared, next_visit_after: visit })}>
            Next visit
          </button>
        )}
        <div>
          {[1, 7, 14].map((days, i) => (
            <button
              type="button"
              key={days}
              onClick={() => {
                const time = new Date()
                time.setDate(time.getDate() + days)
                time.setHours(9, 0, 0, 0)
                setDate(localMinute(time))
              }}
            >
              {['Tomorrow', 'Next week', 'In two weeks'][i]}
            </button>
          ))}
        </div>
        <input
          type="datetime-local"
          aria-label="Local date and time"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        {date && !instant && <p role="alert">Choose a valid local time.</p>}
        {instant && (
          <small>
            {new Date(instant).toLocaleTimeString(undefined, {
              timeZoneName: 'short',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </small>
        )}
        <button
          type="button"
          disabled={!instant}
          onClick={() => instant && choose({ ...cleared, scheduled_at: instant })}
        >
          Schedule
        </button>
        {current && (
          <button type="button" onClick={() => choose(cleared)}>
            Clear reminder
          </button>
        )}
      </dialog>
    </>
  )
}

export function DueList({
  thoughts,
  visit,
  save,
  projectName,
}: {
  thoughts: Thought[]
  visit?: string
  save: (t: Thought, r: Reminder) => Promise<void>
  projectName?: (t: Thought) => string
}) {
  const [now, setNow] = useState(Date.now)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const rows = thoughts.filter((t) => due(t, now, visit))
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const interval = setInterval(tick, 15000)
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  async function change(t: Thought, r: Reminder) {
    setBusy(true)
    setError(false)
    try {
      await save(t, r)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  useLayoutEffect(() => {
    const node = dialog.current
    if (rows.length || !node?.open) return
    node.close()
    const stage = node.closest('.flight-stage')
    const fallback = node.closest('.project-board')?.querySelector<HTMLButtonElement>('.board-select')
      ?? stage?.querySelector<HTMLButtonElement>('.flight-capture, .first-star button')
    fallback?.focus({ preventScroll: true })
  }, [rows.length])
  return (
    <>
      {rows.length > 0 && <button className="due-trigger" onClick={() => dialog.current?.showModal()}>
        <Bell />
        Reminders {rows.length}
      </button>}
      <dialog className="due-list" ref={dialog} aria-label="Due reminders">
        <button aria-label="Close reminders" onClick={() => dialog.current?.close()}>
          <X />
        </button>
        <h2>Reminders</h2>
        {error && <p role="alert">Couldn’t update this reminder. Check the latest copy.</p>}
        {rows.map((t) => (
          <section key={t.id}>
            {projectName && <small>{projectName(t)}</small>}
            <p>{t.text}</p>
            <ReminderPicker value={t} visit={visit} disabled={busy} change={(r) => void change(t, r)} />
            <button disabled={busy} onClick={() => void change(t, cleared)}>
              Dismiss
            </button>
          </section>
        ))}
      </dialog>
    </>
  )
}
