import { useState, type ReactElement } from 'react'

import SettingsPanel from './components/SettingsPanel'
import type { usePortfolio } from './portfolio/usePortfolio'
import { useCortex } from './hooks/useCortex'

export default function UnifiedSettings({ onClose, open = true, portfolio, manageProjects, focusTarget }: {
  onClose: () => void
  open?: boolean
  portfolio?: ReturnType<typeof usePortfolio>
  manageProjects?: boolean
  focusTarget?: string
}): ReactElement {
  const [runtimeRequested, setRuntimeRequested] = useState(!manageProjects)
  const { modelCatalog, cortexAgentHydrated, refreshAgentsStatus } = useCortex(open && runtimeRequested)

  return (
    <SettingsPanel
      open={open}
      portfolio={portfolio}
      manageProjects={manageProjects}
      focusTarget={focusTarget}
      onRuntimeRequested={() => setRuntimeRequested(true)}
      onClose={onClose}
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
