import { useEffect, useRef, useState } from 'react'

import { useBrowserOnline } from './useBrowserOnline'
import type { LynxClient } from '../lib/lynx'
import type { AgentSettings, AgentSettingsPatch } from '../types/settings'
import type { CortexAgent, ModelCatalogEntry } from '../types/telemetry'

function reasoning(entry: ModelCatalogEntry | undefined, settings?: AgentSettings) {
  const effort = settings?.cloud.effort
  return effort && entry?.reasoning_options?.includes(effort)
    ? effort : entry?.default_reasoning ?? entry?.reasoning_options?.[0]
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
      const saved = response.settings.ask_apex
      setAgent(catalog)
      // An upgrade or another settings edit can fall between these two reads.
      setSettings(catalog.selected_model === saved.selected_model ? saved : { ...saved, selected_model: null })
      setStatus('ready')
    }).catch(() => { if (!signal.aborted) setStatus('failed') })
    return () => controller.abort()
  }, [client, revision])

  const online = useBrowserOnline()
  const entry = agent?.model_catalog.find(model => model.runtime === 'cloud' && model.model_id === settings?.selected_model)
  const effort = reasoning(entry, settings)
  const warning = demo || status !== 'ready' ? ''
    : !settings?.enabled ? 'Enable the Agent in Settings to send a request.'
    : !entry ? 'Choose a cloud model to send a request.'
    : !online ? 'You are offline. Reconnect to send a request.'
    : !settings.allow_project_cloud ? 'Cloud access to project data is off. Allow access in Settings to send a request.'
    : entry.credentials_configured === false || entry.status === 'disabled' ? 'Choose a configured model or add its API key in .env.'
    : entry.status === 'unauthorized' || entry.status === 'model_unavailable' ? entry.reason || 'Check model access or choose another model.'
    : ''

  async function save(patch: AgentSettingsPatch) {
    if (demo || status !== 'ready') return
    setStatus('saving')
    const { signal } = owner.current
    try {
      const response = await client.settings(signal, patch)
      if (signal.aborted) return
      setSettings(response.settings.ask_apex)
      setStatus('ready')
    } catch {
      if (!signal.aborted) setStatus('failed')
    }
  }

  function select(id: string) {
    const next = agent?.model_catalog.find(model => model.model_id === id)
    if (next?.runtime !== 'cloud' || next.credentials_configured === false || next.status === 'disabled') return
    void save({ selected_model: id, cloud: { last_model: id, effort: reasoning(next, settings) } })
  }

  function inputs() {
    if (demo) return { model_id: settings?.selected_model ?? undefined }
    return { model_id: entry?.model_id, effort }
  }

  function retry() {
    setStatus('loading')
    setRevision(value => value + 1)
  }

  return { agent, settings, effort, warning, inputs, select, save, retry, status }
}
