# APEX

<p align="center">
  <img src="docs/assets/apex-logo.png" alt="The APEX logo" width="180">
</p>

APEX is a local-first workspace for tracking projects. Organize saved references and pins, review cached GitHub activity and ask Lynx about the work behind each update.

Run APEX as a Windows desktop app with tray controls or open it in a browser from source. History stays on your machine. You choose which services to connect and whether to use a local or cloud model.

APEX began as a small experiment in spoken daily briefings, inspired by the Jarvis feeling from *Iron Man*. It remains a personal project and a place for me to learn and experiment with software development using AI tools.

## Find your way around

Start on **Home**. Bring a project into focus to add it to your shortlist. Open the project to switch between three views.

| View | What you can do |
|---|---|
| **Desk** | Choose where to start, record what is waiting and reorder the queue. |
| **Library** | Search saved references, pins and cached GitHub items. |
| **Activity** | Review releases and merges in Feed or group events by week in Timeline. |

Press **Ctrl+K** to open Lynx over your workspace. Home starts in **All projects**. Inside a project, Lynx starts with that project alone.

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

### Prepare a briefing

Select **Catch me up** to compare cached evidence with an earlier briefing in the same scope. Choose **Portfolio brief** in **All projects** for a saved overview. Follow a source button to inspect the cited item and check coverage for missing or stale data.

### Ask about an item

Open the inspector in Library or Activity and select **Ask Lynx**. Check the scope and attached item before sending. **Open PRs** and **What's blocked** start ordinary conversation turns. Expand the drawer to revisit conversations in the selected scope.

## What stays local

APEX stores conversations, briefings and their evidence, prepared briefing audio, personal context, reports, and action history in local SQLite storage. Settings are local too. Personal-context retrieval is disabled by default for both cloud and local models.

Enabled connectors contact their services, and cloud model requests send the prompt, history, evidence, and tool results allowed for that operation. Selecting a local model keeps inference on the configured llama.cpp endpoint. Speech has its own boundary: Google Cloud TTS receives spoken text, while pyttsx3 and Kokoro run locally. Review [Privacy and Data Boundaries](docs/privacy.md) before enabling personal connectors, cloud processing, or context export.

The launcher serves the interface at `127.0.0.1:5500` and the API at `127.0.0.1:8000`. The API has no authentication and is intended for local use; CORS is not an access-control boundary. The launcher limits the environment variables passed to the frontend server and browser processes.

## Use APEX from a terminal

With the backend running, the CLI can inspect status, ask the Agent a question, generate a briefing, and review stored context, reports, and actions:

```powershell
uv run apex status
uv run apex ask "What needs my attention?"
uv run apex briefing --profile catch-up
uv run apex actions list
```

The CLI talks only to the local API and does not start the backend. See the [CLI reference](docs/cli.md) for all commands and examples.

## How it runs

The presentation layer runs either as a native Windows desktop app (Tauri v2 with WebView2) or as a local browser interface (`127.0.0.1:5500`). Both connect to the local FastAPI backend on `127.0.0.1:8000`, which coordinates connectors, model and tool execution, speech, and persistence. The Cortex Engine runs bounded Agent turns, and local generation is limited to one request at a time, with model loading visible in the interface.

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
    API --> C["Connected services and allowed MCP tools"]
    API --> P["Cloud or local models"]
    API --> V["Speech engines and local playback"]
    API --> B["Briefing sessions"]
    B --> M["Daily · Catch Up · Deep profiles"]
```

The backend uses Python 3.14, FastAPI, and Pydantic, packaged for Windows with PyInstaller. The desktop shell is built with Rust and Tauri v2. The frontend uses React 19, TypeScript 6, Vite 8, and Tailwind CSS 4. Cloud model support includes Google and OpenRouter; local inference uses llama.cpp. See [Configuration](docs/configuration.md) for supported models and optional dependencies, and [Architecture](docs/architecture.md) for runtime ownership and failure behavior.

## Documentation

| Start here | Reference |
|---|---|
| Install and run | [Getting Started](docs/getting-started.md), [Windows Desktop Bundle](docs/backend-bundle.md) |
| Choose services, models, and settings | [Configuration](docs/configuration.md) |
| Understand storage and data sharing | [Privacy](docs/privacy.md), [Context Vault](docs/context-vault.md) |
| Use APEX from other tools | [CLI](docs/cli.md), [API](docs/api.md) |
| Understand the implementation | [Architecture](docs/architecture.md), [Engineering Decisions](docs/decisions.md) |
| Work on the interface | [Frontend Guide](frontend/README.md), [Design System](docs/design-system.md) |
| Configure speech or compare local models | [Speech Runtime](docs/speech-runtime.md), [Local Model Benchmarking](benchmarks/README.md) |
| Understand APEX's identity and development | [Identity and Naming](docs/identity-and-naming.md), [Roadmap](docs/roadmap.md), [Changelog](CHANGELOG.md) |

## License

APEX is licensed under the [MIT License](LICENSE). Third-party software notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
