import { createRef, type ComponentProps } from 'react'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SettingsPanel from './SettingsPanel'
import UnifiedSettings from '../UnifiedSettings'
import {
  buildSettingsResponse,
  buildMcpStatusResponse,
  jsonResponse,
} from '../test/settingsFixtures'
import { API_ENDPOINTS } from '../lib/api'

const DEFAULT_PROPS: ComponentProps<typeof SettingsPanel> = {
  open: true,
  onClose: vi.fn(),
  briefingRunning: false,
  briefingStep: null,
  isSpeaking: false,
  isCortexQuerying: false,
  modelCatalog: [],
  cortexAgentHydrated: false,
  failedConnectors: [],
  hasTelemetryEvidence: true,
  onApplied: vi.fn(),
}

function renderPanel(
  overrides: Partial<ComponentProps<typeof SettingsPanel>> = {},
) {
  return render(<SettingsPanel {...DEFAULT_PROPS} {...overrides} />)
}

function buildLlamaCppStatusResponse(
  overrides: Record<string, unknown> = {},
) {
  return {
    enabled: false,
    managed: false,
    ownership: 'none',
    state: 'disabled',
    last_error: null,
    ...overrides,
  }
}

function mockSettingsPanelFetches(
  handlers: {
    agent?: Response
    settings?: Response | (() => Response)
    patch?: Response | (() => Response)
  } = {},
) {
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url === API_ENDPOINTS.cortexAgent && handlers.agent) return handlers.agent
    if (url === API_ENDPOINTS.settings && method === 'GET') {
      const value = handlers.settings ?? jsonResponse(buildSettingsResponse())
      return typeof value === 'function' ? value() : value
    }
    if (url === API_ENDPOINTS.settings && method === 'PATCH') {
      const value =
        handlers.patch ??
        jsonResponse({ detail: 'Write failed.' }, { status: 503 })
      return typeof value === 'function' ? value() : value
    }
    if (url === API_ENDPOINTS.mcpStatus) {
      return jsonResponse(buildMcpStatusResponse())
    }
    if (url === API_ENDPOINTS.llamaCppStatus) {
      return jsonResponse(buildLlamaCppStatusResponse())
    }
    if (url === API_ENDPOINTS.microsoftTodoStatus) {
      return jsonResponse({
        configured: false,
        state: 'not-configured',
        permission: 'Tasks.ReadWrite',
      })
    }
    if (url === API_ENDPOINTS.activityReportFolderStatus) {
      return jsonResponse({
        enabled: false,
        state: 'disabled',
        folder_available: null,
        last_scan_at: null,
        last_imported_count: 0,
        last_error: null,
      })
    }
    return jsonResponse({})
  })
}

describe('SettingsPanel', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('skips voice controls in Unified Settings and shows the live Agent catalog', async () => {
    mockSettingsPanelFetches({
      agent: jsonResponse({
        key: 'apex',
        display_name: 'Lynx',
        description: '',
        selected_model: 'local',
        model_catalog: [
          { runtime: 'local', active: true, status: 'available', loaded_model: { model: 'Test model' } },
        ],
      }),
    })
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<UnifiedSettings onClose={onClose} />)

    expect(screen.queryByRole('tab', { name: /voice/i })).toBeNull()
    await user.click(screen.getByRole('tab', { name: /integrations/i }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^desktop/i })).toHaveFocus()
    await user.click(screen.getByRole('tab', { name: /system status/i }))
    expect(await screen.findByText('Test model')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('traps focus inside the dialog while settings are loading', async () => {
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise<Response>(() => undefined),
    )
    const user = userEvent.setup()
    renderPanel()

    const dialog = screen.getByRole('dialog', { name: 'Runtime Settings' })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)

    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
  })

  it('shows the optional local report folder settings without a client registration control', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /integrations/i }))
    expect(await screen.findByRole('switch', { name: 'Enable report folder' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByLabelText('Absolute folder path')).toBeInTheDocument()
    expect(screen.queryByLabelText(/client id/i)).not.toBeInTheDocument()
    expect(await screen.findByText(/Disabled. APEX will not read this folder./)).toBeInTheDocument()
  })

  it('keeps focus trapped after settings become ready', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await screen.findByRole('switch', { name: 'Weather' })
    const dialog = screen.getByRole('dialog', { name: 'Runtime Settings' })

    for (let index = 0; index < 18; index += 1) {
      await user.tab()
      expect(dialog).toContainElement(document.activeElement as HTMLElement)
    }
  })

  it('restores focus to the opener after Escape closes the dialog', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const onClose = vi.fn()
    const restoreFocusRef = createRef<HTMLButtonElement>()
    const props = { ...DEFAULT_PROPS, onClose, restoreFocusRef }
    const { rerender } = render(
      <>
        <button ref={restoreFocusRef}>Open settings</button>
        <SettingsPanel {...props} open={false} />
      </>,
    )
    restoreFocusRef.current?.focus()

    rerender(
      <>
        <button ref={restoreFocusRef}>Open settings</button>
        <SettingsPanel {...props} open />
      </>,
    )
    await screen.findByRole('switch', { name: 'Weather' })
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: 'Runtime Settings' }),
      { key: 'Escape' },
    )
    expect(onClose).toHaveBeenCalledOnce()

    rerender(
      <>
        <button ref={restoreFocusRef}>Open settings</button>
        <SettingsPanel {...props} open={false} />
      </>,
    )
    expect(restoreFocusRef.current).toHaveFocus()
  })

  it('closes when the backdrop is clicked', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const onClose = vi.fn()
    renderPanel({ onClose })

    const dialog = await screen.findByRole('dialog', { name: 'Runtime Settings' })
    fireEvent.click(dialog.parentElement as HTMLElement)

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('requires confirmation before discarding a dirty draft', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderPanel({ onClose })

    await user.click(await screen.findByRole('switch', { name: 'Weather' }))
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: 'Runtime Settings' }),
      { key: 'Escape' },
    )

    expect(confirm).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    fireEvent.click(
      screen.getByRole('dialog', { name: 'Runtime Settings' }).parentElement as HTMLElement,
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('allows tab switching between settings categories with breadcrumb updates', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel()

    await screen.findByRole('switch', { name: 'Weather' })
    expect(screen.getByRole('tab', { name: /data sources/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Data Sources', { selector: 'header *' })).toBeVisible()

    // Switch to Intelligence
    await user.click(screen.getByRole('tab', { name: /intelligence/i }))
    expect(screen.getByRole('tab', { name: /intelligence/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'Personalization' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Agent queries' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'llama.cpp' })).toBeVisible()

    // Switch to Integrations
    await user.click(screen.getByRole('tab', { name: /integrations/i }))
    expect(screen.getByRole('tab', { name: /integrations/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'External MCP Tools' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Microsoft To Do' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Local report folder' })).toBeVisible()

    // Switch to Voice & Audio
    await user.click(screen.getByRole('tab', { name: /voice & audio/i }))
    expect(screen.getByRole('tab', { name: /voice & audio/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'Voice' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Operational Notes' })).toBeVisible()

    await user.click(screen.getByRole('tab', { name: /^desktop/i }))
    expect(screen.getByRole('heading', { name: 'Desktop services' })).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Launch APEX at sign-in' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Completion notifications' })).toBeDisabled()

    // Switch to System Status
    await user.click(screen.getByRole('tab', { name: /system status/i }))
    expect(screen.getByRole('tab', { name: /system status/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'Runtime Status' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'AI Providers' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Environment Flags' })).toBeVisible()
  })

  it('supports keyboard navigation across category tabs', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel()

    const firstTab = await screen.findByRole('tab', { name: /data sources/i })
    firstTab.focus()

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('tab', { name: /intelligence/i })).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('tab', { name: /integrations/i })).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: /system status/i })).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: /data sources/i })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows category dirty badges and enables reset draft which restores baseline', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    const resetButton = await screen.findByRole('button', { name: /reset draft/i })
    const saveButton = screen.getByRole('button', { name: /save changes/i })
    expect(resetButton).toBeDisabled()
    expect(saveButton).toBeDisabled()
    expect(screen.getByText('All settings in sync with runtime')).toBeVisible()

    // Edit a Data Sources field
    const weatherToggle = screen.getByRole('switch', { name: 'Weather' })
    await user.click(weatherToggle)

    expect(resetButton).toBeEnabled()
    expect(saveButton).toBeEnabled()
    expect(screen.getByText(/1 unsaved change in Data Sources/i)).toBeVisible()
    expect(screen.getByRole('tab', { name: /data sources/i })).toContainElement(
      screen.getByTitle('Unsaved changes in this category'),
    )

    // Edit an Intelligence field
    await user.click(screen.getByRole('tab', { name: /intelligence/i }))
    const designationInput = screen.getByRole('textbox', { name: 'User designation' })
    await user.type(designationInput, 'Commander')

    expect(screen.getByText(/2 unsaved changes in Data Sources, Intelligence/i)).toBeVisible()

    // Click Reset Draft
    await user.click(resetButton)

    expect(resetButton).toBeDisabled()
    expect(saveButton).toBeDisabled()
    expect(screen.getByText('All settings in sync with runtime')).toBeVisible()
    expect(screen.queryByTitle('Unsaved changes in this category')).not.toBeInTheDocument()
    expect(designationInput).toHaveValue('')

    // Verify Data Sources baseline was restored
    await user.click(screen.getByRole('tab', { name: /data sources/i }))
    expect(screen.getByRole('switch', { name: 'Weather' })).toHaveAttribute('aria-checked', 'true')
  })

  it('keeps runtime status bound to persisted settings while editing the draft', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('switch', { name: 'Weather' }))
    await user.click(screen.getByRole('tab', { name: /system status/i }))
    const runtimeSection = screen
      .getByRole('heading', { name: 'Runtime Status' })
      .closest('section')

    expect(runtimeSection).not.toBeNull()
    const weatherStatusRow = within(runtimeSection as HTMLElement)
      .getByText('Weather')
      .parentElement
    expect(weatherStatusRow).not.toBeNull()
    expect(within(weatherStatusRow as HTMLElement).getByText('Clear last refresh')).toBeVisible()
    expect(within(weatherStatusRow as HTMLElement).queryByText('Disabled')).not.toBeInTheDocument()
  })

  it('keeps assistant configuration in Cortex while retaining the global enable switch', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /intelligence/i }))
    expect(await screen.findByRole('switch', { name: 'Agent queries enabled' })).toBeVisible()
    expect(screen.queryByLabelText('Agent runtime')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Cloud profile')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Local profile')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Cloud effort')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Google Search grounding')).not.toBeInTheDocument()
  })

  it('exposes llama.cpp enablement and router URL in Runtime Settings', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel({ cortexAgentHydrated: true })

    await user.click(await screen.findByRole('tab', { name: /intelligence/i }))
    expect(await screen.findByRole('heading', { name: 'llama.cpp' })).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Enable llama.cpp' })).toBeVisible()
    expect(
      screen.getByRole('switch', { name: 'Manage server automatically' }),
    ).toBeVisible()
    const hostInput = screen.getByLabelText('Router URL')
    expect(hostInput).toHaveValue('http://127.0.0.1:8080')
    expect(
      screen.getByText(/External mode uses a loopback router/i),
    ).toBeVisible()
    expect(screen.queryByLabelText('Executable path')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Local model context')).not.toBeInTheDocument()

    await user.click(screen.getByRole('switch', { name: 'Manage server automatically' }))
    expect(screen.getByLabelText('Executable path')).toBeVisible()
    expect(screen.getByLabelText('Preset path')).toBeVisible()

    await user.clear(hostInput)
    await user.type(hostInput, 'http://localhost:9090')
    expect(hostInput).toHaveValue('http://localhost:9090')
  })

  it('edits the optional user designation through local settings', async () => {
    const saved = structuredClone(buildSettingsResponse())
    saved.settings.user_designation = 'Chief'
    mockSettingsPanelFetches({ patch: jsonResponse(saved) })
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /intelligence/i }))
    const designation = await screen.findByRole('textbox', { name: 'User designation' })
    await user.type(designation, 'Chief')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH'),
      ).toBe(true),
    )
    const saveCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(saveCall?.[1]).toMatchObject({
      method: 'PATCH',
      body: JSON.stringify({ user_designation: 'Chief' }),
    })
    await waitFor(() =>
      expect(
        vi.mocked(fetch).mock.calls.filter(([input]) => input === API_ENDPOINTS.activityReportFolderStatus),
      ).toHaveLength(2),
    )
  })

  it('preserves the dirty controls and reports a failed save', async () => {
    mockSettingsPanelFetches({
      patch: jsonResponse({ detail: 'Write failed.' }, { status: 503 }),
    })
    const user = userEvent.setup()
    renderPanel()

    const weather = await screen.findByRole('switch', { name: 'Weather' })
    await user.click(weather)
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Write failed.'))
    expect(weather).toHaveAttribute('aria-checked', 'false')
  })

  it('surfaces Market enablement in settings and runtime status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    expect(await screen.findByRole('switch', { name: 'Market' })).toBeVisible()
    const market = screen.getByRole('switch', { name: 'Market' }).closest('div')
    expect(market).toHaveTextContent('Active')

    await user.click(screen.getByRole('tab', { name: /system status/i }))
    const runtimeSection = screen.getByRole('heading', { name: 'Runtime Status' }).closest('section')
    expect(runtimeSection).not.toBeNull()
    const marketStatus = within(runtimeSection as HTMLElement).getByText('Market').parentElement
    expect(marketStatus).not.toBeNull()
    expect(within(marketStatus as HTMLElement).getByText('Enabled')).toBeVisible()
  })

  it('gates MCP providers behind the master toggle and applies them on Save', async () => {
    const saved = structuredClone(buildSettingsResponse())
    saved.settings.mcp.enabled = true
    saved.settings.mcp.servers.github.enabled = true
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
      .mockResolvedValueOnce(jsonResponse(buildMcpStatusResponse()))
      .mockResolvedValueOnce(jsonResponse(saved))
      .mockResolvedValueOnce(
        jsonResponse(
          buildMcpStatusResponse({
            enabled: true,
            status: 'configured',
            reason: 'Connecting.',
            servers: [
              {
                id: 'github',
                enabled: true,
                transport: 'http',
                status: 'configured',
                reason: 'Connecting.',
                registered_tools: [],
              },
            ],
          }),
        ),
      )
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /integrations/i }))
    const master = await screen.findByRole('switch', { name: 'External MCP tools' })
    const github = screen.getByRole('switch', { name: 'GitHub' })
    expect(github).toBeDisabled()

    await user.click(master)
    expect(github).toBeEnabled()
    await user.click(github)
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/settings'),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            mcp: {
              enabled: true,
              servers: { github: { enabled: true } },
            },
          }),
        }),
      ),
    )
  })

  it('shows sanitized MCP status and approved registered tools', async () => {
    const settings = structuredClone(buildSettingsResponse())
    settings.settings.mcp.enabled = true
    settings.settings.mcp.servers.github.enabled = true
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(
        jsonResponse(
          buildMcpStatusResponse({
            enabled: true,
            status: 'connected',
            reason: 'secret aggregate detail',
            servers: [
              {
                id: 'github',
                enabled: true,
                transport: 'http',
                status: 'connected',
                reason: 'Bearer should-never-render',
                registered_tools: ['github_search_code'],
              },
            ],
          }),
        ),
      )
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /integrations/i }))
    expect(await screen.findByText('Connected')).toBeVisible()
    expect(screen.getByText('github_search_code')).toBeVisible()
    expect(screen.queryByText(/should-never-render/)).not.toBeInTheDocument()
    expect(screen.queryByText(/secret aggregate detail/)).not.toBeInTheDocument()
  })

  it('keeps briefing mode persistence out of the visible settings surface', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /intelligence/i }))
    await screen.findByRole('switch', { name: 'Agent queries enabled' })
    expect(screen.queryByLabelText('Default mode')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Briefing' })).not.toBeInTheDocument()
  })
})
