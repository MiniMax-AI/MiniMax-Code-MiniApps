# Agent Quota Dashboard

[简体中文](README.zh-CN.md)

Agent Quota Dashboard brings the remaining subscription limits for MiniMax Code, Codex, OpenCode, and OpenDesign into one Windows desktop window. Resize it, choose a dark or white background, or dock it as a row of quota rings. The inline view also shows 30 days of MiniMax Code token usage by Agent.

![Dashboard preview with synthetic quota data](docs/preview.png)

## Install and use

1. Copy this entire directory, including `.minimax-plugin/`, into `<MiniMax Code data directory>/plugins/agent-quota-dashboard/`. By default the data directory is `%USERPROFILE%\.minimax`. On MiniMax Code 3.1.11 or later you can also import a published copy of the package directory from its Git URL.
2. Open **Agent 额度看板** in MiniMax Code. In **数据访问**, turn on **启用读取** to authorize the reads described below.
3. Select **悬浮窗** to pin the dashboard. Use **外观** for theme and opacity. The bottom-right arrow docks the window and collapses it into one ring per provider. Each ring shows the provider's shortest available window. Click a ring to restore the previous size or drag a ring to move the group.

Use your own signed-in clients or account keys. OpenCode Go, Go Plus, and Go Teams use the same quota endpoint. OpenCode's response reports actual windows and usage, so the dashboard shows those values without a tier label.

## Tested environment

- Target platform is Windows. The floating-window API requires MiniMax Code 3.1.2 or later.
- Development host uses Windows and MiniMax Code 3.1.21.236. The candidate runtime and consent behavior are tested with Node.js. The candidate still needs an in-client install check for native dragging, docking, resizing, and close behavior.

## Data & access

**启用读取** defaults to off. While it is on, the visible board reads and refreshes provider quotas once per minute. The inline view also reads MiniMax Code usage. Turning the setting off stops new refreshes and clears the displayed results. Requests already started may finish in the background.

| Provider | Local access and outbound destinations |
| --- | --- |
| MiniMax Code | Reads `auth/**/auth.json`. For the inline view, reads `agents/**/agent.md` metadata and queries the `local_runtime_token_usage` table in `v2/sqlite/runtime-state.sqlite` read-only. The data root is discovered via `MINIS_MAX_DATA_DIR`, `MAVIS_DATA_DIR`, `MINIMAX_DATA_DIR`, `DATA_DIR`, or the default `~/.minimax`. This relies on an unspecified Host layout. The account token is used for read-only billing queries to `https://agent.minimax.cn` and `https://www.minimaxi.com`. Usage and Agent metadata stay on the machine. |
| Codex | Starts the installed `codex --disable plugins app-server` and requests `account/read` and `account/rateLimits/read`. Searches PATH, the npm installation, or the executable set by `MINIMAX_AGENT_CLI_CODEX`. Codex handles its own sign-in and service connection. |
| OpenCode | Reads an existing key from `OPENCODE_API_KEY`, `OPENCODE_CONSOLE_API_KEY`, the optional credentials file below, or an OpenCode `auth.json` under `~/.local/share/opencode`, `~/.config/opencode`, `%APPDATA%/opencode`, or `%LOCALAPPDATA%/opencode`. Sends it only to `https://opencode.ai/inference/go/v1/usage`. |
| OpenDesign | Reads a billing control key from `OPEN_DESIGN_CONTROL_KEY`, the optional credentials file below, or a profile in `~/.amr/config.json` (honors `AMR_HOME`, `OPEN_DESIGN_AMR_PROFILE`, and `VELA_PROFILE`). Queries workspaces and billing only at `https://amr-api.open-design.ai`. A custom origin is rejected. |

The optional credentials file is `~/.minimax-quota/credentials.json` or the path in `MINIMAX_QUOTA_CREDENTIALS`. Its `opencode` and `opendesign` entries are strings containing the Console API key and the billing control key, respectively. The plugin only reads that file. Credentials are kept in the Node process. Responses sent to the Mini App page contain quota summaries and local usage statistics.

The Mini App stores the access switch and window preferences in `widget-settings.json` under the Host-provided `context.dataDir`. On Windows, opening the floating view can start `powershell.exe -NoProfile -NonInteractive -EncodedCommand <bundled widget-clip.ps1>` for native window dragging and shaping. The helper receives validated geometry over standard input and is stopped when the Mini App is disposed.

The contribution uses no Agent turns, conversation content, MCP tools, Host navigation, microphone, camera, or system notifications.
