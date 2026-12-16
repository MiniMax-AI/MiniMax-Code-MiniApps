# World Clock / 世界时钟

World Clock is a multi-city clock for MiniMax Code. It opens with Beijing and New York side by side and lets you add up to six cities or time zones from a built-in catalog of 151 cities across 114 IANA time zones. Every clock ticks live and shows the local date and weekday, day phase and working-hours label, its UTC offset, and how far ahead of or behind the first city (the time-difference baseline) it is. New York also shows EST/EDT, and every zone follows IANA daylight-saving rules automatically.

The interface follows MiniMax Code's language setting: **English by default**, and **Simplified Chinese** when MiniMax Code is set to 简体中文. Without a Host UI bridge it stays in English. The page can also pop out as a compact, frameless, transparent, always-on-top floating card; drag anywhere on the card (except its buttons) to move it.

[简体中文](README.zh-CN.md)

![World Clock showing Beijing and New York in the default English layout](docs/preview.png)

## Features

- **Multiple cities** — 151-city catalog across 114 IANA time zones (Beijing, Shanghai, Hong Kong, Tokyo, Singapore, London, Paris, Berlin, New York, Los Angeles, São Paulo, Cairo, Nairobi, Dubai, Sydney, Auckland, and 130+ more, including UTC+5:30 and UTC+5:45 offsets). Add or remove cities in the 添加城市 / Add city dialog: at least 1 and at most 6 cities. The dialog shows the catalog size and remaining slots; search matches Chinese names, English names and IANA time-zone IDs.
- **Live clocks** — hours, minutes and seconds, local date and weekday; switch between 24-hour/24 小时 and 12-hour/12 小时 (AM/PM or 上午/下午) from the toolbar.
- **Time-difference baseline** — the first city in the list is marked Baseline/基准. Each other card shows a comparison such as "13 hours behind Beijing" / "比北京晚 13 小时" or "1 hour ahead of Beijing" / "比北京早 1 小时" (including half-hour zones such as UTC+5:30), its UTC offset (and EST/EDT for New York), and a Yesterday/Tomorrow chip when its calendar date differs from the baseline.
- **Day context** — Day/Evening/Night (日间/晚间/夜间) phase, a Work hours/Weekend/Off hours (工作时段/周末休息/非工作时段) label, and a 24-hour bar that highlights the weekday 09:00–18:00 working window plus a marker for the current time.
- **Bilingual interface** — all static and dynamic text follows the Host UI language: title, buttons, dialog, cards, dates, weekdays, relative offsets, phase pills, announcements, error messages and ARIA labels. `en` shows English; `zh-Hans` shows Simplified Chinese; other or missing values stay on English.
- **Floating small window** — Floating window/悬浮小窗 switches to a compact transparent frameless card that stays on top with three fixed sizes chosen from its header: **S 320 × 200**, **M 380 × 240** (default) and **L 460 × 280**. The S/M/L switcher is hidden (`opacity: 0`, `pointer-events: none`) until the pointer enters the floating window and fades out when it leaves, while keyboard `:focus-visible` also reveals it; its space stays reserved so the header does not shift. The page locks the floating window with `resizable: false`; size changes and drags temporarily unlock it with `resizable: true` and send the fixed `width`/`height` together with `x`/`y`, then lock it again, so the window no longer grows during drags at scaled DPI. Rows stretch to fill the card with no bottom gap when two or three cities are shown; more cities scroll inside the list. Drag anywhere on the card except its buttons to move it; in the full window, drag the title area. Movement is driven by Pointer Events calling `window.miniapp.window.update(...)`, not by CSS app-region drag regions. Expand/展开 opens a 1040 × 696 full frameless window (not on top); Floating window/悬浮小窗 shrinks it back; Dock/收回 (in the card) or Dock to panel/收回面板 returns the page to the side panel.
- **Theme** — follows the MiniMax Code light/dark theme through `window.miniapp.host.ui`; falls back to `prefers-color-scheme` in a plain browser.
- **Saved settings** — selected cities, time format and floating size (`floatSize`: `"s"`, `"m"` or `"l"`, default `"m"`) are stored by the Node service in `context.dataDir`, so they survive page reloads and runtime restarts.

## Install and open

1. Copy this directory, including the hidden `.minimax-plugin/` folder, into MiniMax Code's local plugins directory (for example `~/.minimax/plugins/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/`).
2. Restart MiniMax Code, enable **World Clock / 世界时钟** in Plugins, and open it from the plugin list, or ask the Agent to "open World Clock" / "打开世界时钟".
3. Use **Add city / 添加城市** to manage the list: the chips under Selected cities remove a city with ×; the searchable list below adds one. The first chip is marked Baseline/基准.
4. Use **Floating window / 悬浮小窗** to enter the compact floating window and pick **S / M / L** in its header. **Expand / 展开** opens a full-size window and **Dock / 收回** returns to the side panel.

## Tested environment

- MiniMax Code 3.1.26.245 on Windows 11 (OS version 10.0.26300, x64), in-app Browser, plus a headless Chromium harness for the English-default and live language-switch path.
- **Minimum client version: MiniMax Code 3.1.20.** The manifest declares `"engines": { "mcode": ">=3.1.20" }` because the page uses `window.miniapp` (`host.ui` and `window`). `surface.window` has been accepted since 3.1.2.
- Published with the Host `publish` action, then `inspect` reported the runtime `running` and `open` returned `opened: true`.
- **Actual Host with Host language zh-Hans**:
  - The page rendered in Simplified Chinese: title 世界时钟 · 多时区实时对照, heading 世界时钟, buttons 悬浮小窗 / 添加城市 / 收回面板, 时间格式 with 24 小时 / 12 小时; cards showed 北京 / Beijing, China, 纽约 / New York, USA, 2026年12月16日 · 星期三, 日间 · 工作时段, 夜间 · 非工作时段, 基准城市, 比北京晚 13 小时, UTC+8 and EST · UTC-5; the info strip and footer were Chinese.
  - The dialog showed 管理城市, 已添加 2 / 6 个城市, 基准, 搜索城市、国家或时区, 添加 and 移除 北京 / 移除 纽约 accessible names. Searching and adding 伦敦 produced a third card (伦敦 / London, UK, UTC+0, 比北京晚 8 小时) and the announcement 已添加 伦敦; removing it restored two cards and announced 已移除 伦敦.
  - Switching to 12 小时 showed 2:32:00 下午 and 1:32:00 上午 and survived a reload; switching back to 24 小时 also survived a reload, leaving the default 北京 + 纽约 state in a 639 px inline panel (cards stacked, page width 624 px, no horizontal overflow).
- **English default and live switching (headless Chromium harness with the Host UI bridge)**:
  - With Host language `en`, the whole page rendered in English: World Clock, Floating window, Add city, Time format, 24-hour / 12-hour, Beijing / China, New York / USA, Dec 16, 2026, Wednesday, Day · Work hours, Night · Off hours, Baseline, 13 hours behind Beijing, EST · UTC-5, and English info strip and footer. No CJK characters appeared in the main page.
  - In the English dialog, adding London showed "3 of 6 cities added", "London / UK", "8 hours behind Beijing" and "Added London"; removing it showed "2 of 6 cities added" and "Removed London".
  - Calling the same Host UI subscription with `zh-Hans` re-rendered the page, cards and dialog in Chinese; calling it again with `en` restored English. No uncaught errors were recorded. The README preview screenshot was captured in this English default state.
  - Synthetic pointer events moved a mocked floating window from (200,100) to (260,140) for a +60/+40 drag; starting a drag on the Expand button left the coordinates unchanged.
- **Floating window sizes, dragging and dock/float on the actual Host (zh-Hans, 125% Windows scaling)**:
  - 悬浮小窗 entered a 380 × 240 M-size floating window with `resizable: false`, `frame: false`, `transparent: true`, `alwaysOnTop: true`; the S / M / L buttons switched it to 320 × 200, 460 × 280 and back to 380 × 240, each locked with `resizable: false`, and `PUT /dashboard/api/preferences` persisted `floatSize: "m"`.
  - Moving a locked window with only `{x, y}` still grew it by about 1 px per update at 125% scaling; sending `{x, y, width, height, resizable: true}` in each drag update kept it stable. Four Browser mouse drags on the compact card left the window at 381 × 241 (the 1 px rounding offset of the 380 × 240 request), with no further growth, and the window relocked to `resizable: false` after each drag.
  - The S / M / L switcher started at `opacity: 0` with `pointer-events: none`; moving the pointer into the floating window showed it (`opacity: 1`), clicking S switched to 321 × 201 (the 320 × 200 request), and moving the pointer outside the window hid it again with `pointer-events: none` even while the S button kept DOM focus. Re-entering showed it again, and clicking M restored the locked 381 × 241 state; no console warnings or errors.
  - 展开 resized the window to 1040 × 696 with `resizable: true` and `alwaysOnTop: false`; 悬浮小窗 returned it to 380 × 240 locked at the top; 收回 returned to `mode: "inline"`; clicking 悬浮小窗 again from inline reloaded the page (`modeChangeReloadsPage: true`) and recreated the 380 × 240 locked floating window with no error banner (a `BUSY` lock attempt during the transition is retried silently).
  - With 2 or 3 cities the rows stretched to the card bottom with a 0 px bottom gap; with 6 cities the list scrolled internally at S/M/L (for example M: client height 174, scroll height 340) while the window stayed at its preset size. Removing the added cities restored the default two-city view.
- **Diagnostics**: no console warnings/errors and no failed, 4xx or 5xx requests in the checked page loads.
- **City catalog expansion (151 cities / 114 zones, actual Host in zh-Hans)**: all 151 entries and 114 distinct IANA zones were validated with Node's `Intl`; `/dashboard/api/bootstrap` returned 151 entries with the Beijing + New York defaults. The dialog showed 共 151 个城市可选 · 还可选择 4 个 with 149 addable rows (first 上海, last 莫尔兹比港). Searching 檀香山 (Honolulu, UTC-10) and adding it produced a third card reading 21:05:56, 比北京晚 18 小时 and the relative-date chip 相对北京：昨天; removing it restored two cards and the summary 还可选择 4 个. Searches for 加德满都 / Kathmandu (UTC+5:45), 上海 and 莫尔兹比港 returned the expected rows. Console and network checks stayed clean.
- **Earlier checks on this package before the language/drag update**: the six-city limit (limit note visible, all add buttons disabled), removal down to one city (last × disabled with the keep-one hint, single card 520 px wide and centered), restore to two cities, persistence across page reloads, and persistence across a Node process restart with the same `dataDir`. Time-zone math: winter (EST, UTC−5, 13-hour difference), summer (EDT, UTC−4, 12-hour difference), the 2026 transition instants (2026-03-08 07:00 UTC and 2026-11-01 06:30 UTC) were checked with Node's `Intl`.
- **Not verified**:
  - The error/retry screen under a real bootstrap failure.
  - Dragging with a physical mouse on the desktop outside the in-app Browser (movement was exercised through Browser pointer events on the real Host window).
  - macOS and Linux.

## Data & access

- **Files read**: the Node service reads its bundled `miniapp/client/index.html` and imports `miniapp/node/catalog.mjs`. At startup it reads `<context.dataDir>/preferences.json` if present. The page itself has no file-system access. Nothing outside the package and `context.dataDir` is read.
- **Files written**: only `<context.dataDir>/preferences.json`, atomically (a temporary file in the same directory, then rename). It holds the ordered city IDs (1–6), `format` (`"24"` or `"12"`) and `floatSize` (`"s"`, `"m"` or `"l"`; default `"m"`). A missing file gives the default Beijing + New York 24-hour state at M size; an invalid or corrupt file falls back to the defaults (a missing `floatSize` in an older file reads as `"m"`) and logs `miniapp.preferences.fallback` without its contents.
- **Network hosts**: none external. The page calls only its own same-origin endpoints `GET /dashboard/api/bootstrap` and `PUT /dashboard/api/preferences` on the Host-assigned loopback port, which pass through the Host loopback guard. Time-zone conversion uses the device clock and Chromium's built-in IANA data; no network request is made for it.
- **Processes**: none spawned by the Mini App.
- **Agent turns**: none. **Conversations read**: none. **Tools or Connectors called**: none. **Microphone, camera, notifications**: none. **File extensions handled**: none. **Host navigation**: not read.
- **Host page APIs**: `window.miniapp.host.ui.subscribe` (to follow the Host light/dark theme and the Host language: `en` → English, `zh-Hans` → Simplified Chinese, other or missing values → English) and `window.miniapp.window` (`getState`, `update`, `onDidChangeState`, to switch, resize, lock/unlock `resizable`, move with `x`/`y`, and dock its own window). No `permissions` entries are required for these, and the package declares no optional permission switches.
- **State**: only `<context.dataDir>/preferences.json`. No cookies, `localStorage`, `sessionStorage` or IndexedDB are used. Every `PUT` is validated by the Node service: known catalog IDs, unique, 1–6 cities, format `"24"` or `"12"`, `floatSize` `"s"`/`"m"`/`"l"` (missing defaults to `"m"`), 16 KiB body limit; invalid input returns `400`.
- **Routes served**: `/dashboard` (page, GET/HEAD), `/dashboard/api/bootstrap` (GET), `/dashboard/api/preferences` (GET/PUT). Other paths return JSON 404; unsupported methods return 405 with `Allow`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, window declaration
miniapp/client/index.html     Page, styles and client script served at /dashboard
miniapp/node/server.mjs       Node entry: HTTP server, validation, atomic persistence
miniapp/node/catalog.mjs      151-city catalog and limits
catalog.json                  Community catalog metadata
docs/preview.png              Preview screenshot (English default)
README.md / README.zh-CN.md   English and Chinese documentation
LICENSE                       MIT
```

## License

MIT — see [LICENSE](LICENSE).
