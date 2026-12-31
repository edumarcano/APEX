import { useLayoutEffect, useRef, useState } from 'react'
import { Archive, ChevronRight, Cloud, HardDrive, MessageSquareText, type LucideIcon } from 'lucide-react'
import type { useWorkspacePreferences } from '../hooks/useSettingsEditor'
import { Toggle } from './PreferenceControls'
export type SectionProps = {
  detail: string
  open: (name: string) => void
  editor: ReturnType<typeof useWorkspacePreferences>
}
export function Value({ name, value }: { name: string; value: string }) {
  return (
    <div className="pref-row">
      <span>{name}</span>
      <span>{value}</span>
    </div>
  )
}
export function Entry({
  name,
  icon: Icon,
  hint,
  value,
  open,
}: {
  name: string
  icon: LucideIcon
  hint: string
  value?: string
  open: (name: string) => void
}) {
  return (
    <button className="pref-row pref-entry" data-detail={name} onClick={() => open(name)}>
      <Icon />
      <span>
        {name}
        <small>{hint}</small>
      </span>
      {value && <em>{value}</em>}
      <ChevronRight />
    </button>
  )
}
export function Grant({
  title,
  hint,
  checked,
  change,
  disabled,
  explain,
}: {
  title: string
  hint: string
  checked: boolean
  change: (value: boolean) => void
  disabled?: boolean
  explain: string
}) {
  const [confirm, ask] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!confirm) return
    trigger.current = document.activeElement as HTMLElement | null
    cancel.current?.focus()
    return () => {
      trigger.current?.focus({ preventScroll: true })
    }
  }, [confirm])
  return (
    <>
      <Toggle
        title={title}
        hint={hint}
        checked={checked}
        disabled={disabled}
        change={(value) => (value ? ask(true) : change(false))}
      />
      {confirm && !checked && (
        <div
          className="grant"
          role="group"
          aria-label={'Allow ' + title + '?'}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              ask(false)
            }
          }}
        >
          <p>{explain}</p>
          <button ref={cancel} onClick={() => ask(false)}>
            Cancel
          </button>
          <button
            disabled={disabled}
            onClick={() => {
              ask(false)
              change(true)
            }}
          >
            Allow
          </button>
        </div>
      )}
    </>
  )
}
const examples = {
  Project: [
    'Orchard',
    'Which variety did I choose for the north wall?',
    'Saved notes and linked records in the selected project.',
  ],
  'All projects': [
    'Orchard and Field Journal',
    'Where did I save the spring planting dates?',
    'Relevant records across projects in the selected scope.',
  ],
  General: ['Unfiled note', 'Find my idea about a seed exchange.', 'A thought saved without a project.'],
}
export function PrivacySettings({ editor, detail, open }: SectionProps) {
  const [example, choose] = useState<keyof typeof examples>('Project')
  const data = editor.data!
  const agent = data.settings.ask_apex
  const period = data.archived_retention_days
  const duration = period ? period + ' days' : 'Period unavailable'
  if (detail === 'What can Lynx share?')
    return (
      <>
        <h3>Fictional examples</h3>
        <div className="scope-choice">
          {(Object.keys(examples) as (keyof typeof examples)[]).map((key) => (
            <button key={key} aria-pressed={key === example} onClick={() => choose(key)}>
              {key}
            </button>
          ))}
        </div>
        <article>
          <h3>{examples[example][0]}</h3>
          <b>{examples[example][1]}</b>
          <p>{examples[example][2]}</p>
        </article>
        <p>These examples illustrate possible questions. They use no saved project data.</p>
      </>
    )
  if (detail === 'Cloud providers')
    return (
      <>
        <h3>When you send a message</h3>
        <p>
          Your selected provider can receive your question, recent exchanges, assistant instructions and
          permitted material. Switching models sends nothing by itself. Your next message can share recent
          replies with the new provider.
        </p>
        <h3>Provider retention</h3>
        <p>
          Providers set their own retention policies. Deleting a local chat does not remove copies they hold.
        </p>
      </>
    )
  if (detail === 'Local storage')
    return (
      <>
        <h3>Active profile</h3>
        <p>
          Projects, thoughts, drafts, saved reference details, cached GitHub records and chats are kept in the
          local APEX profile. Linked files stay in their original locations.
        </p>
        <h3>Backups</h3>
        <p>Older backups can contain material you have since deleted. Manage backup copies separately.</p>
      </>
    )
  if (detail === 'Archived chats')
    return (
      <>
        <h3>Local retention period</h3>
        <strong className="retention">{duration}</strong>
        <p>
          Only archived chats become eligible for automatic deletion after this period. It does not apply to
          active chats, archived projects or thoughts.
        </p>
        <p>
          Deletion includes the conversation, its linked briefing and saved speech. Backups and provider
          records have separate lifetimes.
        </p>
      </>
    )
  return (
    <div className="privacy-settings">
      <h3>Lynx</h3>
      <Grant
        title="Project cloud access"
        hint={
          agent.allow_project_cloud
            ? 'Lynx can use project records in your selected scope.'
            : 'Off. Allow Lynx to answer questions about your projects.'
        }
        checked={agent.allow_project_cloud}
        disabled={editor.readOnly}
        change={(allow_project_cloud) => editor.save({ ask_apex: { allow_project_cloud } })}
        explain="When you send a message, your selected provider can receive your question, recent messages and allowed project records. Switching providers can share recent exchanges with the new provider on your next message."
      />
      <Entry
        name="What can Lynx share?"
        icon={MessageSquareText}
        hint="Explore a sample project question"
        open={open}
      />
      <Entry name="Cloud providers" icon={Cloud} hint="Chat history and provider retention" open={open} />
      <h3>On this device</h3>
      <Entry name="Local storage" icon={HardDrive} hint="Projects, conversations and backups" open={open} />
      <Entry
        name="Archived chats"
        icon={Archive}
        hint={period ? 'Eligible for deletion after ' + duration : duration}
        open={open}
      />
      <p>Connecting a service doesn’t give Lynx access to it.</p>
    </div>
  )
}
