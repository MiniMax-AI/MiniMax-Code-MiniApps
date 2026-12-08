# Token 用量统计 / Token Usage Panel

English | [简体中文](README.zh-CN.md)

Browse the token usage of your own MiniMax Code installation by time and by session, with a
breakdown by model and by Agent. The page reads the local runtime usage ledger that MiniMax Code
already keeps, and never writes to it.

Author: [Hsxue](https://github.com/Hsxue) · Version: `1.0.0`

The interface is in Chinese.

*No screenshot is included: the page renders your own conversation titles, so a real capture would
carry personal data.*

## What it shows

- **Overview** — total tokens, model-call count, session count, and the share of tokens that came
  from the prompt cache.
- **Usage trend** — a stacked bar chart of input, output, cache-read, and cache-write tokens. The
  x-axis is by day, or by hour when the selected range is at most 48 hours long. Switch the chart
  to a single component, and expand a data table for exact numbers.
- **Sessions** — every session that recorded a call, with its title, Agent, kind, status, archived
  flag, call count, and token split. Sort by any column, search by title or session ID, and page
  through the list.
- **Session detail** — click a row to open a dialog with that session's own hourly distribution,
  its model and Agent mix, and its twenty heaviest turns.
- **Composition** — the share of the selected range that each model and each Agent accounted for.

Filters cover the time range (today, the last 7 or 30 days, all time, or a custom date range),
the model, the Agent, and four accounting options: whether to include sub-Agent task sessions,
whether to roll a task's calls up into its parent conversation, whether to include archived
sessions, and whether to include sessions the app hides.

Session visibility applies to the whole page, not just to the table: hidden sessions are left out
of the totals, out of the model and Agent lists, and out of the footer count. The session-detail
endpoint refuses them as well, so a hidden session's title is never handed out unless you switch
that option on.

The page is read-only and does not poll. It re-reads when you press **刷新数据** (Refresh), when the
window regains focus, and when you change a filter. Your filters, sort order, selected session, and
theme are remembered in the browser between visits.

## Install and use

Copy this whole directory into the `plugins` folder of your MiniMax Code data directory. By default
that directory is `.minimax` in your home folder, so the default path is:

| System | Target path |
| --- | --- |
| macOS | `/Users/<username>/.minimax/plugins/hsxue-mcode-token-usage-panel` |
| Windows | `C:\Users\<username>\.minimax\plugins\hsxue-mcode-token-usage-panel` |
| Linux | `/home/<username>/.minimax/plugins/hsxue-mcode-token-usage-panel` |

`.minimax` is a hidden folder: on Windows enable "Show hidden items" in File Explorer, and on macOS
press `Cmd + Shift + .` in Finder. If MiniMax Code uses a custom data directory, put the package
under the `plugins` folder there instead.

Do not leave out the hidden `.minimax-plugin` directory; the plugin needs it to be recognized.
Restart MiniMax Code, confirm that the plugin is enabled, and open **Token 用量统计 / Token Usage
Panel**, or ask the Agent to open it in a conversation.

No API key, no network access, and no dependency installation are required.

## Tested environment

- MiniMax Code 3.1.24 on macOS 27.2.1 (arm64), Node.js 26.5.0.
- The package declares `surface.window`, which needs MiniMax Code 3.1.2 or later.
- The Client acceptance exercised the initial view and its landmarks, the light and the dark theme,
  the empty state, sorting, searching, paging, the expandable trend data table, the session dialog
  (opening by click, closing with Escape, with the close button, and by clicking the backdrop),
  focus moving into the dialog and returning to the row that opened it, Tab staying inside the
  dialog, and the background page not scrolling while the dialog is open.
- The business reads were exercised against the real runtime ledger through the running Node
  process: every request returned `200` with real data, the browser console reported no errors, and
  no request failed.
- Not verified: Windows and Linux, an installation through the Marketplace, and behaviour on a
  MiniMax Code release older than 3.1.2.

## Data & access

- **Files read.** One file only: the runtime state database, found at
  `<dataDir>/v2/sqlite/runtime-state.sqlite` — by default `~/.minimax/v2/sqlite/runtime-state.sqlite`.
  It is opened **read-only** (`readOnly: true` on `node:sqlite`), and the service issues only `select`
  statements. Two tables are read:
  - `local_runtime_token_usage` — one row per model call: session id, Agent name, model, turn id,
    timestamp, and the input / output / reasoning / cache-read / cache-write token counts.
  - `local_runtime_sessions` — session metadata: title, Agent, kind, status, archived and hidden
    flags, parent session, and creation time.
- **How the file is located.** The Node entry looks for `v2/sqlite/runtime-state.sqlite` under, in
  order, the `MCODE_DATA_DIR`, `MINIMAX_DATA_DIR`, and `MINIMAX_HOME` environment variables, then
  `~/.minimax`, then `~/.mcode`. It takes the first one that exists.
- **This relies on an unspecified layout.** Reading Host files has no supported API. The paths, the
  table names, and the column names above are an implementation detail of the MiniMax Code
  desktop app and may change without notice. A new release may move the database, rename a table,
  or change a column, and this package may then report an empty result or an error instead of
  usage. Nothing here breaks the Host, but the numbers are only as good as the layout they came
  from. The page states this in its own error message when the source cannot be read.
- **Files written.** None. The service never writes to the database or to any file on disk.
- **State.** The panel keeps no durable state of its own. `context.dataDir` is not used. The only
  persisted state is view preference — filters, sort, the selected session, and the theme — kept in
  the browser's `localStorage` under `mcode-token-usage.view.v1`.
- **Network hosts.** None. The Node entry makes no outbound request; the page talks only to the
  loopback port the Host assigns to this Mini App.
- **Spawned processes.** None.
- **Agent turns.** None. The panel never runs an Agent.
- **Conversations read.** None. It reads usage rows and session titles, never conversation
  content. The session titles it shows are the ones the desktop app already stores.
- **Tools and Connectors called.** None.
- **Microphone, camera, notifications.** Not used.
- **Host navigation read.** Not used.
- **File extensions handled.** None.
- **Declared permissions.** None. `miniapp/miniapp.json` declares no `permissions` grants, and the
  code calls no permission-gated API.

## License

MIT — see [LICENSE](LICENSE).
