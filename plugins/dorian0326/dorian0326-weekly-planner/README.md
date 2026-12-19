# Weekly Planner (`dorian0326-weekly-planner`)

A local weekly planner that runs inside MiniMax Code. Add tasks by hand with a date and a
priority, walk through the week day by day, tick tasks off, and watch the week's completion
rate update. Everything is stored on your own machine; nothing is sent anywhere. The user
interface is in Chinese.

![Weekly Planner showing the weekly progress panel and one day's task list](docs/preview.png)

[中文说明](./README.zh-CN.md)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `dorian0326-weekly-planner/` (`~/.minimax/plugins/dorian0326-weekly-planner/` by
default; the root README's Install section explains where that directory is). Restart MiniMax
Code and ask the Agent to open the "周计划" Mini App.

## What it does

- **Add a task** — a title, a date, a priority (high / medium / low) and an optional note.
- **View it by day** — one chip per weekday with that day's task count; step to the previous or
  next week, or jump back to the current week.
- **View the whole week** — every day of the week side by side, each with its own task list.
- **Mark a task done** — tick the checkbox; the day's count, the week's totals and the
  completion rate update immediately.
- **Edit and delete** — any task can be edited or removed, and deletion asks for confirmation
  first.
- **Weekly progress** — the week's task count, completed count, completion rate and a per-day
  distribution, always on screen.

## Tested environment

- MiniMax Code 3.1.24 on Windows (10.0.26200 build, x64), with Node.js 26.13.0. Installed as a
  local Mini App package, published through the Host, opened through the Agent, page rendered.
- Client acceptance exercised: created a task, edited its title and priority, marked it done,
  switched between the day and week views, deleted a task through the confirmation dialog,
  checked the empty state and the form validation messages, and confirmed that the task
  survived a page reload while deleting it removed it from the stored plan. Light and dark
  themes were both checked, and the page produced no console errors and no failed network
  requests.
- The Node service was exercised directly as well: validation rejects an empty title, an
  impossible date and an unknown priority; a task that does not exist answers 404 and an
  unknown route answers 404; and the plan file in the runtime data directory was read back after
  every change and matched the API response.
- Not verified: two windows editing the same plan at the same time. The stored file is replaced
  as a whole, so the last write wins rather than merging per task.

## Data & access

- Files: reads its own `miniapp/client/*` files. Writes one file, `planner.json`, in the
  Host-owned runtime data directory (`context.dataDir`); that location is opaque and managed by
  MiniMax Code. Writes are atomic (a temporary file plus a rename), so an interrupted write
  cannot leave a half-written file. A file that cannot be parsed is kept as a backup
  (`planner.json.corrupt-<timestamp>`) instead of being silently dropped.
- Network: none. The page only talks to its own Node service on the Host-assigned loopback port.
- Processes: none.
- Agent turns: none. Conversations read: none. Tools called: none. Connectors: none.
- Microphone, camera and notifications: not used. Host navigation read: not used. File
  extensions handled: none.
- State: the task list lives in `planner.json` inside the Host-owned data directory. The page
  keeps only view preferences (selected day, week offset, view mode, theme) in the browser's
  local storage, and saves them when the page is hidden.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/client/styles.css     Styles, light and dark themes
miniapp/client/app.js         Page logic: rendering, dialogs, API calls
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/store.mjs        Task store: validation and atomic JSON persistence
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
docs/preview.png              Preview screenshot (synthetic data)
```

## License

[MIT](./LICENSE)
