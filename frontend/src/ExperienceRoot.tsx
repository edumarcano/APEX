import { useEffect, useState } from 'react'

import { DeferredPresentation } from './components/DeferredPresentation'
import { API_ENDPOINTS } from './lib/api'
import { parseBootConfig, type BootConfig } from './lib/bootConfig'

const loadClassic = () => boundedImport(import('./App'))
const loadPortfolio = () => boundedImport(import('./portfolio/PortfolioApp'))
const BOOT_TIMEOUT_MS = 5_000
const buttonClass = 'rounded border border-blue-400/50 px-4 py-2 text-blue-100 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-300'

type BootState = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; config: BootConfig }

async function boundedImport<T>(loading: Promise<T>): Promise<T> {
  let timeout = 0
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = window.setTimeout(() => reject(new Error('Workspace loading timed out')), 10_000)
  })
  try {
    return await Promise.race([loading, deadline])
  } finally {
    window.clearTimeout(timeout)
  }
}

export default function ExperienceRoot() {
  const [attempt, setAttempt] = useState(0)
  return <ExperienceAttempt key={attempt} onRetry={() => setAttempt((value) => value + 1)} />
}

function ExperienceAttempt({ onRetry }: { onRetry: () => void }) {
  const [state, setState] = useState<BootState>({ phase: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), BOOT_TIMEOUT_MS)
    void (async () => {
      try {
        const response = await fetch(API_ENDPOINTS.config, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Boot configuration unavailable')
        const config = parseBootConfig(await response.json())
        if (!config) throw new Error('Invalid boot configuration')
        if (active && !controller.signal.aborted) setState({ phase: 'ready', config })
      } catch {
        if (active) setState({ phase: 'failed' })
      } finally {
        window.clearTimeout(timeout)
      }
    })()
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [])

  if (state.phase === 'loading') return <StartupStatus message="Opening APEX…" />
  if (state.phase === 'failed') return <main className="items-center justify-center gap-5 p-6 text-center">
    <h1>APEX could not load your experience preference</h1>
    <div className="flex flex-wrap justify-center gap-3">
      <button className={buttonClass} onClick={onRetry}>Retry</button>
      <button className={buttonClass} onClick={() => setState({ phase: 'ready', config: { experience: 'classic', classic: {} } })}>Open Classic</button>
    </div>
  </main>

  return <DeferredPresentation
    key={state.config.experience}
    load={state.config.experience === 'portfolio' ? loadPortfolio : loadClassic}
    componentProps={{ bootConfig: state.config.classic }}
    fallback={<StartupStatus message="Opening your workspace…" />}
    renderError={(retry) => <main className="items-center justify-center gap-5 p-6 text-center">
      <h1>Your workspace could not load</h1>
      <button className={buttonClass} onClick={retry}>Retry workspace</button>
      {state.config.experience === 'portfolio' && <button className={buttonClass}
        onClick={() => setState({ phase: 'ready', config: { ...state.config, experience: 'classic' } })}>Open Classic</button>}
      <button className={buttonClass} onClick={() => window.location.reload()}>Reload APEX</button>
    </main>}
  />
}

function StartupStatus({ message }: { message: string }) {
  return <main className="items-center justify-center p-6"><p role="status">{message}</p></main>
}
