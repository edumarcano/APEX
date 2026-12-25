import { useCallback, useEffect, useRef, useState } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import type { CortexAgent, ModelCatalogEntry } from '../types/telemetry'

export type { AgentKey, CortexAgent, ToolOutputItem } from '../types/telemetry'

export interface UseCortexResult {
  cortexAgent: CortexAgent | null
  modelCatalog: ModelCatalogEntry[]
  cortexAgentHydrated: boolean
  verifyingCloudModel: string | null
  refreshAgentsStatus: () => Promise<void>
  verifyCloudModel: (modelId: string) => Promise<boolean>
}

function parseCortexAgent(body: unknown): CortexAgent | null {
  if (!body || typeof body !== 'object') return null
  const record = body as Record<string, unknown>
  if (
    record.key !== 'apex' ||
    typeof record.display_name !== 'string' ||
    typeof record.description !== 'string' ||
    (record.selected_model !== null && typeof record.selected_model !== 'string') ||
    !Array.isArray(record.model_catalog)
  ) return null
  return {
    key: 'apex',
    display_name: record.display_name,
    description: record.description,
    selected_model: record.selected_model,
    model_catalog: record.model_catalog as ModelCatalogEntry[],
  }
}

export function useCortex(enabled = false): UseCortexResult {
  const [cortexAgent, setCortexAgent] = useState<CortexAgent | null>(null)
  const [cortexAgentHydrated, setCortexAgentHydrated] = useState(false)
  const [verifyingCloudModel, setVerifyingCloudModel] = useState<string | null>(null)
  const fetchGenerationRef = useRef(0)

  const refreshAgentsStatus = useCallback(async (): Promise<void> => {
    const generation = ++fetchGenerationRef.current
    try {
      const response = await fetch(API_ENDPOINTS.cortexAgent)
      if (!response.ok || generation !== fetchGenerationRef.current) return
      const parsed = parseCortexAgent(await response.json())
      if (generation !== fetchGenerationRef.current) return
      setCortexAgent(parsed)
      setCortexAgentHydrated(true)
    } catch (error) {
      if (generation === fetchGenerationRef.current) console.warn(`[useCortex] Agent status fetch failed: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void refreshAgentsStatus()
    })
    return () => {
      cancelled = true
      fetchGenerationRef.current += 1
    }
  }, [enabled, refreshAgentsStatus])

  const verifyCloudModel = useCallback(async (modelId: string): Promise<boolean> => {
    if (verifyingCloudModel) return false
    setVerifyingCloudModel(modelId)
    try {
      const response = await fetch(API_ENDPOINTS.cortexModelVerify, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model_id: modelId }) })
      if (!response.ok) return false
      await refreshAgentsStatus()
      return true
    } catch { return false } finally { setVerifyingCloudModel(null) }
  }, [refreshAgentsStatus, verifyingCloudModel])

  return {
    cortexAgent,
    modelCatalog: cortexAgent?.model_catalog ?? [],
    cortexAgentHydrated,
    verifyingCloudModel,
    refreshAgentsStatus,
    verifyCloudModel,
  }
}
