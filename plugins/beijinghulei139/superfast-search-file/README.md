# SuperFastSearchFile

English | [简体中文](README.zh-CN.md)

A fast local file-search workbench for Windows inside MiniMax Code: scan whole drives in parallel
with wildcard patterns, narrow the results instantly with keyword and attribute filters, preview
files, move selections with undo, export results, and delete to the Windows Recycle Bin after a
confirmation dialog.

Scanning, matching, previewing, moving, undoing, exporting and Recycle Bin deletion are executed by
a separate native engine, `sfsf-daemon.exe`, which is **not bundled** with this package. The Mini
App (page plus Node bridge) starts that engine from a local path you provide, talks to it over
stdio JSON-RPC, and serves the page on the Host-assigned listener.

## What it does

- **Parallel drive scan** — scan several drives at once, one thread per drive with parallel
  directory traversal; live progress, elapsed time, average time per item, current and peak speed.
- **Wildcard search** — `*` and `?` wildcards; separate patterns with `;`, `,`, `|` or spaces;
  patterns containing `/` or `\` match against the relative path; case-insensitive.
- **Keyword and advanced filters** — keyword box (space-separated words are OR-ed, applied to the
  full path) and advanced filters (size range in MB, modified-date range, include/exclude
  extensions, include/exclude path text). Filters rebuild the view from the current result set and
  never re-scan the disk; invalid values are reported and ignored.
- **Virtual result list** — each row shows the name, size, modification time, full path and the
  per-file access time measured by the engine; click a column header to sort; select with the
  checkbox, click, `Ctrl` multi-select, `Shift` range, `Ctrl+A`, invert or clear.
- **File preview** — text/code up to the first 64 KiB (over-limit or non-UTF-8 files are flagged),
  images up to 20 MB; other types are reported as unsupported and can be opened with the default
  program. Optional image thumbnails in the list.
- **Move and undo** — confirmed move dialog with a destination picker and automatic rename / skip /
  overwrite conflict policy, progress and cancel; the latest successful move can be undone (also
  after a restart) with its own conflict policy.
- **Delete to Recycle Bin** — confirmation dialog listing what will be deleted, total size and a
  Recycle Bin notice; the default focus is Cancel. Deletion uses the Windows Recycle Bin
  (`SHFileOperationW`), not a permanent erase.
- **Operation history** — the last 30 move / undo / delete operations with result counts and log
  path, persisted across restarts and clearable.
- **Saved searches** — up to 50 named search profiles and the 12 most recent scans, persisted.
- **Copy and export** — copy selected full paths; export the selection or current view as CSV
  (UTF-8 with BOM, Chinese headers), JSON or TXT.
- **Context menu and keyboard** — preview, open file, open folder, reveal in Explorer, copy path /
  file name / selected list, move, delete, properties; arrow keys, `Space`, `Enter`, `Delete`,
  `Ctrl+C`, `Ctrl+A`.
- **Themes** — follow system, light, night, plus five low-saturation eye-care palettes (green,
  cream, blue, purple, pink), remembered in `localStorage`.
- **Engine settings** — configure, switch or re-detect the engine path in the page, with the
  default install location and probe results shown.

## Requirements

- **Windows x64** for the engine. Only the Windows x64 build of `sfsf-daemon.exe` is provided and
  verified; it relies on Win32 `SHFileOperationW` for Recycle Bin deletion. The page and probe
  logic contain macOS and Linux branches, but no engine binary is provided or tested for them.
- **MiniMax Code 3.1.2 or later** (the manifest declares `surface.window`, accepted from 3.1.2).
  Tested with 3.1.30.266 — see [Tested environment](#tested-environment).
- **The engine `sfsf-daemon.exe`** (engine version v0.1.0, Windows x64, 2,189,824 bytes, about
  2.09 MB) — downloaded separately, see below.

## Engine setup

The engine is not bundled with this package. The app never downloads or updates it automatically;
you download it yourself from this project's GitHub Releases:

- Release: <https://github.com/beijinghulei139/SuperFastSearchFile/releases/latest>
- Asset: `sfsf-daemon.exe`
- SHA-256: `4ccd5febcc3fa4ab94e0830b85ad6ee50957e5bbe052a56cc27c6ac775d8334a`

Put the executable in one of these places:

1. **Default install location (recommended):**
   `%LOCALAPPDATA%\SuperFastSearchFile\sfsf-daemon.exe`
2. **Environment variable `SFSF_DAEMON`** pointing at the executable.
3. **Any other path:** enter the full path in the "需要连接本机引擎" card on first open, or later
   in the engine settings dialog.

The Node bridge probes these in order and starts the first candidate that exists and completes its
handshake: saved path (`engine-config.json` in the plugin data directory) → `SFSF_DAEMON` → default
install location → `PATH` entries (`sfsf-daemon.exe` / `sfsf-daemon`). The chosen path is saved to
`engine-config.json`. Without an engine the page still opens and shows the connection card.

## Install and open

1. Install this plugin package in MiniMax Code (plugin marketplace or local install) and prepare
   the engine as described above.
2. Open **SuperFastSearchFile 全盘文件检索** from the plugin list, or ask the Agent, for example
   "打开 SuperFastSearchFile，扫描硬盘上的 *.log 文件".
3. Pick drives in the left sidebar, enter a wildcard pattern, and click scan; refine the result
   with the keyword box, advanced filters or the context menu. The interface is Simplified Chinese
   only.

The package ships the built runtime files under `miniapp/` (plain HTML, CSS, JS and the Node entry);
installing and running the Mini App needs no build step. The engine is a native Rust program from
the same source repository (<https://github.com/beijinghulei139/SuperFastSearchFile>); its build
instructions are in that repository's README, not required to use this package.

## Screenshots

All screenshots were taken with a synthetic fixture (`SFSF-DEMO-*` files created for this README,
fictional content); no personal files are shown.

![Main window: drive G: scanned with the wildcard SFSF-DEMO-*, five synthetic files listed](docs/screenshots/01-main.png)

*Main window: wildcard `SFSF-DEMO-*` scan on drive G: — 181,000 file items and 18,000 directories
scanned, five synthetic demo files matched.*

![File preview: a synthetic sales report text file shown in the preview dialog](docs/screenshots/02-preview.png)

*File preview: text and code files show their first 64 KiB; the header shows size, modification
time and full path.*

![Theme menu open above the bottom bar with eight theme options](docs/screenshots/03-themes.png)

*Theme menu: follow system, light, night, and five low-saturation eye-care palettes.*

![Delete confirmation: three synthetic files, total size, Recycle Bin notice, default focus on Cancel](docs/screenshots/04-delete-confirm.png)

*Delete confirmation: selected count and total size, Recycle Bin notice, the file list, and
default focus on Cancel.*

## Tested environment

Tested by the author on:

- **MiniMax Code 3.1.30.266** on **Windows 10.0.26300** (x64): the package installs and opens;
  scanning, keyword and advanced filters, file preview, move and undo, delete confirmation, saved
  searches and recent searches, operation history, copy/export, context menu, theme switching and
  engine settings were exercised, with no console errors.
- **Engine v0.1.0** (`sfsf-daemon.exe`, 2,189,824 bytes): the release binary is built from this
  repository's Rust source with `build.ps1 -Release`; `cargo test` passes (`sfsf_core` 23 passed /
  1 ignored, `sfsf-daemon` 8 passed).
- **Page and theme acceptance** was additionally run against a local loopback harness serving the
  same `miniapp/` files with a real engine process, checking the five eye-care palettes, keyboard
  navigation in the theme menu and persistence across reloads.
- **Speed sample** (author's machine, G: drive, 2026-12-28): the captured run in the screenshot
  scanned 181,000 file items + 18,000 directories in 4.7 s (25.8 µs per item, 39k items/s live,
  56k items/s peak); earlier warm-cache runs on the same drive reached 2.5 s (185,000 items,
  13.5 µs per item, 130k items/s peak). Keyword and advanced filters rebuilt the view without
  re-scanning the disk.

Not verified:

- macOS or Linux as the hosting system, and any non-Windows engine binary (none provided).
- Clicking the final **确认删除** button inside the page (the confirmation dialog, default focus on
  Cancel, `Esc` handling and delete API are covered by automated tests and API probes; the final
  click was not exercised to avoid deleting test files).
- Opening external programs from the page (open file / reveal in Explorer), the non-UTF-8 text
  notice, and the over-20 MB image notice.
- Any language other than Simplified Chinese.

## Data & access

This app reads whole-disk metadata and can move, export and recycle files, so everything it
touches is listed here. All processing stays on the local machine.

### Files read

- **Scanned drives and directories:** the engine reads directory entries and metadata (name, full
  path, size, modification time) of the drives you tick and the directories it traverses. The
  default exclude list skips `$recycle.bin`, `system volume information`, `windows`, `program
  files`, `program files (x86)`, `programdata`, `appdata`, `node_modules`, `.git`, `.svn` and
  `target`; entries can be removed in the sidebar.
- **Drive and directory listing:** the Node bridge checks `A:\`–`Z:\` with `fs.access` to list
  drives, and lists directory names for the destination picker and the default-export-directory
  suggestion (`~/Downloads`, `~/Desktop`, `~` are checked in that order).
- **File contents:** only for the file you preview — the engine reads text/code up to the first
  64 KiB, or an image up to 20 MB — and for image thumbnails when "图片预览显示" is enabled. No file
  content leaves the machine.
- **Own assets and state:** the package's `miniapp/client/index.html`, `app.css`, `app.js` and
  `icon.png` are read from the plugin directory; state files below are read from `context.dataDir`.

### Files written outside `context.dataDir`

- **Move:** moves (not copies) the selected files into the destination directory you choose,
  renaming, skipping or overwriting same-name files according to the policy you pick. A move log
  `_superfastsearchfile_move_log_<YYYYMMDD_HHMMSS>.txt` is created in the destination directory.
- **Undo:** moves the files of the last successful move back to their original directories and
  creates `_superfastsearchfile_undo_log_<YYYYMMDD_HHMMSS>.txt` in the first original directory.
- **Delete to Recycle Bin:** sends the confirmed selection to the Windows Recycle Bin via
  `SHFileOperationW`; the files stay recoverable until the Recycle Bin is emptied.
- **Export:** writes `sfsf_export_<scope>_<timestamp>.<ext>` (`.csv`, `.json` or `.txt`) into the
  directory you choose; CSV is UTF-8 with BOM and Chinese headers.
- Nothing is copied into the plugin package itself. The engine executable stays where you put it.

### State in `context.dataDir`

| File | Contents |
| --- | --- |
| `engine-config.json` | `daemonPath` of the connected engine, written atomically (temp file + rename). |
| `search-state.json` | Saved search profiles (up to 50, same name overwrites) and the last 12 recent scans; each entry holds the scan options (pattern, keyword, excludes, filters, drives). Written atomically. |
| `undo-state.json` | The latest move's undo plan (file pairs, overwrite policy, log path), passed to the engine through `SFSF_STATE_DIR`; removed after a full undo. |
| `operation-history.json` | Last 30 move / undo / delete entries (operation, summary, counts, success flag, log path), passed to the engine through `SFSF_STATE_DIR`; removed after clearing history. |

The Node process runs the engine with the environment variable `SFSF_STATE_DIR` set to
`context.dataDir`, so the engine writes `undo-state.json` and `operation-history.json` there.

### Spawned processes

- **`sfsf-daemon.exe`** — spawned with **no command-line arguments**, `cwd` set to the executable's
  directory, environment inherited plus `SFSF_STATE_DIR`, and stdin/stdout/stderr pipes for
  line-delimited JSON-RPC. It is stopped when the Mini App is disposed, and a handshake timeout or
  process exit marks the engine disconnected. The page can also be pointed at another engine path,
  which stops the previous process before starting the new one.
- **Engine probing** uses `fs.stat` on the candidate paths above; it starts no shell and runs no
  lookup command.
- **Opening files and folders (only on your click in the page's context menu / dialogs):**
  Windows `explorer.exe <target>` (open folder / open file), `explorer.exe /select,<target>`
  (reveal in Explorer); macOS `open <target>`, `open -R <target>`; Linux `xdg-open <target>` —
  spawned with an argument array, never through a shell.

### Network

- **None outbound.** The Node bridge binds only `context.listen.host` / `context.listen.port` with
  a `node:http` server and serves the page and `/api/*` routes on it. The page calls only
  same-origin routes; scripts and styles come from the package, with no CDN, remote fonts or
  third-party resources. The engine is reached over stdio pipes, not sockets.
- No telemetry, analytics, update checks or requests to any other host. The page displays the
  engine path and does not fetch the download link; downloading the engine is a manual step in
  your browser.

### Agent, sessions, tools and devices

- **Agent turns:** none. No `permissions` or `agentAccess` fields are declared and the app never
  calls `window.miniapp.agent`.
- **Conversation reading:** none.
- **Tools, Connectors, MCP:** none. `plugin.json` has empty `apps`, `mcpServers` and `skills`;
  `miniapp.json` has `mcpEndpoints: []`.
- **Microphone, camera, notifications:** none; no `getUserMedia`, no `new Notification`.
- **Current Host page:** not read; no navigation access.
- **File handlers:** none; no file extensions are claimed.

### Clipboard and browser storage

- **Clipboard:** copying paths or file names uses `navigator.clipboard.writeText` on your action;
  the app does not read the clipboard.
- **`localStorage`** holds view and dialog preferences only: `sfsf.theme`, `sfsf.showImagePreview`,
  `sfsf.targetDir`, `sfsf.policy`, `sfsf.undoPolicy`, `sfsf.exportDir`, `sfsf.exportFormat`.
  `sfsf.targetDir` and `sfsf.exportDir` are directory paths you picked; the others are theme id,
  and option values. No file lists or search results are kept in browser storage.

### Limitations

- **Engine is a separate download**, Windows x64 only, and the plugin package cannot scan, move or
  delete without it.
- **Destructive operations:** moves, overwrites and Recycle Bin deletions act on real files. The
  move dialog and delete dialog require confirmation; overwriting a same-name file replaces the
  existing file. Check the selection summary before confirming.
- **Undo covers only the latest successful move** (persisted in `undo-state.json`); it is replaced
  by the next move. Recycle Bin deletion is reversible only through Windows' own Recycle Bin.
- **Log files are left next to the destination** (move / undo logs) by design; delete them
  manually if you do not want them.
- **One Mini App process per host instance** starts at most one engine child process at a time;
  the Host may stop the process while the Mini App is not visible, and the engine is stopped with
  it.
- **The interface is Simplified Chinese only.**

## Third-party components

This package contains only the project's own code (MIT, see `LICENSE`): plain HTML, CSS and
JavaScript plus a Node ESM entry that uses Node built-ins (`node:http`, `node:child_process`,
`node:fs`, `node:path`, `node:os`). No `node_modules`, bundled JavaScript libraries, fonts or
images from third parties are included. The separately downloaded `sfsf-daemon.exe` is built from
the same repository's Rust source and is licensed under the same MIT license.

## License

[MIT](./LICENSE) © 2026 北京胡磊
