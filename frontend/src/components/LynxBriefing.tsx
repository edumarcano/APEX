import { useEffect, useRef, useState } from 'react'

import type { LynxClient, LynxItem } from '../lib/lynx'
import type { BriefingEvidence, BriefingSessionDetail } from '../types/briefings'
import { BriefingArtifactMessage } from './briefing/BriefingArtifactMessage'

export function LynxBriefing({ client, session, projectId, onCitation }: {
  client: LynxClient
  session: BriefingSessionDetail
  projectId?: string
  onCitation: (item: LynxItem) => void
}) {
  const [sources, setSources] = useState<Record<string, BriefingEvidence>>({})
  const [loading, setLoading] = useState<string[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const owner = useRef(new AbortController())
  const navigation = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    owner.current = controller
    return () => controller.abort()
  }, [])

  function openSource({ project_id, item_id, item_kind, available }: BriefingEvidence) {
    if (available === false || !project_id || !item_id || !item_kind || (projectId && project_id !== projectId)) return
    return () => {
      navigation.current++
      onCitation({ project_id, item_id, item_kind })
    }
  }

  async function load(id: string, source: string, navigate = false) {
    const request = navigate ? ++navigation.current : undefined
    const { signal } = owner.current
    setLoading(ids => [...ids, source])
    setErrors(previous => ({ ...previous, [source]: '' }))
    try {
      const record = await client.evidence(id, source, signal)
      if (signal.aborted) return
      setSources(previous => ({ ...previous, [source]: record }))
      if (request === navigation.current) openSource(record)?.()
    } catch {
      setErrors(previous => ({ ...previous, [source]: 'Saved evidence is unavailable.' }))
    } finally {
      setLoading(ids => ids.filter(value => value !== source))
    }
  }

  return <BriefingArtifactMessage session={session} isLoadingSession={false}
    onMarkPresented={async id => { await client.presented(id, owner.current.signal) }}
    evidence={{
      evidenceById: sources, loadingIds: loading, errors, onLoadEvidence: load,
      openSource, onOpenCitation: source => void load(session.id, source, true),
    }} />
}
