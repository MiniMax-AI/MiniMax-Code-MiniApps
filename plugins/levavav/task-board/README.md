# Task Board

A Mini App for MiniMax Code: a task list with search, filters, sorting and full CRUD. Tasks live on disk and survive restarts, and the Agent reads and edits the same tasks through MCP tools — in any chat, not only the one where the board is open.

![Task Board](docs/preview.png)

> The board speaks Russian and English: switch the language with the **RU / EN** button in the header. The documentation is available in English, [中文](README.zh-CN.md) and [Русский](README.ru.md). [The Russian interface](docs/preview-ru.png).

## What it does

- **Task list** with a title, a note, a status, a priority and a due date.
- **Search** across titles, notes, tags and the checklist of a task. Tags you already used are offered while you type.
- **Filters**: status (to do / in progress / done), priority, tag, sort order (due date, priority, creation date, title, manual), and a switch to hide finished tasks.
- **Quick date filters**: all due dates / overdue / due today / due this week.
- **Summary**: three KPI tiles (total, in progress, done), a ring chart of the status split and a 14-day activity strip.
- **The summary filters the board**: a click on a number in the tiles, in the ring chart or in the legend shows exactly those tasks, and a second click clears the filter again.
- **Grouping by due date**: the list can be split into overdue, today, tomorrow, this week, later and no due date — switch it on in the command palette.
- **Full CRUD**, with a confirmation step before a delete.
- **Undo**: every change can be undone from the toast, from the header button or with `Ctrl+Z`. The service keeps the last 25 states and saves them to disk, so `Ctrl+Z` also works after a restart.
- **Drag and drop**: drag a card to set your own order — the board switches to the manual sort and remembers it.
- **Bulk actions**: select tasks with `Ctrl+click` or with "Select all", then move them to another status, raise their priority or delete them in one go.
- **Tags**: up to eight short tags per task, shown on the card and usable as a filter.
- **Subtasks**: a checklist inside a task, with a progress meter on the card.
- **Pin** a task to keep it at the top of the board.
- **Archive**: file a task away instead of deleting it and bring it back at any time — the archive has its own view with a counter.
- **Repeating tasks**: a daily, weekday, weekly, monthly or yearly task leaves its next occurrence behind as soon as it is done; the finished copy moves to the archive.
- **Dates in plain language**: type "call the bank tomorrow", "через 3 дня" or "в пятницу" in the title and the due date fills itself in.
- **Inline editing**: click a title, a note or a due date to change it in place.
- **Command palette**: `Ctrl+K` opens one line where every action — new task, filters, sorting, theme, archive, compact mode — can be typed and run.
- **Compact mode and wide layout**: pack more tasks on the screen or spread the board over two columns.
- **Light and dark theme**, remembered between sessions; the system theme is the default.
- **Pop-out window**: a button in the header moves the board from the panel into its own window (it can be pinned to the taskbar).
- **One source of truth**: the page and the Agent work against the same database.
- **Live updates**: the board follows the Agent. A task that is created, closed or re-prioritised in a chat appears on the open page right away, without a reload — the changed card is highlighted for a moment.

## Keyboard shortcuts

| Key | What it does |
| --- | --- |
| `N` | New task |
| `Ctrl+K` | Open the command palette |
| `/` | Focus the search field |
| `T` | Switch the theme |
| `1`–`4` | Filter by status |
| `Ctrl+Z` | Undo the last change |
| `Ctrl+click` | Select a task |
| `Esc` | Close a dialog or cancel an edit |
| `?` | Show the shortcut list |

## How to open it

1. Type `@` in the composer and pick **Task Board**.
2. Or open it from the **Mini App** section in the sidebar.
3. Or ask the Agent: "open the task board".

On first launch MiniMax Code starts the page and its service. The service is shared by every chat and starts on demand, so an unused board does not sit in memory.

### How the Agent sees it

The plugin exposes nine MCP tools:

| Tool | What it does |
| --- | --- |
| `list_tasks` | Returns tasks with status, priority, due date, note, tags and subtask progress. Filters: `status`, `priority`, `query`, `include_done`, `tag`, `pinned_only`, `archived_only`, `include_archived`. |
| `create_task` | Creates a task (`title`, `note`, `status`, `priority`, `due`, `tags`, `pinned`, `repeat`). |
| `update_task` | Updates an existing task — only the fields you pass are changed. `subtask_id` with `subtask_done` ticks off a single checklist item. Also takes `archived` and `repeat`. |
| `delete_task` | Deletes a task by `id`. |
| `add_subtask` | Adds one step to the checklist of a task. |
| `complete_subtask` | Ticks off or unticks one checklist item, named by its number or its text. |
| `list_tags` | Returns the tags of the board with the number of tasks carrying each of them. |
| `archive_task` | Moves a task to the archive, or brings it back. |
| `board_stats` | Summarises the board: totals by status and priority, overdue tasks, tasks due this week and the tag breakdown. |

The tools are available in every chat where the plugin is installed, and they work against the same database as the page. A `list_tasks` answer carries both machine-readable `structuredContent` and a text summary.

Example requests:

- "Show my tasks from the board and their priorities."
- "Add a high-priority task to the board: fix the transport collisions, due tomorrow."
- "Set the status of the GPU timing task to in progress."
- "Tick off the first checklist item of the build task."

## How it is built

```
.minimax-plugin/plugin.json   plugin manifest: name, version, icon, MCP file reference
servers.mcp.json              MCP server description (Streamable HTTP)
miniapp/miniapp.json          Mini App declaration: page path, window, MCP endpoint, .task handler
miniapp/client/               the page: index.html, styles.css, i18n.js, app.js
miniapp/node/server.mjs       Node service: HTTP server, REST API, MCP endpoint, file storage
tests/task-board.test.mjs     the test suite that drives the service over HTTP and MCP
```

- **The page** (`client/`) is plain HTML/CSS/JS. It only draws and asks the service for data; it holds no business logic.
- **The dictionary** (`client/i18n.js`) holds every visible string in Russian and English, with the date and time formats of the active language.
- **The Node service** (`node/server.mjs`) is a single process for the whole app: it holds the port assigned by MiniMax Code, serves the REST API, the `/mcp/task-board` MCP endpoint and the `/api/events` stream, and writes the data to disk.
- **The page listens to the service** on `/api/events` (Server-Sent Events), so a change made by the Agent arrives at the open board without a reload. The stream is closed when the page is hidden and reopened when it comes back.
- **Storage** is a `tasks.json` file in the plugin's own data directory. Writes are atomic — a temporary file is renamed over the target — so the file cannot be corrupted if the process is killed mid-write.
- **The undo history** lives in an `undo.json` file next to it, so the last changes can still be undone after the service restarts.
- **The demo rows are written once.** On the first launch the board starts with a few sample tasks; from then on the board shows exactly what is on disk. Renamed or deleted samples stay that way after a restart.
- **A damaged file is never thrown away.** If `tasks.json` cannot be parsed, the file is kept as `tasks.json.corrupt` and the board is restored from `tasks.json.bak`. Only the most recent change can be missing in that case.

There are no host bindings: no tokens, no keys, no external services. Everything runs locally and nothing leaves the machine.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 x64 (10.0.19045).
- One Node.js process supplied by the Host; ESM entry point, `node:http` only, no third-party runtime dependencies.
- The package declares `surface.window`, `fileHandlers` and `engines.mcode`, so it installs on MiniMax Code 3.1.20 or later.
- The board was exercised end to end on that build: create with a parsed due date, edit, delete, undo, bulk actions, drag and drop, filters, search, both languages, both themes, and a reload with the data intact.

## Data & access

| Area | What the package does |
| --- | --- |
| Files written | `tasks.json` (the task list) and `tasks.json.bak` (the previous state) inside the plugin's own data directory. Writes are atomic: a temporary file is renamed over the target. `tasks.json.corrupt` is added only when a damaged file has to be kept. `undo.json` holds the undo history. |
| Files read | Its own payload files (`miniapp/client/*`, `icon.png`) and the JSON files above. No Host files, no user documents, no paths outside the plugin data directory. |
| Network hosts | None. The package makes no outbound request. It only listens on the loopback host and port that MiniMax Code assigns (`context.listen`) and serves its own page and MCP endpoint. |
| Spawned processes | None. The Host runs the package in its own Node.js process; it starts no child process. |
| Agent turns | None. The package never starts or drives an Agent. It exposes MCP tools that an Agent may call. |
| Conversations read | None. The package declares no `permissions.session`, so it cannot read user conversations. |
| Tools and Connectors called | None. The package declares no `permissions.tool` and no `permissions.connector`. |
| Microphone, camera, notifications | Not used. |
| Host navigation read | Not used. |
| File extensions handled | `.task` — opening such a file opens the board. |
| Where state is stored | Durable state lives in the plugin's own data directory, which the Host provides as `context.dataDir` (on a default install: `<dataDir>/plugin-data/liveboards/task-board/`). Treat that path as opaque. View state (theme, language, search, filters, sort) is kept in the page's `localStorage` under `task-board:theme`, `task-board:locale` and `task-board:view`. |

## Installation on another computer

**Through the Agent (the easiest way):** hand over the archive and say in any chat: "take this zip and install it as a plugin, then open it". The Agent unpacks, publishes and starts it.

**Manually:**

1. Unpack the archive into a `task-board` folder (it contains a hidden `.minimax-plugin` folder — enable "View → Show → Hidden items" in Explorer).
2. Copy the whole `task-board` folder into `<dataDir>/plugins/` — that is `C:\Users\<you>\.minimax\plugins\task-board\`.
3. Restart MiniMax Code.
4. Plugins · Skills → **Manage** and make sure "Task Board" is enabled.

**Launching from a taskbar icon:** the package handles the `.task` extension. A `Task Board.task` file opens the app; a shortcut to it (`MiniMax Code.exe --open-file "<file>"`) gives it its own taskbar icon.

## Development and checks

The package builds and checks without a bundler — it is plain Node and static files.

```bash
node --check miniapp/node/server.mjs     # service syntax
node --check miniapp/client/app.js       # client syntax
node --test tests/task-board.test.mjs    # the whole suite
```

The test suite starts the service on a temporary data directory and drives it over HTTP and MCP:

- Assets: the page, the stylesheet, the client script and the dictionary are served.
- CRUD and validation: create with tags and subtasks, empty title → 400, malformed due date → 400, too many tags → 400, PATCH, PATCH of an unknown id → 404, DELETE, DELETE of an unknown id → 404.
- New endpoints: reorder, bulk update, bulk delete, undo, and the "nothing to undo" answer.
- Storage: the saved tasks come back from the backup when the file is damaged, the demo rows keep their edits across a restart, a damaged file without a backup is not overwritten, the undo history survives a restart and a damaged undo file is ignored.
- Archive and repeating tasks: a task can be filed away and brought back, a repeating task leaves its next occurrence behind with the next due date, an unknown repeat rule → 400.
- MCP conformance: `initialize`, `capabilities.tools`, `tools/list` → 9 tools, `tools/call` for each tool, filters, error cases, `-32601`, notification → 202, GET → 405.

## Limitations

- The data is local: tasks are not synced between computers and are not shared with external services.
- A deleted task is gone — use "Undo" in the toast or the `tasks.json.bak` file if you need it back. Archived tasks are kept, not deleted.
- A repeating task repeats when it is completed, not on a schedule: nothing is created until the task is done. A repeating task without a due date repeats without one.
- If something outside the app damages the saved file, the board is restored from the backup and the damaged file is kept as `tasks.json.corrupt`. Only the single most recent change can be missing in that case.
- The undo history keeps the last 25 changes and is stored on disk, so it also works after the service restarts. It is cleared when the plugin's data directory is removed.
- One process per installation: the app is not designed for concurrent writes from different sources.
- Switching between "panel" and "pop-out window" recreates the page, so unsaved text in an open form can be lost.

## License

MIT — see [LICENSE](LICENSE).
