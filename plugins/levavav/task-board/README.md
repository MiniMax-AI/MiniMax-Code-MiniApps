# Task Board

A Mini App for MiniMax Code: a task list with search, filters, sorting and full CRUD. Tasks live on disk and survive restarts, and the Agent reads and edits the same tasks through MCP tools — in any chat, not only the one where the board is open.

![Task Board](docs/preview.png)

> The board speaks Russian and English: switch the language with the **RU / EN** button in the header. The documentation is available in English, [中文](README.zh-CN.md) and [Русский](README.ru.md). [The Russian interface](docs/preview-ru.png).

## What it does

- **Task list** with a title, a note, a status, a priority and a due date.
- **Search** across titles, notes and tags.
- **Filters**: status (to do / in progress / done), priority, tag, sort order (due date, priority, creation date, title, manual), and a switch to hide finished tasks.
- **Quick date filters**: all due dates / overdue / due today / due this week.
- **Summary**: three KPI tiles (total, in progress, done), a ring chart of the status split and a 14-day activity strip.
- **Full CRUD**, with a confirmation step before a delete.
- **Undo**: every change can be undone from the toast, from the header button or with `Ctrl+Z`. The service keeps the last 25 states.
- **Drag and drop**: drag a card to set your own order — the board switches to the manual sort and remembers it.
- **Bulk actions**: select tasks with `Ctrl+click` or with "Select all", then move them to another status, raise their priority or delete them in one go.
- **Tags**: up to eight short tags per task, shown on the card and usable as a filter.
- **Subtasks**: a checklist inside a task, with a progress meter on the card.
- **Pin** a task to keep it at the top of the board.
- **Dates in plain language**: type "call the bank tomorrow", "через 3 дня" or "в пятницу" in the title and the due date fills itself in.
- **Inline editing**: click a title, a note or a due date to change it in place.
- **Light and dark theme**, remembered between sessions; the system theme is the default.
- **Pop-out window**: a button in the header moves the board from the panel into its own window (it can be pinned to the taskbar).
- **One source of truth**: the page and the Agent work against the same database.

## Keyboard shortcuts

| Key | What it does |
| --- | --- |
| `N` | New task |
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

The plugin exposes four MCP tools:

| Tool | What it does |
| --- | --- |
| `list_tasks` | Returns tasks with status, priority, due date, note, tags and subtask progress. Filters: `status`, `priority`, `query`, `include_done`, `tag`, `pinned_only`. |
| `create_task` | Creates a task (`title`, `note`, `status`, `priority`, `due`, `tags`, `pinned`). |
| `update_task` | Updates an existing task — only the fields you pass are changed. `subtask_id` with `subtask_done` ticks off a single checklist item. |
| `delete_task` | Deletes a task by `id`. |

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
- **The Node service** (`node/server.mjs`) is a single process for the whole app: it holds the port assigned by MiniMax Code, serves the REST API and the `/mcp/task-board` MCP endpoint, and writes the data to disk.
- **Storage** is a `tasks.json` file in the plugin's own data directory. Writes are atomic — a temporary file is renamed over the target — so the file cannot be corrupted if the process is killed mid-write.

There are no host bindings: no tokens, no keys, no external services. Everything runs locally and nothing leaves the machine.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 x64 (10.0.19045).
- One Node.js process supplied by the Host; ESM entry point, `node:http` only, no third-party runtime dependencies.
- The package declares `surface.window`, `fileHandlers` and `engines.mcode`, so it installs on MiniMax Code 3.1.20 or later.
- The board was exercised end to end on that build: create with a parsed due date, edit, delete, undo, bulk actions, drag and drop, filters, search, both languages, both themes, and a reload with the data intact.

## Data & access

| Area | What the package does |
| --- | --- |
| Files written | `tasks.json` (the task list) and `tasks.json.bak` (the previous state) inside the plugin's own data directory. Writes are atomic: a temporary file is renamed over the target. |
| Files read | Its own payload files (`miniapp/client/*`, `icon.png`) and the two JSON files above. No Host files, no user documents, no paths outside the plugin data directory. |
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
- MCP conformance: `initialize`, `capabilities.tools`, `tools/list` → 4 tools, `tools/call` for each tool, filters, error cases, `-32601`, notification → 202, GET → 405.

## Limitations

- The data is local: tasks are not synced between computers and are not shared with external services.
- A deleted task is gone — use "Undo" in the toast or the `tasks.json.bak` file if you need it back.
- The undo history lives in the running process: it covers the last 25 changes of the current session and is cleared when the service restarts.
- One process per installation: the app is not designed for concurrent writes from different sources.
- Switching between "panel" and "pop-out window" recreates the page, so unsaved text in an open form can be lost.

## License

MIT — see [LICENSE](LICENSE).
