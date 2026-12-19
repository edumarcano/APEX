import { useEffect, useState, type ReactElement } from 'react'
import { Activity, Server, Sliders } from 'lucide-react'

import { SettingsCard, StatusRow, type SettingsStatusTone } from '../SettingsControls'
import { API_ENDPOINTS } from '../../lib/api'
import type { usePortfolio } from '../../portfolio/usePortfolio'
import { LocalTime } from '../../portfolio/PortfolioTime'
import { resolveConnectorStatus } from './settingsCategories'
import type { RuntimeSettings, SettingsResponse } from '../../types/settings'

interface SystemStatusViewProps {
  titleId: string
  portfolio: ReturnType<typeof usePortfolio>['state']
  envelope: SettingsResponse | null
  baseline: RuntimeSettings | null
  providerRows: {
    cloud: { value: string; tone: SettingsStatusTone }
    local: { value: string; tone: SettingsStatusTone }
    activeModel: string
  }
  failedConnectors: string[]
  hasTelemetryEvidence: boolean
}

export default function SystemStatusView({
  titleId,
  portfolio,
  envelope,
  baseline,
  providerRows,
  failedConnectors,
  hasTelemetryEvidence,
}: SystemStatusViewProps): ReactElement {
  const [health, setHealth] = useState<'checking' | 'ready' | 'unavailable' | 'failed'>('checking')
  useEffect(() => {
    const controller = new AbortController()
    async function check() {
      try {
        const response = await fetch(API_ENDPOINTS.readiness, { signal: controller.signal, cache: 'no-store' })
        const result = await response.json()
        if (!controller.signal.aborted) setHealth(response.ok && result.database === 'ok' ? 'ready' :
          result.detail === 'Database unavailable.' ? 'failed' : 'unavailable')
      } catch {
        if (!controller.signal.aborted) setHealth('unavailable')
      }
    }
    void check()
    return () => controller.abort()
  }, [])
  const calendar = resolveConnectorStatus('calendar', !!baseline?.features.calendar, failedConnectors, hasTelemetryEvidence)
  const repositories = portfolio.phase === 'ready' ? portfolio.portfolio.projects
    .filter(project => project.tracked).flatMap(project => project.repositories) : []
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Runtime Status / Connector Health Card */}
      <SettingsCard
        id={`${titleId}-runtime`}
        title="Runtime Status"
        icon={Activity}
        badgeText="Connectors"
      >
        <div className="rounded-lg border border-white/5 bg-white/[0.02] px-3 py-1">
          <StatusRow label="Backend" value={health === 'checking' ? 'Checking...' :
            health === 'unavailable' ? 'Check unavailable' : 'Reachable'}
            tone={health === 'ready' || health === 'failed' ? 'ok' : 'neutral'} />
          <StatusRow label="SQLite" value={health === 'ready' ? 'Ready' : health === 'failed' ? 'Database unavailable' :
            health === 'checking' ? 'Checking...' : 'Check unavailable'} tone={health === 'ready' ? 'ok' : health === 'failed' ? 'error' : 'neutral'} />
          <StatusRow label="Calendar" {...calendar} />
        </div>
      </SettingsCard>
      <SettingsCard id={titleId + '-sync'} title="Sync log" badgeText="Latest checks" className="lg:col-span-2">
        {portfolio.phase !== 'ready' ? <p>{portfolio.phase === 'loading' ? 'Loading projects...' : 'Project sync status unavailable.'}</p> :
          !repositories.length ? <p>No tracked repositories.</p> :
          <ul className="space-y-2 text-xs text-zinc-300">{repositories.map(repository =>
            <li key={repository.id} className="flex flex-wrap justify-between gap-2">
              <strong className="break-all">{repository.full_name}</strong>
              <span>{repository.status.replaceAll('_', ' ')} {repository.last_attempt_at &&
                <LocalTime value={repository.last_attempt_at} />}</span>
            </li>)}</ul>}
      </SettingsCard>

      {/* AI Provider Infrastructure Card */}
      <SettingsCard
        id={`${titleId}-ai-providers`}
        title="AI Providers"
        icon={Server}
        badgeText="Cloud & Local"
      >
        <div className="rounded-lg border border-white/5 bg-white/[0.02] px-3 py-1">
          <StatusRow
            label="Cloud models"
            value={providerRows.cloud.value}
            tone={providerRows.cloud.tone}
          />
          <StatusRow
            label="Local models"
            value={providerRows.local.value}
            tone={providerRows.local.tone}
          />
          <StatusRow
            label="Active local model"
            value={providerRows.activeModel}
          />
        </div>
      </SettingsCard>

      {/* Environment Flags Card */}
      <SettingsCard
        id={`${titleId}-env-flags`}
        title="Environment Flags"
        icon={Sliders}
        badgeText="Runtime Overrides"
        className="lg:col-span-2"
      >
        <div className="rounded-lg border border-white/5 bg-white/[0.02] px-3 py-1">
          <StatusRow
            label="DEV_MODE"
            value={envelope?.dev_mode_active ? 'Active (read-only)' : 'Off'}
            tone={envelope?.dev_mode_active ? 'warn' : 'neutral'}
          />
          <StatusRow
            label="DEMO_MODE"
            value={envelope?.demo_mode_active ? 'Active (read-only)' : 'Off'}
            tone={envelope?.demo_mode_active ? 'warn' : 'neutral'}
          />
          <StatusRow
            label="Local override"
            value={
              envelope?.local_override_active
                ? 'Active (config.local.json)'
                : envelope?.local_file_present
                  ? 'File present, inactive'
                  : 'None'
            }
            tone={envelope?.local_override_active ? 'ok' : 'neutral'}
          />
          {envelope?.load_warning ? (
            <StatusRow
              label="Load warning"
              value={envelope.load_warning}
              tone="warn"
            />
          ) : null}
        </div>
      </SettingsCard>
    </div>
  )
}
