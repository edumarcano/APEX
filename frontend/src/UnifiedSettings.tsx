import type { ReactElement } from 'react'

import SettingsPanel from './components/SettingsPanel'
import { useCortex } from './hooks/useCortex'

export default function UnifiedSettings({ onClose }: { onClose: () => void }): ReactElement {
  const { modelCatalog, cortexAgentHydrated, refreshAgentsStatus } = useCortex(true)

  return (
    <SettingsPanel
      open
      onClose={onClose}
      showVoiceAudio={false}
      briefingRunning={false}
      briefingStep={null}
      isSpeaking={false}
      isCortexQuerying={false}
      modelCatalog={modelCatalog}
      cortexAgentHydrated={cortexAgentHydrated}
      failedConnectors={[]}
      hasTelemetryEvidence={false}
      onApplied={refreshAgentsStatus}
    />
  )
}
