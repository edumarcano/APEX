import type { ReactElement } from 'react'
import { Calendar } from 'lucide-react'

import CalendarSettingsSection from '../CalendarSettingsSection'
import { SettingsCard, SettingsToggle, StatusRow } from '../SettingsControls'
import type { RuntimeSettings, SettingsEffectiveTiming, SettingsResponse } from '../../types/settings'

interface DataSourcesViewProps {
  titleId: string
  envelope: SettingsResponse
  draft: RuntimeSettings
  setDraft: (updater: (prev: RuntimeSettings) => RuntimeSettings) => void
  calendarTiming: SettingsEffectiveTiming
}

export default function DataSourcesView({
  titleId,
  envelope,
  draft,
  setDraft,
  calendarTiming,
}: DataSourcesViewProps): ReactElement {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <SettingsCard id={titleId + '-connections'} title="Connections">
        <StatusRow label="GitHub" value={configured(envelope.github_configured)} />
        <StatusRow label="Notion" value={configured(envelope.notion_configured)} />
        <p className="mt-2 text-xs text-zinc-400">Manage credentials in .env. To connect a page, open Notion Notes in the project Library and enter the parent page URL.</p>
      </SettingsCard>
      <SettingsCard
        id={`${titleId}-calendar`}
        title="Google Calendar"
        icon={Calendar}
        timing={calendarTiming}
      >
        <div className="space-y-3">
          <SettingsToggle
            id="settings-feature-calendar"
            label="Calendar"
            checked={draft.features.calendar}
            timing={calendarTiming}
            onChange={(next) =>
              setDraft((prev) => ({
                ...prev,
                features: { ...prev.features, calendar: next },
              }))
            }
          />
          <div className="border-t border-white/5 pt-2">
            <p className="mb-2 text-xs text-zinc-400">Save to allow read-only access to selected calendars. Google may ask you to authorize Calendar again. Turning access off keeps your selection.</p>
            <CalendarSettingsSection
              sectionId={`${titleId}-calendar-section`}
              enabled={draft.features.calendar && envelope.settings.features.calendar}
              settings={draft.calendar}
              timing={calendarTiming}
              onChange={(calendar) =>
                setDraft((prev) => ({ ...prev, calendar }))
              }
            />
          </div>
        </div>
      </SettingsCard>
    </div>
  )
}

function configured(value?: boolean) {
  return value === undefined ? 'Unknown' : value ? 'Configured' : 'Not configured'
}
