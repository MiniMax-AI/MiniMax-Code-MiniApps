# Signal Shift · 声波值班室

[中文说明](README.zh-CN.md)

Three unofficial companions take turns as the chat model changes. M4 and M4 Highspeed select the orange director, M3 and M3.1 Flash the pink octopus, and DeepSeek V4.1 Flash the blue whale. Dated Flash IDs such as 1017 and 1214 also work. Expand the model list in the panel to inspect the IDs the host exposes. A manual selection only pins the appearance. Each character has 12 portrait and 8 full-body actions. Nine additional advisor scenes pair every worker on the left with every advisor on the right, including same-character pairs. All 69 actions ship together.

## Installation and controls

Copy the entire `model-maids` directory, including `.minimax-plugin`, into the MiniMax Code data directory under `plugins/`. Restart MiniMax Code, then open 声波值班室 in Mini Apps. No build, external service or configuration is needed. To remove it, quit the client and move the folder out of plugins.

Use the top right button to detach the pet. Drag the character in the floating window. The inline view only previews a drag. Press Esc to return. Click the portrait's head for a pat, or double-click for its special. Walking and confirmation prompts are manual previews. Open `miniapp/client/index.html` in a browser to simulate events offline.

## Advisor scenes

Set the advisor in MiniMax Code. In the panel, expand 顾问模式 to preview a pair, choose the fallback character or disable automatic playback. A saved advisor is a preference. Only the advisor or advisor_review tool event starts a scene automatically. A finish event, the end of the turn or a five-minute timeout returns to a solo animation. If the host omits a tool event, the scene may not appear. A missing model ID uses the selected fallback appearance. The plugin never starts a consultation.

## Tested environment

The minimum client is MiniMax Code 3.1.20. On Windows 11 and MiniMax Code 3.1.23, v0.2.0 displayed the octopus during a running M3.1 Flash task. We tested portrait and full-body views, manual selection and return to automatic following. A separate pet window also appeared. Version 0.2.1 adds character dragging and was tested with simulated window updates, including negative screen coordinates. The owner verified dragging on Windows. For v0.2.2, Chrome and a local Node server exercised 60 actions and 72 animation files. A simulated host covered model aliases, changing sessions, cancellation and immediate-return subscriptions. Lightweight animations use 160 × 160 pixels at 5–10 fps. Enlarged images look softer. Version 0.3.0 was tested with simulated advisor events and a local SQLite fixture. Live paid consultations, automatic reviews, model changes to M4 and DeepSeek, macOS and mixed-DPI multi-monitor setups remain unverified. Some loops have visible seams.

## Data & access

Session read access provides model and task events. Only the bound conversation is observed by default. Opting into latest-task mode reads the recent list and observes all user conversations for turn boundaries and adds one targeted tool observer during the active task. A visible page reconciles state every 15 seconds while idle and every 45 seconds while working. The active task does not poll the model list. The host can send message content. The plugin uses only model and advisor selections, session and turn identifiers, advisor tool names and status. Agent run access is used for `agent.models()`, with session-based fallback. No Agent turns, tools or Connectors are invoked. The local server serves bundled assets and a same-origin model lookup. When enabled (default), the local compatibility lookup first checks session access using the Host. If no advisor is exposed, it opens ~/.minimax/v2/sqlite/runtime-state.sqlite read-only using the OS home directory. Only advisor.enabled and advisor.model in local_runtime_sessions.extra_data_json for the selected session are queried. This is an undocumented Host storage layout. It can change or be unavailable, including with a custom data directory. Disable 只读本机会话的顾问选项 in the advisor panel to skip the lookup. No Host database writes, secret files or message history queries. There are no external requests, child processes, system notifications, device access, navigation tracking or file handlers. Only appearance, advisor display and follow preferences are kept in localStorage. No API key is needed.

See [LICENSE](LICENSE) and [artwork notes](ARTWORK.md).
