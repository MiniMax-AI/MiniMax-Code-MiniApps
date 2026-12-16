# Model Token Usage Board

[简体中文](README.zh-CN.md)

A local dashboard of token usage by model. It aggregates the token usage that the tools on your machine already record: MiniMax Code session records and zcode model call logs. The page text is in Chinese.

![Model Token Usage Board with example data](docs/preview.png)

## What it shows

- **Overview**: total tokens with an input / cache-read / output breakdown, call count, and the models in use.
- **Model share**: a donut chart and legend with each model's token total and share.
- **Daily trend**: stacked bars per local calendar day, one series per model.
- **Model details**: a card per model with its total, share, token-type composition, exact breakdown, call count, and the tools the calls came from.
- **Time range**: all, last 7 days, or today. The last choice is remembered.
- **Refresh**: rescans the local records and updates the page and the saved snapshot.
- **States**: loading, empty records, empty time range, source not found, and fetch error states are shown in place.

## Install

Copy this directory, including the hidden `.minimax-plugin/` folder, into the MiniMax Code plugins directory as `miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/` (`~/.minimax/plugins/` by default). Enable the plugin if needed, then ask the Agent to open the Model Token Usage Board (for example, "Open the Model Token Usage Board" or "打开模型 Token 用量看板").

No API key, account, or network access is needed. A tool whose records are not on this machine simply shows as not found.

## Tested environment

- MiniMax Code 3.1.27 on Windows 11 (x64), with the bundled Node.js 24 runtime.
- Published from a workspace package, opened through the Host, and checked in the in-app Browser: initial render and document structure, the three time-range filters, the selected range surviving a page reload, the refresh button rescanning and updating the page, no console warnings or errors, no failed or 4xx/5xx requests, and no horizontal overflow at a 1280 px viewport.
- Empty records, fetch error, empty time range, and loading states were exercised against a local mock server that served the same `miniapp/client` files.
- The Node service was checked against the real local records and synthetic fixtures (duplicate message IDs, string-encoded usage, missing `totalTokens`, zcode input that includes cache reads).
- Not verified: dark-theme visuals (the test machine uses a light system theme), operating systems other than Windows, and zcode versions with a different log layout.

## Data & access

- **Files read (read-only, in the Node process)**:
  - MiniMax Code session records: every `messages.jsonl` under `<home>/.minimax/v2/sessions/` (the root is walked recursively; `reports/` and `tool-outputs/` are skipped). For assistant messages the service reads `message_id`, `model`, `provider`, `timestamp`, and `usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`). These files also contain conversation messages; message text is never displayed, stored, or sent anywhere.
  - zcode model call logs: `model-io-*.jsonl` directly under `<home>/.zcode/cli/rollout/`. The service reads `requestId`, `attempt`, `completedAt`, `model.modelId`, `model.providerId`, `response.modelId`, and `response.usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `totalTokens`).
  - Both roots are located from the operating system user home directory. MiniMax Code and zcode do not document these layouts as a public API; reading them relies on their unspecified internal file layout and may stop working if those tools change it. Missing directories are shown as "not found" rather than treated as an error. `TOKEN_USAGE_BOARD_MCODE_DIR` and `TOKEN_USAGE_BOARD_ZCODE_DIR` can override the two roots for testing; page requests cannot supply paths.
- **Files written**: `snapshot.json` in the Mini App's own `context.dataDir`, holding the latest all-range scan result (written atomically after each new scan). The browser stores the selected time range in `localStorage` under `token-usage-board.range`.
- **Network**: none. The Node service makes no outbound requests; the page only calls the Node service on the same origin.
- **Processes**: none spawned.
- **Agent turns, tools, Connectors**: none. The Mini App does not call `context.agent`, `context.session`, `context.tool`, or `context.connector`.
- **Conversations read**: reads MiniMax Code session record files as described above (metadata and token usage of assistant messages, not conversation text).
- **Device and Host access**: no microphone, camera, notifications, Host navigation, or file handlers. `permissions` is omitted from `miniapp/miniapp.json`.

## Files

```text
.minimax-plugin/plugin.json     Plugin manifest
package.json                    Mini App declaration
miniapp/miniapp.json            Payload roots, Node entry, page route
miniapp/client/index.html       Page skeleton served at /dashboard
miniapp/client/app.js           Client logic: data loading, SVG charts, filters, refresh
miniapp/client/styles.css       Theme variables, layout, chart and state styles
miniapp/node/server.mjs         Node entry: HTTP routes, static assets, /api/usage
miniapp/node/usage-service.mjs  Local log scanning, aggregation, snapshot persistence
miniapp/node/miniapp-api.ts     Type declarations for the runtime context; not loaded at runtime
icon.png                        Plugin icon
catalog.json                    Community catalog entry (English and Chinese)
docs/preview.png                Screenshot with synthetic example data
README.md, README.zh-CN.md      Documentation
LICENSE                         MIT license
```

## License

[MIT](./LICENSE)
