# Model Token Usage Board

[简体中文](README.zh-CN.md)

A local dashboard of token usage by model and billing channel. It combines the token usage recorded in zcode's history database with MiniMax Code session records, separates subscription plans from official API keys, splits DeepSeek usage between the MiniMax subscription and the DeepSeek official API key, and shows the live MiniMax subscription quota (5-hour and weekly windows with status, reset time and countdown). The page text is in Chinese.

![Model Token Usage Board with synthetic example data](docs/preview.png)

## What it shows

- **Overview**: total tokens with an input / cache-read / output breakdown, calls (succeeded, failed, cancelled), and the number of models and billing channels.
- **Plan quota**: the MiniMax subscription's 5-hour and weekly windows with remaining and used percentages, status, reset time and countdown; when no subscription key is configured or the query fails, the panel says so in place.
- **Billing split**: tokens by plan (subscription) versus official API key, with the channels in each group.
- **DeepSeek split**: DeepSeek usage through a plan versus through the official DeepSeek API key, with tokens, calls, channel, and model for each side; both sides stay visible even when one is zero.
- **Channel share**: a donut chart and legend of tokens by billing channel.
- **Usage trend**: stacked bars by channel; monthly for "all" and daily for the shorter ranges, with days without records shown as zero.
- **Model details**: one row per model and channel with total tokens, share, calls (failed and cancelled counts below the number), uncached input, cache reads with hit rate, and output.
- **Call scenes**: zcode request types (main turn, subagent, workflow child, session title, compact, and others) by calls and tokens.
- **Time range**: all, last 30 days, last 7 days, or today. The last choice is remembered.
- **Refresh**: rescans the local data, re-queries the plan quota, and updates the page and the saved snapshot.
- **States**: loading, empty records, empty time range, source not found, unreadable source, quota unavailable, and fetch error states are shown in place.

## Channel classification

| Billing | Channel | Source provider |
| --- | --- | --- |
| Plan | Z.ai Coding Plan | zcode `zai-api` |
| Plan | MiniMax 订阅套餐 | MiniMax Code `minimax_api` |
| Plan | Z.ai Start Plan | zcode `account:zai-start-plan` |
| API key | DeepSeek 官方 API Key | zcode `deepseek` and the custom DeepSeek provider in MiniMax Code |
| API key | OpenAI 官方 API Key | zcode `openai` |

Other providers are grouped under their own channel (`custom:*` and `zcode:*` as API-key channels, `account:*` as plan channels); an unrecognised provider is reported as an unknown channel. A model is identified by channel and model name, so a DeepSeek model consumed through the MiniMax subscription and `deepseek-flash` consumed through the DeepSeek official API key remain separate rows.

## Install

Copy this directory, including the hidden `.minimax-plugin/` folder, into the MiniMax Code plugins directory as `miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/` (`~/.minimax/plugins/` by default). Enable the plugin if needed, then ask the Agent to open the Model Token Usage Board (for example, "Open the Model Token Usage Board" or "打开模型 Token 用量看板").

The plan quota panel needs a MiniMax subscription (M Plan / Token Plan) key: set `MINIMAX_API_KEY` in the environment, or put `MINIMAX_API_KEY=...` into `~/.minimax-quota/keys.env` (set `MINIMAX_QUOTA_KEY_FILE` to use another file). Everything else works without a key. A tool or database that is not on this machine simply shows as not found.

## Tested environment

- MiniMax Code 3.1.27 on Windows 11 (x64), with the bundled Node.js 24 runtime (uses the built-in `node:sqlite`).
- Published from a workspace package, opened through the Host, and checked in the in-app Browser: initial render and document structure, all four time-range filters, zero-filled daily trend for days without records, the selected range surviving a page reload, the refresh button rescanning and updating the page, no console warnings or errors, no failed or 4xx/5xx requests, and no horizontal page overflow at the tested 651 px panel width (the model table scrolls inside its own container).
- The plan quota panel was checked against the live MiniMax quota endpoint with a local subscription key: 5-hour and weekly windows, status pill, reset time, and countdown rendered; range switches reuse the cached result and refresh re-queries. Error branches (no key, authentication failure, network failure, rate limit, unexpected response) were exercised with mocked fetch responses.
- Empty records, fetch error, empty time range, and loading states were exercised against a local mock server that served the same `miniapp/client` files.
- The Node service was checked against the real local data (36,800 zcode usage rows and MiniMax Code session records) and against synthetic fixtures: a synthetic SQLite database with completed, error, and cancelled rows and duplicate IDs; synthetic MiniMax Code messages; string-encoded usage; missing `totalTokens`; and missing or unreadable databases.
- Not verified: dark-theme visuals (the test machine uses a light system theme), operating systems other than Windows, zcode versions with a different `model_usage` schema, and non-MiniMax subscription quota sources.

## Data & access

- **Files read (read-only, in the Node process)**:
  - zcode history database: `<home>/.zcode/cli/db/db.sqlite`, table `model_usage`, opened read-only with Node's built-in `node:sqlite`. The query reads `id`, `provider_id`, `model_id`, `status`, `started_at`, `input_tokens`, `output_tokens`, `reasoning_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `computed_total_tokens`, `query_source`, and `session_id`. Message text and other tables are not read. zcode's `input_tokens` includes cache reads, so the service reports `input_tokens - cache_read_input_tokens` as uncached input; `status` separates succeeded, failed, and cancelled calls (failed and cancelled rows carry no tokens in zcode's data).
  - MiniMax Code session records: every `messages.jsonl` under `<home>/.minimax/v2/sessions/` (walked recursively; `reports/` and `tool-outputs/` are skipped). For assistant messages the service reads `message_id`, `model`, `provider`, `timestamp`, and `usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`). These files also contain conversation messages; message text is never displayed, stored, or sent anywhere.
  - MiniMax subscription key (quota panel only): the `MINIMAX_API_KEY` environment variable, or the `MINIMAX_API_KEY` line of `~/.minimax-quota/keys.env` (or the file named by `MINIMAX_QUOTA_KEY_FILE`). It stays in the Node process, is sent only as the Bearer credential to MiniMax's quota endpoint, and is never written to snapshots, logs, the page, or error responses.
  - The two data locations are found from the operating system user home directory. MiniMax Code and zcode do not document these layouts as a public API; reading them relies on their unspecified internal file layout and may stop working if those tools change it. A missing directory or database is shown as "not found"; an unreadable database is shown as a read failure and the other source keeps working. `TOKEN_USAGE_BOARD_MCODE_DIR`, `TOKEN_USAGE_BOARD_ZCODE_DB`, and `MINIMAX_QUOTA_KEY_FILE` can override the locations for testing; page requests cannot supply paths.
- **Files written**: `snapshot.json` in the Mini App's own `context.dataDir`, holding the latest all-range scan result and the quota result at that time (written atomically after each new scan; it contains no key). The browser stores the selected time range in `localStorage` under `token-usage-board.range`.
- **Network**: only the MiniMax plan quota request. From the Node process, `GET https://api.minimax.cn/backend/account/token_plan/remains_percent` with the subscription key as a Bearer token; if the CN site rejects the key (authentication error), the same GET is tried on `https://api.minimax.io`. No other network requests are made, and the page only calls the Node service on the same origin. Quota results are cached in memory for 45 seconds; refresh re-queries them.
- **Processes**: none spawned; the SQLite database is opened in-process with the built-in `node:sqlite` module.
- **Agent turns, tools, Connectors**: none. The Mini App does not call `context.agent`, `context.session`, `context.tool`, or `context.connector`.
- **Conversations read**: reads zcode's `model_usage` rows and MiniMax Code session record files as described above (metadata and token usage, not conversation text).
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
miniapp/node/usage-service.mjs  Local data scanning (zcode SQLite + MiniMax Code records), channel aggregation, snapshot persistence
miniapp/node/quota-service.mjs  MiniMax subscription quota query (5-hour and weekly windows) and key lookup
miniapp/node/miniapp-api.ts     Type declarations for the runtime context; not loaded at runtime
icon.png                        Plugin icon
catalog.json                    Community catalog entry (English and Chinese)
docs/preview.png                Screenshot with synthetic example data
README.md, README.zh-CN.md      Documentation
LICENSE                         MIT license
```

## License

[MIT](./LICENSE)
