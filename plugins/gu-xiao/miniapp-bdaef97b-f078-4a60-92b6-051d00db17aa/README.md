# Project Update Board (`miniapp-bdaef97b-f078-4a60-92b6-051d00db17aa`)

[简体中文](./README.zh-CN.md)

A local Mini App for following work across several projects at once. Record what changed in each
project, then read it in three ways: a merged timeline of every project, a timeline for one
project, and a calendar heatmap of how active each day was. Entries can be added by hand or
imported from a project's local `CHANGELOG.md`. All state stays on your machine.

![Project Update Board showing a synthetic three-project timeline](docs/preview.png)

*Preview with synthetic demo data.*

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-bdaef97b-f078-4a60-92b6-051d00db17aa/` (`~/.minimax/plugins/` by default;
the root README's Install section explains where that directory is). Restart MiniMax Code and ask
the Agent to "Open Project Update Board" (or "打开项目更新看板").

The board starts empty. Add a project in **Project timeline**, then record an update or point the
project at its local changelog.

## What it does

- **Merged timeline** — all projects in one reverse-chronological feed grouped by day, with
  project and type filters (feature / fix / improvement) and keyword search over titles, details
  and versions.
- **Project timeline** — one project at a time, with its update count, active days, last update
  date, local changelog status, and project add/edit/delete actions.
- **Calendar heatmap** — a month grid colored by the number of updates on each day. Select a day
  to see its updates; filters apply to both the heatmap and the selected day.
- **Manual records** — create, edit and delete an update with a project, date, type, title,
  optional version and details. Deletions ask for confirmation.
- **Read-only changelog import** — each project can be given an absolute directory and a relative
  log file (default `CHANGELOG.md`). Scanning lists new entries for confirmation before anything
  is written. Imported entries are deduplicated by project and content, and the source files are
  never modified.

### Changelog format

```markdown
## [1.1.0] - 2026-12-22

### 新增
- Added a calendar heatmap view.

### 修复
- Fixed a filter refresh issue.

### 变更
- Adjusted the project sidebar layout.
```

Each release heading needs a `YYYY-MM-DD` date (`## [version] - date`, `## v1.2.0 (date)`, or
`## date`). Subsections `### 新增` / `### 修复` / `### 变更` (and common English equivalents such
as Added / Fixed / Changed) map to the three update types. Each bullet becomes one update; bullets
such as `- 无。` are ignored. Files must be `.md`, `.markdown` or `.txt`, inside the configured
project directory, and no larger than 1 MB.

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (build 26300), x64. Installed as a local Mini App package,
  opened in the session Browser tab.
- Client acceptance exercised: the empty board, scan preview and import of 52 entries parsed from
  a real local changelog, all three views, project/type filters, search, expand/collapse, manual
  update create → reload persistence → edit → delete, project add → edit → delete, destructive
  confirmation dialogs, Escape to close a dialog and focus return, and the import layout. No
  console errors or failed requests were observed, and there was no horizontal overflow at the
  847 px test viewport. Synthetic test records were removed after checking persistence.
- The community copy was additionally checked standalone with an empty initial board: its Node
  routes returned an empty state, accepted a synthetic project and update, and reported the
  project's unconfigured changelog status.
- Not verified: visual inspection of the light theme (the test session used the dark system
  theme; both token sets are defined via `prefers-color-scheme`), layouts narrower than 760 px on
  a real device, and scanning changelogs in arbitrary user directories beyond the tested file.

## Data & access

- **Files read:** its own `miniapp/client/index.html`; when the user configures a project folder,
  one relative changelog file inside that folder (default `CHANGELOG.md`). Paths escaping the
  project folder, absolute log paths and `..` segments are rejected. The app never lists or
  writes other project files.
- **Files written:** `state.json` and a `state.bak.json` backup in the Host-owned runtime data
  directory (`context.dataDir`, whose location is opaque and managed by MiniMax Code). Writes use
  a temporary file plus rename. A parse failure falls back to the backup and reports an error
  instead of silently dropping data.
- **Network:** none from the Node service. The page only calls its own Node routes on the
  Host-assigned loopback port; no external hosts or third-party resources are contacted.
- **Processes:** none spawned. **Agent turns:** none. **Conversations read:** none. **Tools or
  Connectors called:** none. **Microphone, camera, notifications:** not used. **Host navigation
  read:** not used. **File extensions handled:** none via `fileHandlers`.
- **Permissions:** none declared in `miniapp/miniapp.json`; no `engines.mcode` bound is needed.
- **State:** projects and updates live in `state.json` under `context.dataDir`. The page keeps
  only view preferences (active view, project filter, type filter, search text, month and selected
  day) in browser local storage and saves them when the page is hidden.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard (inline CSS and client logic)
miniapp/node/server.mjs       Node entry: start(context) → { dispose } and HTTP routes
miniapp/node/store.mjs        Durable state, validation, project/update CRUD, deduplicated import
miniapp/node/changelog.mjs    CHANGELOG parser and restricted read-only file scanner
catalog.json                  Bilingual catalog metadata for the community README tables
docs/preview.png              Preview screenshot with synthetic demo data
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
