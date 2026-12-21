# Requirement Inbox

[简体中文](README.zh-CN.md)

A personal parking lot for ideas, requirements and desires. Capture them in seconds, keep them parked so they stop interrupting what you are already doing, and push exactly one thing at a time.

The user interface is in Simplified Chinese, the language the author uses for this app.

## What it does

- **Now focus on this one** — the top of the page always shows the single item you are pushing. When nothing is in progress it suggests the highest-priority parked item. When more than one item is in progress it says so, gently, instead of blocking you.
- **Fast capture** — a title, an optional one-line note, one of five types (需求 / 想法 / 灵感 / 欲望 / 个人输出), a priority, and where the item should end up later (思路沉淀 / 创意灵感 / 每日洞察 / 深度思考 / 不归档). New entries are parked.
- **Filter and sort** — by status and by type, ordered by priority or by creation time. The filter and sort you picked survive a reload.
- **Per-item actions** — start pushing, mark done, kill it, put it back in the parking lot, edit it in place, or delete it (with a confirmation step).
- **Lightweight stats** — parked, in progress, added this week, killed this week.
- **Export** — the whole board as JSON or as Markdown, grouped by status.
- **Backup import** — pick a JSON export with 导入 JSON to merge it back by id: matching ids are updated, new ids are added, and other existing items stay. Exports from the earlier standalone panel format (numeric ids, `archiveTo`, ISO dates) are accepted too. The whole file is validated first; one bad item rejects the import without writing anything.

The board starts with five parked examples so the layout is not empty on first run; delete them and it is yours.

## Requirements

MiniMax Code 3.1.2 or later. The package is dependency-free — it uses only Node.js built-ins, so there is nothing to install and nothing to build.

The Node runtime needs `node:sqlite` (Node.js 22.5 or later, or Electron 30 or later), which every currently supported MiniMax Code build ships.

## Install & use

1. Download or clone this directory.
2. In MiniMax Code, open **Plugins**, add a local plugin from this folder, and enable it.
3. Open **Requirement Inbox** from the app list or the sidebar.

It runs entirely on your machine. There is no account, no server, and no sync.

## Data & access

- **Files written:** one SQLite database (`requirements.db`) inside the Host-owned `context.dataDir`. The Host creates and owns that directory; the plugin treats its location as opaque.
- **Files read:** only the JSON backup you pick yourself through the page's own file picker when you click 导入 JSON. The browser reads that file locally and posts its contents to the app's own service; nothing else is read from disk.
- **View state:** the status filter, type filter, and sort order live in the page's own `localStorage` under the key `requirement-board-view`.
- **Network hosts:** none. The page only talks to its own Mini App service on the loopback address the Host assigns.
- **Spawned processes:** none.
- **Agent turns:** none. The app never runs an Agent task.
- **Conversations read:** none.
- **Tools and Connectors called:** none.
- **Microphone, camera, notifications:** not used.
- **Host navigation read:** not used.
- **File extensions handled:** none (the plugin registers no `fileHandlers`; importing a `.json` backup only uses the page's own file picker).
- **Current MiniMax Code page:** not read.
- **Permissions declared:** none. The manifest declares no `permissions` grants, and the code calls no Host capability that would need one.

## Tested environment

- MiniMax Code 3.1.27 on macOS (Apple Silicon, macOS 27.2.1), Node.js 24.19.0 inside the MiniMax Code runtime.
- Verified in the desktop app: capture, push / complete / kill / restore, edit in place, delete with confirmation, the status and type filters, all three sort orders, the stats, both export formats, and JSON import (merge by id, atomic rollback on invalid items, and the older panel export format).
- Also checked that per-row actions in the list (delete confirmation, edit, and status changes) keep the scroll position instead of jumping back to the top.
- The layout is mobile-first and was also checked at desktop width; there is no horizontal page scrolling at 530 CSS pixels.
- Light and dark rendering were both checked.

## License

MIT — see [LICENSE](LICENSE).
