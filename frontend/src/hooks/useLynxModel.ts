import { useEffect, useRef, useState } from 'react'

import { modelDisclosure } from '../lib/agents'
import type { LynxClient } from '../lib/lynx'
import type { AgentSettings, AgentSettingsPatch } from '../types/settings'
import type { CortexAgent, ModelCatalogEntry } from '../types/telemetry'

function reasoning(entry: ModelCatalogEntry | undefined, settings?: AgentSettings) {
  const cloud = settings?.cloud.effort
  const local = settings?.local.reasoning_mode
  return {
    effort: cloud && entry?.reasoning_options?.includes(cloud)
      ? cloud : entry?.default_reasoning ?? entry?.reasoning_options?.[0],
    localMode: local && entry?.reasoning_modes?.includes(local)
      ? local : entry?.default_reasoning_mode ?? entry?.reasoning_modes?.[0],
  }
}

export function useLynxModel(client: LynxClient, demo: boolean) {
  const [agent, setAgent] = useState<CortexAgent>()
  const [settings, setSettings] = useState<AgentSettings>()
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'saving' | 'failed'>('loading')
  const owner = useRef(new AbortController())

  useEffect(() => {
    const controller = new AbortController()
    owner.current = controller
    const { signal } = controller
    void Promise.all([client.agent(signal), client.settings(signal)]).then(([catalog, response]) => {
      if (signal.aborted) return
      setAgent(catalog)
      setSettings(response.settings.ask_apex)
      setStatus('ready')
    }).catch(() => { if (!signal.aborted) setStatus('failed') })
    return () => controller.abort()
  }, [client, revision])

  const entry = agent?.model_catalog.find(model => model.model_id === settings?.selected_model)
  const { effort, localMode } = reasoning(entry, settings)
  const cloud = entry?.runtime === 'cloud'
  const disclosure = demo ? undefined : modelDisclosure(entry)
  const routeError = !demo && cloud && (entry.status === 'model_unavailable' || entry.status === 'unauthorized')
    ? entry.reason : undefined
  const warning = demo || status !== 'ready' ? ''
    : !settings?.enabled ? 'Enable the Agent in Settings to send a request.'
    : !entry ? 'Choose an available model.'
    : cloud && !settings.allow_project_cloud ? 'Cloud access to project data is off. Choose a local model or allow access in Settings.'
    : entry.credentials_configured === false || entry.status === 'disabled' ? 'Choose a configured model.'
    : ''

  async function save(patch: AgentSettingsPatch) {
    if (demo || status !== 'ready') return
    setStatus('saving')
    const { signal } = owner.current
    try {
      const response = await client.settings(signal, patch)
      setSettings(response.settings.ask_apex)
      setStatus('ready')
    } catch {
      if (!signal.aborted) setStatus('failed')
    }
  }

  function select(id: string) {
    const next = agent?.model_catalog.find(model => model.model_id === id)
    if (!next) return
    const value = reasoning(next, settings)
    void save(next.runtime === 'cloud'
      ? { selected_model: id, cloud: { last_model: id, effort: value.effort } }
      : { selected_model: id, local: { last_model: id, reasoning_mode: value.localMode } })
  }

  function inputs(briefing: boolean) {
    if (demo) return { model_id: briefing ? 'demo/daily-fixture' : settings?.selected_model }
    const options = cloud
      ? briefing ? { reasoning: effort } : { effort }
      : { local_reasoning_mode: localMode, context_window: settings?.local.context_window }
    return { model_id: entry?.model_id, ...options }
  }

  function retry() {
    setStatus('loading')
    setRevision(value => value + 1)
  }

  return { agent, settings, effort, localMode, warning, disclosure, routeError, inputs, select, save, retry, status }
}
