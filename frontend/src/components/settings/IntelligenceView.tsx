import type { ReactElement } from 'react'
import { MessageSquare, User } from 'lucide-react'

import { SettingsCard, SettingsToggle, StatusRow } from '../SettingsControls'
import type { RuntimeSettings, SettingsEffectiveTiming } from '../../types/settings'

interface IntelligenceViewProps {
  titleId: string
  cloudStatus: string
  draft: RuntimeSettings
  setDraft: (updater: (prev: RuntimeSettings) => RuntimeSettings) => void
  agentQueriesTiming: SettingsEffectiveTiming
}

export default function IntelligenceView({
  titleId,
  cloudStatus,
  draft,
  setDraft,
  agentQueriesTiming,
}: IntelligenceViewProps): ReactElement {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Personalization Card */}
      <SettingsCard
        id={`${titleId}-personalization`}
        title="Personalization"
        icon={User}
        badgeText="Identity & Persona"
      >
        <div className="space-y-3">
          <div className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
            <label
              htmlFor="settings-user-designation"
              className="text-xs tracking-wide text-[color:var(--hud-text)]"
            >
              User designation
            </label>
            <input
              id="settings-user-designation"
              type="text"
              value={draft.user_designation}
              maxLength={80}
              placeholder="Optional"
              aria-describedby={`${titleId}-designation-help`}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  user_designation: event.target.value,
                }))
              }
              className="hud-command-surface mt-1.5 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--hud-accent)]"
            />
            <p
              id={`${titleId}-designation-help`}
              className="mt-1.5 text-[11px] leading-relaxed text-zinc-500"
            >
              Optional. APEX uses it when addressing you in future requests.
            </p>
          </div>

          <div className="rounded-lg border border-white/5 bg-white/[0.02] p-3">
            <label
              htmlFor="settings-agent-display-name"
              className="text-xs tracking-wide text-[color:var(--hud-text)]"
            >
              Agent name
            </label>
            <input
              id="settings-agent-display-name"
              type="text"
              value={draft.agent_display_name}
              maxLength={80}
              placeholder="Lynx"
              aria-describedby={`${titleId}-agent-name-help`}
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  agent_display_name: event.target.value,
                }))
              }
              className="hud-command-surface mt-1.5 w-full rounded-md border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--hud-accent)]"
            />
            <p
              id={`${titleId}-agent-name-help`}
              className="mt-1.5 text-[11px] leading-relaxed text-zinc-500"
            >
              Optional local name for the APEX Agent in Cortex, the CLI, and assistant replies. Leave blank for Lynx.
            </p>
          </div>
        </div>
      </SettingsCard>

      {/* Agent Queries Card */}
      <SettingsCard
        id={`${titleId}-agent-queries`}
        title="Agent queries"
        icon={MessageSquare}
        timing={agentQueriesTiming}
        badgeText="Ask APEX"
      >
        <div className="space-y-3">
          <SettingsToggle
            id="settings-agent-queries-enabled"
            label="Agent queries enabled"
            checked={draft.ask_apex.enabled}
            timing={agentQueriesTiming}
            onChange={(next) =>
              setDraft((prev) => ({
                ...prev,
                ask_apex: { ...prev.ask_apex, enabled: next },
              }))
            }
          />
          <p className="text-[11px] leading-relaxed text-zinc-500">
            Choose a cloud model in Lynx to ask questions about your projects.
          </p>
        </div>
      </SettingsCard>

      <SettingsCard id={titleId + '-permissions'} title="Project permissions" className="lg:col-span-2">
        <div className="space-y-3">
          <SettingsToggle id="allow-project-cloud" label="Allow cloud models to read project metadata and pins"
            checked={draft.ask_apex.allow_project_cloud} timing={agentQueriesTiming}
            onChange={allow_project_cloud => setDraft(prev => ({
              ...prev, ask_apex: { ...prev.ask_apex, allow_project_cloud },
            }))} />
          <SettingsToggle id="allow-project-search" label="Allow external search using project data"
            checked={draft.ask_apex.allow_project_search} timing={agentQueriesTiming}
            onChange={allow_project_search => setDraft(prev => ({
              ...prev, ask_apex: { ...prev.ask_apex, allow_project_search },
            }))} />
          <p className="text-xs text-zinc-400">External search can send project data to Brave Search, Gemini Search and Google Maps. Enabling a provider or tool grants neither permission.</p>
        </div>
      </SettingsCard>
      <SettingsCard id={titleId + '-cloud'} title="Cloud providers" className="lg:col-span-2">
        <div className="space-y-3">
          <StatusRow label="Cloud models" value={cloudStatus} />
          <p className="text-xs text-zinc-400">Manage API keys in .env. Configured models may still need verification.</p>
          {(['google_search', 'google_maps'] as const).map(key =>
            <SettingsToggle key={key} id={key} label={key === 'google_search' ? 'Gemini Google Search' : 'Gemini Google Maps'}
              timing={agentQueriesTiming} checked={draft.ask_apex.cloud.hosted_tools[key]}
              onChange={enabled => setDraft(prev => {
                const cloud = prev.ask_apex.cloud
                return { ...prev, ask_apex: { ...prev.ask_apex, cloud: {
                  ...cloud, hosted_tools: { ...cloud.hosted_tools, [key]: enabled },
                } } }
              })} />)}
        </div>
      </SettingsCard>
    </div>
  )
}
