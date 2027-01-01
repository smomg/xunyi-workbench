<p align="center"><img src="design/logo/xunyi-logo-1024.png" width="128" alt="Xunyi Short Drama Workbench logo"></p>

[简体中文](README.md) | English

# Xunyi Short Drama Workbench

**寻意 · 短剧工作台**

A Windows desktop application for short-drama and short-video production. It turns scripts and production materials into a structured project library, manages characters, scenes, props, and storyboards, uses AI models to generate and edit assets, and packages adopted assets into a delivery package.

> **Current scope**: script and material organization, asset and storyboard management, AI image/video generation, and asset delivery.
>
> **Not included**: timeline editing and final-cut rendering. The Delivery Center exports a **delivery package of assets** (images, videos, reference assets, project documents, and a CSV manifest), not an edited final film. Concat is not integrated at present.

- Desktop: Electron 44 + React 19 + TypeScript, Windows x64
- Data: local SQLite project databases; project data and API keys stay on your machine

## Interface Language

The interface supports **Simplified Chinese** and **English**. By default it follows the system language: Chinese systems use Simplified Chinese, English systems use English, and other system languages fall back to Simplified Chinese. Switch it in **Settings → General → Interface language**. The choice is saved to `app-settings.json` and applied immediately, including the main-process menus, tray, native dialogs, error messages, and the generated image/video prompt scaffolding. Switching languages does not change existing project data or user input.

## Features

| Module | Description |
|---|---|
| My Projects | Create and switch projects; keep project materials and assets isolated per project |
| Docs Management | Import scripts and setting materials in Markdown / TXT / JSON / CSV / Excel; parse, validate, edit, and search them. Export the Guide Package for external AI to organize materials, and validate the result (see “Guide Package” below; the validator requires Python 3) |
| Asset Workbench | Character / scene / prop asset library and version management; AI image generation and local image editing; character voice settings |
| Storyboard Workbench | Storyboard and shot management; shot image/video generation, saving, and side-by-side comparison views |
| Media Library | View generated results and imported media |
| Task Center | AI generation task queue, status tracking, and retry of failed tasks |
| Delivery Center | Export asset delivery packages by project / episode / shot (with README, CSV manifest, and delivery records) |
| Settings | Model Management (providers, API keys, models, and default image/video models; adding a provider or model lets you choose image or video and automatically matches capabilities from preset registrations, series templates, or base defaults, with presets for Doubao / Volcengine Ark, Alibaba Cloud Model Studio, MiniMax, OpenAI-compatible endpoints, local models, and custom endpoints), storage backup, log diagnostics, and interface preferences |

> AI generation requires your own API keys and account quota from the corresponding providers. Fees are charged by the providers; this tool does not provide model services.

## The Guide Package: Why It Exists and How to Use It

The **Organize creative documents** action in Docs Management exports a downloadable Guide Package. It is neither a runtime file nor the final material to import. It is a set of instructions and conventions for an **external AI** (for example, a free chat model): it tells the AI how to turn a raw script into Markdown that the workbench can import reliably, using consistent fields, IDs, and section rules.

The package follows the interface language: Simplified Chinese produces the Chinese package, while English produces a fully English package with the filenames `README.md`, `01_organizing_instructions.md`, `02_field_contract.md`, `03_shared_baseline_template.md`, `04_episode_template.md`, and `validate.py`. The English package uses English instructions, templates, examples, field enums, record markers, validator rules, and validator messages throughout; it contains no mixed Chinese data contract.

When an English Markdown file is imported, the workbench normalizes English shot sizes, camera angles, camera movements, times of day, and interior/exterior values to the internal canonical values, and recognizes English photo-prop and no-person markers. Results generated from the English Guide Package can therefore be imported directly. The Chinese Guide Package, legacy Chinese Markdown, and existing Chinese data remain compatible.

### Why a Guide Package?

The Xunyi Short Drama Workbench does not generate scripts. Its workflow is:

**Create a project → import a standardized, structured script → generate character / scene / prop assets in the Asset Workbench → generate first frames and shot videos in the Storyboard Workbench → export an asset package → edit the final film.**

The Guide Package addresses the second step: importing a standardized, structured script. A raw script cannot be imported into the tool directly. Instead, you give the original script and the built-in Guide Package to an AI (such as a free chat model) and let the AI organize the script. The standardized result can then be imported directly.

The package fixes these conventions in advance:

| File in the package | Purpose |
|---|---|
| `01_organizing_instructions.md` | Have the AI confirm the visual direction first, then organize the material as a “shared baseline + per-episode increments” |
| `02_field_contract.md` | The single source of truth for field names, values, IDs, and reference rules; if another file conflicts with it, this file wins |
| `03_shared_baseline_template.md` | Defines series-wide characters, scenes, props, and other shared objects only once; can be imported directly |
| `04_episode_template.md` | Contains only one episode’s increments and references already-defined objects; can be imported directly |
| `validate.py` | Read-only pre-delivery validator: checks fields, structure, IDs, and references |
| `README.md` | Package usage notes (do not upload this file to the AI) |

This lets you organize material with your own preferred external AI without configuring a text model inside the workbench. Validating the output before importing it reduces rework. The built-in Guide Package version is currently **v2.3.9 (provisional)**.

### How to use it

1. Open or create a project and go to **Docs Management → Organize creative documents**. Click **Download package (ZIP)** and extract the archive.
2. Give the AI the `01_organizing_instructions.md`, `02_field_contract.md`, `03_shared_baseline_template.md`, and `04_episode_template.md` files, plus `validate.py` and the original script. (The package’s `README.md` itself does not need to be uploaded.) More specifically: the AI first confirms the visual direction with you and outputs the **shared baseline**, then outputs per-episode increments following `04_episode_template.md`. Each round must end with an ID Index. If new assets or asset variants are added after the baseline, first output a separate asset supplement, then generate the episodes that reference it.
3. Have the AI write its output as Markdown following `02_field_contract.md`: define each character, scene, and prop only once, and put visual details in the corresponding fields or in `visual_prompt`. Save the output as `.md` files (UTF-8 with or without BOM; GBK is also accepted).
4. Run the validator locally (Python 3 required) to check for field, structure, ID, and reference errors:

   ```powershell
   python validate.py shared_baseline.md asset_supplement.md episode01.md episode02.md
   ```

   The validator is read-only. **Pass the shared baseline, the asset supplement(s), and all episodes from the same batch together.** Importing in batches is allowed, but validating in batches is not: passing only part of the batch may miss cross-batch reference problems. Fix any errors before continuing.
5. Back in the project, go to **Docs Management → Import documents** and import in the order **shared baseline → asset supplement(s) → episodes**. The import preview validates everything again. Once accepted, the materials enter the structured project library and retain version history.

## Screenshots

> The screenshots use the demo project 《晚风照相馆》 (Late Wind Photo Studio), a fictional demo project.

**Asset Workbench** — characters, scenes, props, and image version management

![Asset Workbench](docs/screenshots/assets.png)

**Storyboard Workbench** — episodes, scenes, shots, and first-frame previews

![Storyboard Workbench](docs/screenshots/storyboard.png)

**Docs Management** — scripts, characters, scenes, props, storyboards, and prompts

![Docs Management](docs/screenshots/docs.png)

## Installation (Windows)

Download `Xunyi-<version>-setup.exe` from the [Releases](../../releases) page of this repository and run it.

- System requirements: Windows 10 x64 or Windows 11 x64.
- The installer **bundles ffmpeg / ffprobe** (9.0.2, GPLv3 build). No separate installation of ffmpeg, Node, or Python is required.
- The setup wizard is available in Simplified Chinese and English and follows the Windows display language by default.
- The initial installer is **not code-signed**. If Windows SmartScreen shows “Windows protected your PC / Unknown publisher”, click “More info → Run anyway”.
- Installs per-user by default (no UAC prompt). You can change the installation directory in the setup wizard.
- Upgrade: download the new installer and install it over the previous version. Project data and settings are preserved by default. Uninstalling keeps user data by default.

## Run from Source

Requirements: Windows 10/11 x64, Node.js 24, pnpm 11.

```powershell
cd app
pnpm install
pnpm dev          # development mode (Electron window)
pnpm run web      # optional browser-based development test bench (not the product form)
```

Build the Windows installer:

```powershell
cd app
pnpm run dist     # output: app/dist/Xunyi-<version>-setup.exe
```

`dist` first runs `scripts/prepare-ffmpeg.mjs`: it prefers to copy and verify the build from `tools/bin/ffmpeg-9.0.2-essentials_build/` in this repository; otherwise it downloads the pinned version from gyan.dev, verifies its SHA-256, and places it in `app/vendor/ffmpeg/` (ignored by `.gitignore`). The build machine needs network access or an existing local copy of that ffmpeg build.

## Configuration and Data

- Model services and API keys are configured in the app under **Settings → Model Management**. Keys are encrypted with Windows DPAPI and stored locally; they are never written to project files or logs, and are never uploaded.
- Project data (project databases, media, etc.) is stored in Electron’s user data directory (`app.getPath('userData')`, usually `%APPDATA%\xunyi-workbench` on Windows). Set the `WORKBENCH_USER_DATA` environment variable to use a different data directory (for development or portable use).
- Settings provides storage backup and log diagnostics; refer to the interface for details.

## ffmpeg

The installer bundles `resources/ffmpeg/ffmpeg.exe` and `ffprobe.exe` (ffmpeg 9.0.2, gyan.dev essentials build, GPLv3). Search order:

1. An explicitly supplied path
2. The `FFMPEG_PATH` environment variable
3. Packaged `resources/ffmpeg/`; during source development, `app/vendor/ffmpeg/` and `tools/bin/`
4. `PATH`

For source development, run `pnpm run prepare:ffmpeg` to prepare `app/vendor/ffmpeg/`, or manually place ffmpeg / ffprobe in `tools/bin/`.

## Tests

```powershell
cd app
pnpm typecheck
pnpm test:api
pnpm test:acceptance     # 106 test scripts, about 1–2 minutes
pnpm run check           # full run: typecheck + smoke tests + build + acceptance + smoke + web:smoke
```

Some tests require:

- **Python 3** (`python` on `PATH`): tests for the Guide Package validator run `validate.py` with `python`.
- **ffmpeg / ffprobe**: needed by `test:ffmpeg` and some media tests; prepare them as described in the “ffmpeg” section above.

Python is not required to run the application.

## Directory Structure

```
app/
  src/main/         Main process (IPC handlers, domain logic, adapters, database, export)
  src/preload/      Preload script
  src/renderer/     React interface
  src/shared/       Shared contracts and the Guide Package (README / 01 / 02 / templates / validate.py), plus English guide package sources
  tests/            106 Node acceptance and edge-case tests
  scripts/          Smoke tests, build helpers, prepare-ffmpeg, etc.
examples/           Example project (E14-D “雨夜来信” / Letters on a Rainy Night: Markdown / JSON / Excel versions)
design/logo/        Brand logo (SVG source + 1024 PNG)
docs/screenshots/   README screenshots
tools/init-db.mjs   Local database initialization script (used with schema.sql)
schema.sql          v1 initial DDL (used by migration 1 and tools/init-db.mjs; current schema is in app/src/main/db/migrations.ts)
.github/workflows/  GitHub Actions release pipeline
```

## Known Limitations

- Windows x64 only (Windows 10 / 11); no macOS or Linux version yet.
- No timeline editing, effects, or final-cut rendering; the deliverable is an asset delivery package.
- The initial installer is unsigned and may trigger a SmartScreen warning.
- Generation features depend on third-party model services; availability and billing are determined by the providers.

## License

This project’s source code is released under the [MIT License](LICENSE). FFmpeg bundled with the installer is licensed under GPLv3 (invoked as a separate process, not linked into this application). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party components and how to obtain their source code.
