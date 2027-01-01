# Configuration

Use Runtime Settings for everyday preferences and `.env` for credentials and environment-specific setup. This reference explains where settings live, how models and connectors are configured, and which limits apply. For a first run, start with [Getting Started](getting-started.md).

## Frontend experience

APEX opens Home in the browser and Windows desktop app. If your profile has no projects, you can enroll your first project there. Development sandbox data stays separate from production data, and Demo uses a separate in-memory store.

The settings API retains `ui.experience` for compatibility. It accepts `portfolio` (the default) and `classic`. Both values open Home. Startup leaves the saved value and your project choices unchanged.

If startup fails, retry loading Home.

Windows desktop project attachments use the selected profile's native file bindings under `%LOCALAPPDATA%\com.edumarcano.apex\project-file-bindings`. Profile import transfers the saved filename with the reference. Use **Relink file** in the destination profile to choose the original or a replacement. [Attachment privacy](privacy.md#local-storage-and-credentials)

### Workspace upgrade and recovery

Review focus, deck and archive placements before choosing **Upgrade workspace**.
Workspace schema 5 adds completion records. Upgrading a converted profile from versions 1 through 4 also requires a verified recovery copy. Previous archives stay archived. Older builds may reject the new schema.

APEX keeps a `workspace-recovery-*` folder beside the selected database.
It contains a preflight copy of `apex_memory.db` and available local
configuration files. Keep the earliest copy from before the upgrade.
Credentials and desktop file bindings stay in place. Protect these files
and back them up separately.

If verification fails, stop APEX and preserve the entire current profile,
including any SQLite sidecars. Restore the recovery database and matching
configuration into a separate empty folder. Open that copy with a compatible
earlier build and compare projects, text and links before resuming work.
Never point an older build at the converted profile. If you wrote anything
after upgrading, keep both profiles and reconcile the later changes before
switching. Recovery copies contain private data.

### Lynx shared memory

Set `APEX_NOTION_TOKEN` in the environment and choose a shared root in
Settings under Connections. `ask_apex.notion_memory.root` identifies that
root. `allow_read` defaults to false. Access is read-only. See
[privacy](privacy.md#lynx-and-project-data).

### Project layout

The optional `ui.project_layout` object sets Portfolio desktop defaults. Widths are percentages of the split view and accept numbers from 10 through 90. Available space can limit the displayed width.

| Field | Default | Meaning |
|---|---|---|
| `desk_width` | 35 | Browse pane width as a percentage of the Desk |
| `library_width` | 37 | Library inspection width |
| `activity_width` | 38 | Activity inspection width |
| `desk_collapsed` | `true` | Start with Browse closed. Set to `false` to open it by default. |
| `library_view` | `"list"` | Library presentation, `"list"` or `"table"` |

Send `{"ui":{"project_layout":{"desk_width":52}}}` to `PATCH /api/v1/settings` to change only the Desk width. The selected profile's `config.local.json` overrides individual fields in `config.json`. Project-specific choices stay in session memory. The setting excludes project identifiers, searches, selections and drafts.

### Notion project notes

You can save a Notion URL as an ordinary project link without setting up a connection. To review new notes inside APEX, use one parent page per project and create each note as a direct child page. Keep unrelated personal pages outside that parent.

1. Create an [internal Notion connection](https://developers.notion.com/guides/authorization/overview) with only the **Read content** capability. Give it access to the project parent page. Notion extends that access to descendants.
2. Set `APEX_NOTION_TOKEN` in the selected profile's `.env` or the backend process environment and restart APEX. This connection is independent of MCP and other assistants.
3. Copy the parent page link from Notion. Open the project's saved references, connect the page and refresh. APEX uses the page ID, so renaming the page or project preserves the mapping.

Each refresh considers the first 100 blocks on the parent page and reads up to five of the most recently edited child pages. APEX checks each note's title and supported text in its first 100 top-level blocks for changes. Previews show up to 500 characters. Nested pages and media stay in Notion.

To try the connection, use a disposable parent with two child pages. Keep one and dismiss the other, then refresh again. Neither should appear as new. Edit the dismissed note's opening text and refresh to see it again. Remove the connection's access in Notion and refresh to check that previews disappear and the kept link remains. See [local storage and credentials](privacy.md#local-storage-and-credentials).

### Portfolio GitHub access

Public repositories can refresh anonymously. For private repositories or higher limits, set `APEX_PORTFOLIO_GITHUB_TOKEN` in the selected profile's `.env` or the backend process environment and restart APEX. Use a dedicated fine-grained token with read-only **Contents** and **Pull requests** permissions for the repositories you enroll. Grant **Issues** read access to collect open issues and read individual issue details from private repositories. Portfolio uses this credential independently of the GitHub MCP preset.

Release and pull request history can still refresh when GitHub denies issue access. Open pull requests and issues each have their own coverage and retain dated cached results on failure. A GitHub rate limit pauses collection across repositories. [Portfolio API](api.md#portfolio)

## Where settings live

| Location | Purpose |
|---|---|
| Resource `config.json` | Bundled or tracked defaults, Agent prompts, and file-only execution settings |
| Selected data directory `config.json` | Optional operator configuration, read when separate from resource defaults; defaults to the checkout in source runs or `%LOCALAPPDATA%\APEX` when frozen |
| Selected data directory `config.local.json` | Runtime Settings overrides |
| Selected data directory `.env` or process environment | Credentials, development/demo switches, and paths such as the Context vault destination |

The selected data directory is the checkout in source runs. Set `APEX_DATA_DIR` in the process environment before starting APEX to keep data elsewhere; the value must be absolute, and a relative nonempty value stops startup. A frozen Windows app defaults to `%LOCALAPPDATA%\APEX` and rejects a data directory inside the resources or executable installation directory. The selector is read before `.env` is loaded, so `.env` cannot change the active profile. Changing this setting does not copy data; use the desktop first-run Import flow for an explicit copy.

The per-user desktop installer keeps the immutable shell and backend under `%LOCALAPPDATA%\Programs\APEX`; its writable profile stays in `%LOCALAPPDATA%\APEX`. This separation lets the installer replace program files without writing operator settings or persistence into the installation directory.

### Desktop first run and import

On a new Windows desktop profile, choose **Fresh Start** or **Import**. Import first previews managed files from a folder you select. It copies the source SQLite database and supported managed configuration, credentials, caches, and available model weights into the desktop data folder; it does not combine databases or modify the source. Close APEX in the source folder before importing. An active source, an existing destination database, or an invalid core schema prevents the copy. Unsupported retrieval data is retained with a warning when the rest of the profile can be imported.

Fresh Start records that the selected desktop profile is ready without importing another folder. Existing files in that profile are preserved and may still be used; Fresh Start does not clear the profile or a source folder. A failed or interrupted import leaves the source untouched and reports when recovery is required; resolve recovery before starting a backend with that profile. Existing desktop profiles with a database skip the first-run choice but still must recover an interrupted import before startup.

The preview identifies managed files and labels references that stay external or are reused, without showing credential contents or machine-specific paths. An external Context vault stays at its configured destination. Relative credential references are resolved against the selected source when possible; review any reported reference that needs correction.

Configuration layers apply in this order: resource `config.json`, data `config.json` when it is a different file, then data `config.local.json`. Later values override earlier values recursively. Missing optional files are skipped; unreadable or malformed optional files are ignored with a warning. Runtime Settings validates its editable values and writes only to `config.local.json`; an invalid local editable layer is discarded in favor of lower layers. File-only settings such as run limits remain read from the JSON layers.

APEX loads only the selected data directory's `.env`. Existing process environment values take precedence, including during variable interpolation. `PYTHON_DOTENV_DISABLED` disables `.env` loading. Restart after editing configuration files or `.env` directly.

### Browser and desktop shell origins

The loopback API allows the local web HUD origins by default and also allows `http://tauri.localhost`, the Windows desktop shell's webview origin. If `APEX_ALLOWED_ORIGINS` is set, its comma-separated list replaces all defaults. Include every origin the HUD should use, including `http://tauri.localhost` when the desktop shell needs access. An override that omits it will cause the shell's browser requests to be rejected by CORS. CORS does not authenticate callers or make a non-loopback API binding safe.

For example, this override keeps the default development origins and adds another local web HUD origin:

```dotenv
APEX_ALLOWED_ORIGINS=http://127.0.0.1:8000,http://localhost:8000,http://127.0.0.1:5500,http://localhost:5500,http://127.0.0.1:5173,http://localhost:5173,http://tauri.localhost,http://localhost:6000
```

The main writable paths follow the selected data directory:

| Data | Path |
|---|---|
| SQLite database | `apex_memory.db` |
| Backend ownership marker | `.apex-host.lock` (OS lock; marker retained after release) |
| Google OAuth files | `credentials.json` and `token.json` |
| FastEmbed cache | `weights/fastembed/` |

Documentation and demo fixtures remain under the resource directory, including `docs/` and `core/mock/`.

Older profiles can contain settings for retired connectors, report folders and voice. These values do not enable collection, folder scanning or speech playback. APEX ignores legacy `features.news` and email settings. Other saved preferences remain usable.

Runtime Settings changes apply in the running process. Keep credentials out of both JSON files, and keep machine-specific paths and model weights out of source control.

## Runtime Settings

In **Lynx & Models**, enable `ask_apex.allow_project_cloud` to let a cloud model read cached records and pins in the selected scope. This permission defaults to off. Configuring a model or an MCP server grants no project access. Lynx ignores saved external search and provider grounding switches.

**App & Display** stores `ui.reduced_motion` (off by default) and `ui.show_backdrop` (on by default).

The default mapping is `apex` -> `meta/muse-ember-1.1` for fresh profiles. The tracked `ask_apex` defaults include these settings.

```json
{
  "enabled": true,
  "selected_model": "meta/muse-ember-1.1",
  "allow_project_cloud": false,
  "sandbox_mode": false,
  "cloud": { "last_model": "meta/muse-ember-1.1", "effort": "low" }
}
```

`selected_model` chooses the model for new requests. A per-turn model or effort override leaves saved preferences unchanged.

The optional `user_designation` tells Lynx how to address you. APEX preserves the retired `agent_display_name` for recovery. Both fields are machine-local and stored only in `config.local.json`.

The review workspace reads `ui.focus_speed`, `ui.deck_speed`, `ui.return_speed` and `ui.switch_speed`. Each accepts `cinematic` (1.18 s) or `slow` (3.8 s). Only deck entry defaults to slow. Reduced motion skips transitions and keeps those choices. `ui.remember_spotlight` defaults to false. When enabled, the browser stores the selected project ID separately for each mode. `ui.use_last_model` defaults to true. When off, chat model changes leave the saved defaults intact.

The packaged Windows desktop shell has three independent opt-in preferences, all off by default.

```json
{
  "desktop": {
    "launch_on_startup": false,
    "scheduled_notifications": false,
    "completion_notifications": false
  }
}
```

Enable **Scheduled notifications** to request generic Windows reminders while APEX is running, including in the tray. Windows can suppress delivery. After quitting, check overdue reminders in APEX. Next visit reminders stay in the project.

Enable **Launch on startup** to register the installed APEX app for the current Windows user; startup launches hidden to the tray. Disabling APEX in Task Manager stays disabled across restarts. Settings shows that mismatch. **Retry desktop services**, or turning **Launch on startup** off and on, writes the Windows approval again. If startup registration or hidden launch fails, the shell shows a visible recovery window and reports the OS error. Enable **Completion notifications** to show a generic Windows notification after a successful committed Cortex run completes while APEX is hidden or minimized. Notifications are session-deduplicated and contain no run content. These controls are available only in the packaged desktop app; backend preferences are stored in the gitignored `config.local.json`, and actual Windows capability or registration errors are reported separately from the saved preference.

## Models and credentials

Muse Ember 1.1 uses OpenRouter with Low reasoning by default. A saved Gemini 3.7 Flash selection migrates to Gemini Helium. Upgrades and imports keep supported cloud selections and their preferences. If the saved selection was a local model, an unknown model or explicitly empty, `ask_apex.selected_model` is `null`. Choose a model in the Lynx composer before sending a new request. Saving unrelated settings or restarting keeps the selection empty.

APEX ignores retired local generation settings and executable paths. It leaves your model files, environment file and independent services alone. Upgrading does not probe credentials, call a model or transfer local personal-context permission to the cloud. Configure the credential for the provider you choose.

| Provider | Environment variable |
|---|---|
| OpenRouter | `OPENROUTER_API_KEY` |
| Google AI Studio | `GEMINI_API_KEY` |

The APEX Agent routes Ember requests only to Google Vertex Global. You can change models in the Lynx composer. Check [Safety Retention](privacy.md#models-and-connected-services) before sending data.

OpenRouter can charge your balance for this route. To use eligible Google Cloud credits, configure your Vertex credential in [OpenRouter BYOK](https://openrouter.ai/docs/guides/overview/auth/byok/multiple-keys). Make it exclusive for Ember in the workspace that owns your APEX key to prevent fallback to shared paid capacity. Keep Google credentials out of APEX. Endpoint selection alone does not enforce BYOK.

Check OpenRouter's generation details for BYOK and Google Cloud Billing for applied credits. APEX estimates list cost before credits and fees. A zero OpenRouter fee does not mean inference was free. [BYOK fees and allowances](https://openrouter.ai/docs/guides/overview/auth/byok) depend on your plan.

## Briefing profiles

Daily, Catch Up and Deep identify the profile used for a saved briefing. APEX ignores legacy briefing preferences. Open the original conversation to read the saved answer and evidence, or use the [briefing session API](api.md#briefing-sessions). Start a new conversation for a new question.

## Connector credentials

| Capability | Setup |
|---|---|
| Google Calendar | Place Desktop OAuth `credentials.json` in the selected data directory. First authorization creates `token.json` there. |
| MCP services | Enable MCP and the chosen server preset, then configure its environment credential |

The GitHub preset uses `GITHUB_PERSONAL_ACCESS_TOKEN` and Brave Search uses `BRAVE_API_KEY`. Lynx does not discover or call MCP tools. APEX ignores saved Alpha Vantage server entries and leaves stored credentials untouched.

## Google Calendar selection

Google Calendar is an opt-in read-only source for headless use. It defaults to off. To enable it, place the OAuth credentials in the selected data directory and set `features.calendar` to `true` in `config.local.json`. Restart the backend after editing the file.

If you previously authorized Gmail and Calendar together, grant read-only Calendar access when prompted. APEX replaces the shared token only after successful Calendar-only authorization. Cancelling leaves the previous token on disk. APEX will not use it for Calendar requests. Your calendar selection stays in place. Keep credentials and tokens out of source control.

APEX reads only selected calendars. A fresh configuration selects `primary`. An empty list selects none. Set `calendar.show_calendar_names` to `false` to hide calendar labels in Calendar results.

Calendar IDs and this display preference are local runtime settings:

```json
{
  "features": { "calendar": true },
  "calendar": {
    "selected_calendar_ids": ["primary"],
    "show_calendar_names": true
  }
}
```

APEX reads selected calendars independently. Events from successful reads remain available if another calendar fails. APEX does not create events or change calendar visibility.

## Context vault selection

Context vault export is disabled by default, with no selected records. Set `APEX_CONTEXT_VAULT_PATH` in `.env` to an absolute destination directory, then use the settings API to choose records and enable export.

`context_vault.enabled` controls publication. Each scope has a name, enable flag, selected entity and record IDs, excluded record IDs, and an `include_sensitive` opt-in. Only active production records without pending challenges are eligible; sensitive records require that scope's explicit opt-in.

Disabling export keeps existing copies. Changing the destination leaves copies at the previous location for deliberate cleanup. See [Context Vault](context-vault.md) for selection, preview, refresh, and removal procedures, and [Privacy](privacy.md#context-vault-copies) for what exported notes contain.

## Privacy and development modes

Cloud personal context is off by default. Enabling it allows selected saved claims in unscoped production requests. Project conversations exclude this index. See [Privacy](privacy.md#personal-context).

Sandbox mode is available only in `DEV_MODE`, isolates project reads from production, and stores conversation history in the sandbox partition. `DEMO_MODE` takes precedence for demo paths and does not contact configured providers.

## External activity gateway

The standalone gateway accepts caller-declared source IDs. Use a nonempty lowercase ID matching `^[a-z][a-z0-9_-]{0,63}$`, such as `codex` or `grok-bot`. The ID is stored as source attribution; it does not identify or authenticate the software that submitted the report. The server assigns the local `operator` principal and the current production or development sandbox partition.

The submission gateway is separate from the normal APEX launcher. Start it only when another local program needs HTTP or MCP submission:

```powershell
uv run python -m core.activity.gateway
```

The gateway binds to `127.0.0.1:8001` unless `--host` and `--port` select another loopback address and port. Requests must use that selected host and port; the default also accepts the standard loopback aliases. It exposes `GET /healthz`, `POST /v1/activity/reports`, and Streamable HTTP MCP at `/mcp/`. The JSON route accepts `application/json`; MCP exposes only `submit_activity`. Both adapters accept caller-declared source IDs, use the local `operator` principal and current production or development sandbox partition, and write to the activity table in `apex_memory.db`. The main API has no report routes. APEX does not poll a report folder.

The gateway rejects non-loopback bindings, unexpected Host headers, cross-origin browser requests, request bodies above 256 KiB, and more than 30 combined JSON and MCP submission attempts per minute across the process. It does not start Cortex, connectors, the main API, or a second database. `DEMO_MODE` keeps its storage in memory and rejects submissions.

Keep this listener on loopback. Do not place it behind a tunnel, reverse proxy, or public endpoint; the gateway does not authenticate remote callers.

## Bounded run limits

`config.json` sets execution ceilings for asynchronous Cortex runs:

```json
{
  "cortex_runs": {
    "max_concurrent_runs": 2,
    "max_elapsed_seconds": 600,
    "max_retries": 4,
    "max_model_turns": 6,
    "max_tool_calls": 10,
    "event_replay_limit": 512,
    "shutdown_drain_seconds": 30
  }
}
```

`max_concurrent_runs` limits active execution slots before the API returns `429`. `event_replay_limit` sets the in-memory event buffer size per run for Server-Sent Events reconnects. `shutdown_drain_seconds` bounds the application drain for cancelled run workers and application-owned tasks. If work remains active, APEX reports shutdown failure and leaves its dependencies open. The backend host advertises and enforces a total shutdown timeout of this interval plus thirty seconds, including HTTP-task shutdown, dependency cleanup, and forced exit (sixty seconds with the default). A managed parent waits through that advertised timeout before forced fallback. The remaining fields define the immutable stop-limit snapshot applied to each run.

`total_tokens` remains cumulative usage accounting for every provider turn. It does not stop a run: multi-turn requests may resend conversation context, while the provider's context-window checks still protect each individual request. Historical run snapshots retain their recorded token ceiling for history inspection; new snapshots have no cumulative-token limit.

## Archived conversation retention

`config.json` sets how long Cortex keeps an archived conversation before permanent deletion:

```json
{
  "cortex_conversations": {
    "archived_retention_days": 30
  }
}
```

The minimum is 14 days. The period starts when the conversation is archived, not when it was last edited. Repeating Archive does not restart it; restoring and later archiving does. APEX checks at startup and about every 24 hours, so deletion may happen after the exact cutoff. It skips conversations with a pending turn or active run and retries them at a later check. The sweep covers production and development sandbox history; demo mode has no durable history to purge. The existing archived-only Delete action still removes a conversation immediately.

Permanent deletion of a conversation also removes its linked briefing session and any historical speech data. Separately accepted personal-context sources keep their own lifecycle.

## OpenTelemetry GenAI tracing

Install the optional tracing dependencies before configuring export:

```powershell
uv sync --locked --extra tracing
```

Set the following values in `.env` and restart APEX:

- `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`: Destination URL for OTLP HTTP trace export (such as a local Arize Phoenix or OpenTelemetry collector).
- `OTEL_EXPORTER_OTLP_TRACES_HEADERS` or `OTEL_EXPORTER_OTLP_HEADERS`: Optional comma-separated `key=value` headers.
- `OTEL_SERVICE_NAME`: Service name attribute, defaulting to `apex`.

Without an endpoint, APEX does not configure trace export. If the SDK or exporter is missing, it logs a warning and leaves export disabled. Spans record run identifiers, models, token counts, timings, and status. Exceptions escaping a tracing context can also be recorded with their message and stack trace; see [Privacy](privacy.md#distributed-tracing).
