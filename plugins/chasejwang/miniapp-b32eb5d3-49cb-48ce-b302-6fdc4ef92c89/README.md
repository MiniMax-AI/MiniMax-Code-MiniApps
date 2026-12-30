# Scheduled Tasks Console (`miniapp-b32eb5d3-49cb-48ce-b302-6fdc4ef92c89`)

English | [简体中文](./README.zh-CN.md)

A dashboard for the MiniMax Code scheduled tasks on this desktop: turn tasks on and off, create,
edit and delete them, read what every run produced and why a run failed, and see when each task will
run next.

## What it does

- **Overview**: the next run and a countdown, how many tasks are active or paused, runs and success
  rate over the last 7 days, failures over the last 7 days, and one card per task with its schedule,
  state, latest run outcome and failure reason.
- **Task detail**: the schedule forecast (the next 8 run times computed from the cron expression and
  timezone), the task's goal prompt, the full run history with output text, model, token usage and
  duration, and the actions pause/resume, edit, delete and "view in conversation".
- **Create and edit**: a recurring 5-field cron expression with presets and a timezone, or a one-time
  run; session mode (new conversation per run or one dedicated conversation); agent; optional model
  and project directory; create as enabled or paused; the next 5 runs are previewed while typing and
  invalid expressions are explained before saving.

How it works: the Node service reads MiniMax Code's local runtime state (read-only) and shows it.
Writes are never sent to the database directly: the Node service asks its own Agent session to load
the `cron-manage` skill and call `cron_create`, `cron_update` or `cron_delete` once, then re-reads the
state to verify that the change landed.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory
as `miniapp-b32eb5d3-49cb-48ce-b302-6fdc4ef92c89/` (default `~/.minimax/plugins/`), restart MiniMax
Code if it is running, then ask the Agent to open "定时任务指挥台" or open it from the plugin list.

The package declares `permissions.agent: ["run"]`. The first write action asks for this permission in
the Host (Allow this time / Always allow / Deny); after **Always allow** the app writes without a
prompt. This package uses `permissions` and `surface.window`, so it requires MiniMax Code 3.1.20 or
later (`engines.mcode`).

## Tested environment

- MiniMax Code 3.1.30 on macOS 26.5.2 (arm64), local runtime.
- Published from the workspace package, opened in the built-in Browser panel and exercised against
  the local runtime:
  - list, empty state, task detail, schedule forecast, run output and the create/edit forms rendered
    with real data; the browser console stayed empty and every API request returned 200;
  - against two temporary tasks created for the test: pause, resume, schedule edit (the cron
    expression changed and was confirmed in the runtime state), create, and delete of both tasks
    (marked deleted, list back to empty). Every write completed through the app's own Agent turn in
    about 4–5 seconds, after the Host permission prompt was allowed.
- Not verified in that run:
  - the "view in conversation" button was not clicked (it opens the main chat page and switches away
    from the current conversation), so `host.navigation.open` is wired per the documentation but has
    no real click evidence;
  - creating a one-time task from the form was not submitted to the runtime (only previewed
    locally);
  - the failure banner, failure reasons and invalid-expression errors were checked against a copy of
    the state database in a local test harness, because no real failed run existed.

## Data & access

- **Unspecified Host layout**: this app reads MiniMax Code's local runtime data directly. This relies
  on the Host's internal, unspecified file layout and can break when that layout changes; in that
  case the page shows an "unavailable" state instead of crashing.
  - `<data dir>/v2/sqlite/runtime-state.sqlite`, read-only: `local_runtime_v2_cron_definitions`,
    `local_runtime_v2_scheduler_jobs`, `local_runtime_v2_cron_runs`, `local_runtime_sessions`. Opened
    with `node:sqlite` in read-only mode, or with `/usr/bin/sqlite3 -readonly -json` as a fallback.
  - `<data dir>/v2/sessions/<history_relative_dir>/messages.jsonl` of the cron-run conversations, to
    extract each run's output text, model name and token usage.
  - `<data dir>` is located from `MINIMAX_DATA_DIR`, otherwise `~/.minimax`, otherwise
    `~/.minimax-agent-cn`.
- **Files written**: `state.json` in `context.dataDir` (the private data directory the Host assigns to
  this Mini App), holding the Agent session ID used for writes. No Host database or Host file is
  written by this app.
- **Network**: no external hosts. The Node service serves `/dashboard`, `/assets/*` and `/api/*` on
  `context.listen.host:port` (loopback) only.
- **Processes**: none normally. The Node entry spawns `/usr/bin/sqlite3` only when `node:sqlite` is
  unavailable; in the tested environment `node:sqlite` was available, so no process was spawned.
- **Agent turns**: yes. `permissions.agent: ["run"]` is declared. `context.agent.list()` fills the
  agent picker. Each create, edit, pause, resume or delete runs one turn in a persistent Agent
  session owned by this Mini App (the default agent; created on the first write). That turn loads the
  `cron-manage` skill and calls `cron_create`, `cron_update` or `cron_delete` once. No model or agent
  is hard-coded by the app.
- **Conversations read**: only the cron-run conversation transcripts listed above, read as files. No
  `permissions.session` is declared. The "view in conversation" button calls
  `host.navigation.open({ id: "session", sessionId, source: "local" })` on a user click, and
  `host.navigation.read` is not declared.
- **Tools**: no `permissions.tool`. The cron tools are called by the app's Agent turn, not by the
  Node service directly.
- **Connectors**: none.
- **Browser page APIs**: `host.ui.subscribe` (theme) and `host.navigation.open` (button click).
- **Microphone, camera, notifications**: not used.
- **Browser storage**: `localStorage` keys `cronDeck.theme` (theme preference) and `cronDeck.view`
  (last route), so the page reopens where the user left it.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Community catalog entry (English and Chinese)
LICENSE                       MIT license
icon.png                      Plugin icon
miniapp/miniapp.json          Payload roots, Node entry, page route, window size, permissions
miniapp/node/server.mjs       Node entry: HTTP server, JSON API, routes
miniapp/node/store.mjs        Read-only view of the runtime state database and run transcripts
miniapp/node/writer.mjs       Agent-backed writes with read-back verification
miniapp/node/cron.mjs         Cron parsing, Chinese description and timezone-aware next-run forecast
miniapp/client/index.html     Page shell served at /dashboard
miniapp/client/styles.css     Styles with light and dark themes
miniapp/client/app.js         List, detail, create/edit forms, delete dialog, theme
```

## License

[MIT](./LICENSE)
