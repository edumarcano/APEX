import { WorkspaceSystem } from './WorkspaceSystem'
import { WorkspaceConnections, ScheduledNotifications } from './WorkspaceConnections'
import { PrivacySettings } from './SettingsSections'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  ArrowLeft,
  ChevronRight,
  Orbit,
  ShieldCheck,
  SlidersHorizontal,
  Unplug,
  X,
} from 'lucide-react'
import { ApexLogo } from '../components/ApexLogo'
import { ModelMark } from '../components/ModelMark'
import { useCortex } from '../hooks/useCortex'
import { reasoning } from '../hooks/useLynxModel'
import type { useWorkspacePreferences } from '../hooks/useSettingsEditor'
import { useDesktopStatus } from '../hooks/useDesktopStatus'
import { isNativeDesktop } from '../platform/services'
import { FlightSettings } from './FlightSettings'
import { Choice, Toggle } from './PreferenceControls'
import './workspaceSettings.css'
import './serviceSettings.css'

export function Contour() {
  const side = (
    <path d="M32 18Q26 18 22 20L11 11L8 4L11 14Q10 21 14 27L5.5 38L13 37L10 47L18 45Q22 52 26 54L32 54M20 30Q25 30 27 34" />
  )
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {side}
      <g transform="translate(64 0) scale(-1 1)">{side}</g>
      <path stroke="none" fill="currentColor" d="M26.5 39Q32 37.2 37.5 39L32 44Z" />
    </svg>
  )
}
function Halo() {
  return (
    <div className="pref-halo" aria-hidden="true">
      <svg viewBox="-190 -60 380 120">
        {Array.from({ length: 195 }, (_, i) => {
          const angle = i * 2.4 + Math.sin(i * 37.1) * 0.17,
            r = Math.sqrt((i + 1) / 195)
          return (
            <circle
              key={i}
              cx={r * Math.cos(angle) * 180}
              cy={r * Math.sin(angle) * 54}
              r={i % 9 === 0 ? 1.25 : 0.6}
              fill={i % 5 ? '#e2cdff' : '#ffce91'}
              opacity={(1 - r * r) * (0.62 + 0.36 * Math.cos(i * 9.8))}
            />
          )
        })}
      </svg>
      <Contour />
    </div>
  )
}
const categories = {
  General: SlidersHorizontal,
  Appearance: Orbit,
  Lynx: Contour,
  Connections: Unplug,
  'Privacy & Data': ShieldCheck,
  System: Activity,
}
type Page = keyof typeof categories
type Editor = ReturnType<typeof useWorkspacePreferences>
const tabs = Object.keys(categories) as Page[]
export function WorkspaceSettings({
  editor,
  reduced,
  close,
}: {
  editor: Editor
  reduced: boolean
  close: () => void
}) {
  const [page, show] = useState<Page>('General')
  const [detail, inspect] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const last = useRef('')
  const body = useRef<HTMLDivElement>(null)
  const { data, status, save, readOnly } = editor
  const s = data?.settings
  const agent = s?.ask_apex
  const { modelCatalog, cortexAgentHydrated, refreshAgentsStatus } = useCortex(page === 'Lynx')
  const selected = modelCatalog.find((m) => m.model_id === agent?.selected_model)
  const effort = reasoning(selected, agent)
  const native = isNativeDesktop()
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [page, detail])
  function go(tab: Page) {
    inspect('')
    show(tab)
  }
  function back() {
    inspect('')
    requestAnimationFrame(() =>
      dialog.current
        ?.querySelector<HTMLButtonElement>('[data-detail="' + last.current + '"]')
        ?.focus({ preventScroll: true }),
    )
  }
  function open(name: string) {
    last.current = name
    inspect(name)
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('.pref-back')?.focus())
  }
  const props = { editor: status === 'error' || status === 'saving' ? { ...editor, readOnly: true } : editor, detail, open }
  function row(name: string, value: string) {
    return (
      <div className="pref-row">
        <span>{name}</span>
        <span>{value}</span>
      </div>
    )
  }
  return createPortal(
    <dialog
      className="blend"
      data-lynx={page === 'Lynx' || undefined}
      data-reduced={reduced || undefined}
      ref={dialog}
      aria-label="Settings"
      onCancel={(e) => {
        e.preventDefault()
        if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
        if (detail) back()
        else close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <aside>
        <div className="blend-brand">
          <ApexLogo status="success" />
          SETTINGS
        </div>
        <nav aria-label="Settings categories">
          {tabs.map((tab) => {
            const Icon = categories[tab]
            return (
              <button
                key={tab}
                onClick={() => go(tab)}
                aria-label={tab}
                title={tab}
                aria-current={tab === page}
              >
                <Icon />
                <span>{tab}</span>
              </button>
            )
          })}
        </nav>
      </aside>
      <section>
        <div className="pref-heading">
          {detail && (
            <button className="pref-back" aria-label="Back" onClick={back}>
              <ArrowLeft />
            </button>
          )}
          {page === 'Lynx' && <Halo />}
          <h2>{detail || page}</h2>
          <span role="status">
            {readOnly ? (
              'Read only'
            ) : status === 'error' ? (
              <button onClick={editor.retry}>{s ? 'Not saved' : 'Unavailable'} · {editor.rejected ? 'Reload' : 'Retry'}</button>
            ) : status === 'saving' ? (
              'Saving…'
            ) : status === 'saved' ? (
              'Saved'
            ) : (
              ''
            )}
          </span>
          <button aria-label="Close Settings" onClick={close}>
            <X />
          </button>
        </div>
        <div ref={body} className="pref-scroll">
          {page === 'System' ? (
            <WorkspaceSystem {...props} />
          ) : !s || !agent ? (
            status === 'loading' && 'Loading…'
          ) : page === 'Connections' ? (
            <WorkspaceConnections {...props} />
          ) : page === 'Privacy & Data' ? (
            <PrivacySettings {...props} />
          ) : (
            <fieldset disabled={readOnly || status === 'error' || status === 'saving'} key={page + detail}>
              {page === 'General' ? (
                <>
                  <h3>Home</h3>
                  <Toggle
                    title="Remember Spotlight"
                    hint="Keep the same star highlighted after restarting APEX."
                    checked={!!s.ui.remember_spotlight}
                    change={(remember_spotlight) => save({ ui: { remember_spotlight } })}
                  />
                  <h3>Windows</h3>
                  <Toggle
                    title="Launch APEX at sign-in"
                    hint={native ? 'Start quietly in the system tray.' : 'Available in the desktop app.'}
                    checked={s.desktop.launch_on_startup}
                    disabled={!native}
                    change={(launch_on_startup) => save({ desktop: { launch_on_startup } })}
                  />
                  <Toggle
                    title="Completion notifications"
                    checked={s.desktop.completion_notifications}
                    disabled={!native}
                    change={(completion_notifications) => save({ desktop: { completion_notifications } })}
                  />
                  {native && <WindowsStatus saving={status === 'saving'} />}
                  <ScheduledNotifications editor={editor} />
                  <h3>Keyboard shortcuts</h3>
                  {row('Capture a thought', 'N')}
                  {row('Save a thought', 'Enter')}
                  {row('Add a line', 'Shift + Enter')}
                </>
              ) : page === 'Appearance' ? (
                <FlightSettings ui={s.ui} reduced={reduced} save={(ui) => save({ ui })} />
              ) : (
                <>
                  <h3>Personalization</h3>
                  <label className="pref-row">
                    <span>
                      Your preferred name<small>How Lynx addresses you.</small>
                    </span>
                    <input
                      maxLength={80}
                      placeholder="Optional"
                      defaultValue={s.user_designation}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                      onBlur={(e) => {
                        const name = e.currentTarget.value.trim().replace(/\s+/g, ' ')
                        e.currentTarget.value = name
                        if (name !== s.user_designation) save({ user_designation: name })
                      }}
                    />
                  </label>
                  <h3>New conversations</h3>
                  <Toggle
                    title="Use last model and effort"
                    hint={
                      s.ui.use_last_model
                        ? 'Carry your selection into the next chat.'
                        : 'Start each chat with your chosen defaults.'
                    }
                    checked={!!s.ui.use_last_model}
                    change={(use_last_model) => save({ ui: { use_last_model } })}
                  />
                  <div className="pref-row model-row">
                    <span>{s.ui.use_last_model ? 'Last model' : 'Default model'}</span>
                    {!cortexAgentHydrated ? (
                      <button onClick={() => void refreshAgentsStatus()}>Reload models</button>
                    ) : (
                      <Choice
                        label="Model"
                        locked={!!s.ui.use_last_model && !!selected}
                        summary={effort && effort[0].toUpperCase() + effort.slice(1)}
                        submenu={
                          effort && selected?.reasoning_options?.length ? (
                            <Choice
                              hover
                              label="Reasoning effort"
                              value={effort}
                              options={selected.reasoning_options.map((id) => ({
                                id,
                                name: id[0].toUpperCase() + id.slice(1),
                              }))}
                              select={(effort) => save({ ask_apex: { cloud: { effort } } })}
                            />
                          ) : undefined
                        }
                        value={selected?.model_id ?? ''}
                        options={modelCatalog.map((m) => ({
                          id: m.model_id,
                          name: m.display_name,
                          icon: <ModelMark modelId={m.model_id} provider={m.provider} />,
                          disabled: m.credentials_configured === false || m.status === 'disabled',
                        }))}
                        select={(id) =>
                          save({
                            ask_apex: {
                              selected_model: id,
                              cloud: {
                                last_model: id,
                                effort: reasoning(
                                  modelCatalog.find((m) => m.model_id === id),
                                  agent,
                                ),
                              },
                            },
                          })
                        }
                      />
                    )}
                  </div>
                  <h3>Access</h3>
                  <Toggle
                    title="Enable Lynx"
                    checked={agent.enabled}
                    change={(enabled) => save({ ask_apex: { enabled } })}
                  />
                  <button className="pref-row" onClick={() => go('Privacy & Data')}>
                    <span>Project data</span>Privacy &amp; Data
                    <ChevronRight />
                  </button>
                </>
              )}
            </fieldset>
          )}
        </div>
      </section>
    </dialog>,
    document.body,
  )
}

function WindowsStatus({ saving }: { saving: boolean }) {
  const { status, error, retrying, retry } = useDesktopStatus()
  const actual = status?.startup.actual_enabled
  const requested = status?.requested.launch_on_startup
  const mismatch = actual !== requested
  const label = actual == null ? 'Unavailable' : actual ? 'Enabled' : 'Disabled'
  const problem = mismatch || error || status?.startup.error_code || status?.notifications.error_code
  return (
    <div className="pref-row" role="status">
      <span>
        Windows startup
        <small>{error || (mismatch ? label + '; requested ' + (requested ? 'enabled' : 'disabled') : label)}</small>
        {status?.notifications.error_code && <small>Check notification access in Windows.</small>}
      </span>
      {problem && <button disabled={saving || retrying} onClick={() => void retry()}>Retry desktop services</button>}
    </div>
  )
}
