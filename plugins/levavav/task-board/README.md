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
- **Motion that explains**: cards slide to their new place when the list is sorted, filtered or grouped, new cards arrive one after another, removed cards shrink away instead of blinking out, the numbers in the tiles count up instead of jumping, and the activity bars grow. The system setting "reduce motion" switches all of it off, and the browser's own View Transitions API is used only where it exists.
- **Light on the board**: a thin light runs along the frame of the card the Agent is working on, a card that waits for your permission breathes, a new card shines once as it arrives, the tiles answer the pointer with a soft spotlight, and the status ring breathes while there is work to do. The colours are the blue of the MiniMax icon, and the system setting "reduce motion" switches all of it off.
- **Run a task with the Agent**: the ▶ button on a card lets the Agent work on that task. While it works, the card shows a **worklog** — what it started, which tools it used, what it answered — and the answer is streamed in live. The ■ button stops the run.
- **The worklog fills by itself**: every change the Agent makes to a task leaves a line in its worklog, even when the Agent does not call `log_work`. The Agent adds its own notes on top of that.
- **"Start now"**: a task can keep its deadline (say tomorrow) and still be marked as work that starts right now. Such a task goes to the top of the board under the group "Now", wears the "start now" mark, and the Agent is told to begin with it at once. The mark is a checkbox in the task dialog and a chip in the quick filters.
- **Folders**: a folder groups the tasks of one project — for example a game or a website. Create a folder in the filter panel, pick it in the task dialog, and filter the board by it; the card shows which folder it belongs to. A folder is also the hand-over point for a single Agent: "do what is in the game folder" — the Agent reads it with `list_tasks` and the `folder` filter. Deleting a folder keeps its tasks, they just lose the folder.
- **Permission requests on the board**: when the Agent asks for permission, the worklog line carries "Allow" and "Deny" buttons, so the decision is made on the card and not in a chat.
- **Hand a task to the chat**: the task dialog has a "Hand to the chat" button that puts the task into the composer of your chat, so your own Agent can take it there.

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

The plugin exposes twelve MCP tools:

| Tool | What it does |
| --- | --- |
| `list_tasks` | Returns tasks with status, priority, due date, note, tags and subtask progress. Filters: `status`, `priority`, `query`, `include_done`, `tag`, `folder`, `pinned_only`, `archived_only`, `include_archived`. |
| `create_task` | Creates a task (`title`, `note`, `status`, `priority`, `due`, `tags`, `pinned`, `repeat`, `starts_now`, `folder`). |
| `update_task` | Updates an existing task — only the fields you pass are changed. `subtask_id` with `subtask_done` ticks off a single checklist item. Also takes `archived`, `repeat`, `starts_now` and `folder`. |
| `delete_task` | Deletes a task by `id`. |
| `add_subtask` | Adds one step to the checklist of a task. |
| `complete_subtask` | Ticks off or unticks one checklist item, named by its number or its text. |
| `list_tags` | Returns the tags of the board with the number of tasks carrying each of them. |
| `archive_task` | Moves a task to the archive, or brings it back. |
| `board_stats` | Summarises the board: totals by status and priority, overdue tasks, tasks due this week and the tag breakdown. |
| `log_work` | Appends a line to the worklog of a task (`id`, `text`), so the board shows what the Agent did while working on it. |
| `list_folders` | Returns the folders of the board with the number of tasks in each of them. |
| `create_folder` | Creates a folder (`name`), so a group of tasks can be handed to one Agent. |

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
miniapp/client/               the page: index.html, styles.css, i18n.js, motion.js, app.js
miniapp/node/server.mjs       Node service: HTTP server, REST API, MCP endpoint, file storage
tests/task-board.test.mjs     the test suite that drives the service over HTTP and MCP
```

- **The page** (`client/`) is plain HTML/CSS/JS. It only draws and asks the service for data; it holds no business logic.
- **The dictionary** (`client/i18n.js`) holds every visible string in Russian and English, with the date and time formats of the active language.
- **The motion helpers** (`client/motion.js`) hold the small maths behind the animation — the spring, the counter, the distance a card has to travel, the delay between arriving cards. They do not touch the DOM, so the test suite can check them without a browser.
- **The Node service** (`node/server.mjs`) is a single process for the whole app: it holds the port assigned by MiniMax Code, serves the REST API, the `/mcp/task-board` MCP endpoint and the `/api/events` stream, and writes the data to disk.
- **The page listens to the service** on `/api/events` (Server-Sent Events), so a change made by the Agent arrives at the open board without a reload. The stream is closed when the page is hidden and reopened when it comes back.
- **Storage** is a `tasks.json` file in the plugin's own data directory. Writes are atomic — a temporary file is renamed over the target — so the file cannot be corrupted if the process is killed mid-write.
- **The folders live in their own file.** `folders.json` next to `tasks.json` holds the names of the folders, so the format of the task list stays as it is. A task only carries the name of its folder. The name is always written in lower case, so the page and the Agent mean the same folder by the same name.
- **The undo history** lives in an `undo.json` file next to it, so the last changes can still be undone after the service restarts.
- **The demo rows are written once.** On the first launch the board starts with a few sample tasks; from then on the board shows exactly what is on disk. Renamed or deleted samples stay that way after a restart.
- **A damaged file is never thrown away.** If `tasks.json` cannot be parsed, the file is kept as `tasks.json.corrupt` and the board is restored from `tasks.json.bak`. Only the most recent change can be missing in that case.
- **The worklog lives inside the task.** Each task carries a `worklog` array (at most 40 lines, 600 characters per line), so the page, the REST API and the MCP tools see the same diary without merging anything. Worklog lines are not part of the undo history.
- **The Agent run is started by the service, not by the page.** `POST /api/tasks/:id/run` asks the Host to run the Agent on that task (`context.agent.run`), the service writes the steps into the worklog and streams the answer over `/api/events`. The run continues if the page is reloaded, and the task remembers its `agentSession`, so the next run continues the same conversation.

There are no host bindings: no tokens, no keys, no external services. Everything runs locally and nothing leaves the machine. The Agent run itself is done by the Host — the package never calls a model directly.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 x64 (10.0.19045).
- One Node.js process supplied by the Host; ESM entry point, `node:http` only, no third-party runtime dependencies.
- The package declares `surface.window`, `fileHandlers` and `engines.mcode`, so it installs on MiniMax Code 3.1.20 or later.
- The board was exercised end to end on that build: create with a parsed due date, edit, delete, undo, bulk actions, drag and drop, filters, search, both languages, both themes, and a reload with the data intact.
- The motion was checked in the app panel: sorting slides the cards to their new place, switching to the archive shrinks the cards away, coming back brings them in one after another, a task that the Agent adds lights up and is named in a toast, and the counters count up.
- The Agent run was checked in the app panel with a real model: pressing ▶ started the run, the journal opened with the start line and the live answer, the ■ button stopped the run, and the journal showed that the Agent was stopped. A run that the user stops is written as the plain "The Agent was stopped." line, not as a raw error of the Host.
- The worklog was checked in the app panel as well: the ▶ button is on every card, a worklog line written through `POST /api/tasks/:id/log` appears on the card through the event stream, the worklog opens and closes, and the "Hand to the chat" button shows only for a saved task. "Hand to the chat" was not clicked in the panel — it needs the confirmation of the Host.
- The folders were checked in the app panel: a folder created from the filter panel appears as a chip with the number of tasks, a task wears the name of its folder on the card, clicking the chip filters the board to that folder, and deleting the folder leaves the tasks on the board.
- The live light was checked in the app panel: the beam runs along the frame of a card, the waiting card breathes, a new card shines once as it arrives, the spotlight follows the pointer over the tiles and the ring has a halo while a task is in progress.
- Not checked: the permission request of a real Agent (only the fake Agent of the test suite asked for one), the beam during a real Agent run, and the "Hand to the chat" button.

## Data & access

| Area | What the package does |
| --- | --- |
| Files written | `tasks.json` (the task list) and `tasks.json.bak` (the previous state) inside the plugin's own data directory. Writes are atomic: a temporary file is renamed over the target. `tasks.json.corrupt` is added only when a damaged file has to be kept. `undo.json` holds the undo history. `folders.json` holds the names of the folders. |
| Files read | Its own payload files (`miniapp/client/*`, `icon.png`) and the JSON files above. No Host files, no user documents, no paths outside the plugin data directory. |
| Network hosts | None. The package makes no outbound request. It only listens on the loopback host and port that MiniMax Code assigns (`context.listen`) and serves its own page and MCP endpoint. |
| Spawned processes | None. The Host runs the package in its own Node.js process; it starts no child process. |
| Agent turns | Only when the user presses ▶ on a card. The package declares `permissions.agent: ["run"]` and asks the Host to run the Agent on that one task; the run spends the model quota of the user. Nothing else in the package starts or drives an Agent. |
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
node --check miniapp/client/motion.js    # motion helpers syntax
node --test tests/task-board.test.mjs    # the whole suite
```

The test suite starts the service on a temporary data directory and drives it over HTTP and MCP:

- Assets: the page, the stylesheet, the client script, the motion helpers and the dictionary are served, and the motion helpers are loaded before the board script.
- The motion helpers: the counter never leaves the range between the old and the new value, the spring starts and ends on the target, the distance a card has to travel is measured correctly, a card that barely moved is not animated, the arrival delay is capped, the reduced-motion setting is read, and the View Transitions API is detected only where it exists.
- CRUD and validation: create with tags and subtasks, empty title → 400, malformed due date → 400, too many tags → 400, PATCH, PATCH of an unknown id → 404, DELETE, DELETE of an unknown id → 404.
- New endpoints: reorder, bulk update, bulk delete, undo, and the "nothing to undo" answer.
- Storage: the saved tasks come back from the backup when the file is damaged, the demo rows keep their edits across a restart, a damaged file without a backup is not overwritten, the undo history survives a restart and a damaged undo file is ignored.
- Archive and repeating tasks: a task can be filed away and brought back, a repeating task leaves its next occurrence behind with the next due date, an unknown repeat rule → 400.
- MCP conformance: `initialize`, `capabilities.tools`, `tools/list` → 12 tools, `tools/call` for each tool, filters, error cases, `-32601`, notification → 202, GET → 405.
- The dictionary: both languages carry the same keys, every key the script and the page ask for exists, and an unknown key answers with the key itself.
- The worklog and the Agent run, against a fake Agent: a line is written through REST and through the `log_work` tool, an empty line and an unknown task are rejected, a run writes start, tools and the answer into the worklog, the session of a task is remembered, a run can be stopped, a permission request is answered with "allow once" or "deny", a second run cannot start while the first one works, and the worklog never grows past 40 lines.
- The worklog by itself: a change of the Agent through MCP lands in the worklog without the Agent asking for it, and a run that the user stops is written as the plain "The Agent was stopped." line.
- The board and the Agent: a board that connects receives the current state right away, so it never shows a stale list after the connection was interrupted.
- "Start now": the mark survives together with the deadline, the Agent can set it through MCP, and the board puts such a task on top under the group "Now".
- Folders: a folder is created, renamed and deleted, its tasks move with it and keep the board when it is deleted, the number of tasks per folder is right, the name of a folder is found no matter how the case is written, and the Agent sees the folders through `list_folders` and `create_folder`.

## Limitations

- The data is local: tasks are not synced between computers and are not shared with external services.
- A deleted task is gone — use "Undo" in the toast or the `tasks.json.bak` file if you need it back. Archived tasks are kept, not deleted.
- A repeating task repeats when it is completed, not on a schedule: nothing is created until the task is done. A repeating task without a due date repeats without one.
- If something outside the app damages the saved file, the board is restored from the backup and the damaged file is kept as `tasks.json.corrupt`. Only the single most recent change can be missing in that case.
- The undo history keeps the last 25 changes and is stored on disk, so it also works after the service restarts. It is cleared when the plugin's data directory is removed.
- One process per installation: the app is not designed for concurrent writes from different sources.
- Switching between "panel" and "pop-out window" recreates the page, so unsaved text in an open form can be lost.
- A run spends the model quota of the user, exactly like a turn in a chat. If the Host cannot start the Agent, the ▶ button answers with a toast and nothing is written to the worklog.
- The worklog keeps the last 40 lines of a task; older lines are dropped. Worklog lines are not part of the undo history, so `Ctrl+Z` does not remove them.
- A folder is only a name: there are no nested folders, and a task belongs to one folder at most. The name of a folder is written in lower case.

## License

MIT — see [LICENSE](LICENSE).
