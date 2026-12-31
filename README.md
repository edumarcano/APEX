# APEX

<p align="center">
  <img src="docs/assets/apex-logo.png" alt="The APEX logo" width="180">
</p>

APEX is a local-first workspace for tracking projects. Capture thoughts, organize saved references, review cached GitHub activity and ask Lynx about the work behind each update.

Run APEX as a Windows desktop app with tray controls or open it in a browser from source. APEX saves history locally. Cloud requests can include earlier messages from the selected conversation. You choose which services to connect and whether to send requests to a cloud model.

APEX began as a small experiment in spoken daily briefings, inspired by the Jarvis feeling from *Iron Man*. It remains a personal project and a place for me to learn and experiment with software development using AI tools.

## Find your way around

Start on **Home**. Open a star to resume a project, or press **N** to capture a thought. Leave the destination on **General** if you want to file it later.

| View | What you can do |
|---|---|
| **Projects** | Create a project, link sources, change its color or revisit the archive. |
| **Project** | Resume from a bookmark, collect thoughts, make groups and set reminders. |
| **Library** | Find saved references and cached GitHub items. |
| **History** | Revisit changes and earlier versions of your thoughts. |

Press **Ctrl+K** to open Lynx. Home starts in **General**. Inside a project, Lynx starts with that project alone. With [cloud access](docs/privacy.md#lynx-and-project-data), Lynx can answer questions about permitted records. Explicit local commands can save, group, move or schedule thoughts. They do not write to GitHub or Notion.

## Get started

### Windows desktop app

The quickest way to run APEX on Windows is the installer, which bundles the desktop shell, the local backend, and the CLI without requiring Python, Node.js, or developer tools:

1. Download `APEX_2.1.0_x64-setup.exe` from [GitHub Releases](https://github.com/edumarcano/APEX/releases).
2. Run the installer. It places the desktop app under `%LOCALAPPDATA%\Programs\APEX` and maintains your data under `%LOCALAPPDATA%\APEX`.
3. Launch APEX from the Start menu or desktop shortcut. On first run, choose **Fresh Start** to initialize a new profile, or **Import** to copy an existing APEX data folder.

See [Windows desktop installation](docs/getting-started.md#windows-desktop-installation) for first-run options and [Windows backend bundle](docs/backend-bundle.md) for packaging details.

### Run from source (demo mode)

The demo uses static data and needs no connector or model credentials. The validated development baseline is Windows with Python 3.14, uv, Node.js 24, and npm. Start from the repository root:

```powershell
copy .env.example .env
```

Set `DEMO_MODE=true` in `.env`, then install dependencies, build the frontend, and start the launcher:

```powershell
uv sync --locked
cd frontend
npm ci
npm run build
cd ..
uv run python launcher.py
```

The launcher starts the FastAPI backend on `127.0.0.1:8000`, serves the compiled frontend on `127.0.0.1:5500`, and opens the browser HUD.

Demo uses synthetic projects and deterministic responses. It skips live connectors and model calls. Restarting the backend resets demo changes. See [Getting Started](docs/getting-started.md) for production setup.

## Everyday workflows

### Revisit a saved briefing

Earlier briefings are read-only. Open a saved conversation to review the original answer and its evidence. Start a new chat to ask Lynx a question. The [local API](docs/api.md) also supports `GET /api/v1/briefing-sessions` to list saved sessions.

### Ask Lynx

[Set up your first answer](docs/getting-started.md#ask-lynx-about-your-work). Choose a shortcut in an empty conversation, check the scope and press Send. Editing the shortcut sends your own wording.

Use **+** to attach an item. Expand **Sources consulted** when available to see which records Lynx used. To capture something locally, try `Save note: Check the staging build`. Look for **Local change on Send** before sending.

General offers **Review my notes** and **Find reminders**. Project shortcuts depend on the scope.

| Scope | Resume | Review priorities | Plan |
| --- | --- | --- | --- |
| All projects | Catch me up | What should I work on? | What's waiting on me? |
| One project | Catch me up | Where did I leave off? | What should I do next? |

## What stays local

APEX stores conversations, briefings and their evidence, personal context, and action history in local SQLite storage. Settings are local too. Personal-context retrieval is disabled by default.

Enabled connectors contact their services, and cloud model requests send the prompt, history, evidence, and tool results allowed for that operation. Live Lynx answers require a cloud model. After upgrading from a local model, [choose a model](docs/configuration.md#models-and-credentials) and start a new chat. Earlier local conversations stay read-only. Review [Privacy and Data Boundaries](docs/privacy.md) before enabling personal connectors, cloud processing, or context export.

The launcher serves the interface at `127.0.0.1:5500` and the API at `127.0.0.1:8000`. The API has no authentication and is intended for local use; CORS is not an access-control boundary. The launcher limits the environment variables passed to the frontend server and browser processes.

## Use APEX from a terminal

With the backend running, the CLI can inspect status, ask the Agent a question, and review stored context and actions:

```powershell
uv run apex status
uv run apex ask "What needs my attention?"
uv run apex actions list
```

The CLI talks only to the local API and does not start the backend. See the [CLI reference](docs/cli.md) for all commands and examples.

## How it runs

The presentation layer runs either as a native Windows desktop app (Tauri v2 with WebView2) or as a local browser interface (`127.0.0.1:5500`). Both connect to the local FastAPI backend on `127.0.0.1:8000`, which coordinates connectors, model and tool execution, and persistence. The Cortex Engine runs bounded Agent turns.

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Desk["Desktop Shell · Tauri v2"]
        UI["Browser HUD · 127.0.0.1:5500"]
        CLI["APEX CLI"]
    end
    Desk --> API["FastAPI · 127.0.0.1:8000"]
    UI --> API
    CLI --> API
    API --> DB["Local SQLite storage"]
    API --> C["Connected services"]
    API --> P["Cloud models"]
    API --> B["Read-only briefings and evidence"]
```

The backend uses Python 3.14, FastAPI, and Pydantic, packaged for Windows with PyInstaller. The desktop shell is built with Rust and Tauri v2. The frontend uses React 19, TypeScript 6, Vite 8, and Tailwind CSS 4. Cloud model support includes Google AI Studio and OpenRouter. See [Configuration](docs/configuration.md) for supported models and optional dependencies, and [Architecture](docs/architecture.md) for runtime ownership and failure behavior.

## Documentation

| Start here | Reference |
|---|---|
| Install and run | [Getting Started](docs/getting-started.md), [Windows Desktop Bundle](docs/backend-bundle.md) |
| Choose services, models, and settings | [Configuration](docs/configuration.md) |
| Understand storage and data sharing | [Privacy](docs/privacy.md), [Context Vault](docs/context-vault.md) |
| Use APEX from other tools | [CLI](docs/cli.md), [API](docs/api.md) |
| Understand the implementation | [Architecture](docs/architecture.md), [Engineering Decisions](docs/decisions.md) |
| Work on the interface | [Frontend Guide](frontend/README.md), [Design System](docs/design-system.md) |
| Compare cloud models | [Cloud model benchmarks](benchmarks/README.md) |
| Understand APEX's identity and development | [Identity and Naming](docs/identity-and-naming.md), [Roadmap](docs/roadmap.md), [Changelog](CHANGELOG.md) |

## License

APEX is licensed under the [MIT License](LICENSE). Third-party software notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
