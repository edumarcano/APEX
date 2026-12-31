# Architecture

APEX is a local-first personal intelligence workspace. React provides the interface, FastAPI owns application services and execution, and SQLite stores durable application records. Optional connectors and model providers can send data outside the local process; [Privacy](privacy.md) describes those boundaries.

This document explains how collection, conversations, briefings, and personal context fit together. Use [Configuration](configuration.md) for settings, [API](api.md) for HTTP behavior, and the [frontend guide](../frontend/README.md) for browser state and presentation loading.

## Runtime resource and data paths

APEX resolves immutable application resources separately from operator data. In a source checkout, the backend module locates resources and the data directory defaults to that checkout, independent of the current working directory. An absolute `APEX_DATA_DIR` selects another source data directory. Frozen Windows runs use bundled resources and default data to `%LOCALAPPDATA%\APEX`; their data directory cannot be inside the resources or executable installation directory.

The installed Windows shell and its backend live under `%LOCALAPPDATA%\Programs\APEX`, while the selected mutable profile remains at `%LOCALAPPDATA%\APEX`. The shell starts its adjacent `backend-bundle\apex-backend.exe`; changing or removing installed program files does not own or delete the profile.

Path resolution does not create directories or files. Startup reads the selected profile's `.env` after choosing the data directory. The `.env` file cannot retarget that choice, and `PYTHON_DOTENV_DISABLED` disables loading. Writers create their required data directories when persistence is initialized. APEX does not copy or migrate operator state when the selected data directory changes. See [Configuration](configuration.md#where-settings-live) for the configuration-layer order and operator controls.

## Backend hosting

The backend host supports standalone serving and a managed child with private stdin/stdout control. Both serve the existing HTTP API on `127.0.0.1:8000`. The source launcher uses managed hosting while retaining its static frontend server and browser presentation. The CLI remains an independent HTTP client.

Before application startup, the host reserves the loopback socket and acquires an OS lock in the selected data directory. A port conflict leaves the existing listener untouched. The profile lease prevents another backend from initializing or recovering the same profile; its `.apex-host.lock` marker remains after shutdown, and file existence alone does not imply an active owner. Direct ASGI development also acquires the lease before lifespan startup writes.

Managed control uses version 1 UTF-8 newline-delimited JSON with request correlation, a 64 KiB frame limit, and bounded queues. Ordinary Python and native-library output goes to stderr; stdout is reserved for protocol frames. The parent supplies a launch UUID and compares the child’s private readiness identity with [runtime identity](api.md#get-apiv1runtime) over HTTP before opening the interface. No HTTP shutdown endpoint is exposed.

Parent-channel loss and explicit shutdown use the same bounded lifecycle path. The host advertises the configured application drain interval plus thirty seconds for HTTP task shutdown, dependency cleanup, and forced exit. If work cannot drain, it leaves dependencies and the profile lease intact until process termination.

Successful Cortex runs can emit a private completion event after durable finalization. The event contains only instance identity, run identity, and completion status. Delivery failure does not change the committed run, and the completion event contains no location data.

## Desktop shell ownership

The packaged Windows desktop application uses Tauri for native presentation and process supervision. The installed `apex-desktop.exe` loads the bundled React interface directly in WebView2 and owns one managed `apex-backend.exe` child on `127.0.0.1:8000`. The Tauri identifier remains `com.edumarcano.apex` so Windows retains the existing installed-app identity. The shell does not start the source launcher's static frontend server or a separate browser window. The source launcher keeps its existing browser workflow for development and standalone use.

Before admitting API-dependent workspaces, the shell waits for its child and compares the private managed-start identity with `GET /api/v1/runtime`. A port conflict leaves the existing listener untouched and presents a retryable startup state. A child crash returns the shell to a recoverable state; retry must match a new managed backend identity. API requests, Cortex streams, and cancellation continue through the existing HTTP contracts. The desktop layer does not own conversations, Briefing artifacts, Agent execution, or persistence.

The WebView uses the native application origin and scoped Tauri capabilities. Frontend platform-specific integrations stay behind the platform boundary; the browser presentation does not load native APIs. Closing the desktop window hides it to the tray and leaves the same backend and CLI available. Tray **Show** restores that window; tray **Quit** shuts down its owned backend through the bounded host lifecycle. A second native launch activates the existing window instead of starting another backend. The shell retains and restores window geometry.

Startup and completion notifications are opt-in Runtime Settings stored in the private `desktop_preferences` control message. The native shell applies OS-level settings and reports OS failures separately from saved preferences. Completion notifications are derived only from successful committed Cortex completions, deduplicated for the app session, and use the generic title `APEX` and body `An APEX run has completed.` A hidden or minimized session can show them; run text, identifiers, and provider details are not included.

### Desktop first-run import

The native shell gates its first run on the selected data profile. It offers Fresh Start or a user-selected Import source, while the backend owns preview, validation, copy, and journal recovery. Import takes a consistent SQLite backup and stages managed files before committing; it refuses an active source and any existing destination database. Fresh Start never clears a folder. An incomplete import blocks every host entrypoint from loading profile configuration or persistence until recovery completes. Source data remains intact, and a profile marker records desktop Fresh Start for a database-less profile. See [Configuration](configuration.md#desktop-first-run-and-import) for import inventory and path behavior.

## System components

After boot configuration loads, APEX opens Home from local project data. The Windows shell first verifies the backend identity and completes profile setup. A shared controller checks saved coverage and queues one opening pass for due production repositories after Home renders. Activity, pin history, project management and Settings load on demand. Lynx opens over the mounted workspace. If startup fails, retry loading Home. See [Presentation loading](../frontend/README.md#presentation-loading).

FastAPI owns project data, connectors, settings, conversations, runs, tools, actions, knowledge, retrieval and briefing sessions. Its lifespan initializes services, recovers interrupted work, starts background workers and drains work before closing dependencies. Retrieval loads its optional embedding engine on demand and releases idle sessions after five minutes.

The **APEX Agent** is the single built-in assistant, identified internally as `apex`. The **Cortex Engine** runs its model turns and tool loops. A model choice determines the provider, context limits, reasoning controls, pricing and availability. It does not change the Agent's identity. Naming and workspace definitions belong in [Identity and naming](identity-and-naming.md).

<a id="telemetry-collection"></a>

## Project and Calendar evidence

Lynx reads cached records for the selected project or **All projects**. The backend checks scope against the active partition and keeps conversation and briefing history separate for each selection. Live answers require [project cloud access](privacy.md#lynx-and-project-data). A request without a project selection cannot read project records.

The standalone event reader can use [Google Calendar](configuration.md#google-calendar-selection) when explicitly enabled. The main API has no Classic telemetry routes.

## Conversations and model execution

Conversation requests resolve their model and effective controls before entering the Agent loop:

```text
Conversation turn
    -> resolved model, controls, and partition
    -> permitted context and tools
    -> Cortex Engine bounded model/tool loop
    -> cloud provider
    -> saved answer, execution metadata and consulted sources
```

Conversation storage owns prompts and answers. Request metadata records the model, provider, runtime, controls, and accepted production or sandbox partition. Idempotent replay uses those choices as well as the Agent identity. Once an asynchronous run is accepted, later settings changes affect subsequent requests rather than changing that run's execution choices.

Provider settings and schema projections follow the effective request model, including an explicit override. Google AI Studio (Gemini) and OpenRouter consume native streams even without a live browser observer. Providers own stream cleanup and bounded retries. Google AI Studio can recover an empty non-structured STOP result with one bounded unary call.

### Tools and actions

The server admits a project scope and rechecks permission and tracking before reads and model attempts, including retries. New scoped turns can use native reads appropriate to their scope, including separately authorized file excerpts and shared Notion memory. Unscoped turns have none. Saved restrictions can narrow access, including disabling all reads. MCP tools and provider grounding stay outside Lynx. Explicit local commands use the workspace API. Model requests recheck cited sources at transport, including retries.

| Read | Cached evidence |
| --- | --- |
| `list_projects()` | Priorities, blockers, open counts and freshness within scope |
| `read_desk(project_id)` | Desk order, roles, waiting reason and open pins |
| `search_library(project_id, query, kind?)` | Matching pins, references, issues, pull requests and releases |
| `read_item(project_id, kind, item_id)` | One pin, reference or cached GitHub item |
| `read_activity(project_id, since?, until?)` | Recorded events within the last 56 days, using inclusive UTC dates |

Lynx project tools are read-only. Historical action records retain their original provenance and checksums. Execution and verification belong to the action service, which records outcomes for later inspection.

### Conversation eligibility

The store checks model provenance across all branches, including failed and interrupted turns. A briefing link takes precedence over model history. Only an empty unlinked conversation or a verified cloud conversation can continue. The coordinator checks eligibility before admission and the store checks again when saving the turn.

The request includes completed exchanges from the selected parent chain, dropping older exchanges first to fit the budget. The server uses each shortcut's saved expansion and resolves the current attachment from its identity. See [Lynx and project data](privacy.md#lynx-and-project-data) for exclusions. Local embedding and retrieval remain independent of cloud generation.

### Runs and activity

The `CortexRunCoordinator` executes asynchronous work in a bounded thread pool. It permits one active run per conversation, returns `409` for overlap and `429` when the pool is full, and reuses an existing run for an identical turn request without taking another slot. [Bounded run limits](configuration.md#bounded-run-limits) defines the settings.

SQLite stores run limits, token accounting, turn and tool counts, timings, stop reasons, and completion evidence in a ledger separate from message text. Unfinished runs become `interrupted` on startup. Cancellation is cooperative: execution checks for it at model-turn and tool boundaries.

Server-Sent Events carry live status, answer deltas, tool activity, and measurements. Bounded process-local buffers support reconnect replay; disconnecting the browser does not cancel the run. These buffers do not survive a server restart.

Unscoped answers can retain a bounded activity timeline without reasoning or tool payloads. Project answers retain source identities and short labels for the whole turn. The drawer checks current availability before navigating to a source.

## Briefing routes

The [briefing session API](api.md#briefing-sessions) reads stored summaries, session details and captured evidence within the selected partition and scope. It does not run a model or refresh source data. Briefing conversations are read-only. A new chat starts without the saved artifact or its evidence.

## Personal context and review

The knowledge store separates immutable source evidence from normalized claims. Sources record origin, occurrence time when known, and capture time. Claim-to-source links distinguish direct statements, model interpretations, and unknown derivation; approval does not change how the evidence originated.

Knowledge history records status changes, evidence links, corrections, conflict decisions, and entity reconciliation. Existing `migration_baseline` entries remain historical records; bootstrap does not create new baselines.

Review proposals freeze source evidence, the proposed mutation, reason codes, and affected record, entity, and alias snapshots. Pending proposals stay outside retrieval. Acceptance uses the action executor and verifier, committing the knowledge mutation, history, retrieval synchronization, and decision in one SQLite write transaction. A stale decision must be refreshed before the operator decides again.

Only unscoped production requests with cloud personal context enabled can retrieve claims. Context assembly reloads retrieved records from the knowledge store before adding them to a prompt. Only active or explicitly conflicting records are eligible, so stale retrieval entries cannot restore superseded or retracted claims. Claims carry provenance, effective-time labels, and inspection references. A pending review marks the current claim as uncertain without inserting its proposed replacement into retrieved context.

Retrieved context remains untrusted reference material and counts against the model context budget. The context API exposes current wording, original evidence, history, and review decisions separately.

## Context vault publication

The knowledge store remains canonical; the configured vault is a generated Markdown copy. A worker owned by the FastAPI lifespan coalesces committed production changes and publishes selected scopes off the event loop. Manual refresh and managed-copy removal use the same serialization boundary.

Each source transaction advances the production knowledge revision. The worker checks revisions before and after snapshots and publication. If knowledge or the saved selection changes during a refresh, it keeps the state dirty and reconciles again.

SQLite retains ownership hashes, interrupted work, revisions, counts, timestamps, and sanitized errors. Startup recovers pending publication. Failures keep dirty state, receive bounded retries, and then wait for a new change or manual refresh. Disabling publication keeps existing copies; explicit removal deletes tracked files without pruning the destination tree. Completion means files were published locally, not that another application synced or indexed them. See the [Context vault guide](context-vault.md) for selection and cleanup.

## External activity reports

External reports are immutable input, separate from accepted knowledge. Their store records receipt identity, partition, caller-claimed source label, and idempotency key. The separate `new`, `reviewed`, or `dismissed` disposition can change without modifying the report. Valid source-label syntax does not authenticate the caller.

Reports are not indexed for general personal-context retrieval or promoted automatically.

Project Activity reads repository events independently of this store. Lynx has no report search or detail tools. The main API exposes no external report routes and the backend does not scan folders.

The opt-in loopback gateway exposes submission through JSON HTTP and Streamable HTTP MCP. It writes to the activity store, uses the local `operator` principal, and derives the partition server-side. It does not expose report reads, main application routes, Agent execution, actions, or proxy access. Its process-wide limit is 30 combined JSON and MCP attempts per minute. Because it does not authenticate remote callers, it must not be exposed through a tunnel or reverse proxy. Setup belongs in [Configuration](configuration.md#external-activity-gateway).

## Persistence and lifecycle

SQLite owns conversations, runs, briefing sessions, knowledge and review history, actions, external reports, Portfolio records, and derived retrieval records. The browser owns presentation state. Vault notes and retrieval indexes are derived from application records.

Portfolio keeps stable project, repository, and item IDs in the selected profile. Production and development sandbox rows use separate keys, and demo uses its own in-memory database. The timeline reads SQLite directly. A separate refresh endpoint resolves the GitHub repository ID, reads both feeds by that ID, and commits validated items and coverage together. The lifecycle-owned GitHub session reads up to two pages of 50 results per feed. A verified rename updates cached links while preserving local IDs.

Project Activity derives Feed and Timeline from the same eight-week UTC window. Feed groups releases and merged pull requests by local day. Timeline also includes pull request openings and closings and groups events by local Monday–Sunday week, retaining partial weeks at both boundaries. Both views open the project inspector. Desk Browse and Library query open work separately.

**Mark shown as read** captures the eligible item IDs shown in the filtered project Feed at activation. The set excludes merges inside collapsed maintenance groups and stays fixed during refreshes. The client submits up to 100 IDs per batch, retains successful acknowledgements and retries only unconfirmed IDs. Read status follows item identity, so a newly collected event with an older source date can still appear unread.

Portfolio v9 adds project choices, saved references, and a project-choice revision per partition. The ordered shortlist is independent of enrollment order and Active or Paused status. Start here and Waiting reference IDs are constrained to the same project. A reference holds its own title and a source locator or local source ID, so a missing target can be repaired without losing the selection. Profiles at v8 retain their project, item, pin, and acknowledgement rows when the new tables are created.

On shutdown, FastAPI closes run admission and drains active runs and application-owned tasks before releasing stores, connectors and other dependencies. A failed drain leaves dependencies open, avoiding cleanup underneath a running worker. The [backend host](#backend-hosting) enforces the overall shutdown deadline and retains profile ownership until it can release safely or the process exits.

### Notion project notes

Portfolio v11 adds a page mapping and a note table keyed by partition and project. An explicit refresh reads Notion outside the database transaction. A refresh ID prevents a late response from replacing a newer read or restoring a disconnected source. Each review action checks the note version within the current mapping. Keep saves a standard link and records the decision in one transaction. See [retention and access removal](privacy.md#local-storage-and-credentials).

### Project Desks

Each project has a persistent Desk in its own partition. Upgrading from before Portfolio v12 places Start here, the Waiting reference and all Next up pins in that order. Pins sort newest first with a stable ID tie-break. A saved pin reference and its pin share a placement. New projects start with an empty Desk. The initialization record survives removal of the last object, so reopening an empty Desk leaves it empty.

Portfolio v13 removes completed pins from the Desk and clears their roles while retaining saved references, Library entries and independent Waiting reasons. Next up pins remain active notes with their existing placement and Resume metadata. Completion and Undo check the pin, Desk and project-choice revisions in one write transaction. A temporary SQLite table records the previous status, placement and roles for Undo in the running session. It contains no pin text.

Layout records contain ordered identities. Saved references supply the displayed sources, and project choices own both roles and the independent Waiting reason. A placement transaction checks both displayed revisions and source availability, reuses placed or saved references, and commits missing references, order and role changes together. A failure rolls back the entire selection.

Desk Browse and Library share the local query and inspector. Library keeps typed item identities, filters, paging and inspection history in the project session. It resolves those identities against current results before showing content. Only layout defaults such as pane widths and the list or table preference persist in profile settings. Library submits explicit selections in result order through one placement request.

A changed placement advances the project’s Desk revision once. Creating references or changing roles also advances the partition’s choice revision once. A request that changes nothing preserves both revisions. Undo submits the previous order and roles against the revisions returned by the successful edit. Newly saved references remain in Library.

### Persistence compatibility

The v2.0.0-beta.6 database schema is the supported upgrade floor. Before bootstrap or recovery, startup checks core persistence versions and required table shapes through a read-only connection. Fresh databases receive the current schema. A supported profile with no Portfolio tables gains the new domain at startup. A partial or unsupported core domain stops startup before bootstrap writes.

Fresh `cortex_runs` tables no longer allow `max_total_tokens` as a stop reason. Existing databases may retain that older table constraint; this does not block startup, and APEX does not rebuild it automatically. To normalize an existing database, stop APEX and run `uv run python scripts/normalize_run_constraint.py --database path\to\apex_memory.db --apply`. Without `--apply`, the command checks eligibility without changing the database. It refuses unsupported table shapes and rows that use the retired stop reason. On an eligible apply, it takes a uniquely named adjacent SQLite backup, then rebuilds only the `cortex_runs` table and validates its rows, indexes, triggers, foreign keys, and database integrity before committing. The `RunLimitSnapshot` reader still accepts historical snapshots containing `max_total_tokens`.

Unsupported retrieval persistence disables retrieval for that run while canonical knowledge writes continue without derived synchronization. Conversation deletion and archived-conversation retention are also deferred because message deletion triggers can update retrieval rows. Manual deletion returns `409 Conflict`; retention logs the failed sweep and retries on its next scheduled pass.

Existing databases can retain historical reminder records, speech scripts and audio chunks. The app exposes no speech preparation or playback routes. Initialization leaves any residual retired `briefings` table untouched. See [Configuration](configuration.md#briefing-profiles) for ignored legacy preferences and [Privacy](privacy.md#retention-and-deletion) for retained data and deletion boundaries.

## Workspace persistence

The host leases the profile before opening its stores. For pending legacy
projects, preflight checks the database and creates a consistent SQLite
backup before writable initialization. The browser and Windows shell use
the same backend startup path after profile admission. Import leaves the
source in place. Demo uses a separate in-memory database.

Portfolio v14 fences earlier writers. The workspace has its own version
marker. Each partition converts independently. Preview rehearses the
mapping in memory. Confirmation checks the recovery files and compares
project inputs again inside the write transaction. The transaction imports
pins and links, places projects and advances the schema. A partition with
live projects and no active shortlist needs an explicit focus choice.
See [upgrade and recovery](configuration.md#workspace-upgrade-and-recovery).

Home stores the complete live arrangement under the collection revision.
Home stages swaps locally until Done. Both lists change in a
single transaction. Spotlight is local to the running session. The renderer
uses the permanent project ID for the dust pattern and motion. Size counts
all thoughts and non-pin references. Dust uses active thoughts. Brightness
uses the newest dated text version. Atmosphere counts rolling seven-day
intervals with writing during the last 56 days. Older undated imports add
no invented activity dates.

Thought saves use the Portfolio write transaction. Current metadata points
to immutable text versions. A metadata change increments the thought
revision without replacing the text version. A filing changes the destination
in place. Operation receipts share the transaction with events and links.
A repeated operation returns its original result. A failed write rolls back
the entire batch.

Workspace schema 2 adds groups, a single bookmark per project and an
immutable text version for each current decision. Version 1 remains readable
until the first thought mutation installs the additional tables in its
transaction. Filing and its Undo move unfinished edits with the thought.
Only uninterrupted filing changes advance the expected revision automatically.
When the base text version still matches, the writer can keep draft text and
adopt current metadata. Other conflicts retain the option to copy the text.
Draft writes check both project IDs inside the write transaction so a late
first write cannot recreate private material after permanent deletion.

Relinking or deleting a desktop reference records pending cleanup in the
workspace operation log in the same transaction. The managed host replays
small batches at startup and periodically. The desktop app removes the
grant before the binding and echoes the retirement frame on success.
Only a matching instance, project and binding can clear the pending record.


Archiving clears the bookmark and reminder. Ordinary restoration keeps
both clear. Undo checks every affected revision before restoring prior state.

A scheduled reminder stores an absolute instant. The workspace evaluates it
locally on entry, while open and after the window regains focus. Next visit
stores the project entry UUID at save time. A later entry has a different
UUID. Refreshing the board or opening a dialog keeps the original UUID.
Next visit stays in-app. When Scheduled notifications is enabled, the managed
host checks active scheduled reminders every five seconds, even when the
Windows shell is in the tray. It coalesces newly due reminders into one
`scheduled_reminder` control frame with an instance ID and sequence number.
No thought text or project identifiers cross the pipe. The shell attempts a
generic toast once per sequence. A fresh session skips past deadlines. The
in-app list still shows missed reminders.

## Distributed tracing

When configured, OpenTelemetry exports failure-isolated traces for the root run (`invoke_agent`), model calls, and tool execution using GenAI semantic conventions. Explicit attributes contain model identifiers, tokens, counters, and timings without adding prompt or answer content. Exceptions escaping tracing contexts can still record messages and stack traces. See [Configuration](configuration.md#opentelemetry-genai-tracing) for setup and [Privacy](privacy.md#distributed-tracing) for that limitation.
