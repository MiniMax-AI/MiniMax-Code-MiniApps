# Weekly Planner (`weekly-planner`)

A local weekly planner that runs inside MiniMax Code. Add tasks by hand with a date and a
priority, walk through the week day by day, tick tasks off, and watch the week's completion
rate update. Everything is stored on your own machine; nothing is sent anywhere.

![Weekly Planner showing the weekly progress panel and one day's task list](docs/preview.png)

[中文说明](./README.zh-CN.md)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `weekly-planner/` (`~/.minimax/plugins/weekly-planner/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the
Agent to "Open Weekly Planner".

## What it does

- **Add a task** — a title, a date, a priority (high / medium / low) and an optional note.
- **View it by day** — one tab per weekday with that day's task count; step to the previous or
  next week, or jump back to the current week.
- **View the whole week** — every day of the week grouped together, each with its completion
  count.
- **Mark a task done** — tick the checkbox; the day's count, the week's totals and the
  completion rate update immediately.
- **Edit and delete** — any task can be edited or removed, and deletion asks for confirmation
  first.
- **Weekly progress** — the week's task count, completed count, completion rate and a per-day
  distribution, always on screen.

## Tested environment

- MiniMax Code 3.1.19 on Windows 11 (26H2, build 26300). Installed as a local Mini App
  package, opened through the Agent, page rendered.
- Client acceptance exercised: create a task, edit it, tick it done, filter by completion
  state, switch between the day and week views, step between weeks, delete a task, and confirm
  that the task list survives a page reload. Light and dark themes were checked. The Node
  service was exercised directly as well: validation rejects an empty title, an impossible
  date and an unknown priority; a request that tries to escape the client directory is
  refused; and the stored plan is read back after a restart.
- Not verified: two windows editing the same plan at the same time. The stored file is
  replaced as a whole, so the last write wins rather than merging per task.

## Data & access

- Files: reads its own `miniapp/client/*` files. Writes one file, `tasks.json`, in the
  Host-owned runtime data directory (`context.dataDir`); that location is opaque and managed
  by MiniMax Code. Writes are atomic (a temporary file plus a rename), so an interrupted
  write cannot leave a half-written file. A file that cannot be parsed is kept as a backup and
  reported in the page instead of being silently dropped.
- Network: none. The page only talks to its own Node service on the Host-assigned loopback
  port.
- Processes: none.
- Agent turns: none. Conversations read: none. Tools called: none.
- Microphone, camera and notifications: not used. Host navigation read: not used.
- State: the task list lives in `tasks.json` inside the Host-owned data directory. The page
  keeps only view preferences (selected day, view mode, completion filter) in the browser's
  local storage, and saves them when the page is hidden.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /plan
miniapp/client/styles.css     Styles, light and dark themes
miniapp/client/app.js         Page logic: rendering, dialogs, API calls
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
docs/preview.png              Preview screenshot (synthetic data)
```

## License

[MIT](./LICENSE)
