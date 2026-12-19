import { createRef, type ComponentProps } from 'react'
import {
  act,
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
import { portfolioFixture } from '../test/portfolioFixture'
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
    portfolio?: (url: string, init?: RequestInit) => Promise<Response>
    readiness?: Response
    agent?: Response
    settings?: Response | (() => Response)
    patch?: Response | (() => Response)
  } = {},
) {
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.startsWith(API_ENDPOINTS.portfolio) && handlers.portfolio) return handlers.portfolio(url, init)
    if (url === API_ENDPOINTS.readiness && handlers.readiness) return handlers.readiness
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

  it('clears Classic project details while reopening into a delayed sandbox read', async () => {
    const production = { ...portfolioFixture(), mode: 'production' }
    const sandbox = { ...portfolioFixture(), mode: 'sandbox', projects: [] }
    let finish!: (response: Response) => void
    const delayed = new Promise<Response>(resolve => { finish = resolve })
    const portfolio = vi.fn().mockResolvedValueOnce(Response.json(production)).mockReturnValueOnce(delayed)
    const settings = structuredClone(buildSettingsResponse())
    settings.dev_mode_active = true
    mockSettingsPanelFetches({ portfolio, settings: () => jsonResponse(settings) })
    const { rerender } = renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    await screen.findByRole('region', { name: 'Example project' })
    rerender(<SettingsPanel {...DEFAULT_PROPS} open={false} />)
    settings.settings.ask_apex.sandbox_mode = true
    rerender(<SettingsPanel {...DEFAULT_PROPS} open />)
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    await waitFor(() => expect(portfolio).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('example/project-a')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Example project' })).toBeNull()
    await act(async () => finish(Response.json(sandbox)))
    expect(await screen.findByRole('button', { name: 'Enroll project' })).toBeEnabled()
    expect(screen.queryByText('example/project-a')).toBeNull()
  })

  it('drops an open Classic session on partition change and refuses a mismatched portfolio read', async () => {
    const settings = structuredClone(buildSettingsResponse())
    settings.dev_mode_active = true
    const production = { ...portfolioFixture(), mode: 'production' }
    mockSettingsPanelFetches({
      portfolio: async () => Response.json(production),
      settings: () => jsonResponse(settings),
    })
    const { rerender } = renderPanel({ classicMode: 'production' })
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    await screen.findByRole('region', { name: 'Example project' })
    settings.settings.ask_apex.sandbox_mode = true
    rerender(<SettingsPanel {...DEFAULT_PROPS} classicMode="sandbox" />)
    expect(screen.queryByText('example/project-a')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/mode changed/i)
    expect(screen.queryByText('example/project-a')).toBeNull()
  })

  it('retires Classic project data and sync details immediately after a mode conflict', async () => {
    const production = { ...portfolioFixture(), mode: 'production' }
    mockSettingsPanelFetches({ portfolio: async (_, init) => init?.method === 'PATCH'
      ? new Response(null, { status: 412 }) : Response.json(production) })
    renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    const row = within(await screen.findByRole('region', { name: 'Example project' }))
    fireEvent.click(row.getByRole('button', { name: 'Pause' }))
    await screen.findByRole('alert')
    expect(screen.queryByText('example/project-a')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Example project' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'System & Diagnostics' }))
    expect(screen.queryByText('example/project-a')).toBeNull()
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
    await user.click(screen.getByRole('tab', { name: /sources & mcp/i }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^app & display/i })).toHaveFocus()
    await user.click(screen.getByRole('tab', { name: /system & diagnostics/i }))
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

    const dialog = screen.getByRole('dialog', { name: 'Settings' })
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

    await user.click(await screen.findByRole('tab', { name: /sources & mcp/i }))
    expect(await screen.findByRole('switch', { name: 'Enable report folder' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByLabelText('Absolute folder path')).toBeInTheDocument()
    expect(screen.queryByLabelText(/client id/i)).not.toBeInTheDocument()
    expect(await screen.findByText(/Disabled. APEX will not read this folder./)).toBeInTheDocument()
  })

  it('keeps focus trapped after settings become ready', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await screen.findByRole('switch', { name: 'Calendar' })
    const dialog = screen.getByRole('dialog', { name: 'Settings' })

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
    await screen.findByRole('switch', { name: 'Calendar' })
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: 'Settings' }),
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

    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    fireEvent.click(dialog.parentElement as HTMLElement)

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('requires confirmation before discarding a dirty draft', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderPanel({ onClose })

    await user.click(await screen.findByRole('switch', { name: 'Calendar' }))
    fireEvent.keyDown(
      screen.getByRole('dialog', { name: 'Settings' }),
      { key: 'Escape' },
    )

    expect(confirm).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    fireEvent.click(
      screen.getByRole('dialog', { name: 'Settings' }).parentElement as HTMLElement,
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('allows tab switching between settings categories with breadcrumb updates', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel()

    await screen.findByRole('switch', { name: 'Calendar' })
    expect(screen.getByRole('tab', { name: /sources & mcp/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Sources & MCP', { selector: 'header *' })).toBeVisible()

    // Switch to Intelligence
    await user.click(screen.getByRole('tab', { name: /lynx & models/i }))
    expect(screen.getByRole('tab', { name: /lynx & models/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'Personalization' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Agent queries' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'llama.cpp' })).toBeVisible()

    // Switch to Integrations
    await user.click(screen.getByRole('tab', { name: /sources & mcp/i }))
    expect(screen.getByRole('tab', { name: /sources & mcp/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'External MCP Tools' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Microsoft To Do' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Local report folder' })).toBeVisible()

    expect(screen.queryByRole('tab', { name: /voice/i })).toBeNull()
    expect(screen.queryByRole('switch', { name: /weather|market|sports|email|gmail/i })).toBeNull()

    await user.click(screen.getByRole('tab', { name: /^app & display/i }))
    expect(screen.getByRole('heading', { name: 'Desktop services' })).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Launch APEX at sign-in' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Completion notifications' })).toBeDisabled()

    // Switch to System Status
    await user.click(screen.getByRole('tab', { name: /system & diagnostics/i }))
    expect(screen.getByRole('tab', { name: /system & diagnostics/i })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { name: 'Runtime Status' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'AI Providers' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Environment Flags' })).toBeVisible()
  })

  it('supports keyboard navigation across category tabs', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel()

    const firstTab = await screen.findByRole('tab', { name: /projects/i })
    await user.click(firstTab)

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('tab', { name: /lynx & models/i })).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('tab', { name: /sources & mcp/i })).toHaveAttribute('aria-selected', 'true')

    const diagnostics = screen.getByRole('tab', { name: /system & diagnostics/i })
    diagnostics.scrollIntoView = vi.fn()
    await user.keyboard('{End}')
    expect(diagnostics).toHaveAttribute('aria-selected', 'true')
    expect(diagnostics.scrollIntoView).toHaveBeenCalled()

    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: /projects/i })).toHaveAttribute('aria-selected', 'true')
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

    // Edit a Sources & MCP field
    const calendarToggle = screen.getByRole('switch', { name: 'Calendar' })
    await user.click(calendarToggle)

    expect(resetButton).toBeEnabled()
    expect(saveButton).toBeEnabled()
    expect(screen.getByText(/1 unsaved change in Sources & MCP/i)).toBeVisible()
    expect(screen.getByRole('tab', { name: /sources & mcp/i })).toContainElement(
      screen.getByTitle('Unsaved changes in this category'),
    )

    // Edit an Intelligence field
    await user.click(screen.getByRole('tab', { name: /lynx & models/i }))
    const designationInput = screen.getByRole('textbox', { name: 'User designation' })
    await user.type(designationInput, 'Commander')

    expect(screen.getByText(/2 unsaved changes in Lynx & Models, Sources & MCP/i)).toBeVisible()

    // Click Reset Draft
    await user.click(resetButton)

    expect(resetButton).toBeDisabled()
    expect(saveButton).toBeDisabled()
    expect(screen.getByText('All settings in sync with runtime')).toBeVisible()
    expect(screen.queryByTitle('Unsaved changes in this category')).not.toBeInTheDocument()
    expect(designationInput).toHaveValue('')

    // Verify Sources & MCP baseline was restored
    await user.click(screen.getByRole('tab', { name: /sources & mcp/i }))
    expect(screen.getByRole('switch', { name: 'Calendar' })).toHaveAttribute('aria-checked', 'false')
  })

  it('keeps runtime status bound to persisted settings while editing the draft', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('switch', { name: 'Calendar' }))
    await user.click(screen.getByRole('tab', { name: /system & diagnostics/i }))
    const runtimeSection = screen
      .getByRole('heading', { name: 'Runtime Status' })
      .closest('section')

    expect(runtimeSection).not.toBeNull()
    const calendarStatusRow = within(runtimeSection as HTMLElement)
      .getByText('Calendar')
      .parentElement
    expect(calendarStatusRow).not.toBeNull()
    expect(within(calendarStatusRow as HTMLElement).getByText('Disabled')).toBeVisible()
    expect(within(calendarStatusRow as HTMLElement).queryByText('Clear last refresh')).not.toBeInTheDocument()
  })

  it('distinguishes a SQLite probe failure from an unreachable backend', async () => {
    mockSettingsPanelFetches({ readiness: jsonResponse({ detail: 'Database unavailable.' }, { status: 503 }) })
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('tab', { name: /system & diagnostics/i }))
    expect(await screen.findByText('Database unavailable')).toBeVisible()
    expect(screen.getByText('Reachable')).toBeVisible()
  })

  it('keeps assistant configuration in Cortex while retaining the global enable switch', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /lynx & models/i }))
    expect(await screen.findByRole('switch', { name: 'Agent queries enabled' })).toBeVisible()
    expect(screen.queryByLabelText('Agent runtime')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Cloud profile')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Local profile')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Cloud effort')).not.toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Gemini Google Search' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Gemini Google Maps' })).toBeChecked()
  })

  it('exposes llama.cpp enablement and router URL in Settings', async () => {
    mockSettingsPanelFetches()
    const user = userEvent.setup()
    renderPanel({ cortexAgentHydrated: true })

    await user.click(await screen.findByRole('tab', { name: /lynx & models/i }))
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

    await user.click(await screen.findByRole('tab', { name: /lynx & models/i }))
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

    const calendar = await screen.findByRole('switch', { name: 'Calendar' })
    await user.click(calendar)
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Write failed.'))
    expect(calendar).toHaveAttribute('aria-checked', 'true')
  })

  it('waits for a saved Calendar opt-in before loading choices and preserves the selection', async () => {
    const saved = structuredClone(buildSettingsResponse())
    saved.settings.features.calendar = true
    mockSettingsPanelFetches({ patch: jsonResponse(saved) })
    const user = userEvent.setup()
    renderPanel()
    await user.click(await screen.findByRole('switch', { name: 'Calendar' }))
    expect(fetch).not.toHaveBeenCalledWith(API_ENDPOINTS.googleCalendarCalendars)
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(API_ENDPOINTS.googleCalendarCalendars))
    expect(fetch).toHaveBeenCalledWith(API_ENDPOINTS.settings, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ features: { calendar: true } }),
    }))
    expect(fetch).not.toHaveBeenCalledWith(API_ENDPOINTS.microsoftTodoStatus, expect.anything())
  })

  it.each([
    ['allow_project_cloud', /allow cloud models/i],
    ['allow_project_search', /allow external search/i],
  ] as const)('saves %s independently of hosted tools and the other project permission', async (key, label) => {
    const saved = structuredClone(buildSettingsResponse())
    saved.settings.ask_apex[key] = true
    mockSettingsPanelFetches({ patch: jsonResponse(saved) })
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('tab', { name: /lynx & models/i }))
    const permission = await screen.findByRole('switch', { name: label })
    expect(permission).not.toBeChecked()
    await user.click(permission)
    await user.click(screen.getByRole('button', { name: /save changes/i }))
    expect(fetch).toHaveBeenCalledWith(API_ENDPOINTS.settings, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ ask_apex: { [key]: true } }),
    }))
    await waitFor(() => expect(screen.getByRole('button', { name: /save changes/i })).toBeDisabled())
    expect(permission).toBeChecked()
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

    await user.click(await screen.findByRole('tab', { name: /sources & mcp/i }))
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

    await user.click(await screen.findByRole('tab', { name: /sources & mcp/i }))
    expect(await screen.findByText('Connected')).toBeVisible()
    expect(screen.getByText('github_search_code')).toBeVisible()
    expect(screen.queryByText(/should-never-render/)).not.toBeInTheDocument()
    expect(screen.queryByText(/secret aggregate detail/)).not.toBeInTheDocument()
  })

  it('keeps briefing mode persistence out of the visible settings surface', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(buildSettingsResponse()))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('tab', { name: /lynx & models/i }))
    await screen.findByRole('switch', { name: 'Agent queries enabled' })
    expect(screen.queryByLabelText('Default mode')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Briefing' })).not.toBeInTheDocument()
  })
})
