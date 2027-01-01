import { CrestContext } from './crest'
import { useContext, useEffect, useRef, useState } from 'react'
import { BookOpen, CalendarDays, GitBranch, Unplug } from 'lucide-react'
import { useMcpStatus } from '../hooks/useMcpStatus'
import CalendarSettingsSection from '../components/CalendarSettingsSection'
import { Entry, Grant, Value, type SectionProps } from './SettingsSections'
import { useSyncSummary } from './useSyncSummary'
import { API_ENDPOINTS } from '../lib/api'
import { requestSignal, githubRequestDeadline } from './requests'
import { isRepository } from './data'
import { getDesktopServicesStatus, isNativeDesktop, notificationAvailability } from '../platform/services'
import type { DesktopServicesStatus } from '../platform/contracts'
import { Toggle } from './PreferenceControls'

function GitHub({ editor }: Pick<SectionProps, 'editor'>) {
  const activity = useContext(CrestContext)
  const [revision, update] = useState(0)
  const { repositories } = useSyncSummary(editor.mode, revision)
  const [busy, refreshing] = useState('')
  const [notice, report] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function refresh(id: string) {
    if (busy || !editor.mode) return
    const c = new AbortController()
    pending.current = c
    refreshing(id)
    report('')
    const finish = activity?.beginSync()
    let failed = true
    try {
      const response = await fetch(
        API_ENDPOINTS.portfolio + '/repositories/' + encodeURIComponent(id) + '/refresh',
        {
          method: 'POST',
          headers: { 'X-APEX-Portfolio-Mode': editor.mode },
          signal: requestSignal(c.signal, githubRequestDeadline),
        },
      )
      const result = response.ok ? await response.json() : null
      if (c.signal.aborted) return
      if (!isRepository(result) || result.id !== id)
        report(
          response.status === 429
            ? 'Refresh is on cooldown.'
            : response.status === 412
              ? 'Project mode changed. Reload APEX.'
              : 'Refresh unavailable. Check GitHub access.',
        )
      else {
        failed = result.status === 'failed' || result.status === 'partial'
        report('Latest check · ' + result.status)
        update((n) => n + 1)
      }
    } catch {
      if (!c.signal.aborted) report('Could not confirm the refresh.')
    } finally {
      finish?.(failed && !c.signal.aborted)
      if (!c.signal.aborted) refreshing('')
    }
  }
  return (
    <>
      <h3>Repository access</h3>
      <p>
        {editor.data?.github_configured
          ? 'A GitHub credential is configured. Refresh a repository to check access.'
          : 'Configure APEX_PORTFOLIO_GITHUB_TOKEN in the local .env file and restart APEX.'}{' '}
        GitHub MCP has separate controls.
      </p>
      <h3>Linked repositories</h3>
      {repositories?.length ? (
        repositories.map((repo) => (
          <div key={repo.id} className="pref-row">
            <span>
              {repo.full_name}
              <small>
                {repo.status.replaceAll('_', ' ')} ·{' '}
                {repo.last_usable_at ? new Date(repo.last_usable_at).toLocaleString() : 'No saved refresh'}
              </small>
            </span>
            <button disabled={editor.readOnly || !!busy} onClick={() => void refresh(repo.id)}>
              {busy === repo.id ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        ))
      ) : (
        <p>
          {repositories === undefined
            ? 'Checking…'
            : repositories
              ? 'None linked.'
              : 'Saved results unavailable.'}
        </p>
      )}
      <p role="status">{notice}</p>
    </>
  )
}
function ExternalMcp({ editor }: Pick<SectionProps, 'editor'>) {
  const runtime = useMcpStatus(true)
  const mcp = editor.data!.settings.mcp
  return (
    <>
      <h3>Service controls</h3>
      <Grant
        title="External MCP"
        hint={runtime.unavailable ? 'Status unavailable' : (runtime.status?.status ?? 'Checking…')}
        checked={mcp.enabled}
        disabled={editor.readOnly}
        change={(enabled) => editor.save({ mcp: { enabled } })}
        explain="Allow APEX to start enabled external MCP services using their configured credentials?"
      />
      {(['github', 'brave'] as const).map((id) => {
        const server = runtime.status?.servers.find((s) => s.id === id)
        return (
          <Grant
            key={id}
            title={id === 'github' ? 'GitHub MCP' : 'Brave Search'}
            checked={mcp.servers[id].enabled}
            hint={runtime.unavailable ? 'Status unavailable' : (server?.status ?? 'Unchecked')}
            disabled={editor.readOnly}
            change={(enabled) => editor.save({ mcp: { servers: { [id]: { enabled } } } })}
            explain="Enable this configured service when External MCP is on?"
          />
        )
      })}
      <p>These settings do not enable web search in Lynx or change GitHub repository refresh.</p>
    </>
  )
}
function Memory({ editor }: Pick<SectionProps, 'editor'>) {
  const saved = editor.data!.settings.ask_apex.notion_memory
  const [url, setUrl] = useState('')
  const writable = editor.mode === 'production' && !editor.readOnly && editor.status !== 'saving'
  const root = url.trim().match(/^https:\/\/(?:(?:www\.)?notion\.so|(?:[a-z0-9-]+\.)?notion\.site)\/[^?#]*?([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?(?:[?#].*)?$/i)?.[1]?.replaceAll('-', '').toLowerCase()
  function save(root: string, allow_read: boolean) {
    editor.save({ask_apex: {notion_memory: {root, allow_read}}})
    setUrl('')
  }
  if (editor.mode !== 'production') return <p>Shared memory is available in the personal profile.</p>
  return <>
    <h3>Shared memory</h3>
    {saved && <Value name="Root page" value={saved.root.slice(0,8) + '...' + saved.root.slice(-6)} />}
    <div className="pref-row">
      <input type="url" aria-label="Notion root page" placeholder="Paste a Notion page link"
        value={url} onChange={e => setUrl(e.target.value)} disabled={!writable} />
      <button disabled={!root || !writable || root === saved?.root} onClick={() => root && save(root, false)}>
        {saved ? 'Change root' : 'Set root'}
      </button>
    </div>
    {url && !root && <p>Use a Notion page URL with its page ID.</p>}
    <Toggle title="Allow Lynx to read" hint="Include this page and its subpages. Changing the root turns access off."
      disabled={!writable || !saved || !!url || (!saved.allow_read && !editor.data?.notion_configured)}
      checked={!!saved?.allow_read} change={allow => saved && save(saved.root, allow)} />
    {saved && <button disabled={!writable} onClick={() => save('', false)}>Remove root</button>}
  </>
}

export function WorkspaceConnections({ editor, detail, open }: SectionProps) {
  const data = editor.data!,
    s = data.settings
  const status = (value?: boolean) =>
    value === undefined ? 'Unknown' : value ? 'Configured' : 'Not configured'
  if (detail === 'GitHub') return <GitHub editor={editor} />
  if (detail === 'Notion')
    return (
      <>
        <h3>Saved pages</h3>
        <Value name="Notion" value={status(data.notion_configured)} />
        <p>
          {data.notion_configured
            ? 'Share individual pages with the integration, then open a saved page in Library to check access.'
            : 'Set APEX_NOTION_TOKEN in the local .env file and restart APEX. Share only the pages you want to read with the integration.'}
        </p>
        <Memory editor={editor}/>
      </>
    )
  if (detail === 'External MCP') return <ExternalMcp editor={editor} />
  if (detail === 'Google Calendar')
    return (
      <>
        <h3>Access</h3>
        <Grant
          title="Read calendars"
          hint="Turning this off keeps your selection."
          checked={s.features.calendar}
          disabled={editor.readOnly}
          change={(calendar) => editor.save({ features: { calendar } })}
          explain="Allow APEX to read events from your selected calendars? Google may request authorization."
        />
        {s.features.calendar && !editor.readOnly && (
          <CalendarSettingsSection
            sectionId="workspace-calendars"
            enabled
            settings={s.calendar}
            timing="Active"
            onChange={(calendar) => editor.save({ calendar })}
          />
        )}
      </>
    )
  return (
    <>
      <h3>Services</h3>
      <Entry
        icon={GitBranch}
        name="GitHub"
        hint="Repositories, issues and releases"
        value={status(data.github_configured)}
        open={open}
      />
      <Entry
        icon={BookOpen}
        name="Notion"
        hint="Saved pages and shared memory"
        value={status(data.notion_configured)}
        open={open}
      />
      <Entry
        icon={CalendarDays}
        name="Google Calendar"
        hint="Read-only events"
        value={s.features.calendar ? 'Enabled' : 'Off'}
        open={open}
      />
      <h3>Advanced</h3>
      <Entry
        icon={Unplug}
        name="External MCP"
        hint="Configured services and runtime status"
        value={s.mcp.enabled ? 'Enabled' : 'Off'}
        open={open}
      />
    </>
  )
}
export function ScheduledNotifications({ editor }: Pick<SectionProps, 'editor'>) {
  const [status, set] = useState<DesktopServicesStatus | null>()
  const [retrying, retry] = useState(false)
  const native = isNativeDesktop()
  useEffect(() => {
    let active = true
    void getDesktopServicesStatus().then(
      (value) => {
        if (active) set(value)
      },
      () => {
        if (active) set(null)
      },
    )
    return () => {
      active = false
    }
  }, [])
  const warning = native && notificationAvailability(status)
  return (
    <>
      <Toggle
        title="Scheduled notifications"
        hint={
          native
            ? 'While APEX is running, including in the tray. Next visit stays in-app.'
            : 'Available in the Windows desktop app.'
        }
        checked={!!editor.data?.settings.desktop.scheduled_notifications}
        disabled={!native || editor.readOnly}
        change={(scheduled_notifications) => editor.save({ desktop: { scheduled_notifications } })}
      />
      {warning && (
        <div className="pref-row">
          <small role="status">{warning}</small>
          <button
            disabled={retrying}
            onClick={async () => {
              retry(true)
              try {
                set(await getDesktopServicesStatus())
              } catch {
                set(null)
              } finally {
                retry(false)
              }
            }}
          >
            Recheck
          </button>
        </div>
      )}
    </>
  )
}
