import {
  Activity,
  Blocks,
  Folders,
  Sparkles,
  MonitorCog,
  type LucideIcon,
} from 'lucide-react'

import { diffSettingsPatch } from '../../lib/settings'
import type { RuntimeSettings } from '../../types/settings'

export type SettingsCategoryKey =
  | 'projects'
  | 'intelligence'
  | 'integrations'
  | 'desktop'
  | 'system_status'

export interface SettingsCategoryConfig {
  key: SettingsCategoryKey
  label: string
  icon: LucideIcon
  description: string
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryConfig[] = [
  {
    key: 'projects',
    label: 'Projects',
    icon: Folders,
    description: 'Tracking and sync',
  },
  {
    key: 'intelligence',
    label: 'Lynx & Models',
    icon: Sparkles,
    description: 'Identity and access',
  },
  {
    key: 'integrations',
    label: 'Sources & MCP',
    icon: Blocks,
    description: 'Connections and tools',
  },
  {
    key: 'desktop',
    label: 'App & Display',
    icon: MonitorCog,
    description: 'Display and shortcuts',
  },
  {
    key: 'system_status',
    label: 'System & Diagnostics',
    icon: Activity,
    description: 'Health and sync logs',
  },
]

export function getCategoryDirtyMap(
  baseline: RuntimeSettings | null,
  draft: RuntimeSettings | null,
): Record<SettingsCategoryKey, boolean> {
  const patch = baseline && draft ? diffSettingsPatch(baseline, draft) : {}
  return {
    projects: false,
    intelligence: Boolean(patch.user_designation !== undefined || patch.agent_display_name !== undefined ||
      patch.ask_apex || patch.llama_cpp),
    integrations: Boolean(patch.features || patch.calendar || patch.mcp || patch.activity_report_folder),
    desktop: Boolean(patch.desktop || patch.ui),
    system_status: false,
  }
}

export function resolveConnectorStatus(
  connectorKey: string,
  enabled: boolean,
  failedConnectors: string[],
  hasTelemetryEvidence: boolean,
): { value: string; tone: 'neutral' | 'ok' | 'warn' | 'error' } {
  if (!enabled) {
    return { value: 'Disabled', tone: 'neutral' }
  }
  if (connectorKey === 'market') {
    return { value: 'Enabled', tone: 'ok' }
  }
  if (!hasTelemetryEvidence) {
    return { value: 'Not yet checked', tone: 'neutral' }
  }

  const failedSet = new Set(failedConnectors.map((id) => id.trim().toLowerCase()))
  const connectorNames =
    connectorKey === 'sports'
      ? ['f1', 'football']
      : [connectorKey]

  if (connectorNames.some((name) => failedSet.has(name))) {
    return { value: 'Failed last refresh', tone: 'error' }
  }
  return { value: 'Clear last refresh', tone: 'ok' }
}

export function describeLlamaCppServerStatus(runtime: {
  status: { state: string } | null
  loading: boolean
  unavailable: boolean
}): string {
  if (runtime.unavailable) {
    return 'Status unavailable'
  }
  if (!runtime.status) {
    return runtime.loading ? 'Checking…' : 'Unknown'
  }
  switch (runtime.status.state) {
    case 'disabled':
      return 'Disabled'
    case 'external_connected':
      return 'External server connected'
    case 'managed_running':
      return 'Managed server running'
    case 'starting':
      return 'Starting managed server'
    case 'managed_stopped':
      return 'Managed server stopped'
    case 'startup_failed':
      return 'Startup failed'
    default:
      return 'Unknown'
  }
}
