# Live Stream Recorder

[简体中文](README.zh-CN.md)

A native MiniMax Code Mini App that turns the recording engine into a desktop-style workbench: monitor multiple livestream rooms, record them with danmaku capture, replay and clip recordings, back up short videos, and manage relay tasks -- all inside the chat client.

This package is a **client/workbench only**; the recording engine is not bundled with it. On first use the app checks whether an engine is already present on this machine. If none is found, it asks whether to download one; only after you agree does it fetch a fixed version from this project's own GitHub Release. Without an engine the pages still open and show an `engine not ready` state instead of crashing.

## Install and open

1. Copy this directory into the `plugins/` folder of your MiniMax Code workspace (or install the packaged plugin from the plugin list). Keep the hidden `.minimax-plugin/` directory and `miniapp/` together.
2. Restart MiniMax Code so the plugin is discovered.
3. Ask the Agent "Open Live Stream Recorder", or select it from the plugin list. The UI is served at `/app`.

## Engine setup

The engine is installed on demand and is not bundled with this package.

- On first use the app checks whether an engine is already present on this machine. If none is found it prompts you to download one; nothing is downloaded until you choose to.
- If you agree, the app downloads the fixed version `engine-v1.1.5` from this project's GitHub Release over HTTPS and verifies it against a fixed SHA-256 checksum before installing it. Only Windows x64 is supported for the download.
- The engine panel on the **Settings** page shows the current engine status and offers **Download engine** (when not installed), **Re-download** (with a confirmation dialog, which backs up the existing engine first), **Cancel download** (while downloading or verifying), and **Restart engine**. No engine-version list is provided.
- The engine-path field in that panel is read-only: the control endpoint rejects changes to executable paths and silently discards `binaryPath`. To use an engine at a custom path, edit `<context.dataDir>/miniapp-config.json` directly and set its `binaryPath` field, then restart the Mini App host process so the file is read again (the Settings "Restart engine" button does not re-read the file from disk). `<context.dataDir>/bin/` and `PATH` are also probed automatically.
- In sidecar mode (default) the app launches the engine in server mode with `-b 127.0.0.1 -p <free-port> --no-fleet --shutdown-on-stdin-eof` (older engines fall back to `--relay-listen 127.0.0.1:0`) and proxies the UI to it over loopback. In remote mode, set `remote.baseUrl` to the `http(s)` address of an already-running engine server, with optional none / cookie / Bearer-token authentication. Link-local and cloud-metadata addresses are rejected.

Optional external transcoding and stream-download tools are used by the recording engine itself, not by this Mini App.

## Tested environment

- MiniMax Code 3.1.23 (exe 3.1.23.240) on Windows 11 Pro (build 26200) x64. The package declares `engines.mcode: ">=3.1.20"` and `permissions`, which first require that client version.
- Client acceptance (2026-12-05, FilePanel Browser) exercised: cold start and readiness in 400-465 ms; Host-reserved `/__mavis/` returning 401 with no SPA fallback; private-route 404 interception; loopback-only network activity with zero external requests; the 584 px narrow-screen layout and both themes; the Settings diagnostics and notification permission controls. Two defects found during acceptance were fixed and re-verified. No recording engine or live stream source was available, so engine-dependent behavior was not exercised at runtime.
- Source-project structural gates: `--fast` 11/11 and `--full` 14/14. Community-repository `npm run check` result is recorded in the pull request.
- Not verified at runtime: real recording, process-tree teardown with a live engine, multi-session / sleep recovery, remote 401 handling, large-file range playback, and local-file open routing. See the pull request for the full list.

## Data & access

- **Files read/written (Node):** `context.dataDir/miniapp-config.json` is created (mode `0600` where supported) and written when configuration changes. It stores `mode`, an optional `binaryPath`, `ffmpegPath`, `renderToolsDir`, `desktopToken`, and `remote.{baseUrl, authMode, username, appPassword, token}`. Secret fields are blanked in the API response and replaced with `has*` flags. When you agree to install the engine, the executable is written into `<dataDir>/bin/` as `biliup.exe` on Windows (103,171,072 bytes for `engine-v1.1.5`, about 103.2 MB); the in-progress download is `<dataDir>/bin/biliup.exe.part`, and a re-download backs up the old executable as `<dataDir>/bin/biliup.exe.old-<timestamp>` (with `-1`, `-2`, … appended if that name already exists) before replacing it. Apart from these engine files, the package does not copy any binary into itself; the engine is only probed for existence at the configured path, inside `<dataDir>/bin/`, and on `PATH`.
- **Files read (client payload):** the package's own `miniapp/client/` static assets, served read-only. A local recording is read only when you open a supported file in MiniMax Code: the Host delivers its path, Node registers it as an opaque in-memory token (10-minute TTL), and the page reads it by token only -- the path is never echoed back.
- **File types handled:** `.flv`, `.mp4`, `.mkv`, `.webm`, `.xml` (declared in `fileHandlers`).
- **Network:** the Node entry listens only on the Host-assigned `context.listen` (loopback, dynamic port). In sidecar mode it connects to `http://127.0.0.1:<free-port>`; in remote mode to the user-configured `baseUrl`. Outbound requests go only to that engine: a reverse proxy for `/v1/`, `/bili/`, `/static/`, WebSocket `/v1/ws/*`, and a 3-second `/v1/activity-events` poll. The one exception is the engine download: after you agree, the app sends a `HEAD` and a `GET` request to this project's GitHub Release at `https://github.com/charlesnty612/live-stream-recorder/releases/download/engine-v1.1.5/engine-windows-x64.exe`. No third-party host is contacted directly by the page. Beyond that download there is no telemetry and no analytics.
- **Spawned processes:** the recording-engine executable as a sidecar, including a startup `--help` capability probe, a `where` / `which` PATH lookup for the engine executable, and `taskkill /PID /T /F` or `kill(-pid)` only as a shutdown fallback. Optional external transcoding and stream-download tools, if used, are launched by the recording engine, not by this Mini App.
- **Agent turns / conversations:** none automatically. Two buttons call `window.miniapp.host.composer.append` to place text into the chat input for you to review and send: "Send diagnostics to Agent" (redacted log lines) and "Generate clip plan" (recording metadata and danmaku density peaks). Those prompts mention MCP tool names, but this package declares no MCP servers and calls no tools itself. No conversation is read.
- **Tools / Connectors:** none. `apps`, `mcpServers`, `skills`, and every `permissions` grant except `device.notifications` are empty.
- **Microphone / camera / Host navigation:** none.
- **Notifications:** yes. The Settings page reads `Notification.permission` and calls `Notification.requestPermission()` when you click "Enable system notifications"; this is declared as `permissions.device: ["notifications"]`. Delivery of livestream events depends on a running engine and was not verified.
- **State location:** durable config in `context.dataDir/miniapp-config.json`; downloaded engine files live in `context.dataDir/bin/` as described above; opened-file tokens live in memory only and are cleared on dispose. When the Host provides no data directory (standalone start), config falls back to `.data/` inside the package directory. Apart from the engine files listed above, no other state is written to disk, and no environment variable can change these locations.

## Third-party notices

This project's own code is MIT licensed (see `LICENSE`). Bundled and derived third-party components, their licenses, and attribution are listed in `NOTICE` and under `licenses/`. No recording engine, external transcoding tool, or other executable binary is included in this package.

## References

The recording engine that is downloaded on demand links the following third-party components. Their license texts and notices are included under `licenses/`.

- **rust-srec**
  - Source: https://github.com/hua0512/rust-srec
  - License: MIT OR Apache-2.0 (distributed here under Apache-2.0)
  - Copyright: Copyright (c) 2025 the rust-srec project authors
- **Uncut**
  - Source: https://github.com/blazejkustra/uncut
  - License: MIT
  - Copyright: Copyright (c) 2026 Błażej Kustra and Uncut contributors

The recording engine is downloaded on demand instead of being shipped inside this package. When the Mini App detects that the engine is missing, it asks whether to download it; the same action is available from the engine panel in Settings. The download uses this project's own GitHub Release over HTTPS and is verified against a fixed SHA-256 before installation. Nothing is downloaded until you choose to, and no other network requests or telemetry are made.

## Model

This package was produced with MiniMax-M4.

