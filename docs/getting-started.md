# Getting Started

This guide takes you from a clean checkout to a first run of APEX. Start with the demo to explore the interface, then configure the models and connected services you want to use.

## Prerequisites

The validated development baseline is Windows with:

- Python `3.14.x`
- [uv](https://docs.astral.sh/uv/)
- Node.js 24
- npm

Run every command below from the repository root unless the step explicitly changes directory.

## Install the locked environments

```powershell
uv sync --locked

cd frontend
npm ci
npm run build
cd ..
```

`pyproject.toml` and `uv.lock` define the Python environment. `package-lock.json` defines the frontend dependency graph. Use `npm install` only when intentionally changing frontend dependencies.

## Run the credential-free demo

If you do not already have a `.env` file, copy the example:

```powershell
copy .env.example .env
```

Set the following value in `.env`:

```dotenv
DEMO_MODE=true
```

Then launch APEX:

```powershell
uv run python launcher.py
```

Demo mode uses static telemetry, deterministic Agent responses, and fixed Daily and Catch Up briefing fixtures in an in-memory database. It skips live connectors and model provider calls, and its sessions reset when the demo process stops. Deep briefings are unavailable in demo mode. Optional speech uses `DEMO_TTS`, which defaults to the local pyttsx3 engine; selecting Google speech requires its credentials and sends spoken text to Google.

<p align="center">
  <img
    src="assets/apex-launch.png"
    alt="APEX Launch screen with workspace navigation and Settings"
    width="900"
  >
</p>

<p align="center">
  <em>The Classic fallback shows Launch. APEX normally opens on Home.</em>
</p>

### Try Portfolio

APEX opens on **Home**. If startup fails, retry or choose **Open Classic**. See [frontend experience settings](configuration.md#frontend-experience) for existing profiles. Demo starts with synthetic projects and resets project changes when the demo backend restarts.

In production, choose **All projects → Manage projects** to open the **Projects** tab in Settings. Enter a display name and a GitHub repository slug such as `sample/atlas`. Portfolio saves the project locally and checks GitHub for historical activity, open pull requests, and open issues.

The gear opens the same Settings dialog. Use **Lynx & Models** for model preferences and project permissions, **Sources & MCP** for connections, **App & Display** for desktop and motion preferences, and **System & Diagnostics** to check backend and SQLite health.

Home shows your first four active priorities as stars. Select a star or its name to open the project. Hover over a star or focus it with Tab to read the full cue and confirmed open pull request and issue counts. With incomplete coverage, more work may be open. Press Escape to dismiss the card or select **Open Desk** to enter the project.

Further priorities appear in rank order beside **On deck** in the bottom dock. Search **All projects** to find a paused project. Use the row options to adjust priorities or **Manage projects** at the bottom to change enrollment.

Drag one star onto another to swap their ranks. Drag an **On deck** project onto a star to take its place, or use **All projects** to insert it before another priority and keep both in focus. Drag a priority to **On deck** to remove it from focus. Press Escape or release outside a destination to cancel. **Undo** reverses the last move while its revision is current.

For keyboard or touch, open the project's options. Choose **Bring into focus** to append it or use **Move up** and **Move down** to adjust its rank. Pausing preserves its place for when you resume it. **Set waiting** records a short reason, a saved reference, or both.

Select a star to open its **Desk**. When you first upgrade from a version without Desks, existing projects bring in **Start here**, the **Waiting** reference and all **Next up** pins, newest pin first. New projects start empty. The Desk remembers your arrangement, even if you clear every slot.

Select **Lynx** or press **Ctrl+K** to open a conversation over your workspace. Home starts in **All projects**. Desk, Library and Activity start in the current project. Select **Ask Lynx** in the inspector to include the selected item. Changing scope switches conversations. Expand the drawer to browse conversation history.

Choose **Catch me up** for a saved comparison in the current scope. **Portfolio brief** is available in **All projects**. **What's blocked** and **Open PRs** stay in the conversation. Select an evidence chip to open an item in Library or a project summary on Desk. If an item is gone, Library reports it as unavailable. Expand **Source coverage and limits** to check which cached records the briefing used.

The composer remembers your model and reasoning preferences. Review [project data permissions](privacy.md#lynx-and-project-data) before using a cloud model or external search.

Use the project header to switch between **Desk**, **Library** and **Activity**. Select the project name to switch projects or choose **Home** to return to your shortlist.

Press **N** or choose **New pin** in any project view to write a private note on Desk. Press **Enter** to save or **Shift+Enter** for a new line. To attach a note to an issue or pull request, select its title in Browse and write the note in the inspector. APEX keeps separate drafts for the project and each item in memory during the session.

Recent active notes outside **In focus** appear under **Private pins**. Choose **Add to focus** to place one on Desk. **Mark done** removes the pin from focus and clears its roles. The Waiting reason stays. Choose **Undo** within five seconds to restore the pin, its position and its roles. **Reopen** returns it to active notes. You can then add it to focus again. Choose **All pins** to browse active pins. Find completed notes in **Library** with the **Done** filter. Select a completed pin and choose **Reopen** in the inspector. A reopened pin is a note, even if it was previously **Next up**.

On a wide Desk, **Browse** starts closed and remembers your preference. Open it to see confirmed open issues. Switch to **PRs**, **Pins** or **Saved**, or press **/** to search. Check the coverage before treating an empty list as complete. Select a title to inspect cached information. Reading live issue details requires a separate action.

Use the plus button to add several results without leaving Browse. Press **B** to toggle the pane. Drag the divider or focus it and use the arrow keys to change its width. On smaller screens choose **Back to Desk** to return.

Open **Library** to search the whole project. Choose **Full Library** from Browse to carry over its scope, search and sort order. Choose **PRs**, **Issues**, **Pins** or **Notion** to narrow the results. **All work** clears filters and keeps your search. Scroll across the filter row for more sources and states, grouping and sort order. Switch between list and table on wider screens. Hover over the coverage icon or focus it with the keyboard to see the last GitHub checks. The search uses local data. An unknown issue status means APEX cannot confirm whether the issue is open.

Select a title to inspect it. Choose **Close inspector** to return to the results. When inspecting a related item, **Back** returns to the previous item. **Locate on Desk** takes you to an existing object. Check one item to reveal the selection controls. Check more items individually or use **Select page** to include all eligible items on the latest page. Load more results to extend your selection up to 100 items. Changing the search or filters clears the selection. **Add to focus** places the selected items in result order as one change.

Choose **+ Sources** to manage sources without leaving the collection. In **Saved References**, save a link or thread, attach or relink a local file in the desktop app, or edit and remove saved references. In **Notion Notes**, refresh explicitly and review pending notes. **Keep** saves an ordinary link that you can add to focus. **Dismiss** removes the suggestion. Use **Minimize to Desk** to leave an unfinished link, thread or Notion address and resume it when you return to Library.

A closed issue stays on your Desk until you move it. Clear **Waiting** when the dependency is resolved.

Drag objects to rearrange them or assign either role. You can also use the object's controls. Returning an object to the Library keeps the source. If it holds a role, confirm which assignments will clear. A separate Waiting reason stays in place.

Assign **Start here** or **Waiting** to bring an item into focus in the same step. The previous holder stays on Desk. Choose **Undo** in Desk or Library, or press **Ctrl+Z** (**Cmd+Z** on Mac) outside an editor, to restore the previous order and assignments. References saved during placement stay in Library. If another window has changed the Desk, review the updated layout before trying again.

**Waiting** takes priority on Home while the project is blocked. **Start here** remains available on the Desk. Without either choice, Home shows the latest **Next up** pin when available. You can copy a coding app's thread locator or use **Repair source** if a saved target is unavailable.

With [Notion project notes](configuration.md#notion-project-notes) connected, refresh the project's saved references to review notes from its selected page. **Keep** saves a link and **Dismiss** hides that version. Both leave the original note, project order and Start here selection unchanged.

In the Windows desktop app, choose **Attach file** in **Saved references** and select a UTF-8 Markdown or text file up to 512 KiB. Select its filename in project detail or on Home to preview the current contents. Use **Relink file** if the file moves or the reference came from an import. Relinking keeps your Start here and Waiting selections. In the browser, the saved filename is visible and preview is available in the desktop app. Demo and the development sandbox offer **Attach sample file**.

Open **Activity** in the project header. **Feed** shows releases and merges from the last eight weeks, newest first. Choose **All events**, **Releases**, **Merges** or **Unread**. Select an event title to open the inspector. For open issues and pull requests, use **Browse** on Desk or search **Library**.

Expand a maintenance group to include its individual merges before choosing **Mark shown as read**. The action covers only releases and merges shown by the current filter when you choose it. It skips hidden events and anything that arrives while APEX saves the change. Opening an event or refreshing the project leaves its read status unchanged.

Switch to **Timeline** to see when pull requests opened or closed alongside releases and merges. Scroll down for older weeks. Select a week heading to collapse or expand it. Timeline skips quiet weeks and combines a pull request's opening and final event when both fall in the same local week.

Select an issue in Browse or Library and choose **Read issue** in the inspector. APEX shows the description, status, labels, and assigned milestone. Use **Open in GitHub** for comments and actions. A saved issue can still open after it closes. If GitHub is unreachable, the saved title remains available. A pasted issue URL stays a regular browser link.

Home opens from local storage. Once Home is visible, Portfolio checks due repositories, subject to their saved coverage and cooldowns. Use **Manage projects** for collection details or to **Refresh** a repository directly. Coverage appears separately for history, open pull requests, and open issues. Saved activity remains visible when GitHub is unreachable.

Untracking hides a project and stops collection. Use **Restore** under **Inactive projects** in **Manage projects**, or enroll the same display name and repository again. The restored project keeps its saved shortlist position, Waiting state, references, and pins. Demo and the development sandbox use synthetic activity. For private repositories, see [Portfolio GitHub access](configuration.md#portfolio-github-access).

Add a private pin to a project, release, pull request, or issue. You can read and edit saved pins while GitHub is unreachable as long as the local APEX backend is running.

## Run the full local system

Stop the demo and set this value in `.env`:

```dotenv
DEMO_MODE=false
```

Read [Privacy](privacy.md) before connecting personal services or using cloud models, then restart APEX after changing `.env`:

```powershell
uv run python launcher.py
```

Once APEX is running, open Runtime Settings to choose a model and enable the features you intend to use. [Configuration](configuration.md) explains the required credentials and local model setup. APEX can open without a model provider credential, but live Agent responses and generated briefings need an available model.

The launcher:

1. Starts a managed backend on `127.0.0.1:8000`.
2. Starts the compiled frontend on `127.0.0.1:5500`.
3. Matches API runtime identity to its launched child, then waits for API readiness and frontend availability.
4. Opens a supported browser in an application window when possible.
5. Stops both child servers when the tracked browser closes.

If the launcher uses the operating-system default browser, it cannot track that browser process. Press `Ctrl+C` in the launcher terminal to stop the servers.

Stopping the launcher requests graceful backend shutdown and waits through the backend's advertised timeout. A port conflict or another backend owning the selected data profile stops startup without attaching to or terminating that process. Stop the existing instance yourself, or select a different data profile after freeing port 8000; the host does not choose another port.

The Windows shortcut wrapper uses the same path:

```powershell
.\launch_apex.bat
```

For a desktop shortcut, set the shortcut's **Start in** field to the repository root so relative paths resolve correctly.

## Run the backend without the browser

For API and CLI use without the launcher or frontend server:

```powershell
uv run python -m core.backend_host serve --standalone
```

`uv run python -m core.api` is the equivalent standalone entrypoint. Both retain the configured development/demo behavior and selected data directory. Stop the host with `Ctrl+C`; see [Backend hosting](architecture.md#backend-hosting) for ownership and shutdown behavior.

For the Windows x64 frozen backend and standalone CLI build, see [Windows backend bundle](backend-bundle.md).

## Run the servers manually

Use two terminals from the repository root.

Terminal 1: API

```powershell
uv run python -m uvicorn core.api:app --host 127.0.0.1 --port 8000 --reload
```

This reload workflow lets Uvicorn manage development-process exit. Use the standalone host above for its enforced shutdown timeout and socket ownership checks.

Terminal 2: compiled frontend

```powershell
uv run python -m http.server 5500 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:5500`.

For frontend hot reload, run this instead of the static server:

```powershell
cd frontend
npm run dev
```

Vite serves on its development port and calls the FastAPI process at `127.0.0.1:8000`.

## Windows desktop installation

The per-user Windows installer places the shell and its bundled backend under `%LOCALAPPDATA%\Programs\APEX`. APEX keeps its mutable profile separately under `%LOCALAPPDATA%\APEX`; uninstalling the application does not remove that profile. See [Configuration](configuration.md#where-settings-live) for the data directory and [Privacy](privacy.md#retention-and-deletion) for deletion boundaries.

The installer uses the WebView2 download bootstrapper. If the WebView2 Runtime is already installed, setup can use it directly; if it is missing, setup needs network access to download it. The installed app does not require Python, Node.js, Rust, or developer tools.

Before upgrading, quit APEX from the tray and stop any separately started APEX backend or CLI process that is using the installed program files. If setup detects a running installed process, it asks you to quit it and retry; it does not force-terminate it.

For the installer build, packaging command, artifact location, and validation steps, see [Windows backend bundle](backend-bundle.md#desktop-build-installer-and-validation).

## First run in the Windows desktop app

The desktop app asks whether to start fresh or copy an existing APEX data folder before opening the interface. Choose **Import** to preview a stopped source checkout or another supported data folder, review the managed files, and copy them into the desktop profile. If the source process used `APEX_DATA_DIR`, choose that actual data folder directly; the desktop app does not search a source `.env` to discover it. Import does not merge profiles and leaves the source unchanged. Close APEX in the source folder before importing so its SQLite database is not changing during the copy.

Choose **Fresh Start** to start the selected profile without importing another folder. Existing files in that profile are preserved and may still be used; Fresh Start does not delete or reset a checkout, another profile, or files outside the selected desktop data folder. You can keep using the source checkout separately.

The preview lists the managed files that will be copied. Some destinations remain where configured, including the encrypted Microsoft To Do token cache and external Context vault, report-folder, and model paths. The import flow reuses the existing same-user Microsoft encrypted storage where supported; it leaves those cache bytes in place. Correct any reported credential reference after setup. See [Configuration](configuration.md#desktop-first-run-and-import) for profile and path rules.

## Explore the workspaces

APEX opens on Launch without collecting telemetry or running a briefing.

1. Open **Overview** and select **Collect Telemetry** to check connected services and populate the grid. This does not run a model.
2. Open **Briefing**, choose **Daily**, and generate a session. In demo mode this uses a fixture; outside demo mode it uses the model selected in APEX Agent settings. The saved result can be continued in its linked Cortex conversation.
3. Open **Cortex** to talk directly with the Agent. You can do this without collecting telemetry first.
4. Open **Reports** to inspect imported external activity reports.

Personal-context retrieval is off by default for cloud and local models. You can still inspect and manage local records through Cortex's Context inspector. Exporting selected records as Markdown is also off by default; see [Context Vault](context-vault.md).

Normal sessions are stored in the local `apex_memory.db`; demo sessions are temporary. If you are opening an existing database, see [Persistence compatibility](architecture.md#persistence-compatibility) for the supported versions and startup checks.

## Troubleshooting

### The browser never opens

Read the launcher error first. A bind conflict, failed readiness probe, missing frontend build, or early child-process exit suppresses browser launch. Run the API and static server manually to isolate the failing side.

### The frontend build is missing

Rebuild it from `frontend/`:

```powershell
npm run build
```

The launcher serves the root `dist/` output produced by Vite.

### Port 8000 or 5500 is already in use

Stop the existing APEX process or other service using the port. APEX intentionally uses fixed loopback ports because the frontend API constants, launcher, and allowed origins agree on them.

### Readiness fails

`GET /api/v1/health/ready` checks the runtime settings snapshot and a lightweight SQLite query. Inspect the API terminal and database access. Runtime Settings reports invalid local overrides and falls back to tracked defaults. Optional external providers do not affect readiness.

### A local model is unavailable

Confirm the llama.cpp backend is running and the router lists the selected model-based runtime alias. Cold loads can also be blocked by the model's CPU or RAM gate.

### Live connectors return no data

Confirm the connector is enabled, its required credential is present, and the preflight or telemetry health reason. Disabled connectors deliberately make no network or authentication attempt.

### Google authorization changed

Google Calendar is optional and defaults to off. If you previously connected Gmail and Calendar together, follow the [Calendar reauthorization steps](configuration.md#google-calendar-selection) before reconnecting. APEX no longer reads Gmail.

## Next references

- [Configuration](configuration.md) for all settings and provider boundaries
- [Architecture](architecture.md) for runtime ownership and failure behavior
- [Privacy](privacy.md) before enabling personal data or cloud processing
- [Speech Runtime](speech-runtime.md) for local and cloud voice options
- [Context Vault](context-vault.md) for managing personal knowledge exports
- [API](api.md) for manual HTTP workflows
