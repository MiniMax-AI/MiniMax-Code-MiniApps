# Agent Quota Dashboard

[简体中文](README.zh-CN.md)

Agent Quota Dashboard brings the remaining subscription limits for MiniMax M Plan, Codex, OpenCode, and OpenDesign into one Windows desktop window. Resize it, choose a dark or white background, or dock it as a row of quota rings. The inline view also shows 30 days of MiniMax Code token usage by Agent.

![Dashboard preview with synthetic quota data](docs/preview.png)

## Install and use

1. Copy this entire directory, including `.minimax-plugin/`, into `<MiniMax Code data directory>/plugins/agent-quota-dashboard/`. By default the data directory is `%USERPROFILE%\.minimax`. On MiniMax Code 3.1.11 or later you can also import a published copy of the package directory from its Git URL.
2. Open **Agent 额度看板** in MiniMax Code. In **数据访问**, turn on **启用读取** to authorize the reads described below.
3. Select **悬浮窗** to pin the dashboard. Use **外观** for theme and opacity. The bottom-right arrow docks the window and collapses it into one ring per provider. Each ring shows the provider's shortest available window. Click a ring to restore the previous size or drag a ring to move the group.

Use your own signed-in clients or account keys. OpenCode Go, Go Plus, and Go Teams use the same quota endpoint. OpenCode's response reports actual windows and usage, so the dashboard shows those values without a tier label.

### Authorize MiniMax M Plan

1. Get a subscription Key for the account whose quota you want to display from M Plan subscription details on the [China site](https://platform.minimax.cn/console/plan) or [international site](https://platform.minimax.io/console/plan).
2. In your local dashboard credential file `%USERPROFILE%\.minimax-quota\credentials.json`, add the following fields to the JSON object. The `MINIMAX_QUOTA_CREDENTIALS` environment variable can select a different local file. Keep this file private and outside your plugin directory and source repositories.

   ```json
   {
     "minimaxMPlan": "<your subscription Key>",
     "minimaxMPlanRegion": "cn"
   }
   ```

   Use `cn` for a Key from the China site or `global` for a Key from the international site. An omitted region defaults to `cn`.
3. Turn on **数据访问 → 启用读取** in the dashboard. The M Plan card reports quota for the account behind the configured Key. To revoke M Plan access while using the other sources, delete `minimaxMPlan` from the file and refresh the dashboard. To stop all reads, turn off **启用读取**.

## Tested environment

- Target platform is Windows. The floating-window API requires MiniMax Code 3.1.2 or later.
- Development host uses Windows and MiniMax Code 3.1.21.236. Node.js tests use synthetic credentials and response fixtures to validate consent, both regions, credential replacement and removal, and quota formatting. Live M Plan accounts and native window interactions still need an in-client check.

## Data & access

**启用读取** defaults to off. While it is on, the visible board reads and refreshes provider quotas once per minute. The inline view also reads MiniMax Code usage. Turning the setting off stops new refreshes and clears the displayed results. Requests already started may finish in the background.

| Provider | Local access and outbound destinations |
| --- | --- |
| MiniMax M Plan | Reads only the `minimaxMPlan` Key explicitly configured for the dashboard. Sends it as a bearer credential on a read-only [M Plan quota request](https://platform.minimax.io/docs/m-plan/faq#how-can-i-check-m-plan-usage) to `https://www.minimax.cn/v1/token_plan/remains` or `https://www.minimax.io/v1/token_plan/remains`, according to the configured region. Redirects are rejected. MiniMax Code sign-in credentials are never read. |
| MiniMax Code local usage | The inline view reads `agents/**/agent.md` metadata and queries the `local_runtime_token_usage` table in `v2/sqlite/runtime-state.sqlite` read-only. The data root is discovered via `MINIS_MAX_DATA_DIR`, `MAVIS_DATA_DIR`, `MINIMAX_DATA_DIR`, `DATA_DIR`, or the default `~/.minimax`. This relies on an unspecified Host layout. Usage and Agent metadata stay on the machine. |
| Codex | Starts the installed `codex --disable plugins app-server` and requests `account/read` and `account/rateLimits/read`. Searches PATH, the npm installation, or the executable set by `MINIMAX_AGENT_CLI_CODEX`. Codex handles its own sign-in and service connection. |
| OpenCode | Reads an existing key from `OPENCODE_API_KEY`, `OPENCODE_CONSOLE_API_KEY`, the optional credentials file below, or an OpenCode `auth.json` under `~/.local/share/opencode`, `~/.config/opencode`, `%APPDATA%/opencode`, or `%LOCALAPPDATA%/opencode`. Sends it only to `https://opencode.ai/inference/go/v1/usage`. |
| OpenDesign | Reads a billing control key from `OPEN_DESIGN_CONTROL_KEY`, the optional credentials file below, or a profile in `~/.amr/config.json` (honors `AMR_HOME`, `OPEN_DESIGN_AMR_PROFILE`, and `VELA_PROFILE`). Queries workspaces and billing only at `https://amr-api.open-design.ai`. A custom origin is rejected. |

The optional credentials file is `~/.minimax-quota/credentials.json` or the path in `MINIMAX_QUOTA_CREDENTIALS`. Its `opencode` and `opendesign` entries are strings containing the Console API key and the billing control key, respectively. The plugin reads the file without writing to it. Credentials stay in the Node process. Responses sent to the Mini App page contain quota summaries and local usage statistics.

The Mini App stores the access switch and window preferences in `widget-settings.json` under the Host-provided `context.dataDir`. On Windows, opening the floating view can start `powershell.exe -NoProfile -NonInteractive -EncodedCommand <bundled widget-clip.ps1>` for native window dragging and shaping. The helper receives validated geometry over standard input and is stopped when the Mini App is disposed.

The contribution uses no Agent turns, conversation content, MCP tools, Host navigation, microphone, camera, or system notifications.
