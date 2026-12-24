# VS Code Web

English | [简体中文](README.zh-CN.md)

A MiniMax Code Mini App that opens a full VS Code Web workbench beside the conversation. The plugin installs and runs a local VS Code Server for you, opens the current chat's project folder, and serves the editor through a same-origin reverse proxy inside the Mini App page.

## What it does

- **VS Code in the side panel.** Explorer, editor, terminal, source control, extensions and everything else the browser build of VS Code Server provides, framed in the Mini App surface.
- **Follows the conversation's project.** On page load the Mini App reads the current chat's `workspaceDir` (declared with `agentAccess: ["session.read"]`) and opens that folder. A fixed folder can be set in Settings instead.
- **Guided first run.** The page asks for acceptance of Microsoft's VS Code Server license terms, shows download progress (resumable with HTTP Range requests) and extraction state, and reports failures with the last error message.
- **Settings drawer.** Folder, pinned VS Code version, release channel, telemetry level, download base URL, manual server directory, automatic download/restart, and the bundled JetBrains Mono font.
- **No extra browser port.** The Node entry reverse proxies `/vscode/` (HTTP and WebSocket upgrades) to the server on a free loopback port, injecting the connection token cookie. Workbench HTML, CSP and redirects are rewritten to the browser-facing origin and path prefix reported by the page, so both per-app origins and shared-path Host proxies work.
- **Cleans up.** The server runs in its own process group on POSIX (or is ended with `taskkill /T` on Windows) and is stopped when the Mini App stops; a healthy server left by a previous run is adopted via its saved port and token.
- **Host-aware UI.** When the Host exposes `host.ui`, light and dark themes and English/Simplified Chinese text follow it; older hosts fall back to the system theme and browser language. Mismatched language packs are reported in a dismissible banner.
- **Bundled font.** JetBrains Mono (latin and latin-ext, weights 400 and 700) is injected into the plugin-managed server's workbench stylesheet (an external `serverDir` is left untouched); editor and terminal font defaults are written only when you have not chosen your own.

## Install and open

1. Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `mcode-plugin-vscode/` (`~/.minimax/plugins/mcode-plugin-vscode/` by default), or install it with MiniMax Code's plugin installer.
2. Restart or reload MiniMax Code if the plugin does not appear immediately.
3. Open **VS Code Web** from the plugins list, or ask the Agent to "Open VS Code beside the conversation" / "打开 VS Code Web 编辑器".
4. On first open, read the license links and choose **Agree and continue**. The plugin downloads and unpacks VS Code Server once, then starts the workbench.

For the community repository, place the package at `plugins/<your-github-username>/mcode-plugin-vscode/`, keep `catalog.json` in the package, and run `npm run check` from the repository root.

## First run

- The download comes from `https://update.code.visualstudio.com` (the `latest` endpoint, or `commit:<sha>` when a version is pinned). The archive is typically 100–200 MB.
- It is unpacked with the system `tar` (which also reads `.zip` on Windows and macOS) into `context.dataDir/server/` (or `server-<version>/` for a pinned version).
- When a version is pinned in Settings, the release tag is resolved to its commit through `https://api.github.com/repos/microsoft/vscode/commits/<tag>` and cached in `state.json`.
- To use an existing installation instead of downloading, set **Manual server directory** to the folder that contains `out/server-main.js`.

### Settings

| Key | Default | Effect |
| --- | --- | --- |
| `folder` | empty | Folder to open. Empty uses the current chat's project folder, then the user's home directory. |
| `vscodeVersion` | empty | Pin a release such as `1.148.0`. Empty follows the newest build for the channel. |
| `quality` | `stable` | Release channel: `stable` or `insider`. |
| `downloadBase` | `https://update.code.visualstudio.com` | Base URL for server downloads (for mirrors). |
| `telemetryLevel` | `off` | Passed to the server as `--telemetry-level`: `off`, `crash`, `error`, or `all`. |
| `autoDownload` | `true` | Download automatically when no server is installed. When off, the page offers a Download button. |
| `autoRestart` | `true` | Restart the server if it exits unexpectedly (up to 5 times). |
| `font` | `true` | Inject the bundled JetBrains Mono into the plugin-managed server's workbench and default the editor/terminal fonts to it. Skipped when `serverDir` points to an external installation. |
| `serverDir` | empty | Use this already installed server directory instead of the managed one. The plugin only reads and launches it; it is never modified. |

## Data & access

- **Files read and written.** The plugin itself stores everything under `context.dataDir`: `settings.json`, `state.json`, `connection-token`, `vscode.log`, `server.pid`, the downloaded archive under `download/`, the unpacked server under `server/` or `server-<version>/`, and the VS Code Server data directory `vscode-data/`. For the plugin-managed server it modifies the unpacked workbench stylesheet and copies the four font files there for the font feature, and may write default `editor.fontFamily`, `editor.fontLigatures` and `terminal.integrated.fontFamily` values into the server's user settings under `vscode-data/` when those keys are absent. An external `serverDir` is only read and launched; the plugin does not modify that directory or write font files there. The editor reads and writes files in the folder you open, using VS Code's normal behavior. Nothing outside these locations is written by the plugin itself.
- **Network hosts.** `update.code.visualstudio.com` (server download), `api.github.com` (resolving a pinned release tag to its commit), and the configured `downloadBase` if changed. VS Code Server itself may contact extension marketplace or extension-specific hosts you install; the plugin makes no other requests and sends no telemetry of its own.
- **Spawned processes.** `<serverDir>/node out/server-main.js --host 127.0.0.1 --port <free port> --connection-token-file <dataDir>/connection-token --server-data-dir <dataDir>/vscode-data --telemetry-level <level> --server-base-path /vscode --accept-server-license-terms`. On POSIX it is started detached as a process group and stopped with SIGTERM, then SIGKILL after a grace period; on Windows its tree is ended with `taskkill /pid <pid> /T /F`.
- **Agent turns.** None. The plugin never starts an Agent turn.
- **Conversations read.** It declares `agentAccess: ["session.read"]` (the pre-3.1.20 spelling, which MiniMax Code 3.1.20 and later accept without diagnostics) and reads the current chat once when the page loads through `window.miniapp.session.get()`, falling back to `window.mcode.miniapp.agent.session()` on older hosts, only for `workspaceDir`. It skips a default workspace; titles, messages and replies are not read, stored or logged. The folder path is sent only to the local Node service.
- **Tools, Connectors, device permissions, Host navigation, file handlers.** None are used or declared.
- **State in the browser.** No `localStorage` or other browser storage is used by the page. VS Code Server sets its own `vscode-tkn` cookie on the Mini App origin; the proxy injects the same token on forwarded requests. The connection token itself stays in the Node process and is never placed in the page HTML, client script, logs or error responses.
- **Security.** The Host's loopback credential guard protects the Node port. Requests to `/vscode/` are only forwarded to the local loopback server on a dynamically chosen port; no arbitrary URL or file is proxied.

## Tested environment

- Minimum client: **MiniMax Code 3.1.6** (declares `agentAccess: ["session.read"]`; current 3.1.20 and later clients accept the legacy field without reader diagnostics, and the page feature-detects `window.miniapp` with a `window.mcode` fallback).
- Verified with MiniMax Code WebUI 0.1.9 (community web host with its embedded local runtime) on Linux arm64 and Node v24.22.3: the unmodified package was listed and opened; Microsoft's VS Code Server 1.151.1 was downloaded from `update.code.visualstudio.com`, extracted and started; the page, `/api/*` routes, shared-path workbench HTML rewriting, CSS/JS assets, and a WebSocket upgrade through the WebUI proxy and the Mini App's `/vscode/` reverse proxy (101 Switching Protocols) all worked.
- `npm test` passes 26 tests covering platform mapping, commit resolution, settings validation, resumable download, HTTP and WebSocket reverse proxy (including shared-path rewriting), service lifecycle with a stub server, font injection (managed server vs. external `serverDir`), and the Node entry's start/dispose path.
- Not yet verified in this environment: the MiniMax Code desktop app on macOS or Windows, and the visual editing workflow inside the workbench in a real browser (this Linux arm64 host has no usable Chrome/Chromium).

## Limitations

- First use needs network access and acceptance of Microsoft's VS Code Server license; the archive is roughly 100–200 MB.
- Automatic downloads are supported for the platform builds Microsoft publishes (`linux-x64`, `linux-arm64`, `linux-arm`, `linux-arm64 (musl)`, `darwin-arm64`, `darwin-x64`, `win32-x64`, `win32-arm64`). Other platforms need a manual server directory.
- Shared path-prefix deployments are supported and were verified with WebUI 0.1.9: the proxy rewrites workbench configuration, root-relative URLs and redirects to the base path the page reported. Other shared-path proxies and HTTPS-terminating deployments are not tested.
- Extensions and web features depend on VS Code Server itself and on network access from your computer.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Community catalog metadata (en, zh-CN)
miniapp/miniapp.json          Payload roots, Node entry, page route, access
miniapp/client/               Launcher page: index.html, app.js, app.css
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/http.mjs         Static page, /api routes, /vscode proxy routing
miniapp/node/service.mjs      VS Code Server lifecycle, settings, token, fonts
miniapp/node/vscode-server.mjs Process launch, adoption, free port, cleanup
miniapp/node/proxy.mjs        Same-origin HTTP + WebSocket reverse proxy
miniapp/node/download.mjs     Resumable download and tar/zip extraction
miniapp/node/commit.mjs       Pinned release tag -> commit lookup
miniapp/node/config.mjs       Settings defaults, validation, runtime paths
miniapp/node/platform.mjs     Platform builds and download URLs
miniapp/node/fonts/           Bundled JetBrains Mono subsets and OFL license
tests/                        Node test suite
icon.png, icon.svg            Plugin icon
README.zh-CN.md               Chinese README
NOTICE                        Third-party software notice
```

## License

MIT for this plugin. VS Code Server is downloaded separately from Microsoft and is governed by its own license terms; see [NOTICE](./NOTICE).
