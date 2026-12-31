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

Demo uses synthetic project data and deterministic Lynx responses. It skips live connectors and model providers. Restart the demo backend to clear changes.

### Try Portfolio

APEX opens on **Home**. Demo starts with synthetic projects and resets changes when the demo backend restarts. In a fresh personal profile, choose **New project**. You can start with just a name. If APEX offers an upgrade, review the preview and choose a focus project if prompted. Keep the recovery copy with your private data.

1. Press **N** to capture a thought. Choose a project or leave it in **General**. Press Enter to save or Shift+Enter for a new line.
2. Open a star. Bookmark a thought to pick up there next time. Use groups to organize ideas and the bell to set a reminder. Choose **Next visit** inside a project when you want a reminder on your return.
3. Open **Library** to find references and cached GitHub items. Open **History** to revisit previous work and earlier versions of a thought.
4. Return **Home** and choose **Arrange** to move projects between focus and the deck. Up to four projects can be in focus. **Projects** opens project management, including sources and the archive.

In production, add a repository under **Projects** by opening a project's **Sources** and choosing GitHub. Enter a repository such as `sample/atlas`. APEX checks newly linked repositories and checks due repositories after opening Home. You can also refresh manually. A failed check leaves cached records available. See [Portfolio GitHub access](configuration.md#portfolio-github-access) for private repositories.

If a saved thought changes while you edit it, **Use latest details** keeps your draft text and adopts the saved group, type, links and reminder. This option appears only when the text version still matches. **Copy to new thought** keeps your writing separate.

Use the gear to open Settings. **General** covers startup preferences, **Lynx** covers models, **Connections** covers services, **Privacy & Data** controls project cloud access and **System** shows diagnostics.

## Run the full local system

Stop the demo and set this value in `.env`:

```dotenv
DEMO_MODE=false
```

Read [Privacy](privacy.md) before connecting personal services or using cloud models, then restart APEX after changing `.env`:

```powershell
uv run python launcher.py
```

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

The preview lists the managed files that will be copied. An external Context vault stays where configured. Correct any reported credential reference after setup. See [Configuration](configuration.md#desktop-first-run-and-import) for profile and path rules.

## Explore the workspaces

Open a project from Home. Use the project screen to capture thoughts, Library to find saved items and History to review changes.

Normal sessions are stored in the local `apex_memory.db`; demo sessions are temporary. If you are opening an existing database, see [Persistence compatibility](architecture.md#persistence-compatibility) for the supported versions and startup checks.

## Ask Lynx about your work

Offline, you can browse and search cached projects, edit thoughts and read saved conversations and briefing evidence. A live answer requires internet access and can incur provider charges.

1. Configure the [credential for your model](configuration.md#models-and-credentials) in the active profile's `.env` and restart APEX. A fresh profile selects Muse Ember 1.1 through OpenRouter.
2. Review [what the model receives](privacy.md#lynx-and-project-data). In **Settings → Privacy & Data**, turn on **Project cloud access**. This permission starts off.
3. Open a project, press **Ctrl+K** and check the scope. Choose a model in the composer if the selection is empty. An upgrade from a local model requires this choice even if project access was already on.
4. Select **Review my notes** in General or **Catch me up** inside a project, then press Send. Ask a follow-up such as “Which thought suggests that?” Expand **Sources consulted** when available to check the records behind the answer.

For a specific item, choose **Ask Lynx** in its inspector. You can remove the attachment before sending. Expand the drawer to reopen history in the same scope. If the conversation is read-only, choose **New conversation** to start without copying its contents.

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

### Lynx needs a model

If your previous model is unavailable after an upgrade or import, choose a cloud model in the composer. Check its provider credential and enable cloud access for project questions. Start a new chat if the old conversation is read-only.

### Live connectors return no data

Check the credential for the affected service and restart APEX after changing `.env`. For GitHub, check the repository coverage and the [token permissions](configuration.md#portfolio-github-access).

### Google authorization changed

Google Calendar is optional and off by default. For headless use, follow the [Calendar setup and reauthorization instructions](configuration.md#google-calendar-selection).

## Next references

- [Configuration](configuration.md) for all settings and provider boundaries
- [Architecture](architecture.md) for runtime ownership and failure behavior
- [Privacy](privacy.md) before enabling personal data or cloud processing
- [Context Vault](context-vault.md) for managing personal knowledge exports
- [API](api.md) for manual HTTP workflows
