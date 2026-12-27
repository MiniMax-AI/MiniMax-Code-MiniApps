# Mind Map in Seconds (`miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753`)

English | [简体中文](./README.zh-CN.md)

Point it at a folder of source code and get back an expandable responsibility mind map, the
cross-file call graph, a reading route for newcomers, the concepts and traps a beginner trips over,
a self-check quiz, and teacher-style teaching comments that can be written back into your source files.

## What it does

- **Reads a local source folder** (read only) and groups the files into responsibility layers. The layer
  order follows the call direction: an upper layer calls a lower layer, never the other way round.
- **Draws an interactive mind map**: project → layer → class → method. Click a node for eight detail rows
  (what it does, why it exists, who calls it, what to read next, how it delegates, how it is invoked,
  how threads are involved, and its source signature). Nodes fold, the map zooms and fits the window,
  and the search box dims everything that does not match.
- **Reconstructs the call graph across files** and follows one data flow from the entry point to the end.
- **Writes three artifacts**: the mind map as a standalone HTML page, a beginner reading list in Markdown,
  and a full report in HTML. Every export is written into the Mini App data directory and handed to the
  browser as a download; see "Opt-in switches" below for writing a copy into the OS Downloads folder.
- **Teaching comments**: from the point of view of a teacher it drafts comments for file headers,
  classes, methods and key fields. You see a preview first; only after you confirm does it write into the
  source files, with an automatic backup of the originals and a one-click rollback. Writing into your source
  files is off by default and has to be switched on explicitly; see "Opt-in switches" below.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as
`miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/` (`~/.minimax/plugins/<plugin-id>/` by default; the root
README explains where that directory is). Restart MiniMax Code and ask the Agent to "Open 脑图秒成".

## Use

1. Paste the absolute path of a source folder into 工程目录, or press 浏览目录 to pick one.
2. Press 生成脑图. The analysis runs locally; nothing is uploaded.
3. Work through the ten chapters: mind map, layers, data structures, call chain, member list, reading
   route, concepts, traps, source evidence and the quiz.
4. Press 导出 to save the mind map, the reading list or the full report.

## Opt-in switches

Installing the app never changes anything on your machine: the two actions that reach outside the Mini App
data directory are off by default.

### Write teaching comments into your source files — off by default

- In the app: open the 教学注释 panel and press **开启写回 / Enable write-back**. The switch is stored in
  `settings.json` in the Mini App data directory.
- Or set `MINDMAP_TEACH_WRITE=1` in the environment before starting MiniMax Code.

The preview confirmation is still required, the originals are backed up before every write, and the write can
be rolled back from the app.

### Write exports straight into the OS Downloads folder — off by default

By default an export is written to `exports/` inside the Mini App data directory and offered to the browser as
a download. To also keep a copy with a readable file name in the OS Downloads folder, set
`MINDMAP_EXPORT_DOWNLOADS=1` in the environment before starting MiniMax Code. An existing file is never
overwritten: a numbered copy such as `思维脑图 (2).html` is written instead.

Both switches are stored in `settings.json` in the Mini App data directory:

```json
{
  "teachWriteEnabled": false,
  "exportToDownloads": false
}
```

## Tested environment

- MiniMax Code 3.1.26 on Windows 11 (x64). Installed from this directory, opened through the Agent.
- Client acceptance exercised: the initial view, the mind map chapter (28 nodes across three layers,
  folding, layer filter, search dimming, zoom and fit), the node detail panel with all eight rows, the ten
  chapter tabs, the teaching comment preview, and all three exports, each written to the Downloads folder
  under the expected file name.
- The analysis was exercised on a three-file C# sample project (4 types, 20 methods, 3 layers).
- Not verified: macOS and Linux, projects with more than a few hundred files, and languages other than
  C# beyond the generic rules.

## Data & access

- **Files read**: the source folder you point at, read only. The analyzer reads files with these
  extensions: `.cs`, `.java`, `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.go`, `.rs`, `.kt`,
  `.kts`, `.swift`, `.php`, `.rb`, `.c`, `.h`, `.cpp`, `.hpp`, `.vue`, `.dart`. Build, dependency and
  version-control directories are skipped.
- **Files written**:
  - teaching comments into the source files you analysed, but only after you confirm the preview **and**
    after you switch write-back on. The originals are backed up before the write, and the write can be
    rolled back from the app;
  - export files inside the Mini App data directory (`exports/`), handed to the browser as a download. A copy
    in the Downloads folder of the operating system (`思维脑图.html`, `阅读清单.md`, `工程脑图报告.html`) is
    only written when the optional switch is on, and never overwrites an existing file;
  - the file backups and `settings.json` inside the Mini App data directory.
  Apart from the teaching comments you confirm, the app never writes into the analysed project.
- **Network**: none. The Mini App makes no outbound request.
- **Processes**: none spawned. The Node entry only runs its own HTTP server on the port the Host assigns.
- **Agent turns**: none.
- **Conversations read**: none.
- **Tools and Connectors**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation**: not read.
- **State**: the Mini App data directory (`context.dataDir`) holds the recent-project list, the exports, the
  backups of the annotated files and `settings.json` with the two opt-in switches.

## License

[MIT](./LICENSE)