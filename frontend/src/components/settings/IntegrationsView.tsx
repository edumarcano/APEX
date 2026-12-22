import type { ReactElement } from 'react'

import McpSettingsSection from '../McpSettingsSection'
import type { McpStatusState } from '../../hooks/useMcpStatus'
import type { RuntimeSettings, SettingsEffectiveTiming } from '../../types/settings'

interface IntegrationsViewProps {
  titleId: string
  baseline: RuntimeSettings | null
  draft: RuntimeSettings
  setDraft: (updater: (prev: RuntimeSettings) => RuntimeSettings) => void
  mcpTiming: SettingsEffectiveTiming
  mcpRuntime: McpStatusState
}

export default function IntegrationsView({
  titleId,
  baseline,
  draft,
  setDraft,
  mcpTiming,
  mcpRuntime,
}: IntegrationsViewProps): ReactElement {
  return (
    <div className="hud-corner-brackets hud-glass relative flex flex-col rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <span className="hud-corner-bl" aria-hidden />
      <span className="hud-corner-br" aria-hidden />
      <McpSettingsSection
        sectionId={`${titleId}-mcp`}
        baseline={baseline?.mcp ?? null}
        draft={draft.mcp}
        timing={mcpTiming}
        runtime={mcpRuntime}
        onChange={(updater) =>
          setDraft((prev) => ({
            ...prev,
            mcp: updater(prev.mcp),
          }))
        }
      />
    </div>
  )
}
