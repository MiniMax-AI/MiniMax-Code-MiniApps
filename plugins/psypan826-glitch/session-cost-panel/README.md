# Session Cost Panel

[中文说明](README.zh-CN.md)

Session Cost Panel is a Mini App for MiniMax Code that shows how many tokens each conversation used and estimates what that usage cost. It reads the runtime's local token-usage records and breaks them down by session, by conversation turn, and by individual model call. The interface is in Simplified Chinese.

## What it does

- **Overview**: number of sessions, total tokens (input, cache read, cache write, output) and estimated total cost across all sessions.
- **Conversation list**: each session's token total and estimated cost, with search and conversation/task filters.
- **Session detail**: token composition bar and per-turn breakdown; expand a turn to see every model call inside it.
- **Unit prices**: set input, cache-read, cache-write and output prices per million tokens plus a currency symbol. Settings are stored locally and persist across restarts.
- **Read-only**: the panel never edits session or runtime data.

## Install and open

1. Install the Mini App from the community repository (or publish this package in MiniMax Code).
2. Open "会话 Token 花费面板" (Session Cost Panel) in MiniMax Code.
3. Click "单价设置" (Unit prices) and fill in the prices you pay per million tokens. Blank fields count as 0.

## How cost is estimated

The runtime records per-request token usage (input, cache read, cache write, output) and a `cost_usd` field. In the tested environment `cost_usd` is 0 for every request, so it is shown as recorded but cannot serve as a bill. The estimated cost is calculated from the token counts and the unit prices you enter:

    (input x inputPrice + cacheRead x cacheReadPrice + cacheWrite x cacheWritePrice + output x outputPrice) / 1,000,000

Token counts are actual recorded usage. Money amounts are estimates and are not an invoice.

## Tested environment

- MiniMax Code Desktop 3.1.27 on macOS 26.6.2 (arm64), Node.js 24.22.3, 2026-12-21.
- Client acceptance exercised: publish, inspect and open of the Mini App; initial view; live read from the local runtime SQLite projection (30 sessions, 25 with token usage); saving unit prices and verifying recalculation plus persistence across a page reload; expanding a turn to load per-call details; search empty state; task filter; resetting prices to blank and confirming persistence. No console errors or failed requests were observed.
- Not verified: actual provider billing or charges (the runtime records no non-zero cost), and visual inspection of the dark theme (the page follows `prefers-color-scheme`).
- No minimum MiniMax Code version is declared; the package uses no version-gated permission APIs.

## Data & access

- **Reads**: `<dataDir>/v2/sqlite/runtime-state.sqlite` in read-only mode, tables `local_runtime_sessions` (session id, title, agent, kind, status, timestamps) and `local_runtime_token_usage` (per-request tokens, model, turn id, timestamp, recorded cost). `<dataDir>` resolves from `MINIMAX_DATA_DIR`, else `MAVIS_DATA_DIR`, else `~/.minimax`. This runtime database path is an internal layout with no supported public API; reading it relies on unspecified runtime behavior and may break if that layout changes in a future MiniMax Code version.
- **Writes**: `<plugin dataDir>/settings.json` in the Host-provided plugin data directory (unit prices, currency symbol, update time). No other files are written.
- **Network**: none. All requests are same-origin calls to the panel's own Node service.
- **Processes / tools / Agent**: no child processes are spawned; no Connector, MCP tool, Agent, session API, microphone, camera, notifications or Host navigation access is used. The manifest declares no permissions.
- **Credentials**: none stored or read.

## License

MIT
