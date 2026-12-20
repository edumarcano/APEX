# Privacy

APEX stores its settings and history locally, but connected services, cloud models, speech providers, and optional tracing can send data outside the machine. The settings you enable and the model you select determine those boundaries. Local storage is not encrypted by APEX.

## Local storage and credentials

`apex_memory.db` holds conversations, run records, briefing artifacts and speech, personal-context evidence and history, review proposals, external activity reports, reminder state, retrieval indexes, action evidence, and Portfolio enrollments. Runtime Settings saves non-secret preferences in `config.local.json`.

Portfolio stores display names, repository slugs, refresh coverage, selected GitHub release, pull request, and issue fields, private pins, and shipping acknowledgements in the selected profile. Projects adds the shortlist, Desk initialization and placement order, Waiting reasons, reference titles and locators, and Start here selections. Profile backups and imports include these records, including cached activity from private repositories. The local Projects home can show selected references and the leading Next up pin. Desk, reference, pin, and Resume reads and local choice changes use `Cache-Control: no-store`. The timeline projection carries pin counts, markers, and acknowledgement state. Portfolio records stay outside unscoped prompts, external report intake, and Context vault publication.

Library searches stay in the loopback request body. APEX reads the selected project's local cache without contacting GitHub, Notion or saved link destinations. Results can include private pin text and pending Notion titles. Blocked GitHub titles and denied Notion notes cannot contribute matches or counts. A pin remains searchable by its own text when its anchor is blocked. Search responses use `Cache-Control: no-store`, and validation errors omit submitted text.

Windows desktop file attachments store the filename and an opaque binding ID with the project. The desktop app keeps selected paths in machine-local binding records scoped to the active profile. The original file stays in its existing location. APEX reads it on demand through the native bridge, and the preview displays Markdown links and images as text. Paths and file contents stay out of loopback APIs, profile imports and connector requests. Relinking writes a new binding and leaves earlier machine-local records on disk. A failed reference save can also leave its binding record on disk. Only the binding on the current reference can be previewed.

In production, Portfolio checks due repositories after the local Projects home renders, after enrollment, or when you select **Refresh**. The backend sends repository identifiers and, if configured, the dedicated Portfolio token to the GitHub API. Project names, choices, saved reference locators, pins, and shipping acknowledgements stay local. Reference candidate searches send their text in the loopback request body. APEX saves a pasted link without visiting it.

Opening a GitHub issue in Portfolio sends its issue number to GitHub for that repository. APEX displays the description, labels, and milestone without saving them to the profile, fetching comments, or loading remote images. Demo and the development sandbox use local data for refreshes and synthetic content for issue and file previews.

Windows desktop completion notifications are off by default. When enabled, they reveal only that an APEX run completed, using the fixed title `APEX` and body `An APEX run has completed.`; they omit prompts, answers, run identifiers, and provider details. Only successful committed Cortex and Briefing completions qualify, and each completion is notified at most once per app session. Notifications are shown only while the desktop window is hidden or minimized. The preference is stored locally with other Runtime Settings.

When you refresh [Notion project notes](configuration.md#notion-project-notes), the backend sends the connection token and page IDs to Notion. It reads the selected parent and direct child pages without searching the workspace, writing to Notion or sending content to a model. Opening Projects does not refresh Notion.

The profile database holds the page mapping, last successful read and the latest pending titles and text previews. Keep and Dismiss remove the preview and retain the note ID, version and decision for up to 256 notes per mapping. Older notes can reappear after that limit. Backups and profile imports can include these records.

Disconnecting the page clears its intake and decisions. If a refresh reports lost access, or APEX starts without the token, APEX clears pending notes and the parent title. The mapping, last successful read and decisions remain. An offline refresh preserves the cached previews. Kept titles and links remain in saved references until you remove them. Disconnecting in APEX does not revoke the connection in Notion.

Credentials use separate storage:

- Provider keys and environment-specific paths belong in `.env` or the process environment.
- Google authorization reads `credentials.json` and writes a local `token.json`. The token file is not encrypted by APEX.
- Microsoft To Do uses an encrypted token cache outside the repository.
- MCP OAuth authorization uses the operating system credential manager. Other MCP credentials are read from the configured environment variables.

Keep credential files, tokens, databases, and local overrides out of source control. Files copied by backups or sync services are governed by those services, including copies of the database or exported notes.

The Windows desktop Import flow copies a selected source profile into its private data folder and leaves the source unchanged. Its preview shows managed file categories and safe labels, not credential values or external absolute paths. Some files stay at external destinations, including the Context vault, report folder, and configured model locations; Microsoft To Do's encrypted token cache uses the existing same-user Windows storage. Later backup or sync copies follow those services' retention and access controls. See [Configuration](configuration.md#desktop-first-run-and-import) for import and recovery behavior.

## Device location

Device location is off by default and requires a saved opt-in plus an explicit foreground Windows permission check in each native app session. Only actual Weather requests acquire a fix. Settings, status reads, preflight checks, tool catalogs, and background workers do not request permission. APEX does not subscribe to continuous position updates or store a location history.

Raw coordinates travel over private process pipes and are sent to Open-Meteo as forecast request parameters. They stay out of the frontend, HTTP status responses, logs, model context, Cortex tool records, and saved Briefing evidence. APEX retains fixes only in memory for at most 15 minutes and clears them when location is disabled, permission is revoked, or the session shuts down. Weather results expose a safe **Current area** label and device source attribution; configured and explicit locations keep their ordinary labels.

## Lynx and project data

Lynx can read a tracked project only when the request selects that project or **All projects**. APEX checks the selection against the current production, sandbox or demo data. Each selection has its own conversation and briefing history. A request without a selection, including a legacy thread or CLI request, has no project access. A saved tool profile cannot grant it.

In **Settings → Lynx & Models**, two independent permissions control where project data can go. Both start off, including after an upgrade.

| Cloud access | External search | What a project request can use |
| --- | --- | --- |
| Off | Off | A local model and scoped local evidence |
| Off | On | A local model and enabled external search tools |
| On | Off | Local or cloud models with scoped evidence, including private pins |
| On | On | Local or cloud models and enabled external search tools |

Cloud access applies to earlier messages and saved evidence too. Switching a conversation from a local model to a cloud model requires cloud access even if the next question contains no project details. Search can send project-derived queries to an external service such as Brave Search, Gemini Search or Gemini Maps. Each service also needs its own configuration. Enabling search alone does not authorize a cloud model.

Project tools read cached data. They exclude local file contents, private file locations and pending Notion previews. Kept Notion references expose only their titles and URLs. Text you type or paste into a message is part of that message.

## Models and connected services

A cloud model request can include your message, selected conversation history, tool definitions, and the evidence allowed for that request. Local models receive those inputs at the configured llama.cpp endpoint. Choosing a local model does not make connected services local: a connector or MCP tool can still contact its external service.

Provider-hosted grounding is separate from APEX tool calls. It is available only when the cloud model supports it and its Runtime Settings switch is enabled. Search or map grounding can send information from the request to the provider's hosted service.

Calendar defaults to off. When enabled, APEX requests read-only Google Calendar access and reads events only from selected calendars. Event titles, times, locations, and calendar labels can enter briefing or Agent prompts. Turning off **Show calendar names with events** hides the labels. Other event metadata remains available to the model. APEX ignores legacy Gmail settings and rejects Gmail tool requests before authorization.

Tools send the arguments needed for their operation to the relevant service, and their results can be returned to the selected model as untrusted data. Lynx cannot propose workspace changes or save personal memories.

## Personal context

Cloud and local personal-context retrieval are independently disabled by default. When enabled, selected current claims can enter model prompts with concise provenance and effective-time labels. Normal claim retrieval excludes full source evidence, knowledge history, and pending replacement text as current knowledge.

Briefings have an additional evidence path. When personal context is enabled, they can include pending review text, selected external report excerpts, and verified action outcomes alongside accepted claims. Pending proposals remain labeled as pending; external reports remain untrusted. Neither becomes accepted knowledge merely because it was included in a briefing.

Original evidence, normalized claims, provenance, and knowledge history are stored locally. Corrections and retractions preserve earlier evidence and history. Records have a sensitivity classification, which carries forward through corrections and conflict resolution when a predecessor is sensitive. Changing that classification adds a history event. The Context vault uses sensitivity to control export; its opt-in is separate from the runtime switches that permit model retrieval.

## External activity reports

Importing a report stores its findings and Markdown locally without accepting them as personal knowledge. When personal context is enabled, APEX can select relevant, non-dismissed report excerpts for briefing evidence and send them to the chosen model. Cloud models receive the excerpts included in their requests.

Cortex can discover and read received reports when the report tools are selected and the chosen runtime's personal-context setting is enabled. Reads are unavailable in demo, development, and sandbox execution. Cloud models receive the report content returned by these tools, including Markdown, findings, and external references when read. Responses are bounded and long reports require continuation reads; an exact read can include a dismissed report. Reading does not authenticate a source, accept its claims, or follow its references.

The run retains its admitted partition and effective model for report access. Turning off personal context blocks subsequent report reads; it cannot retract content already sent to the model.

Accepting a context review linked to a report creates a normalized claim with external source provenance. That claim can later enter ordinary personal-context retrieval when enabled. Normal claim retrieval does not include the full report or its original evidence.

The optional report folder leaves imported files in place. If the folder is synced, its sync service controls the external copies. The separate local submission gateway accepts caller-declared source labels; those labels do not authenticate the submitting program. See [Configuration](configuration.md#external-activity-gateway) for its loopback boundary.

## Briefings

Daily, Catch Up, and Deep use the selected APEX Agent model. Their requests can include current telemetry and selected contextual evidence. Catch Up and Deep can also include historical evidence from previously presented briefings. Cloud providers receive the evidence included in these calls; local inference uses the configured endpoint. APEX does not silently fall back to another model.

Catch Up compares compatible checkpoints separately for each source. It can save a deterministic no-change result without calling a model. Saved artifacts and evidence remain available for local inspection. Follow-up conversation turns can send a limited selection of cited briefing evidence to the model chosen for that turn, including a cloud model.

Deep offers a curated set of permitted read-only tools, separate from the saved Agent tool profile. A model may request reads from enabled connectors or allowlisted MCP services, and bounded results are returned to it. Write, destructive, and provider-hosted tools are excluded. Selected read results are saved with their source trust and capture time; the raw investigation transcript is not persisted. See [Architecture](architecture.md#briefing-routes) for execution and evidence limits.

## Speech

Preparing spoken highlights makes a separate model call using the saved briefing artifact and the original session's model. The saved user designation may also be sent so the script can address the user. That call has no tools, retrieval, conversation history, or fresh telemetry. The validated script and audio chunks are stored locally. Playback uses the stored chunks without another model or speech-synthesis call, and audio is played on the host machine rather than streamed to the browser.

Google Cloud Text-to-Speech receives the text it synthesizes. Kokoro and pyttsx3 synthesize locally. This applies both to prepared briefing speech and short contextual cues. Automatic voice mode can speak cues during collection, briefing generation, and speech preparation; manual and off modes suppress those cues. Prepared briefing speech is played only through explicit controls.

See [Speech Runtime](speech-runtime.md) for installation, fallback, and caching behavior.

## Context vault copies

Context vault export is disabled by default and starts with no selected records. Enabling it writes selected production claims as Markdown under `APEX_CONTEXT_VAULT_PATH`. Sensitive records require a scope's explicit opt-in. Demo and development sandbox sessions cannot publish to the production vault.

Generated notes contain canonical claim text and limited source metadata, but omit original evidence, source locators, and source URLs. Export status confirms local publication only; it does not confirm that another application or sync service copied or indexed the files.

Disabling export retains existing copies. Deselecting a record while export is enabled removes its managed copy on refresh. Changing the destination leaves copies at the previous location for deliberate cleanup. Managed-copy removal affects only files tracked as APEX-owned, leaving handwritten files and `.obsidian/` alone. Copies made by other applications must be managed there.

See [Context Vault](context-vault.md) for selection and cleanup procedures.

## Desktop diagnostic logs

The installed shell appends backend stderr to `backend.log` and setup-helper stderr to `setup.log` in `%LOCALAPPDATA%\com.edumarcano.apex\logs`. A failed backend start also appends one shell line with a safe error code. These files can contain error messages and file paths. APEX does not upload them. Uninstalling the application leaves the logs in place, together with the data profile. Source, launcher, and standalone runs keep writing to the console and do not create these files.

## Retention and deletion

Uninstalling the Windows desktop application removes its installed program files and APEX-owned startup registration. It does not erase the local data profile, saved desktop window state, or the diagnostic logs under `%LOCALAPPDATA%\com.edumarcano.apex\logs`. Removing an installation and deleting its data are separate actions; profile deletion remains under your control. Data kept at external destinations, imported source folders, backups, and sync copies also remain outside uninstall.

Archived Cortex conversations are eligible for permanent deletion after 30 days by default. The configurable minimum is 14 days. Checks run at startup and about every 24 hours, and skip conversations with pending turns or active runs. Deleting a conversation also removes its linked briefing session and speech data. Separately accepted personal-context sources keep their own lifecycle.

Retracting personal knowledge preserves its earlier evidence and history; it is not an erasure operation. Imported report-folder files and copies held by backups, sync services, or external providers are outside conversation deletion.

An existing retired `briefings` table is left untouched. Its contents are not read or migrated into saved-session history and can remain private data in the database. See [Configuration](configuration.md#archived-conversation-retention) for retention settings and [Persistence compatibility](architecture.md#persistence-compatibility) for database startup checks.

## Distributed tracing

Tracing is optional. With the tracing dependencies installed and an OTLP endpoint configured, APEX exports spans to that destination. Its explicit span attributes record identifiers, models, token counts, timings, and status without adding prompt, answer, or tool-result content.

The current tracing contexts can also record exceptions that escape them, including exception messages and stack traces. Error text can contain private information, so exported traces do not have a zero-content guarantee. The collector controls retention and access to exported copies. See [Configuration](configuration.md#opentelemetry-genai-tracing) for setup.

## Development and demo

`DEV_MODE` masks email, calendar, and reminder content before briefing prompts and saved evidence. It does not make every operation offline. The development sandbox uses restricted non-personal tools and separate history. An accepted Cortex run keeps its original production or sandbox partition even if the setting changes while it is running.

`DEMO_MODE` uses temporary storage and deterministic Daily and Catch Up fixtures. Demo paths skip live connectors and model providers, and cannot write to the production Context vault. Optional speech is adapted from the fixture artifact and uses `DEMO_TTS`; selecting Google speech can still send spoken text to Google. The default demo speech engine is local pyttsx3.
