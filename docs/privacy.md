# Privacy

APEX stores its settings and history locally, but connected services, cloud models, and optional tracing can send data outside the machine. The settings you enable and the model you select determine those boundaries. Local storage is not encrypted by APEX.

## Local storage and credentials

`apex_memory.db` holds conversations, run records, briefing artifacts, personal-context evidence and history, review proposals, external activity reports, retrieval indexes, action evidence, and Portfolio enrollments. Runtime Settings saves non-secret preferences in `config.local.json`. Existing databases can also contain reminder records and evidence from retired connectors.

Portfolio stores display names, repository slugs, refresh coverage, selected GitHub release, pull request, and issue fields, private pins, and shipping acknowledgements in the selected profile. Projects adds the shortlist, Desk initialization and placement order, Waiting reasons, reference titles and locators, and Start here selections. Profile backups and imports include these records, including cached activity from private repositories. The local Projects home can show selected references and the leading Next up pin. Desk, reference, pin, and Resume reads and local choice changes use `Cache-Control: no-store`. The timeline projection carries pin counts, markers, and acknowledgement state. Portfolio records stay outside unscoped prompts, external report intake, and Context vault publication.

Library searches stay in the loopback request body. APEX reads the selected project's local cache without contacting GitHub, Notion or saved link destinations. Results can include private pin text and pending Notion titles. Blocked GitHub titles and denied Notion notes cannot contribute matches or counts. A pin remains searchable by its own text when its anchor is blocked. Search responses use `Cache-Control: no-store`, and validation errors omit submitted text.

Windows desktop file attachments store the filename and an opaque binding ID with the project. The desktop app keeps selected paths in machine-local binding records scoped to the active profile. The original file stays in its existing location. APEX reads it on demand through the native bridge, and the preview displays Markdown links and images as text. Ordinary preview keeps paths and file contents out of loopback APIs, profile imports and connector requests. After relinking or deleting a reference, APEX asks the desktop app to remove the unused binding and its Lynx grant. The workspace queues the project and binding IDs until the desktop app confirms removal. Cleanup retries at startup and periodically while running. A failed reference save can also leave its binding record on disk. Only the current binding can be previewed or opened. Image previews use locally decoded pixels. When you open a PDF or office document, Windows passes the file to its registered application. That application controls any subsequent network access. Attaching a file grants no access to Lynx.

In production, Portfolio checks due repositories after the local Projects home renders, after enrollment, or when you select **Refresh**. The backend sends repository identifiers and, if configured, the dedicated Portfolio token to the GitHub API. These refresh requests omit project names, choices, saved reference locators, pins and shipping acknowledgements. [Lynx requests](#lynx-and-project-data) have separate permissions. Reference candidate searches send their text in the loopback request body. APEX saves a pasted link without visiting it.

Opening a GitHub issue in Portfolio sends its issue number to GitHub for that repository. APEX displays the description, labels, and milestone without saving them to the profile, fetching comments, or loading remote images. Demo and the development sandbox use local data for refreshes and synthetic content for issue and file previews.

Windows desktop completion notifications are off by default. When enabled, they reveal only that an APEX run completed, using the fixed title `APEX` and body `An APEX run has completed.`; they omit prompts, answers, run identifiers, and provider details. Only successful committed Cortex completions qualify, and each completion is notified at most once per app session. Notifications are shown only while the desktop window is hidden or minimized. The preference is stored locally with other Runtime Settings.

When you refresh [Notion project notes](configuration.md#notion-project-notes), the backend sends the connection token and page IDs to Notion. It reads the selected parent and direct child pages without searching the workspace, writing to Notion or sending content to a model. Opening Projects does not refresh Notion.

The profile database holds the page mapping, last successful read and the latest pending titles and text previews. Keep and Dismiss remove the preview and retain the note ID, version and decision for up to 256 notes per mapping. Older notes can reappear after that limit. Backups and profile imports can include these records.

Disconnecting the page clears its intake and decisions. If a refresh reports lost access, or APEX starts without the token, APEX clears pending notes and the parent title. The mapping, last successful read and decisions remain. An offline refresh preserves the cached previews. Kept titles and links remain in saved references until you remove them. Disconnecting in APEX does not revoke the connection in Notion.

Credentials use separate storage:

- Provider keys and environment-specific paths belong in `.env` or the process environment.
- Google authorization reads `credentials.json` and writes a local `token.json`. The token file is not encrypted by APEX.
- MCP OAuth authorization uses the operating system credential manager. Other MCP credentials are read from the configured environment variables.

Keep credential files, tokens, databases, and local overrides out of source control. Files copied by backups or sync services are governed by those services, including copies of the database or exported notes.

The Windows desktop Import flow copies a selected source profile into its private data folder and leaves the source unchanged. Its preview shows managed file categories and safe labels, not credential values or external absolute paths. An external Context vault stays where configured. Later backup or sync copies follow those services' retention and access controls. See [Configuration](configuration.md#desktop-first-run-and-import) for import and recovery behavior.

The workspace keeps local project identities, thought text,
earlier text versions, links, event metadata and retry receipts in the
profile database. Receipts can include the original saved text. Treat
database copies as private. Unfinished thoughts are stored locally until saved or discarded. A retired draft retains only its ID, partition and revision. Recovery text stays out of saved thoughts, events and Lynx. The workspace routes do not send thoughts
to external services. Attaching a repository adds it to Portfolio, where
the existing refresh policy applies.


## Lynx and project data

Attaching or previewing a local file grants no Lynx access. A separate
Windows permission binds a read to the selected file identity. Replacing
the file can require a new grant. Authorized excerpts may reach the chosen
model under the project cloud permission. Revocation cannot recall earlier
requests or erase saved conversations.

With shared memory enabled, title searches send the query to Notion.
APEX checks page ancestry against the configured root before returning
matches. Opening a result reads a bounded excerpt and checks membership
again. This does not add the page to Library or write to Notion.

Permanent deletion requires an archived item and confirmation. It removes
local workspace material. Separate chat records and earlier backups can
retain text. Deleted projects no longer open their chats. External files,
GitHub items and Notion originals stay in place.

Lynx can read a tracked project only when the request selects that project or **All projects**. APEX checks the selection against the current production, sandbox or demo data. Each selection has its own conversation and briefing history. A request without a selection, including a legacy thread or CLI request, has no project access. A saved tool profile cannot grant it.

Project cloud access defaults to off in **Settings → Privacy & Data**. Live project questions require this permission. Opening the drawer, changing the model or browsing history sends no request to a model provider. A shortcut fills the composer. Press Send to submit it. Explicit local commands can save, group, move or schedule thoughts without a model request.

APEX checks the entire conversation before allowing a follow-up. A local turn on any branch, mixed or unverifiable model history, or a link to a briefing makes the conversation read-only. A new chat copies nothing.

| Part of a project request | What the cloud provider can receive |
| --- | --- |
| Question | Your text, including anything you paste, or the expanded shortcut question. Configured assistant instructions and personalization also go to the model. |
| History | Recent completed exchanges on the selected branch of a verified cloud chat, even if you switch providers. APEX excludes sibling branches, raw tool history, earlier attachment data, briefing evidence and previous reasoning. An earlier answer can still quote private details. |
| Attachment and lookups | APEX can include a selected passage, saved thoughts, reference titles, cached GitHub records, authorized desktop file excerpts and permitted Notion memory results. Removing an attachment leaves scoped lookups available. |

Lynx cannot browse arbitrary links, fetch live issue bodies or refresh repositories. Project reads exclude local paths, unapproved file contents and pending Notion previews. Project questions also exclude the personal context index, even in **All projects**.

APEX saves source identifiers and short labels with the answer. The answer itself can quote private material. New project answers omit separate copies of raw tool results. Older conversations can still contain tool results and briefing evidence.

## Models and connected services

A cloud model request can include your message, selected conversation history, tool definitions and the evidence allowed for that request. Upgrading from a local model leaves the model selection empty. Choose a cloud model explicitly before asking Lynx.

For OpenRouter, APEX requests `zdr: true`, `data_collection: "deny"` and `require_parameters: true` on every attempt. Muse Ember 1.1 uses only Google Vertex Global. [OpenRouter's Safety Retention policy](https://openrouter.ai/docs/guides/features/zdr) can allow storage for abuse prevention even when the route appears in the ZDR list. Strict zero-retention settings can block this route. Check your account and workspace policies before sending project data. APEX keeps the restrictions in place on failure. You can select another model in Lynx.

OpenRouter may supply reasoning details during a tool call. APEX returns them to the provider for continuation within the turn and excludes them from saved messages and traces. Optional provider spans record the billing source as `apex.is_byok` only when OpenRouter reports a boolean.

Shared Notion memory uses a separate read permission. Lynx cannot use MCP, Google Search, Maps or Calendar. Model replies cannot apply changes, create action proposals or save personal memories. [Google Calendar](configuration.md#google-calendar-selection) remains a separate opt-in, read-only integration. Legacy email settings do not grant Gmail access.

## Personal context

Cloud personal context is off by default. APEX never transfers permission from a retired local model setting. Local embedding and search can run without granting cloud access. For unscoped production requests with cloud personal context enabled, selected current claims can enter model prompts with concise provenance and effective-time labels. Normal claim retrieval excludes full source evidence, knowledge history, and pending replacement text as current knowledge.

Original evidence, normalized claims, provenance, and knowledge history are stored locally. Corrections and retractions preserve earlier evidence and history. Records have a sensitivity classification, which carries forward through corrections and conflict resolution when a predecessor is sensitive. Changing that classification adds a history event. The Context vault uses sensitivity to control export; its opt-in is separate from the runtime switches that permit model retrieval.

## External activity reports

Importing a report stores its findings and Markdown locally without accepting them as personal knowledge.

Project Activity shows repository events. Lynx cannot search or open external reports. The main API has no report routes and APEX does not scan folders.

Accepting an existing context review linked to a report creates a normalized claim with external source provenance. That claim can later enter ordinary personal-context retrieval when enabled. Normal claim retrieval does not include the full report or its original evidence.

The [standalone submission gateway](configuration.md#external-activity-gateway) accepts caller-declared source labels. Those labels do not authenticate the submitting program. Keep the gateway on loopback.

## Briefings

Saved briefings and their evidence remain readable in the original scope. Reading a session does not contact a provider. New conversations do not inherit its evidence. See [retention and deletion](#retention-and-deletion) before removing a conversation.

## Speech

Text-to-speech code is dormant. The app has no speech routes and does not prepare or play audio. Older SQLite databases can still contain briefing scripts and audio chunks.

## Context vault copies

Context vault export is disabled by default and starts with no selected records. Enabling it writes selected production claims as Markdown under `APEX_CONTEXT_VAULT_PATH`. Sensitive records require a scope's explicit opt-in. Demo and development sandbox sessions cannot publish to the production vault.

Generated notes contain canonical claim text and limited source metadata, but omit original evidence, source locators, and source URLs. Export status confirms local publication only; it does not confirm that another application or sync service copied or indexed the files.

Disabling export retains existing copies. Deselecting a record while export is enabled removes its managed copy on refresh. Changing the destination leaves copies at the previous location for deliberate cleanup. Managed-copy removal affects only files tracked as APEX-owned, leaving handwritten files and `.obsidian/` alone. Copies made by other applications must be managed there.

See [Context Vault](context-vault.md) for selection and cleanup procedures.

## Desktop diagnostic logs

The installed shell appends backend stderr to `backend.log` and setup-helper stderr to `setup.log` in `%LOCALAPPDATA%\com.edumarcano.apex\logs`. A failed backend start also appends one shell line with a safe error code. These files can contain error messages and file paths. APEX does not upload them. Uninstalling the application leaves the logs in place, together with the data profile. Source, launcher, and standalone runs keep writing to the console and do not create these files.

## Retention and deletion

Uninstalling the Windows desktop application removes its installed program files and APEX-owned startup registration. It does not erase the local data profile, saved desktop window state, or the diagnostic logs under `%LOCALAPPDATA%\com.edumarcano.apex\logs`. Removing an installation and deleting its data are separate actions; profile deletion remains under your control. Data kept at external destinations, imported source folders, backups, and sync copies also remain outside uninstall.

Archived Cortex conversations are eligible for permanent deletion after 30 days by default. The configurable minimum is 14 days. Checks run at startup and about every 24 hours, and skip conversations with pending turns or active runs. Deleting a conversation also removes its linked briefing session and any historical speech data. Separately accepted personal-context sources keep their own lifecycle.

Retracting personal knowledge preserves its earlier evidence and history; it is not an erasure operation. Previously imported files and copies held by backups, sync services, or external providers are outside conversation deletion.

An existing retired `briefings` table is left untouched. Its contents are not read or migrated into saved-session history and can remain private data in the database. See [Configuration](configuration.md#archived-conversation-retention) for retention settings and [Persistence compatibility](architecture.md#persistence-compatibility) for database startup checks.

## Distributed tracing

Tracing is optional. With the tracing dependencies installed and an OTLP endpoint configured, APEX exports spans to that destination. Its explicit span attributes record identifiers, models, token counts, timings, and status without adding prompt, answer, or tool-result content.

The current tracing contexts can also record exceptions that escape them, including exception messages and stack traces. Error text can contain private information, so exported traces do not have a zero-content guarantee. The collector controls retention and access to exported copies. See [Configuration](configuration.md#opentelemetry-genai-tracing) for setup.

## Development and demo

`DEV_MODE` does not make every operation offline. The development sandbox uses its own project records and separate history. An accepted Cortex run keeps its original production or sandbox partition even if the setting changes while it is running.

`DEMO_MODE` uses temporary storage and synthetic projects with deterministic Lynx answers. Demo paths skip live connectors and model providers, and cannot write to the production Context vault.
