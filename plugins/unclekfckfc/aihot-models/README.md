# AIHOT Global Models (`aihot-models`)

A dashboard of AI model news from [AIHOT](https://aihot.news): releases, upgrades, and capability
changes of global and Chinese models, read from AIHOT's public API. The page shows a count table,
a search box, region and event-type filters, and the item list. A **Refresh** button pulls the
latest snapshot on demand and keeps it in the Mini App's private data directory.

Chinese README: [README.zh-CN.md](./README.zh-CN.md)

## Install and open

Copy this directory, including the hidden `.minimax-plugin/` folder, into the MiniMax Code plugins
directory as `aihot-models/` (`~/.minimax/plugins/aihot-models/` by default), restart MiniMax Code,
and ask the Agent to open "AIHOT 全球模型版", or publish the workspace package with the `miniapp`
tool and open it from the in-app browser.

## What it shows

Two blocks from AIHOT's `ai-models` category, in Chinese (`lang=zh`):

- `精选 · 近 7 天` — selected items of the last 7 days, with AIHOT's score and reason.
- `全部动态 · 近 24 小时` — all items of the last 24 hours.

Each card links to the original article and the AIHOT reading page (`http`/`https` links only) and
carries two keyword hints:

- Region — `全球` / `国产` / `两者都有` / `未判定`, from vendor keywords in the title and source name.
- Event type — `发布` / `升级` / `能力变化` / `其他`, from verbs in the title.

These tags are keyword hints, not verified facts; items that match no keyword are shown as
`未判定`.

## Tested environment

- MiniMax Code 3.1.27.254 on Windows 11 (x64).
- Published from the workspace package and opened in the in-app Browser: initial load (28 items),
  search (`Gemini` → 8 items), region filter (`国产` → 7 items), empty state with "清除筛选",
  Refresh (reported "数据没变", `POST /api/refresh` 200), and reload (snapshot kept). No console
  errors; page requests succeeded.
- Minimum client: the package declares none of the fields in the "Minimum client version" table of
  `docs/package-contract.md` (no `permissions`, `engines.mcode`, `surface.window`, `fileHandlers`,
  `agents`, or legacy `*Access` fields), so that table assigns it no minimum above basic Mini App
  support. It was tested only on MiniMax Code 3.1.27.254.

## Data & access

- Network: the Node service sends GET requests to `https://aihot.news/api/v1/items`
  (`category=ai-models`, `lang=zh`, with `User-Agent: aihot-api/2.0.0` and `Accept: application/json`).
  No other host is called. The page calls only its own service (`/api/data`, `/api/refresh`).
- Files: reads its own `miniapp/client/index.html`; reads and writes `snapshot.json` in
  `context.dataDir` (write to a temporary file in the same directory, then rename).
- Processes spawned: none.
- Agent turns, conversations read, tools and Connectors called: none.
- Microphone, camera, notifications, Host navigation read, file extensions handled: none.
- State: the article snapshot (`fetchedAt` plus raw AIHOT items) lives in
  `context.dataDir/snapshot.json`. The page keeps filter and search preferences in `localStorage`
  under `aihot-models.view.v1`.
- Credentials or tokens: none used or stored.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration (mcode.miniApp)
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     Page served at / (HTML, CSS and client script inline)
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
catalog.json                  Repository catalog entry (en, zh-CN)
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
