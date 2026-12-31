# APEX Frontend

The React/TypeScript interface runs through Vite during development and from the repository's compiled `dist/` directory in launcher sessions. This guide covers local development, state ownership, and presentation loading. Use [Architecture](../docs/architecture.md) for backend boundaries and the [Design System](../docs/design-system.md) for visual and interaction rules.

## Local development

Complete the dependency and environment setup in [Getting Started](../docs/getting-started.md) first. The Vite server serves the interface; FastAPI must run separately for application requests.

Start the API from the repository root:

```powershell
uv run python -m uvicorn core.api:app --host 127.0.0.1 --port 8000 --reload
```

In a second terminal, run these from `frontend/`:

```powershell
npm ci
npm run dev
```

Open the URL printed by Vite, normally `http://localhost:5173`. The API accepts the standard localhost and loopback origins on port 5173. If that port is occupied, free it before starting Vite so the frontend stays on an allowed origin.

`npm ci` installs the locked dependency graph. Use `npm install` when intentionally changing dependencies and updating the lockfile. Vite reloads frontend edits; backend development reload is handled by the API process.

## Validation and production build

Run these from `frontend/`:

```powershell
npm test
npm run lint
npm run build
npm run check:loading
```

| Command | Purpose |
|---|---|
| `npm test` | Run Vitest and the loading-check script's tests once |
| `npm run lint` | Run ESLint's TypeScript and React rules |
| `npm run build` | Check TypeScript and write the production build to `../dist/` |
| `npm run check:loading` | Verify the built import graph and report JavaScript sizes |

The loading check requires a completed build. For repeated frontend tests during development, use `npm run test:watch`. The [manual server instructions](../docs/getting-started.md#run-the-servers-manually) explain how to serve the compiled build, and the launcher serves it on port 5500.

## Windows desktop shell

The Windows Tauri shell uses the same React interface and the locally supervised FastAPI backend. Its development toolchain adds native prerequisites beyond the Python and Node setup in [Getting Started](../docs/getting-started.md):

- Install rustup; the checked-in `rust-toolchain.toml` pins Rust `1.99.0` and the `x86_64-pc-windows-msvc` target.
- Install Visual Studio 2022 Build Tools with the **Desktop development with C++** workload and a Windows SDK.
- Use Node.js 24 and npm for the frontend build.
- Build and smoke-check the frozen backend bundle using the canonical [Windows backend bundle build steps](../docs/backend-bundle.md#build). The desktop shell requires this verified bundle; it does not build the Python backend itself.

After building the verified backend bundle, run these commands from `frontend/` to stage it and start the Tauri development window:

```powershell
npm ci
npm run desktop:dev
```

`desktop:prepare` checks the bundle manifest, build identity, and file hashes before staging it under `src-tauri/resources/backend-bundle`. `desktop:dev` runs that preparation step and starts Tauri. Tauri starts Vite on `127.0.0.1:5173` with a strict port so its native origin stays predictable. `npm run dev` remains the ordinary browser workflow and still mounts the interface immediately; the browser does not load the native adapter.

To build from a different verified backend bundle, pass its absolute path to all three commands so preparation, assembly, and installer packaging use the same source:

```powershell
npm run desktop:prepare -- --bundle "C:\path\to\backend-bundle"
npm run desktop:build -- --bundle "C:\path\to\backend-bundle"
npm run desktop:package -- --bundle "C:\path\to\backend-bundle"
```

`desktop:build` re-verifies and stages the bundle, then invokes the locked Tauri CLI; its build hook compiles the production frontend. It assembles a portable folder at `build/desktop-shell/APEX/` containing `APEX.exe` and `backend-bundle/`. `desktop:package` uses the same verified bundle and locked x64 MSVC target to create an NSIS per-user installer. It keeps the portable folder and writes the installer with its `distribution-manifest.json` receipt under `build/desktop-shell/installers/`. The installed app uses `apex-desktop.exe` beside `backend-bundle/apex-backend.exe`; its writable data remains under `%LOCALAPPDATA%\APEX`. See [Getting Started](../docs/getting-started.md#windows-desktop-installation) for installation and first run, and [Backend Bundle](../docs/backend-bundle.md#desktop-build-installer-and-validation) for the build and distribution validation gate.

In the native window, APEX waits for the owned backend and checks the fixed local runtime identity endpoint before mounting workspace API hooks. Startup, port/profile conflict, origin rejection, identity mismatch, and backend failure states provide retry or quit actions. Retrying asks first because restarting closes the current workspace and discards unsent text; the workspace saves thought drafts locally and drops unsent chat text.

In the packaged app, closing the window hides it to the tray while its backend remains available to the CLI. Tray **Show** restores the window and **Quit** shuts down the owned backend. A second app launch activates the existing window, and the shell restores saved geometry. Runtime Settings includes opt-in Windows startup and completion notifications. Startup launches hidden; OS integration failures are surfaced separately from the saved preferences. Completion notifications contain only generic text and are limited to successful committed runs while the app is hidden or minimized. Validate these installed Windows integrations with the packaged-app gate in [Backend Bundle](../docs/backend-bundle.md#build); browser development does not exercise OS tray, startup, or notification behavior.

The native device context adapter stays behind `src/platform`. The [status endpoint](../docs/api.md#get-apiv1device-context) omits coordinates and does not request location.

## Source organization

After admission, `ExperienceRoot` reads the boot configuration. A backend
advertising `workspace_version: 1` opens `WorkspaceVisit` by default.
Legacy profiles see a conversion preview. The review query
`?workspace=review` also uses real storage. Use disposable profiles for
tests. The separate `npm run build:flight` study uses temporary data.

Home and project workspaces live in `src/portfolio/`. The workspace drawer lives in `src/portfolio/WorkspaceChat.tsx`. Keep presentation in components, lifecycle and request state in hooks, and API boundaries in `src/lib/`.

## State ownership

The portfolio session owns navigation, project selection and drawer visibility. Opening Lynx preserves the mounted workspace. `useLynxThread` manages the active conversation and run. `useLynxModel` saves model preferences. Settings uses `useCortex` to refresh the model catalog when model settings open. The drawer gets shortcut labels and IDs from the Agent catalog. It submits the selected ID and label or a typed question, plus an optional item identity. The backend expands shortcuts and resolves attachments from the cache. Changing scope replaces the conversation state. The server checks scope and mode before returning saved records.

## Presentation loading

Windows verifies the managed backend before opening the workspace. Both browser and desktop start on Home regardless of the saved experience preference. Settings and Lynx load on demand.

The production build writes a Vite manifest and module report under `dist/.vite/`. Run `npm run check:loading` to check the startup import graph and deferred presentations.

Its optional `--baseline` argument accepts an absolute directory containing an earlier build and manifest:

```powershell
npm run check:loading -- --baseline "C:\path\to\previous\dist"
```

Compare builds made with the same lockfile and options. Byte reductions alone do not measure browser startup time or first-use latency.

## API boundary

`src/lib/api.ts` centralizes the FastAPI base URL at `http://127.0.0.1:8000`. The frontend receives configuration and runtime state through HTTP; it does not read `.env`, `config.json`, or `config.local.json` directly.

The browser owns presentation state such as the active workspace. FastAPI and SQLite own saved conversations, briefing evidence and project records. See [API](../docs/api.md) for request behavior.

## Frontend rules

- Preserve Home, offline access, development mode and demo mode.
- Keep independent flows usable when another path is degraded.
- Parse external JSON defensively before storing it in typed state.
- Preserve keyboard access, focus handling, semantic labels, and reduced-motion behavior.
- Use existing tokens and state semantics before adding colors or material treatments.
- Add focused Vitest coverage when state transitions, request handling, or user interactions change.

Follow the [frontend engineering guidance](../docs/agent-guidance/frontend.md) for implementation and testing, and the [Design System](../docs/design-system.md) for visual changes.
