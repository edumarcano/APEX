# APEX Changelog

---

## v3.0.0-alpha.1 - Project Intelligence and Lynx

**Released:** December 26, 2026

APEX now opens on Home with your project priorities in view. Press **Ctrl+K** to ask Lynx about all projects, or open a project first to focus the conversation on its work.

**Upgrading from a local model?** Choose a cloud model in **Settings → Lynx & Models** before asking Lynx a question. Project cloud access is off by default. Turn it on to let Lynx use [cached project data](docs/privacy.md#lynx-and-project-data) in its answers.

### Added

- Start a conversation with **Catch me up** or revisit a saved briefing and follow its citations. Each project and **All projects** keep separate histories.
- Ask Lynx about cached GitHub activity, pins and Desk priorities. Lynx can read the selected projects without changing your work or refreshing repositories.

### Changed

- See up to four project priorities on Home. Open a project to capture a pin on Desk, inspect an item in Library or review Activity by week.
- Undo a completed pin from Desk. Library and Desk now share the same item inspector.
- Manage connections and models in one Settings screen. Google access is limited to optional Calendar reads.
- Muse Ember 1.1 is the default APEX Agent model. Gemini Helium replaces Gemini 3.7 Flash.

### Removed

- Retired the Classic dashboard and its weather and speech controls.
- Removed the external activity inbox, report folder polling, `apex activity` commands and the main API's report endpoint. The separate activity gateway still accepts reports.

---

## v2.2.0-alpha.2 - Project Desk, Library and Activity

**Released:** December 18, 2026

Browse work beside your Desk, organize several items at once in Library and review what changed in Activity. All three views share an inspector so you can check a source and decide what belongs on your Desk.

### Added

- Search open issues, pull requests, pins and saved references beside your Desk. Inspect a result, save a private note or add several items without losing your search.
- Search the full local Library in list or table view. Select items across pages, add them to Desk together and undo the placement in one step.
- Review a project's activity in a filtered Feed or scroll through weeks in Timeline. Mark reviewed items as read from Activity.
- Resize panels with the pointer or keyboard. APEX remembers your preferred desktop layout.

### Changed

- Assign Start here or Waiting as you add an item to Desk. Undo restores the previous order and roles while keeping saved references in Library.
- Open Next up from Orbit to inspect the exact pin on Desk. Manage saved references, files and Notion notes from Library.

### Fixed

- Orbit shows updated pin text, and switching projects keeps each project's drafts and selections separate.
- After a conflicting Desk edit, APEX refreshes saved references and uses the current Desk revision when you retry a placement.

## v2.2.0-alpha.1 - Project Intelligence

**Released:** December 14, 2026

The first APEX 2.2 alpha introduces Projects, a workspace that brings GitHub activity, private notes and local files together. APEX keeps your priorities and starting points in place as new activity arrives.

### Added

- Track repositories as projects, pause or resume tracking, and browse cached issues, pull requests and releases offline. Open an issue on demand to check its current status.
- Review activity by week in Timeline and keep track of which releases and merged pull requests you have already reviewed.
- Rank projects in Orbit by dragging a star or using keyboard and tap controls. Preview a move and undo it while the saved order is current.
- Arrange a persistent Desk for each project. Mark a starting point or a blocker and return to it directly from Orbit.
- Save private pins, mark work as Next up and find saved links, pins and cached GitHub items in the Library. Removing an object from the Desk keeps its source available.
- Attach local project files in the Windows app and relink moved files without losing their Desk placement.
- Connect a Notion parent page and explicitly refresh its child notes. Review previews and choose which links to keep.

---

## v2.1.0 - Native Desktop Foundation

**Released:** November 10, 2026

APEX 2.1 introduces the native Windows desktop application powered by Tauri v2, delivering desktop integration, background process supervision, system tray control, and per-user packaging without tying local context or persistence to the browser window. This milestone also adds a Windows location bridge for weather, on-demand local model lifecycle management, and remediation fixes from an independent architecture audit.

### Added

- Hosted the React/Vite interface within a native Tauri v2 desktop application with system tray controls, window visibility management, auto-start on login, and native Windows notifications for completed background runs.
- Supervised the Python backend using a Windows Job Object assigned at creation for clean child process termination, generation-aware retries, and graceful shutdown over a versioned bidirectional control protocol.
- Added per-user Windows distribution packaging with a reproducible PyInstaller one-folder backend bundle and an NSIS installer (`APEX_2.1.0_x64-setup.exe`) installing to `%LOCALAPPDATA%\Programs\APEX`.
- Separated immutable application resources from mutable runtime data (`%LOCALAPPDATA%\APEX`), routing SQLite persistence, runtime settings, credentials, caches, and weights through a unified profile contract.
- Added a desktop first-run data import flow with folder preview, compatibility validation, staged SQLite backup, proof-based recovery, and delta-against-v2.0 configuration imports.
- Added a permissioned Windows native location bridge to provide device coordinates to the Weather client while preserving manual location fallbacks.
- Persisted rotating `backend.log` and `setup.log` files with session byte caps in the application log directory, capturing child stderr for post-startup troubleshooting.
- Added on-demand idle detection and resource unloading for optional local models, freeing system and GPU memory after inactivity.
- Added read-only agent capabilities allowing Lynx to inspect and query received external activity reports.
- Added GPT-6-Luna under OpenRouter with official token limits and reasoning configurations.

### Changed

- Replaced DeepSeek V4 Flash with GLM 5.3 Flash as the default cloud model for APEX Agent and Briefings.
- Rebalanced the Overview workspace layout with Events over Market on the left, Email over Reminders on the right, and Weather centered above the APEX logo following news telemetry retirement.
- Regenerated smoothed, anti-aliased multi-resolution ICO and PNG application icons across all standard Windows display scales.
- Migrated developer tooling and engineering skills to Remora v0.1.0 while preserving APEX-specific release and PR contracts.
- Optimized the Windows distribution CI workflow with dependency caching, path-based packaging triggers, and synthetic 2.0.0 upgrade fixture testing.

### Fixed

- Added `TrustedHostMiddleware` to restrict the loopback API to `127.0.0.1` and `localhost`, mitigating DNS rebinding risks.
- Preserved user-initiated Task Manager startup disablement by writing `StartupApproved` only during explicit user preferences changes or retries.
- Resolved Windows backend startup stall by preloading NumPy before starting backend host worker threads.
- Resolved desktop shell redundancies across bundle manifest parsing, frame serialization, and error code normalization.

### Removed

- Removed GNews-backed news collection, news feed settings, preflight checks, and UI cards while preserving historical briefing news evidence.
- Pruned obsolete model stability tags and badges across the settings interface and prompt templates.
- Removed unused `tauri-plugin-autostart`, unused `reqwest` TLS/JSON features, and redundant development capabilities from the desktop bundle.
- Pruned unused provider adapters (OpenAI, Ollama) and retired non-Gemma local models from the catalog in favor of Google AI Studio, OpenRouter, and llama.cpp.

---

## v2.0.0 - APEX 2.0

**Released:** October 1, 2026

APEX 2.0 brings the six beta milestones together into a stable local-first foundation for personal context, verified actions, external reports, context sharing, and saved briefings. This release tightens persistence and model contracts, fixes briefing and telemetry failures, and refines the HUD.

### Briefing and HUD Updates

- Made Lynx the default display name of the single APEX Agent and standardized APEX naming across the interface, prompts, CLI, and documentation. A local display name can still replace Lynx.
- Reorganized Runtime Settings into a two-pane layout with categories for intelligence, data sources, integrations, voice, and system status.
- Refined the celestial background and gave Reports a platinum theme, alongside layout and status improvements in Overview and Briefing.
- Added a spoken-highlights transcript and an option to prepare highlights automatically after a briefing completes. Briefing and highlights voice cues report completion or failure; reused telemetry no longer triggers a collecting cue.
- Deferred Cortex, Reports, settings, and Markdown presentation code until needed, with loading and retry states that preserve workspace state.

### Reliability Fixes

- Fixed Deep briefing failures on reasoning models by allowing a larger output budget for cloud models with sufficient context. Briefing draft validation also accepts JSON wrapped in Markdown code fences.
- Separated temporary market rate limits from daily quota exhaustion, spaced requests across symbols, and added a short provider cooldown instead of deferring burst-limited requests until the next day.
- Kept cached market data available when the market source is enabled, while preserving explicit telemetry collection as the trigger for live refreshes.
- Validated retrieval persistence within conversation-deletion transactions so an incompatible retrieval schema cannot leave conversation cleanup partially committed.

### Persistence and Contract Changes

- Established the v2.0.0-beta.6 database schema as the supported upgrade floor. Startup checks core schema versions and required table shapes before bootstrap or recovery; unsupported core schemas stop startup without rewriting stored data. Automatic upgrades from older schemas are no longer supported.
- Disabled retrieval for the current run when its persistence schema is unsupported, while retaining canonical personal-context writes without derived retrieval synchronization.
- Removed obsolete backend aliases, legacy migration paths, duplicate response fields, and unused telemetry wrappers. Model selection and verification now use model contracts consistently, and context actions require their linked durable review.
- Retired the `/api/v1/cortex/context-vault` route aliases; `/api/v1/cortex/vault` remains the canonical route family. Added `/api/v1/telemetry/reuse` and the saved speech script to briefing speech status responses, and removed the settings response's obsolete `schema_version` field.

### Documentation and Validation

- Refreshed setup, architecture, API, configuration, privacy, naming, and interface documentation and screenshots for the stable platform.
- Consolidated redundant tests while retaining focused coverage for persistence, privacy, provider behavior, and asynchronous lifecycle boundaries. Backend and frontend CI now run independently.

---

## v2.0.0-beta.6 - Cortex: Adaptive Briefings & Attention

**Released:** September 29, 2026

This release rebuilds briefings around a unified, saved-session engine using the selected Apex Agent model, introduces Daily, Catch Up, and Deep briefing profiles, and adds grounded speech synthesis from saved canonical artifacts. It decouples the former Home view into dedicated Overview and Briefing workspaces, retitles external activity intake to Reports, and removes the legacy trigger pipeline and SQLite briefing table.

### What's New

- Replaced the previous Flash, Focused, and Structured briefing pipeline with a unified, saved-session engine that generates briefings with the selected Apex Agent model.
- Added three built-in briefing profiles:
  - **Daily**: General orientation summarizing calendar, reminders, weather, news, markets, and relevant context.
  - **Catch Up**: History-aware briefing that compares current source observations with previously presented sessions to highlight only new changes and unaddressed items.
  - **Deep**: Bounded investigation allowing the model to use read-only Apex Agent tools to deeply explore anomalies and topics with captured evidence.
- Added grounded speech synthesis for completed briefings: spoken highlights are prepared from the saved canonical artifact, address the operator by their configured local designation, and cache audio chunks for instant playback.
- Decoupled Home into dedicated top-level workspaces in the HUD:
  - **Overview**: Centralized telemetry dashboard with a centered `Collect Telemetry` action, connector health status, and quick refresh.
  - **Briefing**: Dedicated workspace for profile selection, session generation, streaming previews, evidence inspection, and speech playback.
  - **Reports**: Renamed from Activity Inbox with a cyan accent and dedicated report-folder intake for external tool summaries.
  - **Launch**: Fast entry screen accessible from startup or by clicking the APEX header badge while preserving background workspace state.
- Added live streaming preview for daily briefing synthesis, showing formatted sections as the model streams before final artifact validation.
- Added session repeat to re-run a briefing using the parameters of the most recent session.
- Added conversation lifecycle cleanup: archived Cortex conversations and their linked briefing sessions, runs, and retrieval records are automatically deleted after 30 days by default (configurable from 14 to 90 days).
- Added contextual APEX logo visual states showing stage-specific glyph text, color pulses, and shell effects during collection, model loading, and speech playback.
- Updated `apex briefing` CLI commands to work with saved briefing sessions via `--profile daily|catch-up|deep`.
- Added the read-only `get_briefing_history` tool for Apex Agent to query recent completed briefing sessions.

### Architecture Changes

- Consolidated briefing execution under a single bounded, model-agnostic workflow, replacing separate Flash, Focused, and Structured code paths.
- Stored briefing sessions, turns, and canonical artifacts in partitioned SQLite tables (`briefing_sessions`, `briefing_turns`, `briefing_artifacts`). Completed sessions retain immutable evidence snapshots and first-presentation timestamps.
- Grounded speech generation on completed briefing artifacts: speech models receive only the saved artifact text and item references, with validation verifying that numbers, dates, and claims match the source artifact without introducing unverified material.
- Replaced the activity mailbox poller and settings with `activity_report_folder`.
- Transactionally dropped the legacy SQLite `briefings` table during startup migration without migrating old unpartitioned history.
- Decoupled workspace tab navigation from backend activation: opening a workspace no longer triggers automatic telemetry refreshes or model queries.
- Bounded Cortex conversation retention to an automated background sweep that cleans up archived threads, messages, runs, briefing links, and retrieval entries in small transactional batches.

### API Changes

- Added briefing profile and session endpoints:
  - `GET /api/v1/briefing-profiles`: Returns available built-in briefing profiles.
  - `POST /api/v1/briefing-sessions`: Creates and starts a new briefing session.
  - `GET /api/v1/briefing-sessions`: Lists saved briefing sessions for the active partition.
  - `GET /api/v1/briefing-sessions/{session_id}`: Retrieves session status, configuration, evidence references, and canonical artifact.
  - `GET /api/v1/briefing-sessions/{session_id}/evidence/{evidence_id}`: Retrieves an immutable evidence snapshot captured during the session.
  - `POST /api/v1/briefing-sessions/{session_id}/presented`: Records the first-presentation timestamp for a completed session.
  - `POST /api/v1/briefing-sessions/{session_id}/cancel`: Cancels an active briefing session.
  - `POST /api/v1/briefing-sessions/{session_id}/repeat`: Starts a new session repeating the configuration of a previous session.
  - `GET /api/v1/briefing-sessions/{session_id}/speech`: Retrieves current speech preparation and playback status.
  - `POST /api/v1/briefing-sessions/{session_id}/speech/prepare`: Prepares and synthesizes spoken highlights from the saved artifact.
  - `POST /api/v1/briefing-sessions/{session_id}/speech/play`: Begins local playback of prepared audio chunks.
  - `POST /api/v1/briefing-sessions/{session_id}/speech/stop`: Stops active audio playback.
- Added `briefing.stage` and `briefing.preview` Server-Sent Events to `GET /api/v1/cortex/runs/{run_id}/events`.
- Replaced activity mailbox routes with `/api/v1/activity/report-folder/status` and `/api/v1/activity/report-folder/scan`.
- Removed retired legacy endpoints: `/api/v1/trigger`, `/api/v1/briefings/generate`, `/api/v1/briefings/status`, and legacy briefing history endpoints.
- Bumped settings schema version to 24, removing obsolete briefing mode settings and renaming activity mailbox to `activity_report_folder`.

### Frontend Changes

- Replaced the single Home dashboard with independent `OverviewView` and `BriefingView` workspaces, adding `WorkspaceTabs` to the header navigation.
- Added `BriefingView` with profile cards, model and reasoning controls, streaming draft cards, evidence rail, and audio player controls.
- Added `OverviewView` with centered preflight collection action, connector health status indicators, and independent telemetry cards.
- Added `LaunchView` providing quick entry into all peer workspaces.
- Combined CPU, RAM, and Disk telemetry into a connector-style system metrics pill in the header.
- Renamed the Inbox workspace to Reports with a cyan accent and updated activity hooks (`useActivityReports`, `useActivityReportFolderStatus`).
- Updated the vector logo component (`VoiceSignalGlyph`) with contextual states for telemetry collection, local model loading, briefing generation, and speech playback.
- Added independent scroll containers to the Cortex conversation list and chat viewport.

### Documentation Updates

- Updated architecture, API, CLI, configuration, decisions, design system, and getting-started documentation for the saved-session briefing engine, speech synthesis, Overview/Briefing workspace separation, and report folder configuration.
- Refreshed interface screenshots for Overview, Briefing, Cortex, and Launch.
- Shortened the v2.0.0-beta.6 objective and marked the milestone complete in `docs/roadmap.md`.

---

## v2.0.0-beta.5 - Context Vault & Sharing

**Released:** September 25, 2026

This release lets you publish selected trusted personal context as linked Markdown notes in local folders. Separate scopes can be opened in Obsidian or shared through a synced folder, while APEX keeps the source records and export controls locally.

### What's New

- Added an opt-in Context Vault in Cortex → Context. Scopes select records by entity or record ID, exclude individual records, and preview generated files before publication.
- Added linked Markdown indexes, entity notes, and record notes under stable scope paths. Scope folders can be used independently, and APEX leaves files it does not own untouched.
- Added record sensitivity controls and a per-scope opt-in for exporting sensitive records.
- Added automatic refresh after production context or selection changes, with status, preview, manual refresh, and managed-copy removal in Cortex and the `apex context vault` CLI.
- Limited the production model catalog to DeepSeek V4 Flash, Gemini 3.7 Flash, and Gemma 4 E2B.
- Fixed football telemetry to include timed fixtures and report an empty upcoming-fixture window as healthy.

### Architecture Changes

- Restricted exports to eligible active production records. Conflicting, superseded, retracted, and pending-review records are excluded; original source evidence and source locators are not published. Sensitive records require explicit opt-in for each scope.
- Stored export ownership and local publication status in APEX. Local publication status does not indicate that a sync service copied the files or that another application indexed them.

### API Changes

- Added revision-checked record sensitivity updates and Context Vault routes for status, preview, refresh, and removal of APEX-managed copies. Existing `/api/v1/cortex/context-vault` routes remain available as compatibility aliases.
- Added Context Vault settings to schema version 23 and `apex context vault` commands for status, preview, configuration, refresh, and removal.

### Frontend Changes

- Added a Vault panel in Cortex → Context for managing scopes, selections, sensitivity, previews, export status, refreshes, and removal of generated copies.

### Documentation Updates

- Added a Context Vault guide for setup, Obsidian, optional synced-folder sharing, external app access, refresh, and cleanup. Updated the API, architecture, CLI, configuration, privacy, getting-started, and README documentation.

---

## v2.0.0-beta.4 - External Activity Inbox

**Released:** September 23, 2026

This release gives local tools a shared place to submit completed work and findings. Reports stay outside trusted personal context; selected evidence can become a claim through the existing context-review flow.

### What's New

- Added an Activity Inbox for filtering and inspecting external reports, setting reversible new, reviewed, or dismissed dispositions, and opening reviews linked to the exact source report.
- Added `apex activity` commands to submit reports, import JSON or Markdown, list and inspect reports, and propose claims or corrections through context review.
- Added local report intake through the APEX API, an optional loopback-only JSON and Streamable HTTP MCP gateway, and an optional local-folder mailbox for completed JSON files.
- Added an optional machine-local Apex Agent display name in Runtime Settings and used it in Cortex, the CLI, and API responses.
- Added a local-time welcome and briefing voice cues that reflect whether telemetry is ready, loading, or unavailable.

### Architecture Changes

- Stored external reports as immutable evidence in the active production or development partition. The server assigns the local operator principal; caller-declared source IDs provide attribution but do not authenticate software.
- Kept report intake, Inbox dispositions, and personal-context reviews separate. A report does not enter knowledge, retrieval, prompts, attention, or briefings; selected evidence becomes a claim only after its linked durable review is accepted.
- Added a separate loopback activity gateway with bounded request bodies and shared rate limits. The optional folder mailbox reads completed report envelopes from an operator-selected local or synced folder and leaves source files in place.

### API Changes

- Added activity routes for report submission, listing, inspection, reversible dispositions, mailbox status and scans, and linked context reviews and proposals.
- Added the `submit_activity` Streamable HTTP MCP tool and Runtime Settings fields for local activity intake and the Apex Agent display name.

### Frontend Changes

- Added the Activity Inbox workspace for report filters, evidence inspection, dispositions, and context-review links.
- Added the local display-name setting and updated Home greeting and briefing speech for local time and telemetry readiness.

### Documentation Updates

- Updated the API, architecture, CLI, configuration, privacy, identity, design-system, README, and roadmap documentation for external activity intake, its trust boundary, and the new personalization and voice behavior.

---

## v2.0.0-beta.3 - Trusted Context & Review

**Released:** September 11, 2026

This release makes personal context inspectable, attributable, and safe to change. It adds durable evidence and review workflows, expands connector selection and health reporting, and tightens the boundaries around Cortex runs and external task mutations.

### What's New

- Added personal-context records with original evidence, provenance, effective-time data, normalized claims, related records, and append-only history.
- Added revision-aware context reviews. Clear operator input can be saved directly; sensitive, conflicting, and model-interpreted changes remain outside retrieval until a review is accepted and its action is executed and verified.
- Added Records and Review views in Cortex and `apex context` commands for inspecting records, evidence, history, corrections, retractions, and review decisions.
- Added Google Calendar discovery and multi-calendar selection. Events from selected calendars are merged, labeled when enabled, and keep successful results when another calendar fails.
- Reworked Market data around shared telemetry with bounded daily refreshes, cache-backed end-of-day values, per-symbol backoff, and visible connector health.
- Refreshed Microsoft To Do completion against the exact live task before proposing a mutation, preventing stale displayed data from authorizing a write.

### Architecture Changes

- Separated original context evidence, canonical claims, history, retrieval indexes, and pending review proposals so proposed replacements cannot silently become current context.
- Bound accepted Cortex runs to their admitted context partition, resolved tool policy, and provenance; run shutdown now drains active work before dependency teardown, and streamed turns retain pending text across reconnects.
- Retired the cumulative token ceiling as an enforced stop condition for new runs while preserving historical values for inspection; token usage remains accounted in run records.

### API Changes

- Added `GET /api/v1/google-calendar/calendars` and expanded settings to persist selected calendar IDs and calendar-label display.
- Added context capture, save, record, entity, action, and durable review routes, including stale-review refresh and accept/reject decisions.
- Updated telemetry responses to report selected-calendar partial failures and shared Market health state.
- Updated Microsoft To Do mutations to return explicit missing, changed, unavailable, and uncertain outcomes; completion now rereads the live task timestamp before proposing its action.

### Frontend Changes

- Added context Records and Review surfaces to the Cortex workspace, including provenance, evidence, history, related records, and review state.
- Added multi-calendar settings and calendar labels in event views, with partial connector health visible in the HUD.
- Kept streamed Cortex turns recoverable when a stream exhausts or reconnects, and aligned Market cards with shared telemetry data.

### Documentation Updates

- Updated the API, architecture, configuration, privacy, CLI, getting-started, README, and frontend ownership documentation for trusted context, review lifecycle, calendar selection, Market telemetry, and the current contract boundaries.
- Marked the beta.3 roadmap outcome complete and moved the active milestone to beta.4, External Activity Inbox.

---

## v2.0.0-beta.2 - Cortex: Bounded Runs & Live Activity

**Released:** September 5, 2026

This release consolidates cloud and local models under a single Apex Agent, introduces bounded run execution with APEX-enforced limits, adds real-time Server-Sent Events streaming, and provides an Activity inspector in the HUD. Execution history is stored in a dedicated SQLite run ledger that records token metrics, step counters, stop reasons, and OpenTelemetry trace references without mixing run metadata into conversation storage. OpenTelemetry distributed tracing follows GenAI semantic conventions with zero-content privacy defaults, and new CLI commands allow managing and inspecting runs headlessly. Composer layouts now include dynamic scroll-fade indicators, and Grok and legacy sandbox providers have been retired.

---

### What's New

- Consolidated the Agent roster from Panthera and Felis into a single **Apex Agent**. Model selection in the catalog now determines whether a request routes to a cloud API or a local llama.cpp or Ollama runtime.
- Added bounded Cortex runs. APEX limits run duration, loop iterations, token consumption, retry counts, and cancellation, rather than relying on model self-termination alone.
- Added a dedicated SQLite run ledger (`cortex_runs` and `cortex_run_steps`) that tracks run status, step sequences, tool executions, token metrics, stop reasons, and trace identifiers separately from conversation messages.
- Added live Server-Sent Events (SSE) streaming for Cortex runs, publishing real-time updates for tokens, step lifecycle transitions, tool execution start and completion, and termination events.
- Added an **Activity** tab to the Cortex Workspace to monitor active and recent runs, view step details and tool execution state, review resource counters, and cancel runs in flight.
- Added `apex runs` CLI subcommands (`list`, `show`, `cancel`) for viewing and managing runs without opening the HUD.
- Added failure-isolated OpenTelemetry distributed tracing conforming to GenAI semantic conventions. By default, prompt content and completions are excluded from span attributes to ensure zero-content privacy.
- Added dynamic scroll fade masks to the HUD composer and scroll containers, fading card text only when additional content remains below the fold.
- Retired Grok, SpaceXAI, and legacy sandbox/free-tier providers.

### Architecture Changes

- Unified model routing under `core/agent/loop.py` and `core/agent/model_catalog.py`, replacing multi-agent specs with single-agent configuration.
- Added `core/runs/` (`models.py`, `service.py`, `store.py`, `coordinator.py`, `events.py`) to manage run persistence, concurrency gating, step lifecycle, and live SSE event broadcasting.
- Implemented native provider streaming across Gemini (`google-genai`), OpenRouter (`openai`), Ollama, and llama.cpp runtimes.
- Added `core/tracing/` (`service.py`, `spans.py`) for OpenTelemetry tracer initialization, span generation, and error-handling isolation.
- Settings schema version bumped to `17` with unified `ask_apex.apex` settings.

### API Changes

- Added `/api/v1/cortex/runs` endpoints:
  - `GET /api/v1/cortex/runs`: List past and active runs with optional status and pagination filters.
  - `GET /api/v1/cortex/runs/{run_id}`: Retrieve full execution details, step history, and tool records for a run.
  - `GET /api/v1/cortex/runs/{run_id}/events`: Stream real-time SSE execution events for an active run.
  - `POST /api/v1/cortex/runs/{run_id}/cancel`: Cancel an active run in progress.
- `POST /api/v1/cortex/query` now supports run coordinator execution, streaming response delegation, and run ID tracking.
- Replaced `/api/v1/agents` multi-agent payload with singular Apex Agent availability and model catalog.
- Settings schema updated to version `17`.

### Frontend Changes

- Added `CortexActivity.tsx` and `useCortexRuns.ts` for real-time run telemetry inspection, active step tracking, and cancellation controls.
- Added `CortexActiveRunStrip.tsx` to display in-thread run status and streaming progress.
- Added `ScrollFadeContainer.tsx` and `useScrollFadeMask.ts` for dynamic scroll-fade masking.
- Simplified `ModelSelector.tsx`, `HomeModelSelector.tsx`, and `SettingsPanel.tsx` to reflect the singular Apex Agent model architecture.
- Aligned Cortex visual theme tokens and run status colors with the APEX design system.

### Documentation Updates

- Documented run limits, timeout settings, and OpenTelemetry configuration options in `.env.example` and `docs/configuration.md`.
- Documented bounded run architecture, SSE event contracts, and zero-content tracing guarantees in `docs/architecture.md`, `docs/privacy.md`, and `docs/api.md`.
- Added `apex runs` CLI usage to `docs/cli.md`.
- Recorded architectural decisions for SSE streaming and OpenTelemetry GenAI tracing in `docs/decisions.md`.
- Refreshed interface screenshots in `docs/assets/` for Cortex, Home, and Standby views.

---

## v2.0.0-beta.1 - Cortex: Persistent Context, World Model & Retrieval

**Released:** August 20, 2026

This milestone adds persistent conversation history, a personal knowledge store, and retrieval to Cortex, and consolidates the Agent roster to Panthera and Felis. Conversations are kept in SQLite across restarts. When the user shares information worth keeping, Cortex can store it as a structured knowledge record; retrieval then pulls relevant records and conversation history into each query automatically. An OpenRouter provider adds DeepSeek V4 Flash as the default cloud briefing model. Briefing modes are simplified to Flash (local), Focused (cloud), and Structured Digest. The Cortex Workspace moves to assistant-ui for thread management, and Home selectors now let you pick a model directly rather than an Agent name.

---

### What's New

- Cut the Agent roster to two: **Panthera** for cloud inference and **Felis** for local inference. Model profiles, context windows, effort levels, reasoning modes, and hosted tool settings live under each identity. The former genus-based Agent names (Apodemus, Neotoma, Acinonyx, etc.) are retired.
- Added an OpenRouter provider. DeepSeek V4 Flash is now the default model for cloud briefing synthesis, replacing the previous OpenAI path.
- Conversation history is now stored in SQLite and survives restarts and page reloads. Threads and messages are associated with sessions and can be branched.
- The Cortex Workspace uses assistant-ui for the conversation rail, thread navigation, message branching, and response cards. Response metric cards are collapsible.
- Added a personal knowledge store. Records carry source references, aliases, relationships, and lifecycle status.
- When a conversation contains information worth keeping (preferences, decisions, observations, etc.), Cortex can extract it into the knowledge store. Conversation text stays separate from stored knowledge.
- Added retrieval combining BM25 full-text search and vector embeddings. Relevant knowledge and conversation history are assembled into each Cortex query automatically, within a configurable token budget. A Context Inspector shows what was retrieved.
- Added `search_apex_docs`, a native tool that searches `README.md` and `docs/**/*.md` using the same retrieval stack. Results are labeled as untrusted references in the UI.
- Briefing modes are now Flash (local Felis), Focused (cloud Panthera via OpenRouter), and Structured Digest (no model). Automatic voice playback no longer triggers for raw Structured results.
- Home model and briefing selectors now expose individual model choice, context-window size, reasoning mode, and effort level directly, rather than selecting a named Agent.
- Added `ask_apex.sandbox_mode` under `DEV_MODE`. Sandbox queries use a separate history partition and a non-personal tool allowlist.

### Architecture Changes

- `AGENT_SPECS` in `core/agent/catalog.py` now contains only Panthera and Felis. Model profiles in `core/agent/model_catalog.py` determine the provider and runtime; Agent-key migrations and legacy aliases are removed.
- Conversation storage lives in `core/conversations/` and handles thread and message lifecycle, session metadata, and branching.
- The knowledge store lives in `core/knowledge/` and persists entities, aliases, relations, and claims with UTC timestamps.
- Retrieval lives in `core/retrieval/` and handles FTS5 + embedding-based search, documentation indexing, and incremental re-indexing on content changes.
- `core/context/` assembles retrieved knowledge and conversation history into the prompt context for each Cortex request.
- Added `core/agent/providers/openrouter.py` and `clients/openrouter_client.py` following the existing `InferenceProvider` contract.
- Settings normalization bumped to schema version `16` with nested `ask_apex.panthera` and `ask_apex.felis` groups.

### API Changes

- `GET /api/v1/agents` returns Panthera and Felis with selected model metadata, availability status, and each Agent's `model_catalog`.
- Added conversation endpoints under `/api/v1/cortex/conversations`: list, create, get, update, delete, and fork.
- `POST /api/v1/cortex/query` now accepts `conversation_id`, `parent_message_id`, model overrides, and `history_partition: "sandbox"`.
- Added `POST /api/v1/cortex/context/inspect` to expose what context was assembled for a request.
- `POST /api/v1/cortex/local-model/load` accepts only `felis`.
- Settings schema version is now `16`, with `panthera` and `felis` as top-level groups under `ask_apex`.

### Frontend Changes

- Adopted `@assistant-ui/react` for the Cortex Workspace. Added `CortexConversationRail.tsx`, `CortexQueryBar.tsx`, `ContextInspector.tsx`, and `DocumentationSearchCard.tsx`.
- `AgentSelector.tsx`, `ToolsSelector.tsx`, `HomeCommandRail.tsx`, and `SettingsPanel.tsx` updated for the two-Agent model catalog, briefing mode selector, and model override controls.
- Chat layout refined: responsive logo placement, improved scrolling, and updated agent marks.

### Documentation Updates

- Rewrote `docs/identity-and-naming.md` for Panthera and Felis and the three briefing modes.
- Updated `docs/api.md`, `docs/architecture.md`, `docs/configuration.md`, `docs/privacy.md`, `docs/cli.md`, `docs/getting-started.md`, `docs/decisions.md`, `docs/design-system.md`, and `README.md`.
- Added assistant-ui MIT license notice to `THIRD_PARTY_NOTICES.md`.
- Updated `scripts/check_docs.py` for the consolidated Agent and model documentation checks.

---

## v1.20.0 - Cortex: Verified Personal Actions & Headless Control

**Released:** August 15, 2026

Agent-initiated writes to Microsoft To Do now go through an explicit approval step before execution. APEX checks the result and records what happened, so the operator always has a clear record of what changed and whether it succeeded. Reminders moved from a local store to a selected Microsoft To Do list, with a local cache for offline use. A new CLI (`uv run apex`) covers the most common operations: status, Agent queries, briefing, and action control for cases where the HUD is not needed. The Weather card now shows current conditions, a +4h/+8h intraday view, and daily highs/lows; the Agent weather tool extends to 14 days and accepts custom locations. A fix prevents 400 errors when Delphinus (grok-4.3) is asked to use encrypted reasoning.

---

### What's New

- Added an action system (`core/actions/`): Agent capabilities that write to external services now generate a proposal, wait for operator approval, execute the write, and verify the result against the provider. In-flight actions are recovered on restart. Definitive failures and uncertain outcomes are treated differently to avoid replaying ambiguous writes.
- Mutative Microsoft To Do capabilities (`create_microsoft_todo_task`, `update_microsoft_todo_task`, `complete_microsoft_todo_task`, `reopen_microsoft_todo_task`, `delete_microsoft_todo_task`) go through the action flow rather than writing directly.
- Added a Cortex Actions panel (`CortexActions.tsx`, `useActions.ts`) where pending, executed, verified, rejected, and failed actions can be reviewed with their audit history. Approve, reject, and retry controls are available; destructive approvals require a second confirmation.
- Moved APEX reminders to a selected Microsoft To Do list. A local SQLite cache keeps reminders available offline, and a background queue syncs changes when the connection returns. The Home panel now supports creating, editing, completing, reopening, and deleting tasks directly.
- Added `uv run apex`, a terminal client for the local backend. Commands: `status`, `agents`, `ask`, `briefing`, and `actions list/show/approve/reject/verify`. Pass `--json` for machine-readable output.
- The Weather card now fetches current conditions, daily summaries, and hourly forecasts in one request and shows a three-point intraday timeline (Now, +4h, +8h) with feels-like temperature, daily range, and rain probability.
- The `get_weather_forecast` Agent tool now covers up to 14 days and accepts a custom city alongside the default home location.
- Added `supports_encrypted_reasoning` to `AgentSpec` and set it to `false` for Delphinus (grok-4.3), which was triggering 400 errors from the xAI API. The 400 path also now logs the provider, model, error body, and request keys.
- Added `THIRD_PARTY_NOTICES.md` listing open-source Python and npm dependencies with their licenses.

### Architecture Changes

- `core/actions/` (`models.py`, `service.py`, `store.py`, `runtime.py`, `microsoft_todo.py`) owns the action schema, SQLite persistence (`actions` and `action_audit` tables), lifecycle transitions, and startup recovery. Capabilities that require a proposal set `requires_action_proposal`; the agent loop intercepts those calls and creates a durable record instead of executing immediately.
- `clients/microsoft_auth.py` and `clients/microsoft_todo_client.py` now require and validate the `Tasks.ReadWrite` OAuth scope. The client exposes read and write primitives with explicit error classification for definitive vs. ambiguous failures.
- `core/reminders/service.py` and `runtime.py` sync with Microsoft To Do and keep a local SQLite cache for offline access. The reminder router (`core/api/routers/reminders.py`) handles task mutations via the same action flow.
- `clients/weather_client.py` fetches current conditions, daily summaries, and hourly forecasts together and supports multi-location geocoding.
- Settings normalizers in `core/settings/` cover Microsoft To Do list selection, write permissions, and reminder preferences.

### API Changes

- Added the action control API (`core/api/routers/actions.py`): `GET /api/v1/actions`, `GET /api/v1/actions/{action_id}`, `POST /api/v1/actions/{action_id}/approve`, `POST /api/v1/actions/{action_id}/reject`, and `POST /api/v1/actions/{action_id}/retry`.
- Added reminder task mutation endpoints: `POST /api/v1/reminders/tasks/{task_id}/complete`, `POST /api/v1/reminders/tasks/{task_id}/reopen`, `PATCH /api/v1/reminders/tasks/{task_id}`, and `DELETE /api/v1/reminders/tasks/{task_id}`.
- `POST /api/v1/cortex/query` returns action proposal descriptors when a mutative capability is triggered.
- `GET /api/v1/microsoft-todo/status` and `PATCH /api/v1/settings` expose and accept the selected Microsoft To Do list and write permission settings.

### Frontend Changes

- Added `CortexActions.tsx` and `useActions.ts` for action status polling and the approve/reject/retry UI.
- `CortexToolCards.tsx` renders action proposal cards with pending status and execution evidence. Weather tool cards show 14-day results with precipitation data.
- Added `ReminderTaskDialog.tsx`, `CompletedRemindersDialog.tsx`, `ReminderQuickAdd.tsx`, and `ReminderListRow.tsx` for task editing and lifecycle management in the Reminders panel.
- `TelemetryCard.tsx` weather view redesigned with the intraday timeline, feels-like temperature, daily range, and rain probability.
- Added `lib/weatherTelemetry.ts` for weather data parsing and timeline bucketing.
- Fixed the calendar events card layout so it scrolls as a single unit. Refreshed demo-mode fixtures for weather and reminders.

### Documentation Updates

- Added `docs/cli.md` covering the loopback CLI commands, action management, JSON output, and exit codes.
- Updated `docs/architecture.md`, `docs/api.md`, `docs/configuration.md`, `docs/privacy.md`, and `docs/getting-started.md` for the action system, Microsoft To Do write path, 14-day weather, and CLI.
- Updated `docs/decisions.md` with the reasoning behind the action flow and the choice to prove it with Microsoft To Do first.
- Updated `README.md`, `frontend/README.md`, and `docs/roadmap.md` to reflect Phase IV completion.

---


## v1.19.1 - Runtime Reliability & Maintenance

**Released:** August 10, 2026

This release improves reliability and consistency across APEX's connector networking, speech delivery, MCP integrations, local Agents, and HUD controls. Shared HTTP sessions reduce repeated connection setup, speech delivery gains lifecycle and readiness management with bounded chunking and cancellation, transient MCP failures recover without masking authentication or configuration errors, weather telemetry moves to Open-Meteo with explicit attribution, and provider, model, query-control, and visual terminology are aligned ahead of v1.20.0.

---

### What's New

- Added lifecycle-owned HTTP sessions for HUD data providers with standalone fallbacks when a shared session is unavailable.
- Added speech-runtime lifecycle management, readiness diagnostics, sentence-aware chunking, progressive playback, bounded synthesis timeouts, cancellation, resource admission, and direct local fallback behavior.
- Added automatic recovery for transient MCP connection, discovery, and transport failures while preserving authentication and configuration failure states.
- Migrated weather telemetry from OpenWeather to Open-Meteo geocoding and WMO forecast normalization, with provider, GeoNames, CC BY 4.0, and adaptation attribution across weather surfaces.
- Stabilized sequential local-model benchmark runs by waiting for resource recovery, classifying blocked runs separately from model failures, and reporting benchmark status in summaries.
- Updated local Agent model assignments, canonical provider display names, and user-facing query controls; legacy `ask_apex` wire and persistence keys remain compatible.
- Added the live Apex Logo to the Cortex header, and aligned its motion states, including reduced-motion fallbacks and focused regression coverage.

### Architecture Changes

- Moved speech subsystem initialization and shutdown into the FastAPI lifespan and kept `core/api/tts.py` as a compatibility shim ahead of the v1.20 reminder migration.
- Made Google Cloud TTS and Kokoro dependency stacks optional extras while retaining the base local playback dependencies.
- Consolidated Agent catalog, prompt, query-validation, migration, and runtime-contract coverage while removing duplicate or retired test paths.
- Preserved provider-grounding and visible attribution requirements across Gemini, weather, football, and Formula 1 integrations.

### Documentation Updates

- Added `docs/speech-runtime.md` covering installation, lifecycle, fallback and privacy behavior, resource admission, chunking, readiness, and cancellation.
- Updated MCP, provider, weather, local-model benchmark, Agent terminology, and design-system documentation to match the current runtime behavior.

---


## v1.19.0 - Apex Agents & Cortex Workspace

**Released:** August 8, 2026

This release establishes Apex Agents as APEX's provider-neutral intelligence abstraction, unifies cloud and local runtime behavior behind a shared catalog and execution contract, and expands local inference to a second provider family. Ten named Agents now span five inference providers: Gemini, OpenAI, xAI, Ollama, and llama.cpp. Each Agent carries its own identity instruction, capability tags, tool and grounding policies, effort levels, and stability classification, replacing the earlier profile-per-model scheme. The Cortex Workspace replaces ConsoleTray as the primary interaction surface, adding a per-Agent tool catalog with grouped selector, real-time token-budget preflight, saveable tool profiles with per-Agent defaults, and Markdown-rendered responses. A provider-neutral local runtime coordinator manages model lifecycle across Ollama and llama.cpp through a shared contract, while a new llama.cpp provider family introduces managed-server and external-server modes with a process supervisor, context-window aliases, and a dedicated benchmarking utility. Inference cost estimation, token usage tracking, provider-hosted tool billing, and cloud credential verification round out the runtime. Market symbols and football teams become runtime-editable from the Settings panel, briefing synthesis routes through Panthera by default, and the documentation set gains a canonical identity-and-naming reference, refreshed screenshots, and Mermaid architecture diagrams.

---

### What's New

- Replaced the per-model profile scheme with a federated Apex Agent catalog (`core/agent/catalog.py`): ten named Agents — Acinonyx, Panthera, Neofelis, Delphinus, Orcinus, Sorex, Mus, Apodemus, Neotoma, and an unnamed experimental target — each with a static `AgentSpec` carrying identity instruction, provider, runtime, API model, default effort, credential reference, tier, stability, capability tags, and DEV_MODE visibility.
- Added five inference providers behind a shared `ProviderTurnResult` contract (`core/agent/providers/contract.py`): Gemini (`gemini`), OpenAI Responses API (`openai`), xAI (`xai`), Ollama (`ollama`), and llama.cpp (`llama_cpp`); the OpenAI adapter powers Panthera (GPT-5.6 Luna) and the xAI adapter powers Delphinus (Grok 4.3) and Orcinus (Grok 4.5).
- Added the Cortex Workspace (`CortexWorkspace.tsx`), replacing ConsoleTray as the dedicated Agent interaction surface with a per-Agent tool catalog, grouped tool selector, real-time token-budget preflight, Markdown-rendered responses via `react-markdown` and `remark-gfm`, and Home Command Rail for compact activation and briefing controls.
- Added a tool catalog and selection system (`core/agent/tool_catalog.py`, `core/agent/tool_selection.py`): the catalog joins registered capabilities with MCP configuration and runtime state into grouped families, and the selection pipeline intersects per-Agent policy, tool profiles, and runtime availability into a resolved set with diagnostic failure codes for each rejected tool.
- Added saveable tool profiles with per-Agent defaults (`core/agent/tool_profiles.py`): built-in profiles (All Tools, Core APEX, Conversation Only) and settings-backed custom profiles that persist to `config.local.json`; each Agent can have an independently assigned default profile. CRUD and default-assignment endpoints under `/api/v1/cortex/tool-profiles`.
- Added real-time tool-budget preflight (`/api/v1/cortex/tool-preflight`): given an Agent and selected tools, returns the projected model-facing JSON schema token count and prompt-budget impact before submission.
- Added per-Agent tool and grounding policies (`core/agent/tool_policies.py`): Neofelis receives optional Google Search and Google Maps grounding; Delphinus and Orcinus receive optional X Search; Acinonyx runs in a non-personal sandbox with a masked briefing context allowlist.
- Added inference cost estimation and token usage tracking (`core/agent/pricing.py`): a versioned pricing registry covers Gemini, OpenAI, and xAI token rates alongside provider-hosted tool billing (Google Search, Google Maps, X Search); `CostEstimate` with currency, completeness status, and breakdown accompanies every Agent response.
- Added a provider-neutral local runtime coordinator (`core/agent/local_runtime/`): a shared `LocalRuntimeBackend` protocol and coordinator manage model lifecycle, resource gating, idle-unload, and status snapshots across Ollama and llama.cpp through a provider registry, replacing the previous Ollama-specific lifecycle coupling.
- Added a llama.cpp provider family (`core/agent/providers/llama_cpp*.py`): an OpenAI-compatible chat client, process supervisor for managed-server mode, lifecycle manager with coordinated load/unload, model registry with four context-window aliases per model (4K/8K/16K/32K), and reasoning-mode support; Apex Apodemus (Gemma 4 E2B) and Apex Neotoma (Qwen3.5 4B) run through this provider.
- Added a llama.cpp managed-server supervisor (`core/agent/providers/llama_cpp_supervisor.py`): APEX starts, monitors, and stops a `llama-server` router process when the configured loopback URL is unreachable; external-server mode connects to a user-managed instance without process ownership.
- Added a local model benchmarking utility (`scripts/benchmark_local_models.py`): measures prompt evaluation and generation throughput across installed models and context configurations with structured output for comparing local Agent candidates.
- Added cloud Agent credential verification (`core/agent/providers/cloud_verification.py`): a non-inference probe validates API key validity, model access, and billing status for Gemini, OpenAI, and xAI Agents; exposed via `POST /api/v1/agents/{agent_key}/verify`.
- Added Apex effort levels (`light`, `focused`, `extended`) mapped to provider-native thinking and reasoning levels; cloud Agents support effort selection while local Agents bypass it.
- Made market ticker symbols and football teams runtime-editable from the Settings panel via new `MarketPatch` and `FootballPatch` settings groups; `MARKET_SYMBOLS` is no longer read from `.env` and factory defaults are empty lists.
- Routed briefing synthesis through Panthera by default with Apodemus → Structured Digest fallback, replacing the previous Gemini-first cloud path; briefing metadata now includes resolved model, fallback chain, timing, usage, and cost.
- Added DEV_MODE-only Agent visibility: Acinonyx, Neofelis, Delphinus, Orcinus, Sorex, and Mus are hidden from the production UI and rejected by public API routes outside DEV_MODE; Panthera, Apodemus, and Neotoma are the user-facing roster.
- Separated the APEX logo shell and atmosphere into independent visual states (`logoVisualState.ts`), restoring reactive behavior during local model loading and improving visual feedback across activation and inference states.
- Polished demo-mode fixture data and layout for documentation screenshots; expanded `core/mock/demo_fixture.py` with structured telemetry, market, and Agent catalog simulation.

### Architecture Changes

- Added `core/agent/catalog.py` as the single source of truth for all Agent metadata, replacing per-provider profile resolution with a unified `AgentSpec` registry, display-order control, effort resolution, and model-profile factory functions.
- Added `core/agent/providers/contract.py` with `InferenceProvider`, `ProviderTurnResult`, `ProviderToolEvent`, and `ToolTraceOrigin` as the shared adapter interface; all five provider adapters normalize messages, tool calls, usage, citations, hosted tool events, and retry counts into this contract.
- Added `core/agent/providers/responses_api.py` (OpenAI Responses API adapter) and `core/agent/providers/xai_provider.py` (xAI adapter) as thin wrappers over the Responses API contract, with provider-specific tool configuration, citation extraction, and bounded retries (`core/agent/providers/retries.py`).
- Added `core/agent/local_runtime/` (`contract.py`, `coordinator.py`, `registry.py`): the coordinator owns model switching, resource-gate evaluation, idle-unload scheduling, and cross-provider activity tracking; backends register through a provider registry and implement `LocalRuntimeBackend`.
- Refactored `core/agent/providers/ollama_lifecycle.py` to implement the `LocalRuntimeBackend` protocol, decoupling Ollama model lifecycle from the coordinator and agent loop.
- Added `core/agent/tool_catalog.py`, `core/agent/tool_selection.py`, `core/agent/tool_policies.py`, and `core/agent/tool_profiles.py` as the layered tool-selection architecture: catalog → policy intersection → profile filtering → schema projection → preflight estimation.
- Added `core/agent/pricing.py` with a versioned pricing registry, `ModelTokenRates`, `HostedToolRate`, and `estimate_inference_cost()`; the agent loop aggregates per-turn usage into a response-level `CostEstimate` with completeness tracking.
- Added `core/agent/sandbox_context.py` for Acinonyx's masked development briefing context with a personal-data allowlist.
- Replaced `core/api/routers/assistant.py` and `core/api/assistant.py` with `core/api/routers/cortex.py` and `core/api/cortex.py`, consolidating Agent queries, catalog, tool profiles, local model lifecycle, and cloud verification into a single Cortex router.
- Extended `core/agent/loop.py` with unified tool selection, per-turn usage aggregation, cost accumulation, provider tool-event collection, and effort-level threading through provider calls.
- Extended `core/settings/normalize.py` with migration normalizers from schema versions 5 through 13, covering Agent key migration from legacy profile names, llama.cpp settings hydration, tool profile persistence, market/football patchability, and effort/context-window defaults.
- Removed `core/agent/local_commands.py`, `core/api/routers/assistant.py`, `core/api/assistant.py`, `frontend/src/components/ConsoleTray.tsx`, `frontend/src/components/CloudProfileSelector.tsx`, `frontend/src/components/LocalCommandSelector.tsx`, `frontend/src/hooks/useApexAssistant.ts`, `frontend/src/hooks/useLocalCommands.ts`, `frontend/src/lib/consoleActivity.ts`, and `scripts/smoke_comet_thinking.py`.

### API Changes

- Added `POST /api/v1/cortex/query`, replacing `POST /api/v1/agent/query` as the primary Agent execution endpoint; the request now requires an `agent` key (Agent identity), accepts optional `effort`, `tool_scope` (profile ID), `selected_tools` (explicit tool list), and `context_alias` (llama.cpp context window); the response includes `usage`, `cost`, `citations`, `tool_events`, `resolved_model`, and enriched `tool_outputs` with trace origin.
- Added `GET /api/v1/agents`, returning `AgentStatus` for all visible Agents with runtime, provider, tier, stability, capability tags, availability status, verification state, credential diagnostics, and local model state.
- Added `POST /api/v1/agents/{agent_key}/verify` for non-inference cloud credential and model-access verification.
- Added `GET /api/v1/cortex/tool-catalog?agent=<key>`, returning the resolved tool catalog for one Agent with grouped families, per-tool metadata (description, risk, origin, token estimate, availability, failure reasons), provider-hosted tools, and MCP server groups.
- Added `POST /api/v1/cortex/tool-preflight`, returning estimated prompt token impact for a given Agent and tool selection.
- Added `GET /api/v1/cortex/tool-profiles`, `POST /api/v1/cortex/tool-profiles`, `PATCH /api/v1/cortex/tool-profiles/{profile_id}`, `DELETE /api/v1/cortex/tool-profiles/{profile_id}`, and `POST /api/v1/cortex/tool-profiles/default` for custom tool profile CRUD and per-Agent default assignment.
- Added `POST /api/v1/cortex/local-model/load` for pre-warming a specific local Agent model through the coordinator.
- Moved `POST /api/v1/cortex/local-model/unload` to the Cortex router namespace; legacy `POST /api/v1/local-model/unload` and `POST /api/v1/agent/local/unload` remain as compatibility aliases.
- Added `GET /api/v1/llama-cpp/status` returning llama.cpp server state, ownership, loaded models, and installed model list; added `POST /api/v1/llama-cpp/start` and `POST /api/v1/llama-cpp/stop` for managed-server lifecycle control.
- Extended `PATCH /api/v1/settings` with `market.symbols`, `football.teams`, `llama_cpp.*`, `cortex.default_agent`, `cortex.default_cloud_effort`, `cortex.local_context_windows`, and `tool_profiles.*` patchable groups.
- Bumped the settings contract from schema version 5 to 13; `GET /api/v1/settings` now also returns `cortex`, `llama_cpp`, and `tool_profiles` sections alongside existing domains.
- Added `OPENAI_API_KEY`, `XAI_API_KEY`, `GEMINI_SANDBOX_API_KEY`, and `LLAMA_CPP_API_KEY` to `.env.example`; removed `MARKET_SYMBOLS` and `ENABLE_STARTUP_GATE`; commented all machine-specific placeholder values.

### Frontend Changes

- Replaced `ConsoleTray.tsx` and `CloudProfileSelector.tsx` with `CortexWorkspace.tsx`, `AgentSelector.tsx`, `ToolsSelector.tsx`, and `HomeCommandRail.tsx`; replaced `useApexAssistant.ts` and `useLocalCommands.ts` with `useCortex.ts`.
- Added `ToolsSelector.tsx` with grouped tool families, per-tool toggles with token estimates, search filtering, tool profile selection and management (save, duplicate, rename, delete, restore, set default), and collapsible MCP server groups.
- Added `AgentSelector.tsx` with cloud/local runtime sections, live availability gating, credential status indicators, effort-level controls, context-window selector for llama.cpp Agents, and DEV_MODE badge.
- Added `useCortex.ts` as the unified Cortex state manager covering Agent selection, tool catalog polling, tool selection, tool preflight, tool profile management, prompt drafting, query submission, history, and session lifecycle.
- Added `useToolCatalog.ts` and `useToolPreflight.ts` hooks for catalog polling and preflight estimation with debounced updates.
- Added `useLlamaCppStatus.ts` hook for llama.cpp server status polling and `AgentMark.tsx` for inline Agent identity badges.
- Added `HomeCommandRail.tsx` (replacing ConsoleTray-era inline controls) with compact Start APEX, Start with Briefing, and Generate Briefing actions.
- Extended `SettingsPanel.tsx` with llama.cpp server controls, market symbol and football team list editors (`SettingsListEditors.tsx`), Agent default and effort selectors, and context-window configuration.
- Extended `SystemDiagnostics.tsx` with llama.cpp server status, cost summary display, and enriched Agent-level synthesis metadata.
- Renamed `AssistantToolCards.tsx` to `CortexToolCards.tsx`; added rendering for cost estimates, citations, and provider tool events.
- Added `logoVisualState.ts` and `logoVisualState.test.ts` for independent shell and atmosphere visual state derivation.
- Extended `types/telemetry.ts` with `AgentKey`, `AgentStatus`, `ToolCatalog`, `ToolCatalogGroup`, `ToolCatalogTool`, `ToolPreflightEstimate`, `ToolProfileMetadata`, `CostEstimate`, `TokenUsage`, `Citation`, `LocalContextUsage`, `LocalReasoningMode`, `CloudEffort`, and `LlamaCppServerStatus` types.
- Extended `lib/settings.ts` with Agent, llama.cpp, tool profile, market, and football parsing, diffing, and patch helpers; added `lib/agents.ts` for Agent display utilities and `lib/agentDisplay.ts` for identifier formatting.
- Added regression coverage across `App.test.tsx`, `CortexSubmission.integration.test.tsx`, `CortexWorkspace.test.tsx`, `AgentSelector.test.tsx`, `ToolsSelector.test.tsx`, `HomeCommandRail.test.tsx`, `useCortex.test.tsx`, `useToolCatalog.test.tsx`, `useToolPreflight.test.tsx`, and `usePreflight.test.tsx`.

### Documentation Updates

- Added `docs/identity-and-naming.md` as the canonical reference for APEX product vocabulary, Agent taxonomy, naming rationale, and logo meaning; all ten Agents are documented with identity, provider, description, and visibility.
- Replaced stale screenshot assets with `apex-home.png`, `apex-standby.png`, `apex-cortex.png`, and `apex-logo.png`.
- Added Mermaid architecture diagrams to `docs/architecture.md`, `docs/configuration.md`, `docs/privacy.md`, and `docs/identity-and-naming.md`.
- Documented the Apex Agent catalog, federated provider model, inference cost tracking, tool catalog and selection system, tool profiles, llama.cpp provider and managed-server lifecycle, and local runtime coordinator in `docs/api.md` and `docs/architecture.md`.
- Updated `docs/configuration.md` and `docs/getting-started.md` for the multi-provider credential model, llama.cpp setup, Agent selection, and runtime-editable market/football settings.
- Updated `docs/privacy.md` for multi-provider data handling, llama.cpp local execution boundary, and tool-profile persistence.
- Updated `docs/decisions.md` with records covering Agent identity design, provider federation, tool-selection architecture, effort-level mapping, and local runtime coordinator rationale.
- Updated `docs/design-system.md` with Cortex Workspace, tool selector, Agent selector, and Home Command Rail conventions.
- Updated `README.md` and `frontend/README.md` for the Apex Agents model, Cortex Workspace, and multi-provider setup.
- Marked v1.19.0 Complete and added planned v1.19.1, v1.20.0, and long-range milestones through v2.2.0 in `docs/roadmap.md`.

---

## v1.18.0 - Cortex: MCP Client Foundation & Read-Only Integrations

**Released:** August 1, 2026

This release gives APEX a provider-neutral capability layer and its first external tool integrations. A `CapabilityDescriptor` registry replaces direct callable dispatch for every assistant tool, an MCP client runtime built on FastMCP connects to configured Model Context Protocol servers at startup, and read-only pilot presets for GitHub, Brave Search, and Alpha Vantage ship disabled by default behind a Settings-panel toggle. The assistant gains read-only Gmail search/message tools and a read-only Microsoft To Do connector via device-code OAuth, calendar telemetry now covers a full seven-day HUD horizon, and a new local command scopes subsystem bounds Ollama-based turns to a declared tool bundle to keep 4K-context local profiles within their prompt budget. Football telemetry becomes configurable to any followed teams, and the documentation set was restructured into focused onboarding, configuration, architecture, API, and privacy guides with an automated consistency checker.

---

### What's New

- Added a provider-neutral capability registry (`core/agent/capabilities.py`) with `CapabilityDescriptor` schemas, risk classes, origin metadata, and a `CapabilityErrorCategory` error taxonomy; all native assistant tools are now registered as capabilities instead of plain callables, and Gemini/Ollama tool schemas are derived from the descriptors.
- Added an external MCP client runtime (`core/mcp/`) backed by FastMCP: when `mcp.enabled` is `true`, APEX connects to configured servers over HTTP or stdio transport at startup, discovers tools, and registers allowlisted tools into the capability registry; offline or unauthenticated servers degrade to `degraded`/`authentication-required` status without blocking API readiness.
- Added disabled-by-default MCP provider pilot presets for GitHub (read-only), Brave Search, and Alpha Vantage, with per-tool argument bounds, output-size caps, and structured result cards (`AssistantToolCards.tsx`) for search, repository, issue/PR, and financial-data results.
- Added a Settings-panel MCP section (`McpSettingsSection.tsx`) with a master toggle and per-provider switches, live server status polling (`useMcpStatus`), and a `reconfigure()` path on `MCPClientManager` that reconciles connections after a settings patch without a restart.
- Added two read-only Gmail assistant tools, `search_gmail` and `get_gmail_message`, reusing the existing `gmail.readonly` OAuth scope; message bodies are capped at 12,000 characters, HTML-only bodies are converted to inert text, and attachments/raw MIME are excluded.
- Added a read-only Microsoft To Do integration: `MicrosoftAuthService` performs the OAuth 2.0 device-authorization flow with encrypted token-cache persistence, `MicrosoftTodoClient` reads task lists and tasks via Microsoft Graph, and a Settings section exposes connect/disconnect controls and device-code display; a `list_microsoft_todo_tasks` assistant tool and `/todo`/`/todo-status` local commands round out the read path. Gated entirely by the presence of `MICROSOFT_TODO_CLIENT_ID` in `.env`; task creation and mutation are out of scope.
- Extended calendar telemetry to a full seven-day HUD horizon (previously a shorter display window) while keeping the assistant's independent calendar lookback configurable up to 14 days.
- Added local command scopes (`core/agent/local_commands.py`): a registry of pre-declared tool bundles that confine Ollama-based agent turns to a fixed set of capabilities, plus a dedicated tool-free final-answer turn for both local and cloud agents and context-window budget trimming (oldest complete interaction pairs dropped first) for the Ollama provider. Exposed in the HUD via a `LocalCommandSelector` dropdown in the console tray.
- Made followed football teams configurable via a `football.teams` array in `config.json` (one to three football-data.org team IDs/names, replacing the previous single-team FC Barcelona connector); football telemetry now fetches each team's next fixture with a six-hour file cache, and the briefing receives only the earliest fixture within the next seven days.
- Restructured project documentation into `docs/getting-started.md` and `docs/configuration.md`, trimmed `README.md`, `docs/api.md`, and `docs/architecture.md` for scannability, and added `scripts/check_docs.py` with `tests/test_documentation.py` to validate documentation links, headings, and versioned contract references in CI.
- Raised the assistant tool-calling loop ceiling (`gemini.agent_max_turns` 3→6, `gemini.agent_max_tool_calls` 4→10) to accommodate multi-tool MCP and Gmail/To Do workflows.

### Architecture Changes

- Registered all native assistant tools (`get_weather_forecast`, `fetch_crypto_price`, `get_sports_schedule`, `search_financial_news`, `get_user_briefing_preferences`, `update_user_briefing_preferences`, `search_gmail`, `get_gmail_message`, `list_microsoft_todo_tasks`) in the capability registry; `run_agent_loop` now invokes tools through the registry and filters `tool_outputs` by each descriptor's `expose_to_client_display` flag before serializing to the client.
- Added `core/mcp/` (`manager.py`, `config.py`, `models.py`, `__init__.py`): `MCPClientManager` is owned by the FastAPI lifespan, bridges synchronous capability invocations onto the application event loop via `asyncio.run_coroutine_threadsafe`, closes sessions and stdio subprocesses on shutdown, and unregisters imported capabilities cleanly; credentials are referenced only by environment-variable name and never persisted to config.
- Hardened the capability registry with an `asyncio.Lock` guard over all registry mutations and added `unregister_capability()`/`unregister_capabilities_by_origin()` for MCP lifecycle cleanup; imported MCP capabilities must carry an explicit local risk classification.
- Added `core/agent/tool_schemas.py` for canonical compact JSON-schema tool-input definitions shared across native and local-command tool bundles, and `core/agent/prompting.py` for local system-instruction construction and final-answer-phase injection.
- Added `clients/gmail_client.py` search/message functions, `clients/microsoft_auth.py`, `clients/microsoft_todo_client.py`, and `clients/microsoft_todo_models.py` as new client modules; `clients/sports_client.py` was reworked from a single hardcoded team to a multi-team, per-team-cache football fixture engine.
- Extended `core/settings/` with an `McpSettingsPatch` schema restricting the public settings surface to `mcp.enabled` and `mcp.servers.<name>.enabled` (custom server URLs and auth tokens remain local-config-only), read-only `football.teams` exposure in the resolved settings snapshot, and bumped the settings contract from schema version 3 to version 5 (4 for MCP controls, 5 for football read-only exposure).
- Added `frontend/src/lib/mcpProviders.ts` (static MCP provider metadata registry), `frontend/src/lib/footballTelemetry.ts`, `frontend/src/lib/calendarTelemetry.ts`, and `frontend/src/components/SettingsControls.tsx` (shared toggle/select primitives), reducing duplicated inline control logic in `SettingsPanel.tsx`.

### API Changes

- Added `GET /api/v1/mcp/status`, returning sanitized per-server MCP connection diagnostics; no authentication is required and no secrets are exposed.
- Added `GET /api/v1/microsoft-todo/status`, `POST /api/v1/microsoft-todo/auth/start`, and `DELETE /api/v1/microsoft-todo/auth`, backed by new `MicrosoftTodoStatusResponse` and `MicrosoftTodoAuthorizationResponse` models.
- Added an `/assistant/local-commands` read-only endpoint listing available local command scopes; extended `AgentQueryRequest` with an optional, backward-compatible `tool_scope` field.
- Extended `PATCH /api/v1/settings` to accept an optional `mcp` key restricted to enable/disable fields (out-of-scope fields return `422`); the endpoint now triggers `MCPClientManager.reconfigure()` after a successful persist and returns `500` without reconciling if persistence fails.
- Bumped the settings contract to schema version 5; `GET /api/v1/settings` now also returns read-only `football.teams` alongside `features`, `modules`, `assistant`, `briefing`, `voice`, and `mcp`.

### Frontend Changes

- Added `AssistantToolCards.tsx` renderers for Gmail search/message results, Microsoft To Do task lists, and MCP provider tool output (GitHub, Brave Search, Alpha Vantage).
- Added `McpSettingsSection.tsx`, `MicrosoftTodoSettingsSection.tsx`, `SettingsControls.tsx`, and `LocalCommandSelector.tsx` components, and `useMcpStatus.ts`, `useMicrosoftTodoStatus.ts`, and `useLocalCommands.ts` hooks.
- Added `FootballFixtureList.tsx` and `CalendarEventList.tsx` components with dedicated `footballTelemetry.ts`/`calendarTelemetry.ts` parsing helpers, replacing inline schedule rendering in `App.tsx`.
- Wired the local command selector into `AskApexBar.tsx` and `ConsoleTray.tsx`; extended `useApexAssistant.ts` and `settings.ts` for MCP/To Do patch helpers.
- Added regression coverage across `AskApexBar.test.tsx`, `AssistantToolCards.test.tsx`, `CalendarEventList.test.tsx`, `FootballFixtureList.test.tsx`, `MicrosoftTodoFeatures.test.tsx`, and `SettingsPanel.test.tsx`.

### Documentation Updates

- Added `docs/getting-started.md` and `docs/configuration.md`, splitting onboarding and configuration reference content out of `README.md`, `docs/api.md`, and `docs/architecture.md`; substantially trimmed all three for scannability.
- Added `scripts/check_docs.py` and `tests/test_documentation.py`, an automated checker that validates documentation links, heading anchors, and versioned API/schema references against the current codebase.
- Documented the capability registry, MCP client runtime and provider presets, local command scopes, Gmail search/message tools, Microsoft To Do connector, configurable football telemetry, and the seven-day calendar horizon in `docs/api.md`, `docs/architecture.md`, `docs/privacy.md`, and `docs/design-system.md`.
- Marked v1.18.0 Complete and updated the v1.20.0 objective in `docs/roadmap.md`.

---

## v1.17.0 - Runtime Hardening & Decoupling

**Released:** July 22, 2026

This release rebuilds APEX's foundations and separates its runtime paths. Python dependency management moves to a locked `uv`/`pyproject.toml` setup, `core/api.py` is split into a structured `core/api/` package, and prose-based health inference is replaced with typed connector scoring (`sync_health_score`). Activation, telemetry collection, assistant availability, briefing synthesis, and voice delivery now run independently instead of behind a single four-stage pipeline: the HUD opens into an Overview that can refresh telemetry, ask the assistant, and generate a briefing in any order. Briefing synthesis gains five explicit modes (Comet, Lynx, Acinonyx, Neofelis, Structured Digest) and Off/Manual/Automatic voice delivery, the operational gate becomes advisory preflight instead of a hard Wi-Fi/power blocker, and persistence, health, and launcher reliability are hardened with transactional SQLite writes, UTC timestamps, and dedicated liveness/readiness probes.

---

### What's New

- Added a process-local telemetry snapshot service (`core/telemetry`) with independent full and per-connector refresh, freshness tracking, and stale-on-failure retention, exposed via `GET`/`POST /api/v1/telemetry` and wired into typed HUD wing cards with Refresh All and per-connector refresh.
- Replaced the hard Wi-Fi/power/cooldown gate with advisory `POST /api/v1/preflight`, returning stable warning and blocker codes for configured-network mismatch, battery use, rapid refreshes, cloud disclosure, credentials, and local-model resource contention; hard blockers remain reserved for conditions that would prevent an operation from running correctly.
- Reworked the HUD into an independently activated Overview: Start APEX and Start with Briefing replace the single synthesis trigger, Ask APEX is available on activation without clearing sessions, and Insights gains a Generate Briefing action from live telemetry.
- Added five explicit briefing modes. Comet (Gemini, default), Lynx, Acinonyx, and Neofelis (local Ollama profiles), and Structured Digest (deterministic, model-free). Selectable from a global header control and via `POST /api/v1/trigger` mode override or the new `POST /api/v1/briefings/generate` snapshot-based endpoint.
- Added Off/Manual/Automatic voice delivery modes (`voice.mode`) with a dedicated `POST /api/v1/voice/speak` endpoint, a Speak/Replay icon action on the Briefing tab, and automatic delivery wired through the briefing pipeline.
- Replaced prose-based confidence inference with typed `ConnectorResult` scoring and an equal-weight `sync_health_score`, surfaced through `connector_health` rows in the digest and a Sync Health popup in the status footer; `confidence_score` and `failed_connectors` remain as compatibility fields.
- Added `GET /api/v1/health/live` and `GET /api/v1/health/ready` probes, used by the launcher for startup readiness instead of the compatibility `GET /` route; readiness checks the runtime settings store and a lightweight SQLite query without calling optional external providers.
- Updated Gemini model profiles to the 3.x generation (Comet/Nova/Pulsar → `gemini-3.5-flash-lite`/`gemini-3.5-flash`/`gemini-3.6-flash`, all marked stable) and removed `default_temperature`/`description` from the Gemini profile schema, since the provider now omits temperature and relies on native defaults.
- Added locked Python dependency management with `uv` and `pyproject.toml`, pinning to Python `3.14.*` and removing the legacy `requirements.txt`.

### Architecture Changes

- Split the monolithic `core/api.py` into a structured `core/api/` service package (models, app initialization, state, and routers), preserving legacy imports through `core/api/__init__.py` and OpenAPI operation IDs for client compatibility.
- Added `core/telemetry/` for independent snapshot collection, merge, and per-connector freshness evaluation, decoupled from briefing orchestration.
- Extended `SynthesisRouter` and `core/synthesis/` with explicit `BriefingMode` routing (Comet/Lynx/Acinonyx/Neofelis/Structured Digest), mapping legacy `cloud`/`local`/`raw` strategy values to Comet/Acinonyx/Structured Digest compatibility aliases.
- Made SQLite writes transactional with timezone-aware UTC timestamps on new rows, while preserving read compatibility with legacy timezone-naive timestamps.
- Propagated a `run_id` through pipeline status, worker threads, persisted briefing metadata, and log context for cross-component correlation.
- Replaced operational `print` statements with module loggers, sanitized assistant/tool failure messages, and classified briefing history quality (`valid`/`legacy`/`malformed`/`zero_health`) with malformed rows logged by ID and category only, never by content.
- Hardened launcher readiness probing, startup rollback, and post-start failure cleanup; added a GitHub Actions Windows CI workflow and API characterization tests guarding public contracts.
- Generified the `AgentProvider` protocol with a `TypeVar`, added Ollama status `busy` for local profiles held by briefing synthesis, and repaired duplicate lines from a prior merge in `loop.py`.

### API Changes

- Added `GET /api/v1/health/live` and `GET /api/v1/health/ready`, `POST /api/v1/telemetry` (per-connector refresh) and `GET /api/v1/telemetry`, `POST /api/v1/preflight`, `POST /api/v1/briefings/generate`, and `POST /api/v1/voice/speak`.
- Bumped the settings contract to schema version 3, adding `briefing.default_mode` and `voice.mode` to the patchable settings surface.
- Extended `POST /api/v1/trigger` with an optional mode override; it now force-refreshes the telemetry snapshot, synthesizes with the requested or configured default mode, and only persists/speaks per production/voice-mode rules, while remaining a supported full-pipeline compatibility route.
- Extended `RuntimeMetadata` with `run_id`, `briefing_mode`, `snapshot_id`, and `spoken`; extended `DigestPayload` with `sync_health_score` and `connector_health`; extended `BriefingHistoryRecord` with `metadata` and `digest_status`.
- Removed the assistant's implicit HUD-context injection from the most recent persisted briefing; `POST /api/v1/assistant/query` now requires explicit `briefing_id`/`snapshot_id` to attach sanitized, bounded HUD context.

### Frontend Changes

- Split activation, preflight, telemetry refresh, and briefing pipeline logic into focused hooks (`useAppActivation`, `usePreflight`, `useTelemetrySnapshot`, `useBriefingPipeline`, `useVoiceDelivery`).
- Added `BriefingControls.tsx` (mode selector, Synthesize/Refresh All, Speak/Replay), `PreflightDialog.tsx`, and `StandbyActions.tsx` (Start APEX / Start with Briefing).
- Added `attentionTier.ts`, `moduleTelemetry.ts`, and `weatherTelemetry.ts` typed telemetry helpers, and extended `useApexData.ts`/`useApexAssistant.ts` for the independent activation/telemetry/briefing model.
- Added regression coverage for the independent overview backend paths, briefing controls, voice delivery, and telemetry hooks.

### Documentation Updates

- Added `docs/privacy.md` covering the local trust boundary, briefing/assistant data handling, persistence, credentials, and logging.
- Documented independent runtime paths, process-local telemetry, advisory preflight, liveness/readiness probes, UTC timestamp compatibility, and the model-synthesis/briefing-mode rationale in `docs/decisions.md`.
- Updated `docs/api.md` and `docs/architecture.md` for the health probes, telemetry/preflight/voice endpoints, schema version 3, Sync Health scoring, and the `core/api/` package layout; updated `docs/design-system.md` with briefing/voice control conventions.
- Updated `README.md` for the advisory preflight model, Sync Health scoring, locked `uv` dependency management, and the loopback-only trust boundary; marked v1.17.0 complete in `docs/roadmap.md` under Runtime Hardening & Decoupling.

---

## v1.16.0 - Command Console & Runtime Control Deck

**Released:** July 12, 2026

This release adds a runtime settings layer that lets operators edit assistant, briefing, market, and sports configuration from a HUD panel without restarting the process. Patches persist to `config.local.json` as a transactional overlay on `config.json`, are validated against strict typed models, and take effect on the next read of the affected snapshot. It also separates the assistant's own local-model loading indicator from the briefing pipeline's loading state and establishes the frontend's first unit-test suite.

---

### What's New

- Added a runtime settings HUD panel opened from the diagnostics header, editing assistant enablement/profile, briefing cadence, market symbols/polling, and sports submodules; only dirty fields are submitted on Save.
- Exposed `GET /api/v1/settings` and `PATCH /api/v1/settings` backed by a thread-safe `RuntimeSettingsStore` that loads `config.json`, overlays `config.local.json`, and persists patches atomically.
- Wired live runtime settings into the briefing, assistant, and voice paths so boot-config-editable fields are read from the store instead of static `config.json` values.
- Added live Market connector settings (symbols, polling interval) to the settings panel and normalized settings contracts to schema version 2.
- Separated the assistant's own local-model loading animation from the briefing pipeline's loading state so the two no longer visually conflict on the console tray and logo.
- Styled native settings `<select>` elements for the dark HUD glass surfaces.
- Added a Vitest/jsdom frontend unit-test foundation with coverage for settings utilities, the settings editor hook, and key components (`SettingsPanel`, `ConsoleTray`, `MarketTickerCard`).
- Renamed `ask_apex.default_cloud_profile` to `ask_apex.default_profile` in `config.json` (with legacy-key normalization) and added `market` to the README configuration feature block.

### Architecture Changes

- Added `core/settings/` (`models.py`, `normalize.py`, `store.py`, `__init__.py`): typed `*Settings` snapshots, strict `*Patch` models that reject unknown fields, per-layer normalization with legacy-key compatibility, recursive overlay construction, and atomic persistence (temp file + `os.replace()` with retry/backoff on Windows `PermissionError`, rollback on permanent failure).
- Added `config.local.json` to `.gitignore` as the untracked runtime-overlay file.
- Added `useSettingsEditor` and `useFocusTrap` frontend hooks and a `settings.ts` client library for fetching, diffing, and patching runtime settings.
- Added `frontend/src/lib/consoleActivity.ts` to centralize assistant-vs-briefing loading-state derivation previously inlined in `ConsoleTray`.

### API Changes

- Added `GET /api/v1/settings`, returning the current resolved settings snapshot across assistant, briefing, market, and sports domains.
- Added `PATCH /api/v1/settings`, accepting partial patches per domain, validating against strict typed models, and persisting only dirty fields to `config.local.json`.
- Bumped the settings contract to schema version 2.

### Frontend Changes

- Added `SettingsPanel.tsx` as a fixed portal dialog with focus trapping, effective-timing labels, and preservation of inactive Sports submodules across edits.
- Added `useSettingsEditor.ts` and `useFocusTrap.ts` hooks; extended `useApexData.ts` and `useMarketData.ts` to expose live settings and polling control.
- Added a Vitest configuration (`frontend/vite.config.ts`, `frontend/src/test/setup.ts`) and `npm test` script; added test fixtures under `frontend/src/test/settingsFixtures.ts`.

### Documentation Updates

- Documented the settings API contracts, schema version 2, and Market timing/animation ownership in `docs/api.md`, `docs/architecture.md`, and `docs/decisions.md`.
- Documented the HUD settings panel and `config.local.json` overlay file in `README.md`.
- Removed `v1.16.0` from the Cortex initiative.

---

## v1.15.1 - Gemini Client GC Fix & Console Diagnostics

**Released:** July 11, 2026

This release fixes a critical runtime exception in the Gemini briefing synthesis router when running in production mode, ensuring the client instance is not garbage collected mid-request. It also introduces logging for synthesis exceptions to provide console visibility during fallback events.

---

### What's New

- Added standard Python logging to the synthesis module to expose exceptions to the operator terminal when the cloud pipeline fails.

### Bug Fixes

- Resolved a `RuntimeError: Cannot send a request, as the client has been closed` issue in `_gemini` by keeping a local reference to `genai.Client` and preventing premature garbage collection under Python 3.14.

---

## v1.15.0 - Synthesis Routing and Profile Tuning

**Released:** July 11, 2026

This release extracts briefing synthesis into a provider-neutral router with cloud Gemini, local Ollama, and deterministic raw fallback paths; exposes live and resolved synthesis state in the HUD; adds profile-bound Gemini thinking levels; and renames the synthesis strategy contract from `llm`/`slm` to `cloud`/`local`. Local-model unload controls move under the APEX logo, Neofelis is promoted to stable, and the agent instruction stack is rebuilt around `AGENTS.md`, scoped guidance, and on-demand skills.

---

### What's New

- Introduced a `core/synthesis/` package with `SynthesisRouter` that routes briefing generation across `cloud` (Gemini → optional local → raw), `local` (Ollama → raw), and `raw` (deterministic offline) strategies.
- Enabled local Ollama briefing synthesis through the same provider, execution lock, model profiles, resource gates, and idle lifecycle used by the assistant, with bounded Lynx warmup and grace-second timeouts.
- Added a `SynthesisPill` in `SystemDiagnostics` showing the resolved provider and profile, with a tooltip for fallback reasons.
- Extracted `LocalModelControl` from `ConsoleTray` so idle countdown and manual unload sit beneath the APEX logo instead of inside the console tray.
- Added profile-bound Gemini thinking levels: Comet `minimal`, Nova `low`, Pulsar `medium`; briefing cloud synthesis uses `minimal`.
- Renamed `DEV_AI_SYNTHESIS` values from `llm`/`slm` to `cloud`/`local` across backend, frontend, tests, and docs, with deprecation shims that map the old values and log a warning.
- Promoted Neofelis (`qwen3:8b`) from `preview` to `stable` and renamed its tier from `heavy` to `capable`.
- Replaced the nine-persona agent rule set with `AGENTS.md`, shared scoped guidance under `docs/agent-guidance/`, on-demand skills under `.agents/skills/`, and `docs/design-system.md`.

### Architecture Changes

- Moved synthesis out of the monolithic `core/brain.py` path into `SynthesisRouter.synthesize`, with `compact_payload`, `parse_model_output`, and `deterministic_fallback` in a dedicated formatting module (2 000-byte local input cap; email, news, and speech-prefix content stripped from the local path).
- Added a `synthesis` config block (`gemini_system_prompt`, `ollama_system_prompt`, `local_primary_grace_seconds`, `local_fallback_grace_seconds`); preserved `system_prompt` as a compatibility alias for the Gemini synthesis prompt.
- Added `metadata_json` to the `briefings` table with an `ALTER TABLE` migration guard; briefing history now returns persisted synthesis metadata.
- Added `fetch_sports_snapshot()` returning the structured F1 map alongside the legacy report string; `fetch_sports_data()` remains as a compatibility façade.
- Raised the `google-genai` floor to `>=1.56.0` for thinking-level support.
- Collapsed dual editor persona rules into thin glob pointers; Cursor loads `AGENTS.md` as always-on repository instructions.

### API Changes

- Extended config and briefing `metadata` with `synthesis_strategy`, `synthesis_provider`, `synthesis_profile`, `synthesis_fallback_reason`, `synthesis_warmup_ms`, and `synthesis_generation_ms`.
- Extended `GET /api/v1/status` with a live `synthesis` object (`phase`, `provider`, `profile`, `loading`, `fallback_reason`).
- Extended `GET /api/v1/agent/profiles` with optional `thinking_level` (`minimal` | `low` | `medium` | `high` for Gemini; `null` for Ollama).
- Added `POST /api/v1/local-model/unload` as the provider-neutral manual unload route; `POST /api/v1/agent/local/unload` remains as a compatibility alias.
- `DEV_AI_SYNTHESIS` accepted values are now `raw`, `local`, and `cloud` (legacy `llm`/`slm` still accepted with a deprecation warning).

### Frontend Changes

- Added `LocalModelControl.tsx` and `SynthesisPill` (in `SystemDiagnostics.tsx`); removed the console-tray `ActiveLocalModelPanel`.
- Extended telemetry types and `useApexData` to parse synthesis strategy, provider, profile, fallback reason, and live pipeline synthesis phase.
- Updated `SynthesisStrategy` from `'llm' | 'slm' | ...` to `'cloud' | 'local' | ...` and renamed the stage-4 attention label to "AI synthesis".

### Documentation Updates

- Documented the synthesis config block, routing metadata fields, thinking levels, and local-model unload alias in `docs/api.md`, `docs/architecture.md`, and `README.md`.
- Rewrote the multi-tier synthesis fallback section in `docs/decisions.md` for the implemented `cloud` / `local` / `raw` routes; marked local Ollama briefing synthesis as implemented.
- Marked roadmap `v1.15.0` Complete and recorded the agent-instruction stack change in `docs/decisions.md`.
- Added `AGENTS.md`, `docs/agent-guidance/*`, `docs/design-system.md`, `docs/agent-handoffs/template.md`, and six `.agents/skills/*/SKILL.md` files.

---

## v1.14.0 - Central Command Atmosphere

**Released:** July 9, 2026

This release replaces the separate `AssistantDrawer` and `BriefingPanel` surfaces with a single `ConsoleTray` panel, overhauls the HUD glass design system, introduces a live EOD market ticker backed by Alpha Vantage, and adds structured tool output cards to assistant responses. Layout containment, typography, and responsive breakpoints were reworked across the entire HUD. Local Ollama profiles Lynx and Acinonyx were promoted from preview to stable.

---

### What's New

- Replaced `AssistantDrawer` and `BriefingPanel` with a unified `CentralCommandPanel` (later renamed `ConsoleTray`) combining assistant chat and briefing content behind tabbed navigation.
- Added a market data pipeline backed by Alpha Vantage: a file-cached aggregator with per-symbol TTL, cooldown handling, and a demo-mode simulation path when no API key is present.
- Exposed market data via `GET /api/v1/market` and added a `MarketTickerCard` component with sparkline trend rendering and a `useMarketData` polling hook.
- Added `tool_outputs` to agent query responses; the agent loop now collects name, status, duration, and output for each dispatched tool on all exit paths, with whitelisting for six displayable tools.
- Introduced `AssistantToolCards` with dedicated renderers for weather, F1, calendar, reminders, and briefing history tool results.
- Added a pipeline-driven attention tier system (`attentionTier.ts`) that controls glass opacity, curtain reveal state, and LED status across all telemetry cards, replacing the previous opacity-based dimming logic.
- Replaced static weather condition icons with animated SVG weather icons; removed the `WEATHER_BORDER_BY_CONDITION` glow/border logic.
- Replaced `VocalOrb` with `VoiceSignalGlyph`, combining pipeline status, thinking state, and speech indication into a single stage-colored glyph.
- Added Exo 2 and Orbitron web fonts applied across HUD typography and card titles.
- Added developer-mode detection end-to-end: backend config field, `useApexData` extraction, and a header subtitle indicator alongside the existing demo-mode badge.
- Merged the F1 schedule into the Events card as a pinned compact row; removed the standalone Next F1 Race card.
- Extended calendar parsing to display multiple upcoming events instead of one truncated entry.
- Split assistant "clear chat" from "reset session" so clearing history no longer closes the assistant panel; auto-switches to the Assistant tab when a query is submitted from the panel footer or suggestion chips.
- Promoted Lynx (`qwen3:1.7b`) and Acinonyx (`qwen3:4b-instruct`) local profiles from `preview` to `stable`.
- Added local model warmup state tracking in the backend (`loading` field on agent profile status); added a rust-orange loading treatment to the logo, voice glyph, and console tray distinct from the assistant-querying state.
- Changed the default agent profile from `nova` to `comet`.

### Architecture Changes

- Locked the dashboard layout to viewport height with scroll containment at the card level; all scrolling is now internal to each panel or card.
- Docked the console tray as a right-rail panel on large desktop viewports; added responsive CSS breakpoints so the layout collapses to auto-height and scrolls on smaller screens.
- Introduced `TelemetryLedState` (`live / stale / loading / error / none`) with glow-mapped CSS classes and ARIA labels; `isCompact` prop on `TelemetryCard` switches between a single-row summary and full card body based on console expansion state.
- Folded the APEX identity pill and sync-health popup into `SystemDiagnostics`; rebuilt `SystemDiagnostics` as a compact horizontal metrics strip.
- Centralized all backend endpoint URLs into `src/lib/api.ts` and extracted the shared prompt chips list into `src/lib/promptChips.ts`, removing duplicated hardcoded strings across hooks and components.
- `clients/market_client.py` added as a standalone file-backed aggregator; `GET /api/v1/market` wired in `core/api.py` with typed response models.
- Removed unused `fetchError` state from `useMarketData`; deduplicated `ConsoleTray` prop wiring in `App.tsx` into a single shared props object.
- Removed the SQLite ledger write from the demo briefing flow.

### API Changes

- Added `GET /api/v1/market`, returning per-symbol price, change, percent change, volume, and sparkline data; supports demo-mode simulation.
- `POST /api/v1/agent/query` response extended with `tool_outputs`: an array of `{name, status, duration_ms, output}` objects for each tool dispatched during the turn.
- `GET /api/v1/agent/profiles` extended with a `loading` boolean field on each profile entry to surface active model warmup state.
- Removed `get_current_weather` from the agent tool registry.
- Added `ALPHA_VANTAGE_API_KEY` and `MARKET_SYMBOLS` to `.env.example`.

### Frontend Changes

- Removed `AssistantDrawer.tsx`, `BriefingPanel.tsx`, `VocalOrb.tsx`, `ReminderTerminal.tsx`, and `App.css`.
- Removed unused static assets (`favicon.svg`, `icons.svg`, `hero.png`, `react.svg`, `vite.svg`) and pruned ~155 lines of dead CSS from `index.css`.
- Added `ConsoleTray.tsx`, `VoiceSignalGlyph.tsx`, `AssistantToolCards.tsx`, `MarketTickerCard.tsx`, and five animated weather icon components under `components/weather/`.
- Added `src/lib/api.ts` and `src/lib/promptChips.ts` as shared constant modules.
- Added HUD chrome token classes: corner brackets, LED status dots, header divider, icon badge, log index prefix, metric bar, and command surface.
- Added `prefers-reduced-motion` block suppressing nebula, shimmer, and lift animations.
- Added `hud-glass-solid` variant and revised existing `hud-glass` blur, opacity, and hover shadow values.

### Documentation Updates

- Expanded `docs/api.md` with `GET /api/v1/market`, agent profile polling, local model unload, and `tool_outputs` field documentation.
- Expanded `docs/architecture.md` with the market data pipeline, `useMarketData` hook, Alpha Vantage config, `DEMO_MODE` simulation details, and updated component structure to reflect removed and added components.
- Added two entries to `docs/decisions.md` clarifying profile stability label semantics by provider.
- Updated `README.md`, `frontend/README.md`, and `docs/roadmap.md` for v1.14.

---

## v1.13.0 - Cortex: Local Ollama Provider

**Released:** July 5, 2026

This release adds a local Ollama inference path to the APEX assistant, alongside the existing cloud Gemini profiles. Local Ollama profiles are introduced as experimental/preview functionality in this release: they are fully wired into the assistant, but runtime quality and latency are hardware-dependent, and model defaults may change as the local inference path is tuned. Three local model tiers (Lynx, Acinonyx, Neofelis) run fully on-device with automatic load/unload, a single-loaded-model policy, idle auto-unload, and per-profile RAM/CPU resource gating. The assistant profile selector and drawer now surface live availability across all six profiles, and the internal "Cortex" naming was formalized as the umbrella term for the assistant initiative.

---

### What's New

- Added an `OllamaProvider` implementing the `AgentProvider` protocol, translating APEX agent messages and tool schemas to and from Ollama's `/api/chat` REST contract, including tool-call argument parsing and `<think>` tag stripping from Qwen model output.
- Added three local model profiles — Lynx (`qwen3:1.7b`, lightweight), Acinonyx (`qwen3:4b-instruct`, balanced), and Neofelis (`qwen3:8b`, heavy) each with independent context window, token ceiling, thread count, timeout, and RAM/CPU resource gate settings.
- Added a local model lifecycle manager: single-loaded-model enforcement, coordinated model switching, idle auto-unload on a background poll loop, and a manual unload endpoint, backed by a shared HTTP session and status snapshot cache.
- Added a non-blocking execution slot for local generations so concurrent requests are rejected instead of queued, and a host resource gate that blocks a *cold* model load when RAM or CPU utilization exceeds the profile's configured threshold. Already-loaded models bypass the gate.
- Added a retry path for local tool-select turns that hit the token ceiling without producing a tool call: the turn regenerates once without tools under the final-answer budget instead of returning truncated prose.
- Added `GET /api/v1/agent/profiles`, returning live availability, active/loaded state, idle-unload countdown, and Ollama runtime details (size, VRAM, processor, context) for all six cloud and local profiles from a 10-second TTL snapshot.
- Added `POST /api/v1/agent/local/unload` for manually evicting the active local model ahead of the idle timer.
- Extended the assistant profile selector with a cloud/local section split, live per-profile availability gating with hover tooltips, and preview-stability badges.
- Added an active local model panel to the assistant drawer showing the loaded model, an idle-unload countdown, and a manual unload button.
- Replaced the hardcoded demo assistant keyword-matching logic with responses loaded from `core/mock/assistant.json`, so demo behavior can be edited without a code change.
- Renamed the FastAPI app title and health check payload from "APEX Nexus" to "APEX API"/"APEX", completing the internal Cortex/Nexus naming cleanup.

### Architecture Changes

- Extended `AgentProvider`, `run_agent_loop`, and the API layer's profile resolution to operate over a union of `GeminiModelProfile` and `OllamaModelProfile`, selecting provider, system prompt, and error messaging based on profile type.
- Added an `AgentModelProfile` union type shared across the agent loop, providers, and API layer in place of the Gemini-only profile type.
- Added `local_agent_system_prompt` as an independent config key from the existing cloud `agent_system_prompt`.
- Added `ollama` config section (`enabled`, `host`, `idle_unload_timeout_minutes`, `manual_unload_enabled`, per-profile `resource_gates`) with bounded parsing and logged fallbacks.
- Added a FastAPI lifespan handler that starts the idle-model background monitor on boot and cancels it cleanly on shutdown.
- Added session history trimming (`_trim_agent_history`) that bounds prompt evaluation cost per session and discards orphaned leading non-user messages after the cut.
- Withheld tool schemas on the final permitted local turn so a bounded local session is forced into a text answer instead of wasting the last turn on an unusable tool call.

### API Changes

- `POST /api/v1/agent/query` — `profile` now accepts three additional local values (`"lynx"`, `"acinonyx"`, `"neofelis"`) alongside the existing cloud values. Local profile requests pass through an admission sequence (execution slot, resource gate, model switch) and can return `429` (busy) or `503` (resource-gated, load failure, or Ollama disabled) in addition to the existing response shapes.
- Added `GET /api/v1/agent/profiles`, returning an `AgentProfileStatus` list with `key`, `display_name`, `provider`, `tier`, `stability`, `status`, `active`, `reason`, `idle_unload_remaining_seconds`, and `loaded_model`.
- Added `POST /api/v1/agent/local/unload`, returning `LocalUnloadResponse`; can return `403` (disabled), `409` (generation in progress), or `503` (unload failure).
- Added `AgentProfileStatus`, `LocalLoadedModelStatus`, and `LocalUnloadResponse` Pydantic models, and a `ProfileAvailabilityStatus` literal union (`available`, `disabled`, `ollama_unreachable`, `model_not_installed`, `insufficient_ram`, `cpu_overloaded`).

### Frontend Changes

- Extended `telemetry.ts` with `AssistantProfile`, `ProfileAvailabilityStatus`, `ProfileStability`, `AgentProfileStatus`, and `LoadedOllamaModelStatus` types, replacing the cloud-only `AgentCloudProfile` usage across the assistant surface.
- `CloudProfileSelector.tsx` now renders a two-section (cloud/local) dropdown with live gating, tooltips, and preview badges driven by the polled profile status list.
- `useApexAssistant.ts` gained a self-scheduling poll of `GET /api/v1/agent/profiles` (paused while a query is in flight or the tab is hidden) and an `unloadLocalModel()` action.
- `AssistantDrawer.tsx` gained an `ActiveLocalModelPanel` showing the loaded model, idle-unload countdown, and manual unload control.

### Documentation Updates

- Updated `README.md`, `frontend/README.md`, `docs/api.md`, and `docs/architecture.md` to document the local Ollama provider, its profiles, lifecycle behavior, and the two new API endpoints.
- Added the Cortex initiative framing to `docs/roadmap.md`, marked v1.13.0 as in progress, and renamed the milestone from "Local Ollama Agentic Tool Calling" to "Cortex: Local Ollama Provider".
- Reorganized `docs/decisions.md` into topic sections and added local inference decision records covering profile naming, model tiering, and the distinction between the assistant's Ollama integration and the still-unimplemented `DEV_AI_SYNTHESIS=slm` briefing path.

---

## v1.12.0 - Cloud Gemini Agentic Tool Calling

**Released:** July 2, 2026

This release adds a Gemini-backed conversational assistant to APEX. A bounded multi-turn agent loop dispatches read-only tools for weather, F1, calendar, reminders, and briefing history, and the HUD gained an input bar and drawer for querying it directly.

---

### What's New

- Implemented a bounded multi-turn agent loop with tool dispatch, execution tracing, and crash-resilient error handling.
- Added a Gemini provider adapter supporting three model profiles (comet, nova, pulsar) with tunable turn and tool-call limits.
- Added retry backoff for Gemini rate-limit and server errors, and Base64 encoding for binary thought signatures to preserve model reasoning across multi-turn function calls.
- Added a registry of seven read-only agent tools: weather forecast, F1 driver standings, F1 season calendar, extended calendar lookback, active reminders, and briefing history.
- Wrapped tool outputs in `<untrusted_tool_output>` blocks with a security-boundary system instruction to reduce prompt-injection risk.
- Injected the latest briefing prose and insights into the assistant's system instruction so it can answer follow-up questions about current HUD state.
- Added deterministic offline demo responses for the assistant under demo mode.
- Added an "Ask APEX" input bar with cloud profile selection and suggestion chips, and an assistant drawer showing query history, execution trace, and follow-up input.
- Added centralized config parsing for assistant feature flags, default profile, and turn/tool-call limits.
- Fixed briefing ledger persistence to run before voice playback instead of inside the playback thread.

### Architecture Changes

- Decoupled the agent loop from the concrete Gemini provider via an `AgentProvider` protocol, replacing the earlier `CortexProvider` protocol.
- Refactored the agent tool dispatcher to raise exceptions instead of returning error strings.
- Added a `system_instruction_override` pathway through the agent loop and provider `send` call, with a configurable `system_instruction` field per model profile.
- Added local Vite dev server origins to the CORS allowlist.
- Renamed all internal "Cortex" naming to "APEX assistant" across the agent loop, model profiles, and API responses.

### API Changes

- Added `POST /api/v1/agent/query`, routing user questions through the Gemini-backed agent loop and returning structured error responses on invalid API key or profile.
- Added `GET /api/v1/config`, exposing the default assistant profile and Ask APEX visibility flag; the frontend syncs both on boot.
- Added typed agent message, request, and response models, and an `agent_system_prompt` config key sourced through `core/config.py`.

### Frontend Changes

- Added `AskApexBar.tsx`, `CloudProfileSelector.tsx`, and `AssistantDrawer.tsx` components.
- Added `useApexAssistant.ts` to manage assistant query state, history, and session reset.
- Adjusted HUD layout to fit the new input bar alongside the briefing digest and command trigger.

### Documentation Updates

- Updated `README.md`, `frontend/README.md`, `docs/api.md`, and `docs/architecture.md` to document the assistant, its tools, and configuration options.
- Added decision records covering stateless assistant sessions and the untrusted tool output boundary in `docs/decisions.md`.
- Marked v1.12.0 complete in `docs/roadmap.md` and renumbered the next planned milestone.

---

## v1.11.1 - Speech Engine Stabilization & Library Pruning

**Released:** June 29, 2026

This patch removes Piper CLI from the active TTS stack, restores Google Cloud TTS as the primary engine, and places Kokoro ONNX on hardware-conditional cold standby. Boot memory overhead and thread count are reduced when Kokoro is not the configured primary engine.

---

### What's New

- Removed Piper CLI as an active TTS engine; all runtime subprocess calls, binary resolution, and voice model selection logic were deleted from `core/speaker.py`.
- Added a silent forward-compatibility redirect: `primary_tts: "piper"` in `config.json` resolves to `"pyttsx3"` at runtime with a logged warning, preserving existing configs without errors.
- Restored Google Cloud TTS as the default primary engine in `config.json`.
- Placed Kokoro ONNX on hardware-conditional cold standby; the warmup thread and lazy imports are skipped at boot when `primary_tts` is not `"kokoro"`, consuming 0 MB RAM and 0 threads.

### Architecture Changes

- Updated `_resolve_tts_diagnostics` in `core/api.py` so Google Cloud TTS bypasses hardware throttle checks; Kokoro retains its existing fallback to `pyttsx3` under load.
- Narrowed `TtsEngine` literal union and the `active_tts_engine` field in `RuntimeMetadata` and `PipelineStatusSnapshot` to `"google" | "kokoro" | "pyttsx3"`, removing `"piper"` from all schema definitions.
- Updated `core/config.py` to enforce the `piper → pyttsx3` redirect at config parse time.

### API Changes

- `TtsEngine` type is now `Literal["google", "kokoro", "pyttsx3"]` across the backend schema and frontend TypeScript types; `"piper"` is no longer a valid or emitted value.

### Frontend Changes

- Unified `VocalOrb.tsx` to a single gold color scheme by removing the `isLocalEngine` conditional branch and the cyan color path it produced.
- Updated `useApexData.ts` and `telemetry.ts` to reflect the narrowed `TtsEngine` union.

### Documentation Updates

- Updated `README.md`, `docs/architecture.md`, `docs/api.md`, `docs/decisions.md`, and `docs/roadmap.md` to reflect the revised engine stack.
- Documented the Lunar Lake latency root cause that motivated the Piper removal in `docs/decisions.md`.

---

## v1.11.0 - Dormant Core & Ambient State Engine

**Released:** June 28, 2026

This release transforms APEX into a standby intelligence appliance. The HUD now enters a dormant visual state when no synthesis is active, with layout animations, logo breathing effects, and mouse-driven parallax depth responding to system state transitions. A dedicated `CommandTrigger` component replaces the inline button header, and the synthesis model was migrated to Gemini 3.1 Flash Lite.

---

### What's New

- Introduced dormant standby mode: when pipeline status is `idle`, the HUD collapses side panels, scales the logo up, and reveals the synthesis trigger as a centered overlay.
- Added `CommandTrigger` component with context-sensitive labels and internal hover/focus state, positioned beneath the `ApexLogo` in dormant layout.
- Promoted pending reminder count from a below-logo label to a pulsing ARIA-live header badge.
- Applied spring-eased `cubic-bezier(0.16, 1, 0.3, 1)` transitions (1000 ms) to all layout, opacity, and scale changes across dormant and active states.
- Added `isDormant` idle state to `ApexLogo`; logo plays a breathing amber keyframe animation when the pipeline is inactive.
- Replaced static green logo fill with `greenSurge` (steps 1–2) and `purpleSurge` (step 3) keyframe animations at 2.5-second loop intervals with per-segment delay cascades.
- Added `apexPurpleMetal` SVG gradient; step 3 of the nebula color logic now emits purple instead of green.
- Split the `Processing` status label into `Collecting Data` (steps 1–2) and `Synthesizing` (step 3) in `SystemDiagnostics`.
- Implemented GPU-accelerated mouse-parallax starfield: passive `mousemove` listener writes `--mouse-x`/`--mouse-y` to `documentElement`; stars classified into three depth tiers (far/mid/near) with `translate3d` displacement ranges of 12 px, 28 px, and 48 px.
- Migrated synthesis model from Gemini 2.5 Flash to Gemini 3.1 Flash Lite in `core/brain.py`.
- Fixed launcher crash when the backend connection times out by adding `TimeoutError` to the readiness check catch block and increasing the connection timeout.

### Architecture Changes

- Replaced three-column CSS grid with a flex row layout in `App.tsx` to enable per-column `max-width` and `flex` animations during state transitions.
- Defined named class-string constants for dormant and active layout states across left wing, right wing, center column, and briefing digest container.
- Wrapped `BriefingDigest` in an animated container using `max-height` clamping for collapse/expand transitions.
- `CommandTrigger` extracted as a standalone component; inline trigger button removed from the header.
- Three `translate3d` parallax utility classes added to `index.css` for depth-tiered star displacement.
- Added `scale-115` to Tailwind config theme extensions.

### Documentation Updates

- Added dormant HUD and active briefing screenshot assets to `docs/assets/` and embedded both in `README.md` under a new "Interface Preview" section.
- Added dormant ambient HUD mode to the README features list.
- Documented dormant canvas mode layout transitions, `CommandTrigger` component, full `ApexLogo` state machine, and mouse-parallax depth multiplier table in `docs/architecture.md`.
- Updated all Gemini 2.5 Flash references to Gemini 3.1 Flash Lite across `README.md`, `docs/architecture.md`, and `docs/decisions.md`.
- Marked v1.11.0 roadmap status as Complete and defined the v1.12.0 objective.

---

## v1.10.0 - Local Neural Voice Matrix

**Released:** June 13, 2026

This release transitions APEX speech synthesis from cloud-first delivery toward a local-first neural voice architecture powered by Kokoro ONNX and Piper, while preserving optional cloud fallback capabilities. It implements dynamic hardware load monitoring to gracefully downgrade to low-overhead speech engines under system resource starvation, introduces a unified voice gender configuration toggle, and adds GPU-accelerated HUD background elements.

---

### What's New

- Integrated Kokoro ONNX for high-quality, network-independent local neural text-to-speech synthesis.
- Pre-warmed the local Kokoro ONNX client session in a background daemon thread at module import to eliminate first-run latency.
- Integrated local Piper CLI subprocess engine execution with dynamic voice model selection support.
- Added system resource monitoring using `psutil` to query RAM and CPU utilization before executing speech synthesis.
- Implemented automatic hardware-load throttling that downgrades heavy synthesis engines to low-overhead fallbacks (Google Cloud TTS to pyttsx3, Kokoro to Piper) under resource starvation.
- Introduced a unified `VOICE_GENDER` configuration parameter in `config.json` supporting male and female options.
- Dynamic gender matching implemented across all active speech engines (Kokoro, Piper, Google Cloud TTS, and pyttsx3).
- Added telemetry indicators for the resolved speech engine (`active_tts_engine`) and system load throttling status (`system_load_throttled`).

### Architecture Changes

- Rebuilt the speech synthesis routing flow into a cascading fallback chain: Kokoro ONNX $\rightarrow$ Google Cloud TTS $\rightarrow$ Piper CLI $\rightarrow$ pyttsx3.
- Added helper utility to package raw 16-bit mono PCM bytes into memory-buffered WAV containers for Pygame audio playback.
- Pruned all deprecated ElevenLabs API endpoints, clients, configurations, and environment variables.
- Updated core pipeline tracking in `api.py` to trace the active speech engine and system load throttling flag.
- Refactored background layout rendering to use GPU-accelerated counter-rotating radial gradient nebula fields.

### API Changes

- Extended `RuntimeMetadata` and `PipelineStatusSnapshot` schemas to expose `active_tts_engine` and `system_load_throttled` fields.
- Added `TtsEngine` literal union type and updated state hook interfaces in the frontend TypeScript files.
- Documented `DEV_TTS_PLAYBACK` and `DEMO_TTS` configuration options for local offline engines in API schemas.

### Frontend Changes

- Replaced legacy CSS nebula animation loops with hardware-accelerated counter-rotating CSS transforms.
- Updated `VocalOrb.tsx` to display a cyan color scheme and wider stasis coordinates when local offline speech engines are operating.
- Configured data attribute flags on the HUD root layout to expose the active TTS engine and throttle states.

### Documentation Updates

- Updated `docs/architecture.md` to document the cascading fallback speech chain and the hardware load throttling behavior.
- Documented new fields and fallback configuration variables (`DEV_TTS_PLAYBACK`/`DEMO_TTS`) in `docs/api.md`.
- Logged design decisions regarding local-first neural speech synthesis and cascading fallbacks in `docs/decisions.md`.
- Updated version `v1.10.0` status to Complete in `docs/roadmap.md`.

---

## v1.9.1 - Stabilization & Maintenance

**Released:** June 11, 2026

This release focuses on backend concurrency hardening, external API payload optimization, database lock mitigation, and pruning dead or deprecated frontend components and context providers to improve overall layout and operational stability.

---

### What's New

- Prevented concurrent briefing pipeline executions by introducing a global thread lock guard.
- Enabled Write-Ahead Logging (WAL) and configured database connection timeouts to mitigate SQLite write locks.
- Optimized Gmail API message querying to retrieve metadata headers instead of the full payload.
- Configured request connection timeouts for the OpenWeatherMap client.
- Corrected the date ordinal suffix lookup logic for sports fixture calendars.
- Pruned the unused `AtmosphericThemeContext`, `ConfidenceBadge`, and `RingGauge` components from the codebase.
- Refactored frontend system diagnostics to prevent duplicate diagnostic hook execution.

### Architecture Changes

- Integrated a global thread lock (`_TRIGGER_LOCK`) to serialize `/api/v1/trigger` calls and enforce safe state resets on exceptions.
- Transitioned SQLite connection configuration to WAL mode, permitting concurrent read transactions during active database writes.
- Resolved database path dynamically using `PROJECT_ROOT` to avoid writing state to the local execution subdirectory.
- Restructured `SystemDiagnostics` to accept diagnostics state directly via props from the parent `App` shell, eliminating duplicate API polling hook executions.
- Discarded React Context for atmospheric theme state in favor of localized CSS variable updates and type-safe mappings.
- Replaced the file-modification time tracking of `clients/.f1_cache.json` with a dedicated caching boolean flag passed directly by the sports client.

### API Changes

- Extended the sports client `fetch_sports_data` return signature to include an explicit cache-status boolean indicator.
- Refactored response payload parsing in the frontend `useApexData` hook to parse and typecast digest insights, scores, and failed connector arrays from a unified response dictionary.
- Simplified `SystemState` types in `telemetry.ts` to a static literal union, and removed the deprecated atmospheric context and insights array interfaces.

### Frontend Changes

- Updated `App.tsx` layout to pass diagnostics state down to the full-width status footer.
- Removed the parent `AtmosphericThemeProvider` wrapper from `App.tsx`.
- Streamlined `BriefingPanel` properties, removing unused loading, speaking, and status tracking inputs.
- Combined separate RAM and Disk storage formatting methods in `SystemDiagnostics.tsx` into a single `formatGbRatio` utility function.
- Deleted the deprecated `ConfidenceBadge.tsx` component.
- Deleted the deprecated `RingGauge.tsx` component.
- Deleted the deprecated `AtmosphericThemeContext.tsx` context file.

### Documentation Updates

- Updated `docs/api.md` to document the cache-status indicator flag and updated confidence rating formulas.
- Modified `docs/architecture.md` directory trees and component descriptions to reflect the removal of `ConfidenceBadge`, `RingGauge`, and `AtmosphericThemeContext`.
- Removed obsolete implementation notes regarding filesystem metadata polling in architectural documents.

---

## v1.9.0 - Standby Core & Unified Status Deck

**Released:** June 11, 2026

This release replaces the auto-firing trigger with an operator-initiated model, introduces a dormant `idle` standby state, and rebuilds the system diagnostics surface as a full-width footer bar outside the telemetry card grid. The HUD now loads into a resting state, shows pending reminders before any synthesis is requested, and consolidates confidence, pipeline, hardware, and time data into a unified status row at the bottom of the layout.

---

### What's New

#### Operator-Initiated Synthesis and Standby State

- Replaced the auto-executing `POST /api/v1/trigger` call on mount with an explicit `triggerSynthesis` callback.
- Added a dormant `idle` standby state that the HUD enters before any synthesis is requested. The trigger does not fire until the operator acts.
- Added an `INITIATE SYSTEM BRIEFING` button to the header toolbar, visible only when status is `idle`.
- Added a global `Enter` keyboard shortcut that calls `triggerSynthesis` when focus is outside inputs and status is `idle`.
- Added `isSynthesisGuarded` to block duplicate trigger requests while a run is already `loading` or pipeline polling is active.
- Added `synthesisAbortRef` to abort any previous in-flight synthesis before starting a new one, and a cleanup effect to abort the controller on component unmount.
- `useApexData` now fetches `GET /api/v1/reminders` on mount to populate `activeReminders` during standby, surfacing pending reminder count below the `ApexLogo` before the first briefing.
- Added `createStandbyTelemetryPayload` to produce a zero-content payload that initializes `ApexDataState` during the dormant phase.

#### Unified Status Footer

- Removed `SystemDiagnostics` from the telemetry card grid and rendered it as a full-width `<footer>` element outside the main bento grid.
- Rebuilt the footer as a six-column horizontal layout: **System Status** label, **Internet** connectivity indicator, **Briefing Status** lifecycle state, **Sync Health** segmented bar, **Hardware Resources** micro-bars, and a **System Clock**.
- Sync Health column: 10 segmented blocks filled proportional to `confidenceScore`, color-coded emerald/amber/red. Hover tooltip lists `failedConnectors` or confirms all connectors healthy.
- Hardware Resources column: CPU, RAM, and disk percentage labels each backed by a horizontal micro-bar. Hover tooltips show CPU frequency (GHz) and RAM/disk as used/total GB.
- Briefing Status column reflects the full pipeline lifecycle: Standby → Processing (pulsing emerald) → Delivering (amber) → Complete (blue) → Fault (rose).
- Removed `ConfidenceBadge` from the header; confidence display consolidated exclusively into the footer Sync Health column.
- Replaced the header status ticker with a `Clock`-icon last-briefing-time display (`lastBriefingTime`), populated from `GET /api/v1/briefings/history` on mount and updated on each successful trigger resolution.
- Added `@keyframes goldGlow` and `.animate-gold-glow` CSS utility to `index.css`.

---

### Architecture Changes

- `useApexData` trigger lifecycle changed from mount-time auto-fire to explicit operator invocation. The hook now initializes into `idle` state rather than immediately entering `loading`.
- `SystemDiagnostics` relocated from inside the `<main>` bento grid to a sibling `<footer>` element, making it layout-independent from the telemetry card count and grid column configuration.
- `SystemState` type extracted from an inline union to a derived `const` array type in `telemetry.ts`, making the valid state set enumerable at runtime.
- `lastBriefingTime` state added to `App.tsx`, hydrated from briefing history on mount and kept current through each trigger resolution.
- `prevStatus` tracking for the `loading → success` transition isolated into a self-contained effect.

---

### Frontend Changes

- `App.tsx` — added `INITIATE SYSTEM BRIEFING` header button, standby reminder count display, `lastBriefingTime` hydration, and `<footer>` mounting for `SystemDiagnostics`.
- `SystemDiagnostics.tsx` — fully rebuilt as a six-column horizontal status bar; `RingGauge` gauges replaced with horizontal micro-bars and segmented sync health indicator; hover tooltip overlays added to Sync Health and Hardware Resources columns; live clock column added.
- `useApexData.ts` — trigger flow restructured for operator-initiated execution; standby reminder fetch added on mount; abort controller wired for cleanup; `isSynthesisGuarded` guard added.
- `telemetry.ts` — `SystemState` extracted from inline union to `const` array type.
- News Wire card empty-state copy corrected; list item key changed from `item.subject` to `item.topic`.

---

### Documentation Updates

| File | Changes |
|---|---|
| `docs/architecture.md` | Updated `SystemDiagnostics` description to the six-column footer bar; documented `ConfidenceBadge` as unused; updated `RingGauge` as unused; updated `useApexData` to reflect idle initialization, standby reminder fetching, and operator-initiated trigger execution |
| `docs/roadmap.md` | Adjusted v1.9.0 roadmap header |
| `README.md` | Minor copy corrections |
| `frontend/README.md` | Minor corrections |
| `docs/decisions.md` | Removed duplicate heading |

---

## v1.8.0 - Briefing Digest & Transcript Layer

**Released:** June 9, 2026

This release adds structured output from the Gemini synthesis stage, a persistent briefing ledger, and connector trust scoring. The `BriefingResponse` API contract, SQLite schema, and `brain.process_telemetry()` return type were all extended. The HUD gained two new components and two new telemetry cards, and the layout was converted to a viewport-locked deck.

---

### What's New

#### Briefing Digest and History Ledger

- `DigestPayload` Pydantic model added to `core/api.py` and wired into `BriefingResponse` as a top-level `digest` field. Fields: `weather_archetype`, `unread_emails_count`, `upcoming_events_count`, `f1_sprint_active`, `reminders_pending_count`, `confidence_score`, `failed_connectors`, `insights`. All carry typed fallback defaults.
- `briefings` table added to `apex_memory.db`: `(id AUTOINCREMENT, timestamp TEXT, briefing TEXT, digest_json TEXT)` with a `timestamp DESC` index. `initialize_db()` creates it on first run.
- `save_briefing()`, `fetch_briefing_history(limit=50)`, and `prune_historical_ledger()` added to `core/database.py`. Ledger capped at 50 rows; pruning runs inside a `BEGIN` / `ROLLBACK` transaction on the TTS worker thread after each production run.
- `_speak_and_cleanup()` updated to call `save_briefing()` and `prune_historical_ledger()` before `global_pipeline_state.reset()`. Writes are production-only.
- `GET /api/v1/briefings/history` added — returns up to 50 `BriefingHistoryRecord` objects (id, timestamp, briefing, DigestPayload) ordered by timestamp descending. Returns three static mock records when `DEMO_MODE=true`.
- `HistoryLedgerModal` in `BriefingDigest.tsx` fetches the history endpoint on open and renders each record with timestamp, briefing prose, and insight bullets. Mounted via `createPortal`; dismissed by backdrop click or `Escape`.

#### Connector Trust Scoring

- `_compute_confidence_and_failures()` added to `core/api.py`. Evaluates each enabled connector's output string against per-connector failure regex constants after Collection. Score: `(earned_weight / total_weight) × 100`, clamped `[0.0, 100.0]`.
- Sports weight split: F1 and football each contribute `0.5` when both enabled; `1.0` when only one active. All other connectors: `1.0` each.
- F1 cache staleness penalty: if `clients/.f1_cache.json` existed before the sports connector ran and its mtime was unchanged after, `confidence_score *= 0.90`.
- Demo mode pinned to `confidence_score: 100.0` and `failed_connectors: []`.

#### Structured Gemini Output (`===SPEECH===` / `===INSIGHTS===`)

- `brain.process_telemetry()` return type changed from `str` to `dict[str, Any]` with keys `briefing` and `insights`. All callers and bypass paths in `core/api.py` updated.
- `_parse_model_output(text)` splits on the two section markers and strips bullet prefixes from the insights lines. Missing markers fall through to `_fallback_output()`, which returns the raw data string with a single placeholder insight.
- `config.json` system prompt updated to mandate the two-section output format.

#### New and Modified HUD Components

- `BriefingDigest.tsx` (new) — insight bullets in the center column above `ApexLogo`. Skeleton loader during pipeline runs; empty state when no insights returned. Hosts "History" button that opens `HistoryLedgerModal`.
- `ConfidenceBadge.tsx` (new) — header pill badge: emerald (≥ 90%), amber (≥ 50%), red (< 50%). Neutral gray before first successful run. Tooltip lists `failedConnectors` on hover/focus. Keyboard-accessible with `tabIndex=0`.
- `BriefingPanel.tsx` — restructured into a collapsible subtitle drawer beneath the header; activates only at stage 4 TTS playback. History ledger state relocated to `BriefingDigest`.
- `SystemDiagnostics.tsx` — `RingGauge` SVG components replaced with horizontal bar layout; compact mode added.
- `TelemetryCard.tsx` — refactored into a single-element flex shell with conditional header rendering and flex-based children containers for internal per-card scrolling.
- `App.tsx` — added `Inbox` and `News Wire` telemetry cards to the right column, surfacing email and news connector output in the HUD for the first time. `ConfidenceBadge` mounted in the header.

#### Antigravity Workspace Rules

- `.agents/rules/` created alongside `.cursor/rules/`. Nine rule files added: `analyst`, `auditor`, `backend`, `builder`, `communicator`, `devops`, `frontend`, `global`, `mechanic`. Glob patterns adjusted for Antigravity activation semantics.

---

### Architecture Changes

- **`brain.process_telemetry()` return shape** — changed from `str` to `dict[str, Any]`. The `briefing` and `insights` keys are guaranteed present on every code path including the exception handler and all `DEV_MODE` bypass branches.
- **Gemini output protocol** — system prompt enforces `===SPEECH===` / `===INSIGHTS===` markers. Model responses without markers fall through to `_fallback_output()`.
- **Viewport-height lock** — root layout converted to `h-dvh overflow-hidden` with `flex min-h-0` propagation. All scrolling is now at the card level; future cards must fit within this constraint.
- **Demo-mode guards on reminder endpoints** — all three reminder endpoints received explicit `DEMO_MODE` branches returning static mock data without database access.

---

### API Changes

- `POST /api/v1/trigger` — `BriefingResponse` gained `digest: DigestPayload` as a top-level field.
- `GET /api/v1/briefings/history` added (see above).
- New Pydantic models: `DigestPayload`, `BriefingHistoryRecord`.
- `telemetry.ts`: added `DigestPayload` and `ActiveReminder` interfaces; `digest?: DigestPayload` on `TelemetryPayload`; `confidenceScore`, `failedConnectors`, and `insights` on `ApexDataState`.
- `useApexData` extracts all three digest fields from the trigger response body; no additional fetch required.

---

### Database Changes

| Change | Detail |
|---|---|
| New table | `briefings (id, timestamp, briefing, digest_json)` with `timestamp DESC` index |
| New function | `save_briefing(briefing, digest_dict)` — persists briefing text and JSON-encoded digest |
| New function | `fetch_briefing_history(limit=50)` — ordered query with JSON parse on return |
| New function | `prune_historical_ledger()` — deletes rows outside the 50 most recent; explicit `BEGIN` / `ROLLBACK` transaction |

---

### Agent Workflow Changes

- `.agents/rules/` established as a parallel rule surface to `.cursor/rules/`. Nine rules present in both locations.
- `docs/decisions.md` AI agent rules table updated to cover all nine rules with activation modes and role descriptions.

---

### Documentation Updates

| File | Changes |
|---|---|
| `docs/api.md` | Added `digest` field table to `POST /api/v1/trigger`; added `GET /api/v1/briefings/history`; added `DigestPayload` and `BriefingHistoryRecord` model listings; added demo-path notes to all three reminder endpoints |
| `docs/architecture.md` | Added `briefings` table and ledger functions to `database.py` section; added `BriefingDigest` and `ConfidenceBadge` component descriptions; added Confidence Scoring section; updated `useApexData` and `telemetry.ts` type documentation |
| `docs/decisions.md` | Updated AI agent rules table |
| `README.md` | Corrected pipeline diagram; added confidence scoring and briefing history to feature bullets |
| `frontend/README.md` | Replaced default Vite scaffold content with project-specific documentation |
| `docs/roadmap.md` | Created. Outlines planned milestones and future capabilities |

---

## v1.7.0 - HUD-Renaissance: Productization

**Released:** June 6, 2026

This release moves APEX from a feature-complete prototype into a shareable, documented product. Three commits introduce a star-field celestial background with explicit HUD z-index layering, a full demo mode that stages the pipeline with mock telemetry and zero live API calls, and a documentation split that extracts architecture, API contracts, and engineering decisions from the README into dedicated reference files.

---

### What's New

#### Celestial Background and HUD Z-Index Layer System

The HUD now renders on top of a static star field with a formalized layer stack.

- `CelestialBackground.tsx` was created. It generates 80 seeded stars distributed across three twinkle-speed tiers using a deterministic pseudo-random sequence. The component mounts behind all HUD content with no dependency on runtime state.
- Five CSS custom properties (`--z-stars`, `--z-nebula`, `--z-bento-hud`, `--z-header`, `--z-portal`) were added to `index.css` to define the full HUD render stack explicitly. All previously hardcoded `z-index` values were replaced with these named properties.
- `isolate` was applied to `<main>` in `App.tsx` to establish a stacking context boundary. Bento grid content was wrapped in a `z-[var(--z-bento-hud)]` container to sit above the nebula layer.
- `hud-glass` was strengthened: backdrop blur increased to `blur(20px)`, opacity reduced, and layered inset shadows added to increase depth.
- `TelemetryCard` was split into an outer shell and an inner glass content wrapper to allow the blur to apply correctly through the z-stack.
- Card hover classes (`hover-warm-*`) were replaced with `hover-blue-subtle`, `hover-blue-medium`, and `hover-blue-strong` across all telemetry cards, aligning the palette with the unified HUD blue accent.
- `--hud-border-color` was changed from a warm-tinted value to a neutral white-alpha value.
- `ApexLogo` received a hover scale and `drop-shadow` transition. Active metal states gained an explicit `transition` property.
- `repomix-output.xml` was added to `.gitignore`.

#### Demo Mode

A self-contained demo mode was added that runs the full pipeline against static fixture data without touching any live API or credentials.

- `DEMO_MODE` and `DEMO_TTS` environment variables were added to `core/config.py` and documented in `.env.example`. `DEMO_MODE` activates the mock pipeline path; `DEMO_TTS` selects the TTS engine used during demo playback.
- `core/mock/telemetry.json` was created as a static fixture shaped to match `TelemetryPayload`. It carries representative values for all telemetry fields without live data.
- `_run_demo_briefing()` was added to `core/api.py`. It advances the pipeline through all four stages with fixed inter-stage delays, serves the mock telemetry fixture at `/api/v1/trigger`, and exits without calling any external client.
- `RuntimeMetadata` was extended with a `demo_mode_active` boolean field. The field propagates `false` in the live briefing path so the frontend always has a reliable signal.
- `_route_tts_playback()` was extracted in `core/speaker.py` to eliminate duplicated TTS branch logic that previously existed across the dev-mode and production code paths. A `tts_override` keyword argument was added to `speaker.speak()` for per-call engine selection without touching global routing.
- `demoModeActive` was added to `ApexDataState` in `telemetry.ts` and extracted from the briefing response metadata in `useApexData.ts`.
- A pulsing amber `DEMO MODE ACTIVE` badge renders in the HUD header when `demoModeActive` is `true`.

#### Documentation Split

The monolithic `README.md` was broken apart into three dedicated reference documents.

- `docs/architecture.md` was created, containing the full system architecture walkthrough previously embedded in the README: data flow, component relationships, backend subsystems, and the launcher orchestration model.
- `docs/api.md` was created, containing all API endpoint contracts: route signatures, request and response shapes, error behavior, and polling semantics.
- `docs/decisions.md` was created, containing the engineering decision log: `.env` vs `config.json` separation, TTS fallback design, synchronous trigger rationale, speaker state authority, and launcher environment isolation.
- `README.md` was rewritten as a concise project overview (631 → 185 lines) with cross-links to the new files.
- The dead `inworld_api_key` field was removed from `config.json`.

---

### Files Changed

| Area | Files |
|---|---|
| Frontend Components | `CelestialBackground.tsx` (new), `TelemetryCard.tsx`, `ApexLogo.tsx`, `App.tsx` |
| Frontend Styles | `index.css` |
| Frontend Hooks | `useApexData.ts` |
| Frontend Types | `telemetry.ts` |
| Backend API | `core/api.py` |
| Backend Config | `core/config.py` |
| Backend Speaker | `core/speaker.py` |
| Mock Fixtures | `core/mock/telemetry.json` (new) |
| Config & Env | `config.json`, `.env.example` |
| Docs | `docs/architecture.md` (new), `docs/api.md` (new), `docs/decisions.md` (new), `README.md` |
| Repo Config | `.gitignore` |

---

### Summary Stats

- **3 commits** merged into `v1.7.0`
- **~1,383 lines added**, **~657 lines removed** across 19 files
- **1 new React component** (`CelestialBackground`)
- **1 new mock fixture** (`core/mock/telemetry.json`)
- **3 new documentation files** (`architecture.md`, `api.md`, `decisions.md`)
- **1 named z-index layer system** added (5 CSS custom properties)
- **1 full demo mode pipeline** added (`DEMO_MODE` + `_run_demo_briefing()`)
- **1 TTS refactor** (`_route_tts_playback()` extraction eliminating duplicated branch logic)
- **1 dead config field removed** (`inworld_api_key`)

---

## v1.6.0 - HUD-Renaissance: Atmospheric Resonance

**Released:** June 5, 2026

This release transforms the APEX HUD from a functional dashboard into a fully animated, state-reactive interface. Seven commits introduce a persistent animated header, a pipeline-driven nebula background layer, a live-speaker orbital component, an SVG vector logo with segment-gated activation, a weather condition archetype system, glass-panel surface treatment across all cards, and a speaking border animation on briefing delivery. The backend gained a real speaker state query, extended system vitals, and a typed pipeline status model. Legacy diagnostic components were removed and replaced with cleaner header-integrated equivalents.

---

### What's New

#### Animated HUD Header and Status Ticker

A persistent header bar was added to the top of the dashboard with integrated pipeline and system state feedback.

- A `<header>` element was added to `App.tsx` with a live `headerTicker` indicator that reflects `status` and the active pipeline step label in real time.
- A CSS shimmer animation was added to the APEX title in `index.css`. The gradient sweep fires while pipeline polling is active and stops on completion.
- `DiagnosticProgress.tsx` was deleted. The pipeline step label it previously rendered is now surfaced through the header ticker, reducing the component count without losing visibility.

#### Pipeline-Driven Nebula Background

The HUD background layer now reacts to pipeline execution state with animated radial-gradient blobs.

- Three animated nebula blobs were added to `App.tsx` as CSS radial-gradient layers that appear when a pipeline run is active.
- Blob color shifts by stage: emerald for stages 1–3 (gate, collection, synthesis) and amber for stage 4 (delivery). On `status === 'success'`, the nebula color persists at gold.
- `--hud-bg` was updated to `#000000` to increase contrast against the nebula layer.

#### VocalOrb — Live Speaker State Component

A new SVG component was added to the header that reflects real-time audio playback state.

- `VocalOrb.tsx` was created. When `isSpeaking` is false it renders a static stasis line; when true it transitions to two counter-rotating gyro rings with a glow filter.
- `gyroClockwise` and `gyroCounter` keyframe animations were added to `index.css`.
- `is_speaking()` was added to `core/speaker.py`. It checks the threading lock and `pygame.mixer` busy state to determine whether audio is actively playing.
- `is_speaking` was added to the `PipelineState` snapshot in `core/api.py` and exposed through `GET /api/v1/status` via a new `PipelineStatusSnapshot` Pydantic model.
- `is_speaking` was added to the `PipelineState` and `ApexDataState` TypeScript interfaces in `telemetry.ts`.
- The frontend-side derived calculation `isSpeaking = isPipelinePolling && activeStep === 4` was removed. Speaker state is now sourced directly from the backend.
- `VocalOrb` is mounted in the header center column. The header layout was converted to a three-column CSS grid to keep the orb visually centered between the title and the ticker.

#### APEX Vector Logo with Pipeline Segment Activation

A multi-layer SVG logo was added to the HUD center column with pipeline-reactive rendering.

- `ApexLogo.tsx` was created with five inline gradient definitions and step-gated segment activation tied to the pipeline state integer.
- A `--glow-color`-driven drop-shadow filter reflects the active pipeline stage through the logo.
- An `isSpeaking` prop was added to `ApexLogo`. The gold core persists after `status === 'success'` and pulses during audio delivery at stage 4.
- `reminderPulseCount` state was added in `App.tsx` with an 800 ms pulse flash triggered by successful reminder submission, routed through an `onReminderSaved` callback on `ReminderTerminal`.

#### Weather Condition Archetype System

Weather card rendering is now driven by a typed condition classification system rather than raw string comparisons.

- `WeatherConditionArchetype` union type was added to `telemetry.ts` and extended into `TelemetryPayload` as `weatherCondition`.
- `resolveWeatherCondition()` was added to `useApexData.ts`. It derives the archetype from the weather detail string and branches on time of day for clear conditions (`"ClearDay"` vs `"ClearNight"`).
- `TelemetryCard.tsx` received per-archetype animated background glow, border color, and a condition icon rendered from the archetype value.
- Five CSS keyframe animations and `animate-weather-*` utility classes were added to `index.css` to back the per-condition visual treatments.
- The Weather `TelemetryCard` in `App.tsx` was updated from inline string logic to a `weatherBorderByCondition` record keyed on `WeatherConditionArchetype`.
- The "Schedule" card label was renamed to "Events" and the "F1 Schedule" card label was renamed to "Next F1 Race".

#### Glass Panel Surface Treatment and Animated Diagnostics

All telemetry cards received a visual finish pass and the system diagnostics component was significantly expanded.

- A `.hud-glass` backdrop-blur utility class and per-card hover color classes were applied to all telemetry card panels in `index.css` and `TelemetryCard.tsx`.
- `SpeakingBorderMask` was implemented in `BriefingPanel.tsx` as a spinning conic-gradient border overlay that activates at pipeline stage 4 during audio delivery.
- `RingGauge.tsx` received a `subText` prop for secondary label rendering and severity-driven ring colors: blue for normal load, amber for elevated, red for critical.
- `SystemDiagnostics.tsx` was expanded with a severity-driven radial glow and a looping scan sweep animation that fires continuously in the background.
- `sample_system_vitals()` in `core/scanner.py` was extended to emit `cpu_freq`, raw RAM bytes, and raw disk bytes alongside the existing percentage fields.
- Corresponding fields were added to `telemetry.ts` and consumed by `useSystemDiagnostics.ts`.
- `tzdata` was added to `requirements.txt` for reliable timezone resolution.

#### Collapsible Reminder Terminal

The reminder input component was refactored from a fixed full-page overlay into an inline collapsible dock inside the Reminders card.

- `ReminderTerminal` was relocated from a fixed overlay in `App.tsx` into the Reminders `TelemetryCard`.
- `isOpen` and `dockVisible` state was added to manage a dock-button-to-form transition.
- Auto-collapse fires after successful submission. `Escape` key press and focus-out events also collapse the terminal.
- `ReminderTerminal` was wrapped in `createPortal` to resolve z-index stacking issues against the HUD grid.
- Success-pulse and icon color was changed from green to blue for consistency with the unified HUD palette.

---

### Fixes

#### Pipeline Polling Through Stage 4

- The early `PIPELINE_COMPLETE_STEP` exit guard was removed from `useApexData.ts`. The polling loop now remains active through stage 4, ensuring speaker state and nebula glow receive their final update before the run is marked complete.

#### Speaker Cleanup Ordering

- `_speak_and_cleanup()` was extracted in `core/api.py` to defer `global_pipeline_state.reset()` until after audio playback completes. Previously, the pipeline state could reset before the frontend had polled the speaking stage, causing the speaking border and orb animation to be skipped.

#### Duplicate Theme Writes

- Redundant `document.documentElement.style.setProperty` calls were removed from `AtmosphericThemeContext.tsx`. CSS variable writes now originate from a single location.

#### ReminderListRow Dismiss Race Condition

- `ReminderListRow` was updated to fire `POST /api/v1/reminders/read` before the dismiss animation starts rather than after. The previous order allowed the animation to complete and the component to unmount before the API call returned, causing intermittent state drift.

#### Weather Detail Capitalization

- `resolveWeatherDetail()` was fixed to capitalize extracted condition words. Previously, raw lowercase strings from the weather API were surfaced directly into the HUD.

---

### Refactors

#### HUD Grid Structure

- The dashboard grid was restructured in `App.tsx` into explicit left-wing, center-core, and right-wing column groups using `xl:order-*` utilities. `xl:contents` overrides were removed.
- `SystemDiagnostics` was expanded to full three-column width at `xl` breakpoint.
- `ApexLogo` was scaled to `h-64 xl:h-72`.

#### BriefingPanel Simplification

- The word-by-word interval reveal was removed from `BriefingPanel`. Section class construction was consolidated into a `sectionShellClassName` helper.
- The `isSpeaking` prop and glow-pulse side effect were removed from `BriefingPanel`; speaking state is now derived from `useApexData` directly.
- A `clip-path` curtain reveal animation was added that fires once on briefing delivery.

#### Typed Pipeline Status Model

- `PipelineStatusSnapshot` was added to `core/api.py` as a typed Pydantic response model for `GET /api/v1/status`, replacing the previously untyped dict return.
- `parsePipelineStatus()` was added on the frontend side in `useApexData.ts` to validate the response before assignment, replacing the previous unguarded `response.json()` cast.

---

### Files Changed

| Area | Files |
|---|---|
| Backend API | `core/api.py` |
| Backend Speaker | `core/speaker.py` |
| Backend Scanner | `core/scanner.py` |
| Frontend Components | `ApexLogo.tsx` (new), `VocalOrb.tsx` (new), `BriefingPanel.tsx`, `TelemetryCard.tsx`, `SystemDiagnostics.tsx`, `RingGauge.tsx`, `ReminderTerminal.tsx`, `ReminderListRow.tsx` |
| Frontend Hooks | `useApexData.ts`, `useSystemDiagnostics.ts` |
| Frontend Context | `AtmosphericThemeContext.tsx` |
| Frontend Types | `telemetry.ts` |
| Frontend Styles | `index.css` |
| App Shell | `App.tsx` |
| Frontend Entry | `index.html` |
| Deleted | `DiagnosticProgress.tsx` |
| Dependencies | `requirements.txt` |
| Repo Config | `.cursor/rules/frontend.mdc`, `.cursor/rules/auditor.mdc` |
| Docs | `README.md` |

---

### Summary Stats

- **7 commits** merged into `v1.6.0`
- **~1,906 lines added**, **~399 lines removed** across 24 files
- **2 new React components** (`ApexLogo`, `VocalOrb`)
- **1 component deleted** (`DiagnosticProgress`)
- **1 new backend function** (`is_speaking()` in `speaker.py`)
- **1 new Pydantic model** (`PipelineStatusSnapshot`)
- **1 new typed archetype system** (`WeatherConditionArchetype`)
- **1 race condition fixed** (reminder dismiss ordering)
- **1 pipeline polling gap closed** (stage 4 speaker state propagation)

---

## v1.5.0 - HUD-Renaissance: The Control Deck

**Released:** May 31, 2026

This release adds a full reminder management system to the HUD, covering API persistence, interactive input, per-item dismissal, and optimistic UI state. The launcher was hardened with a backend readiness gate that eliminates startup race conditions, and the orchestrator gained browser lifecycle awareness so closing the HUD window cleanly shuts down the backend.

---

### What's New

#### Reminder Management System

Active reminders are now a first-class data surface in the HUD, with full lifecycle support from creation through dismissal.

- `GET /api/v1/reminders` was added to `core/api.py`. It returns all unread reminders from the database as a typed `RemindersResponse` containing a list of `ReminderItem` objects (each carrying `id`, `text`, and `created_at`).
- `POST /api/v1/reminders` was added. It accepts a `ReminderCreateRequest` payload, runs the text through `clean_for_tts()` to strip markdown and non-ASCII characters, persists the result via `database.save_reminder()`, and returns a `ReminderCreateResponse` with the new row ID.
- `POST /api/v1/reminders/read` was added. It marks a single reminder as read by ID and returns a `RemindersReadResponse` confirming the operation.
- Auto-mark-read behavior was removed from the `POST /api/v1/trigger` briefing endpoint. Reminders are now only dismissed on explicit user action.
- `database.save_reminder()` was updated to return the inserted row ID instead of `None`.
- `activeReminders` was added to `ApexDataState` and `TelemetryPayload` as a structured list, making reminder state available to all HUD consumers through the unified `useApexData()` hook.

#### Reminder Terminal Input Component

A persistent, fixed-position input field was added to the HUD bottom edge for submitting new reminders without leaving the dashboard.

- `ReminderTerminal.tsx` implements a `POST /api/v1/reminders` form. On successful submission the input clears, a brief emerald glow pulses on the container border, and a `refreshReminders` callback re-syncs the list.
- A global keyboard shortcut registers a `/` keydown listener. Pressing `/` from anywhere on the dashboard focuses the input unless the user is already inside an editable field.
- Submitting while a previous request is in flight is blocked by an `isSubmitting` guard.
- The component is mounted in `App.tsx` as a floating overlay with `z-50` stacking, centered horizontally at the bottom of the viewport.

#### Reminder List Row Component

Individual reminder entries are now interactive, with per-item dismissal directly from the HUD.

- `ReminderListRow.tsx` renders each `ReminderItem` with its text and a dismiss button.
- `markReminderAsRead` in `useApexData.ts` performs optimistic removal: the item is removed from local state immediately, a `POST /api/v1/reminders/read` call is issued in the background, and the original state is restored on API failure.
- `refreshReminders` was added to `useApexData.ts` as a best-effort sync callback, called after new reminder submissions to ensure the list reflects the latest persisted state.
- The reminders string was removed from the schedule panel in `App.tsx`. The calendar section now renders calendar entries only; reminder data surfaces exclusively through the new reminder list.

---

### Fixes

#### Launcher Backend Readiness Gate

The `launcher.py` orchestrator previously used a hardcoded three-second delay before opening the browser. This caused intermittent `Failed to fetch` errors when the API had not finished binding its port.

- The fixed delay was removed from `main()`.
- A polling loop was added that issues `GET http://127.0.0.1:8000/` every 500ms for up to 30 attempts (15 seconds maximum). The browser opens immediately after the first `200` response.
- If all 30 attempts time out, a warning is printed and the browser opens regardless, preserving the original fallback behavior.
- `urllib.request` and `urllib.error` were added as imports to support the polling loop without additional dependencies.

---

### Refactors

#### Browser Window Lifecycle Binding

The orchestrator now treats the browser window as the authoritative signal for APEX shutdown.

- `main()` in `launcher.py` was updated to call `browser_proc.wait()` after the kiosk window opens. When the user closes the browser window, the orchestrator prints a shutdown message, terminates the `uvicorn` process, and exits cleanly.
- This behavior applies only when the browser was launched via `subprocess.Popen` (i.e., Chrome or Edge with `--app=`). The `webbrowser` fallback path retains the previous `Ctrl+C` loop behavior since a `Popen` handle is not available in that case.
- The `digest.txt` working file was added to `.gitignore`.

---

### Files Changed

| Area | Files |
|---|---|
| Backend API | `core/api.py` |
| Backend Database | `core/database.py` |
| Launcher Orchestrator | `launcher.py` |
| Frontend Components | `frontend/src/components/ReminderTerminal.tsx`, `frontend/src/components/ReminderListRow.tsx` |
| Frontend Data Hook | `frontend/src/hooks/useApexData.ts` |
| Frontend Types | `frontend/src/types/telemetry.ts` |
| Frontend Layout | `frontend/src/App.tsx` |
| Repo Config | `.gitignore` |
| Docs | `README.md` |

---

### Summary Stats

- **4 commits** merged into `v1.5.0`
- **~680 lines added**, **~160 lines removed** across 10 files
- **3 new API endpoints** (`GET /api/v1/reminders`, `POST /api/v1/reminders`, `POST /api/v1/reminders/read`)
- **2 new UI components** (`ReminderTerminal`, `ReminderListRow`)
- **1 startup race condition eliminated** (hardcoded delay replaced with polling readiness gate)
- **1 browser lifecycle binding** added (uvicorn exits on HUD window close)

---

## v1.4.0 - Developer Experience & Local Sandbox Recalibration

**Released:** May 28, 2026

This release consolidates the developer-mode control surface, hardens the speech pipeline, removes the Inworld AI TTS integration, and adds typed API response models. Three commits were merged, touching the configuration layer, the speaker subsystem, both data clients, and the API contract.

---

### What's New

#### Unified Developer Mode (`DEV_MODE`)

The previous `TEST_MODE` and `SHOWCASE_MODE` environment flags were removed and replaced with a single `DEV_MODE` flag.

- `core/config.py` gained `_parse_env_bool()`, which normalizes `"true"/"1"/"yes"` and `"false"/"0"/"no"` strings with bounded retry logic and a logged fallback for unrecognized values.
- `is_dev_mode()` was added as the canonical helper; all inline `os.getenv("TEST_MODE")` and `os.getenv("SHOWCASE_MODE")` reads across `api.py`, `brain.py`, and `scanner.py` were replaced with calls to it.
- A new `ENABLE_STARTUP_GATE` constant was added to `config.py`, defaulting to `True` when absent. Hardware and cooldown enforcement in `scanner.py` was extracted into `_enforce_production_gate()`. `should_run()` now branches on `DEV_MODE` first, then on `ENABLE_STARTUP_GATE`, before calling the gate.
- `database.mark_reminders_read()` in `api.py` is guarded behind `not dev_mode`; a diagnostic log line is emitted when the write is skipped.
- `.env.example` and `README.md` were updated to document `DEV_MODE` and `ENABLE_STARTUP_GATE`, including a revised environment modes table with a new `Marks Reminders Read` column.

#### Dev-Mode Routing Flags (`DEV_AI_SYNTHESIS`, `DEV_TTS_PLAYBACK`)

Two new environment flags give fine-grained control over the AI synthesis and TTS paths when `DEV_MODE` is active.

- `DEV_AI_SYNTHESIS` accepts `raw`, `slm`, or `llm`. `core/brain.py` branches on this value when `DEV_MODE` is active; `slm` and `llm` fall through or log accordingly. `raw` bypasses the model entirely.
- `DEV_TTS_PLAYBACK` controls which TTS path runs in dev mode. The Inworld AI branch in `core/speaker.py` was replaced with a `DEV_TTS_PLAYBACK`-keyed routing block.
- Both flags are validated against typed allowsets in `config.py` with normalization and logged fallbacks.

#### PII Masking in Data Clients

Gmail and Calendar dev-mode bypasses were moved out of `core/api.py` and into their respective client modules.

- `clients/gmail_client.py` and `clients/calendar_client.py` now mask personally identifiable information with `[HIDDEN]` sentinels on success when `DEV_MODE` is active.
- Both clients return an offline sentinel string on exception in dev mode, preventing live credential use during local testing.

#### Typed API Response Models

The `/api/v1/trigger` response is now backed by Pydantic models.

- `TelemetryPayload`, `RuntimeMetadata`, and `BriefingResponse` were added to `core/api.py`.
- The `metadata` field was added to the trigger response, carrying `dev_mode_active`, `synthesis_strategy`, and `tts_strategy` at runtime.

---

### Refactors

#### Speaker Subsystem: Pre-Warmed Singletons and Thread Safety

The `core/speaker.py` module was restructured to eliminate per-call initialization overhead and prevent concurrent invocation races.

- `_warm_cloud_clients()` instantiates a `TextToSpeechClient` singleton at import time. When credentials are absent, it logs a skip message instead of raising.
- `_warm_system_subsystems()` initializes `pygame.mixer` once at import time and holds the channel open across all playback calls.
- Per-call `pygame.mixer.init()` and `pygame.mixer.quit()` were removed from `_play_audio_bytes()`; a `get_init()` guard was added in their place.
- `fetch_google_audio()` uses the pre-warmed singleton and raises `RuntimeError` when it is `None`.
- A module-level `threading.Lock` was added; the `speak()` body is wrapped to serialize concurrent invocations.
- `initialize_engine()` was merged into `_speak_pyttsx3_local()` with exception handling around the engine lifecycle.
- Inworld AI integration (`fetch_inworld_audio`, `_HTTP_SESSION`, `requests` imports) was removed entirely. `config.json` was updated to set `primary_tts` to `"google"` and `inworld_voice_id` was removed.

---

### Files Changed

| Area | Files |
|---|---|
| Backend Config | `core/config.py` |
| Backend Logic | `core/api.py`, `core/brain.py`, `core/scanner.py`, `core/speaker.py` |
| Data Clients | `clients/gmail_client.py`, `clients/calendar_client.py` |
| Config & Env | `config.json`, `.env.example` |
| Docs | `README.md` |

---

### Summary Stats

- **3 commits** merged into `v1.4.0`
- **~593 lines added**, **~336 lines removed** across 10 files
- **1 unified dev flag** replacing two legacy flags (`TEST_MODE`, `SHOWCASE_MODE`)
- **2 new routing flags** (`DEV_AI_SYNTHESIS`, `DEV_TTS_PLAYBACK`)
- **3 new Pydantic response models** (`TelemetryPayload`, `RuntimeMetadata`, `BriefingResponse`)
- **1 external TTS integration removed** (Inworld AI)

---

## v1.3.0 - HUD-Renaissance: DATA AS GEOMETRY

**Released:** May 27, 2026

This release completes the visual and data layer of the APEX HUD. Three parallel feature tracks were merged: a live system health monitor with custom SVG gauges, a weather-responsive theme and typographic engine, and a full Formula 1 race schedule pipeline with caching. The dashboard grid was restructured to accommodate all six telemetry card slots at responsive breakpoints.

---

### What's New

#### Formula 1 Race Schedule Pipeline

The APEX HUD now tracks the upcoming F1 race weekend in real time.

- The `sports_client.py` module was rewritten with a full data engine that fetches race schedule data from the Ergast API and normalizes it into a structured `F1_DATA:` JSON payload.
- A 24-hour file-backed cache (`clients/.f1_cache.json`) was added to prevent redundant API calls. On failure, the system falls back to the last known good data.
- UTC-to-Eastern datetime conversion and relative week label helpers were added to the data pipeline.
- `TelemetryCard.tsx` received a `rawScheduleText` prop and a built-in F1 schedule renderer. A balanced JSON extractor parses the `F1_DATA:` prefix out of the raw text stream without requiring a separate API response format.
- A `COUNTRY_FLAG_MAP` of ISO-2 country codes resolves host nation flags from the CDN. Unrecognized countries fall back to a checkered flag.
- Sprint race detection is included: when `sprintScheduled` is true, a labeled badge renders alongside the main race entry.
- `MODULE_F1` and `MODULE_FOOTBALL` feature flags were added to `config.json` and loaded via `core/config.py`.

#### Real-Time System Diagnostics

CPU, RAM, and disk usage are now visible in the HUD at a one-second polling interval.

- `core/scanner.py` gained a `sample_system_vitals()` function using `psutil`, with per-metric error fallback so a single hardware read failure does not crash the response.
- A `GET /api/v1/diagnostics` endpoint was registered in `core/api.py`.
- A `useSystemDiagnostics` React hook polls the diagnostics endpoint every 1,000ms and exposes typed state.
- A `RingGauge` SVG component renders a clamped arc for each metric. At 0% the arc is suppressed; above 100% it is clamped. An N/A fallback state renders when data is unavailable.
- A `SystemDiagnostics` component assembles the three-gauge grid (CPU / RAM / Disk) and is mounted in `App.tsx` inside a full-width `TelemetryCard` slot.
- `SystemDiagnostics` and `DEFAULT_SYSTEM_DIAGNOSTICS` types were added to `frontend/src/types/telemetry.ts`.

#### Responsive Weather Themes and Variable Typography Engine (VTE)

The HUD now responds visually to live weather conditions.

- `AtmosphericThemeContext.tsx` was extended to derive CSS custom properties (`--hud-bg`, `--hud-accent`, `--hud-border-color`, etc.) from the live weather report. Screen colors shift to match current atmospheric conditions.
- The **Variable Typography Engine** was introduced in `TelemetryCard.tsx`. The primary temperature readout's font weight is linearly interpolated between `font-weight: 300` (cold, 40°F) and `font-weight: 800` (hot, 90°F) using `resolveTemperatureFontWeight()`. Boundary clamping prevents out-of-range values.
- The `weatherDetail` field was separated from `weather` in the data layer (`useApexData.ts`, `telemetry.ts`) to prevent layout duplication when weather summary sentences were split into independent display fields.
- `AtmosphericThemeProvider` was moved from `main.tsx` into `App.tsx` and now receives `data.weather` as a direct prop, eliminating a duplicate `useApexData` call.

---

### Architecture Changes

#### HUD Layout Restructure

- The dashboard grid was updated from `md:grid-cols-2` to `md:grid-cols-2 xl:grid-cols-3` to support the six-card layout.
- `BriefingPanel` was refactored to accept `status`, `error`, and `isLoading` as explicit props, with isolated render branches for each system state (idle, loading, error, success).
- Pipeline polling state (`pipelineState`, `isPipelinePolling`) was lifted from `DiagnosticProgress` into `useApexData`, making it available to the full application.
- `DiagnosticProgress` was slimmed down and now receives its state as props from `App.tsx`.

#### Backend Stability

- A `CoInitialize` COM guard was added to `core/speaker.py` to prevent `pyttsx3` crashes on Windows when the speech engine is initialized outside the main thread.

---

### Files Changed

| Area | Files |
|---|---|
| Backend | `core/api.py`, `core/scanner.py`, `core/speaker.py`, `core/config.py`, `config.json` |
| Data Clients | `clients/sports_client.py` |
| Frontend Components | `TelemetryCard.tsx`, `BriefingPanel.tsx`, `DiagnosticProgress.tsx`, `RingGauge.tsx` (new), `SystemDiagnostics.tsx` (new) |
| Frontend Hooks | `useApexData.ts`, `useSystemDiagnostics.ts` (new) |
| Frontend Context | `AtmosphericThemeContext.tsx` |
| Frontend Types | `telemetry.ts` |
| App Shell | `App.tsx`, `main.tsx` |
| Config | `frontend/tsconfig.app.json`, `frontend/vite.config.ts` |
| Repo | `.gitignore`, `README.md` |

---

### Summary Stats

- **3 commits** merged into `v1.3.0`
- **+1,702 lines added**, **~233 lines removed** across 17 files
- **2 new React components** (`RingGauge`, `SystemDiagnostics`)
- **1 new React hook** (`useSystemDiagnostics`)
- **1 new API endpoint** (`GET /api/v1/diagnostics`)
- **1 new backend function** (`sample_system_vitals`)

---

## v1.2.0 - HUD-Renaissance: Pipeline State Visibility

**Released:** May 18, 2026

This release upgrades the APEX dashboard by transforming static loading screens into a real-time, interactive telemetry experience. The system now actively communicates its internal execution state, drastically improving user experience and perceived latency without triggering layout shifts.

### New Features

* **Live Progress Tracking:** Introduced a new `DiagnosticProgress` HUD component that polls the backend every 500ms during an active fetch.
  * Visualizes the 4 core pipeline phases (Gate → Collection → Synthesis → Delivery) via a dynamically lit horizontal step indicator.
* **Staggered Reactive Layouts:** * The dashboard layout now reacts to the live pipeline steps. Secondary modules (like Weather and Schedule) dim to 25% opacity when data is stale, and smoothly transition back to 100% visibility the exact moment their specific backend processing finishes.
* **Thread-Safe Telemetry Backend:** * Added a dedicated `PipelineState` class utilizing a `threading.Lock()` to ensure high-frequency frontend status polls do not interfere with the long-running worker loops.
  * Exposed a new `GET /api/v1/status` endpoint to serve secure, microsecond-latency state snapshots.

### Documentation

* Updated the project `README.md` to reflect the v1.2.0 architecture.
* Integrated a comprehensive Mermaid sequence diagram mapping the asynchronous polling flow, thread-locking, and automated 404 teardown sequences.

---

## v1.1.1 - AI Workforce Calibration Patch

**Released:** May 17, 2026

## What's Changed
- **Rule Configurations Updated:** Revised the operational profiles for the `analyst`, `auditor`, `builder`, `communicator`, and `mechanic` rules.
- **New Scopes Added:** Created directory-bound rules for the `frontend`, `backend`, and `devops` scopes.
- **Documentation Updated:** Modified `README.md` to map and display the new rules along with their targeted directory scopes.

---

## v1.1.0 - The Foundation (React/TypeScript Migration)

**Released:** May 17, 2026

This release replaces the original web interface with a modern dashboard built using React, TypeScript, Vite, and Tailwind CSS.

### Key Enhancements

* **Responsive Layout:** Built a grid interface that automatically adjusts to look great on different screen sizes.
* **Centralized Data Fetching:** Added a single data hook (`useApexData`) to handle all backend requests and manage the loading state in one place instead of using multiple loading places.
* **Text Streaming Panel:** Created a component that displays incoming text updates from the server with a smooth character-by-character text animation.
* **Project Cleanup:** Removed all old web files and renamed the development folder to keep the repository structure organized.
* **Configuration Sync:** Updated paths across configuration files, development rules, and `.gitignore` to match the new directory layout.

### Tech Stack Summary
* **Tools:** React, TypeScript, Vite, Tailwind CSS
* **Structure:** Source code is located in `/frontend` and builds production output to `/dist`

---

## v1.0.0 - The Core Foundation

**Released:** May 15, 2026

APEX is a Python-based personal HUD and automated briefing system — a real-world 
analog to sci-fi AI assistants. It evaluates its environment, pulls live telemetry 
from multiple sources, synthesizes everything through Gemini 2.5 Flash, and 
delivers a spoken audio briefing through a local web dashboard on demand.

### Core Capabilities

**AI-Synthesized Briefings:** Raw telemetry is synthesized into a concise, 
persona-driven audio briefing. The voice, tone, and identity are fully 
configurable via `config.json` without touching core logic.

**Context-Aware Gating:** Before anything runs, the system checks home Wi-Fi 
by SSID, AC power connection, and a 1-hour cooldown to protect API quotas.

**Live Data Connectors:** Modular extractors pull real-time data from OpenWeatherMap 
(local conditions), F1 schedules via Ergast/Jolpica, FC Barcelona fixtures via 
football-data.org, GNews for AI and Global Events headlines, Google Workspace 
(unread Primary Gmail and a 48-hour Calendar window via OAuth2), and a local 
SQLite database for persistent reminders.

**Resilient Audio Engine:** TTS runs a fallback chain — Google Cloud TTS → 
Inworld AI → pyttsx3 offline. Audio is played directly from memory via pygame, 
no temp files written to disk.

### Architecture

**FastAPI Backend:** All gating, extraction, and synthesis logic runs as an 
isolated REST API on `127.0.0.1:8000`.

**Web HUD:** A plain HTML/CSS/JS frontend with no framework or build step, 
using CSS Grid for a responsive bento-grid dashboard.

**Launcher Orchestrator:** `launcher.py` starts the backend and static file 
server as parallel child processes and opens the HUD in a kiosk browser window 
automatically. `launch_apex.bat` wraps this for one-click Windows startup.

### Configuration

`config.json` controls feature flags, TTS settings, and the persona prompt. 
`.env` holds secrets, kept strictly separate from preferences. Each data 
connector can be toggled independently, and safe defaults apply if `config.json` 
is missing or malformed.

### Environment Modes

| Mode | Wi-Fi + Power | Cooldown | Gemini | Gmail + Calendar |
|------|--------------|----------|--------|-----------------|
| Production | ✅ | ✅ | ✅ | ✅ |
| `TEST_MODE` | ✅ | ⬜ | ⬜ | ⬜ |
| `SHOWCASE_MODE` | ⬜ | ⬜ | ✅ | ⬜ |

---

## Pre-v1.0.0

- Check commit history between April 27 and May 15, 2026 for more detailed alpha development information.
