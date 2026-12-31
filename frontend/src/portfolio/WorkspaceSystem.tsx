import { useEffect, useState } from 'react'
import { Cloud, Database, MonitorCog, RefreshCw } from 'lucide-react'
import { API_ENDPOINTS, API_RUNTIME_IDENTITY } from '../lib/api'
import { useCortex } from '../hooks/useCortex'
import { isNativeDesktop } from '../platform/services'
import { isStale } from './data'
import { useSyncSummary } from './useSyncSummary'
import { ResourceStrip } from './ResourceStrip'
import { Entry, Value, type SectionProps } from './SettingsSections'
import { requestSignal } from './requests'

type Health = 'checking' | 'ready' | 'offline' | 'configuration' | 'database'
export function WorkspaceSystem({ detail, open, editor }: SectionProps) {
  const [health, setHealth] = useState<Health>('checking')
  const [version, setVersion] = useState<string>()
  const [revision, recheck] = useState(0)
  const { repositories, issues, status, checkedAt } = useSyncSummary(editor.mode, revision)
  const { modelCatalog, cortexAgentHydrated, verifyCloudModel, verifyingCloudModel } = useCortex(true)
  const [failed, setFailed] = useState('')
  const envelope = editor.data
  useEffect(() => {
    const c = new AbortController()
    void fetch(API_ENDPOINTS.readiness, { signal: requestSignal(c.signal, 4500), cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json()
        if (!c.signal.aborted)
          setHealth(
            response.ok && body.database === 'ok' && body.status === 'ready'
              ? 'ready'
              : body.detail === 'Database unavailable.'
                ? 'database'
                : body.detail === 'Configuration unavailable.'
                  ? 'configuration'
                  : 'offline',
          )
      })
      .catch(() => {
        if (!c.signal.aborted) setHealth('offline')
      })
    void fetch(API_RUNTIME_IDENTITY, { signal: requestSignal(c.signal), cache: 'no-store' })
      .then(async (response) => {
        const identity = response.ok ? await response.json() : null
        if (!c.signal.aborted)
          setVersion(typeof identity?.app_version === 'string' ? identity.app_version : undefined)
      })
      .catch(() => {
        if (!c.signal.aborted) setVersion(undefined)
      })
    return () => c.abort()
  }, [revision])
  const ready = health === 'ready'
  const headline = {
    ready: issues ? 'Project sync needs attention' : 'Workspace ready',
    checking: 'Checking workspace…',
    offline: 'Local service unavailable',
    configuration: 'Configuration unavailable',
    database: 'Database unavailable',
  }[health]
  const subtitle = ready
    ? issues
      ? 'Some repository data may be out of date. Local work is available.'
      : 'Local services and database are available.'
    : health === 'checking'
      ? 'Checking local services and saved sync results.'
      : health === 'database'
        ? 'The backend responded, but the database check failed.'
        : 'The database could not be checked.'
  const environment =
    editor.mode === 'demo'
      ? 'Demo'
      : editor.mode === 'sandbox'
        ? 'Sandbox'
        : editor.mode === 'production'
          ? 'Production'
          : 'Unknown'
  const configured = modelCatalog.filter(
    (m) => m.credentials_configured === true && m.status !== 'disabled',
  ).length
  const check = (
    <button
      aria-label="Recheck local services"
      disabled={health === 'checking'}
      onClick={() => {
        setHealth('checking')
        recheck((r) => r + 1)
      }}
    >
      <RefreshCw />
      Recheck
    </button>
  )
  if (detail === 'Local services')
    return (
      <>
        <h3>Workspace</h3>
        <Value
          name="Backend"
          value={health === 'checking' ? 'Checking…' : health === 'offline' ? 'Unreachable' : 'Reachable'}
        />
        <Value
          name="Database"
          value={ready ? 'Ready' : health === 'database' ? 'Unavailable' : 'Unchecked'}
        />
        {check}
      </>
    )
  if (detail === 'Project sync')
    return (
      <>
        <h3>Saved GitHub results</h3>
        {repositories?.length ? (
          repositories.map((repo) => (
            <div className="pref-row" key={repo.id}>
              <span>
                {repo.full_name}
                <small>
                  {repo.last_usable_at
                    ? 'Last usable · ' + new Date(repo.last_usable_at).toLocaleString()
                    : 'No usable refresh'}
                </small>
              </span>
              {repo.status === 'complete' && repo.last_usable_at && isStale(repo.last_usable_at, checkedAt)
                ? 'Stale'
                : repo.status.replaceAll('_', ' ')}
            </div>
          ))
        ) : (
          <p>{repositories ? 'No linked repositories.' : 'Results unavailable.'}</p>
        )}
        <p>
          Rechecking local services reads the last saved results. Refresh individual repositories from
          Connections.
        </p>
      </>
    )
  if (detail === 'Environment')
    return (
      <>
        <h3>Runtime</h3>
        <Value name="Window" value={isNativeDesktop() ? 'Windows' : 'Browser'} />
        <Value name="Profile" value={environment} />
        <Value
          name="Developer mode"
          value={!envelope ? 'Unknown' : envelope.dev_mode_active ? 'On' : 'Off'}
        />
        <Value
          name="Local preferences"
          value={!envelope ? 'Unchecked' : envelope.local_override_active ? 'Active' : 'Defaults'}
        />
        {envelope?.load_warning && <p role="alert">{envelope.load_warning}</p>}
      </>
    )
  if (detail === 'Cloud models')
    return (
      <>
        <h3>Model availability</h3>
        <p>Verify contacts the provider to check model access.</p>
        {!cortexAgentHydrated && <p>Catalog unavailable.</p>}
        {modelCatalog.map((m) => (
          <div className="pref-row" key={m.model_id}>
            <span>
              {m.display_name}
              <small>
                {m.credentials_configured === false
                  ? 'Missing API key'
                  : (m.status?.replaceAll('_', ' ') ?? 'Unchecked')}
              </small>
            </span>
            <button
              disabled={
                editor.readOnly ||
                !!verifyingCloudModel ||
                !m.credentials_configured ||
                m.status === 'disabled'
              }
              onClick={async () => setFailed((await verifyCloudModel(m.model_id)) ? '' : m.model_id)}
            >
              {verifyingCloudModel === m.model_id ? 'Checking…' : failed === m.model_id ? 'Retry' : 'Verify'}
            </button>
          </div>
        ))}
      </>
    )
  return (
    <div className="workspace-system">
      {!detail && (
        <div className="system-pulse" data-health={health}>
          <div role="status">
            <b>{headline}</b>
            <small>{subtitle}</small>
          </div>
          {check}
        </div>
      )}
      <ResourceStrip expanded={detail === 'Resources'} open={() => open('Resources')} />
      {!detail && (
        <>
          <h3>Diagnostics</h3>
          <Entry
            icon={Database}
            name="Local services"
            hint="Backend and database"
            value={ready ? 'Ready' : health === 'checking' ? 'Checking…' : 'Unavailable'}
            open={open}
          />
          <Entry icon={RefreshCw} name="Project sync" hint="GitHub repositories" value={status} open={open} />
          <Entry
            icon={Cloud}
            name="Cloud models"
            hint="Setup and verification"
            value={
              cortexAgentHydrated && modelCatalog.every((m) => typeof m.credentials_configured === 'boolean')
                ? configured + ' configured'
                : 'Unknown'
            }
            open={open}
          />
          <Entry
            icon={MonitorCog}
            name="Environment"
            hint="Profile and desktop"
            value={environment}
            open={open}
          />
          <div className="settings-version">APEX {version ? '· ' + version : '· Version unavailable'}</div>
        </>
      )}
    </div>
  )
}
