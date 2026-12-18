# MiniMax-ide-tree

A lightweight code workbench for MiniMax Code. Browse the project tree, Git changes, and search results on the left; view, edit, and review diffs on the right. A built-in AI assistant can answer questions about the open file or diff and hand its suggestion to the host Agent to execute, then show the resulting change.

中文说明见 [README.zh-CN.md](README.zh-CN.md)。

## What it does

- **Project tree and viewer**: lazily loaded directory tree on the left; click a directory to expand or collapse it and a file name to view its content with line numbers and syntax highlighting. Toggle hidden files, refresh the tree and the open file, and restore the expanded directories, selected file, hidden-file toggle, and project directory after a reload or restart.
- **Image preview**: clicking a common image file (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, TIFF) shows the image directly on the right with dimensions, size, and format; click the image to toggle between fit-to-window and actual size. A notice is shown when loading fails or the image exceeds the 20 MB preview limit. SVG is editable text and still opens as source.
- **HTML preview**: opening a `.html` or `.htm` file shows a **Preview HTML** button in the top toolbar. Clicking it renders the page on the right in a sandboxed `iframe`, supporting page scripts and same-directory relative assets (CSS, JS, images, fonts, media; the main page fetches and inlines them, and nested local HTML iframes are inlined recursively). Click **Back to source** or the top **Exit preview** button to return to the source view. The preview runs in an opaque-origin sandbox and its CSP blocks network API requests (`fetch`/XHR/WebSocket) and form submission, so it cannot reach the editor API; relative link navigation inside the preview is intercepted with a notice. Pages or assets over 20 MB are refused. The button is not shown for non-HTML files, or in edit, Git diff, and change-comparison views.
- **Global search**: search file names and text content across the project (common dependency/build directories such as `.git` and `node_modules` are skipped; the hidden-file toggle applies). Clicking a result opens the file, scrolls to the matching line, and highlights it.
- **Symbol outline and import navigation**: extracts a symbol outline (functions, classes, methods, constants/variables, headings, etc.) for JavaScript/TypeScript, Python, Java/Kotlin/Groovy/C#, Go, Rust, and Markdown files; clicking a symbol scrolls the code view to it and highlights the line. Recognizes import/require/from references in JS/TS, Python, Java/Kotlin/Groovy, and Go, and relative paths or Python relative imports jump to the target file. Outlines and references use lightweight parsing for navigation only.
- **Direct editing and saving**: click **Edit** in the file toolbar to open a line-numbered editor with Tab indentation, `Ctrl/⌘+S` to save, and `Esc` to cancel; leaving with unsaved changes asks for confirmation. Saving uses an optimistic content-hash lock: if the file changed on disk, the save is rejected with a conflict notice, the draft is kept, and **Reload latest** is offered. Saves preserve a UTF-8 BOM, CRLF/LF line endings, and file permissions. The first release edits only untruncated UTF-8 plain text files (≤256 KB, ≤4,000 lines); GB18030/UTF-16, binary, or truncated files stay read-only.
- **Run BAT (Windows)**: opening a `.bat` file shows a **Run BAT** button in the toolbar above the content area. On Windows, clicking it launches the file through `cmd.exe` in a new console window (working directory is the file's folder; the window stays open after completion). The button is not shown for non-`.bat` files; on non-Windows systems it is disabled with a hint naming the current platform; while editing it is disabled until the file is saved and editing exits. BAT paths containing cmd special characters are refused.
- **Run shell script (macOS / Linux)**: opening a `.sh`, `.bash`, or `.zsh` file shows a **Run Shell Script** button in the toolbar above the content area. On macOS, clicking it runs the script in a new Terminal window (the interpreter is chosen from the shebang or extension among sh/bash/zsh, the working directory is the file's folder, and the exit code is shown before an interactive shell keeps the window open). On Linux it tries common terminal emulators in order (`gnome-terminal`, `konsole`, `xfce4-terminal`, `x-terminal-emulator`, `kitty`, `alacritty`, `xterm`) and needs a graphical desktop session. The button is not shown for non-shell files; on Windows it is disabled with a hint naming the current platform; while editing it is disabled until the file is saved and editing exits.
- **Git changes view**: the **Git changes** sidebar tab lists modified, staged, and untracked files with status badges. Clicking a file shows its unified diff with old/new line numbers and `+N −M` counts; switch between working tree and staged diff, with synthesized diffs for untracked files. Send a diff to the AI (**Explain**, **Review**, **Generate tests**) or **Open in file**. Degrades gracefully with a notice outside a Git repository or when `git` is unavailable.
- **AI assistant and persistence**: run Explain, Review, or Generate tests on the current file, selected lines, a local change comparison, or a Git diff, or ask a free-form question. Selected lines attach their line range and snippet as a reference to a host-session Agent turn. The panel streams replies, supports stop / new conversation / open session, and renders tool-approval cards and questionnaires. The AI session (session ID and message history) is persisted in the plugin's own data directory and restored after a reload or reopen.
- **Hand a suggestion to the Agent**: each AI reply offers **Hand to Agent to execute**, asking the host Agent to apply the suggestion to the current file. The app snapshots the target file before the run, re-reads it afterwards, and shows a line-level comparison (**Change after Agent run**); you can return to the file view at any time and the Git status refreshes.
- **Encoding and large files**: text decoding covers UTF-8, GB18030 (used by Chinese Windows `.bat`/`.cmd` and legacy text files), and UTF-16 with BOM; `.bat`/`.cmd` files get batch syntax highlighting. Binary files show a placeholder, files over 256 KB or 4,000 lines are truncated with a visible notice, and directory listings are capped at 5,000 entries.
- Follows the host light/dark theme and interface language, and adapts to narrow windows.

## Install and open

- **From the plugin marketplace** (once listed): install and enable **MiniMax-ide-tree**, then open it from the Mini Apps ("轻应用") page installed card, the `+` entry in a session's right-hand panel, or by `@` mention in the composer.
- **Manual install**: copy the whole package directory (including the hidden `.minimax-plugin` folder) into the MiniMax Code data directory under `plugins/minimax-ide-tree/` (by default `~/.minimax/plugins/minimax-ide-tree/`). Restart MiniMax Code, confirm the plugin is enabled, then open it as above.
- **From a package folder or ZIP**: hand it to the Agent to publish as a finished Mini App package.

When the page opens, it automatically uses the current session's project directory. If the session has no project directory, or session reading is not permitted, enter an absolute directory path in the page to browse it instead.

## Permissions

- `session: read` — used only to read the current session's project directory path. It is requested once by the host when the page first loads and can be enabled or disabled per permission in the plugin details.
- `agent: run` — used by the AI assistant to start Agent turns through the host Agent API, and by **Hand to Agent to execute** to ask the host Agent to modify a file. The host asks once when you first trigger an AI action; it can be enabled or disabled per permission in the plugin details. The host Agent's own reads, edits, and commands are still approved by the host per request.
- If `session: read` is off, the app still works: enter a directory path manually on the page. If `agent: run` is off, browsing, search, and editing still work; only the AI assistant and **Hand to Agent to execute** are unavailable.

## Tested environment

- MiniMax Code 3.1.27 desktop app on macOS (Apple silicon).
- Requires MiniMax Code 3.1.20 or later (`engines.mcode` in `miniapp/miniapp.json`).
- Client acceptance on the tested version covered: automatic loading of the current project tree, nested directory expansion and collapse, file selection with highlighted content and line numbers, binary-file placeholder, hidden-file toggle, state restore after reload, global search with line-jump highlight, symbol outline navigation and import jumping, opening a GBK-encoded `.bat` file as text, image preview, Git status plus working-tree/staged/untracked diffs, direct editing and `Ctrl/⌘+S` save, conflict keeping the draft after an external change, AI session restore after reload, **Hand to Agent to execute** showing the resulting comparison, **Run BAT** shown only for `.bat` files and disabled with a hint on non-Windows platforms, **Run Shell Script** shown only for shell scripts, **Preview HTML** shown only for HTML files and rendering pages with relative assets in the sandbox, and clean browser console and network logs (no errors, no failed requests). Actually launching a BAT through `cmd.exe` on Windows needs to be verified on a Windows host; terminal emulator launch on Linux needs to be verified in the corresponding desktop environment.

## Data & access

- **Files read**: directory listings and file contents inside the selected project directory only. Reads are confined to the selected root (paths are resolved and validated against the root), capped at 256 KB per file, 4,000 lines, and 5,000 entries per directory; image previews also validate the path against the root and only read supported image formats up to 20 MB each. HTML preview reads the page and same-directory relative assets through the local read-only `/preview/…` route and inlines them into a sandboxed `srcdoc` (restricted MIME types by extension, 20 MB per file, at most 200 inlined assets and 25 MB total) and only accepts paths inside the project root. Global search also stays inside the selected root (it does not follow symbolic links, skips dependency/build directories, reads at most 512 KB per file for content matches, and caps scanned files and total bytes).
- **Files written**:
  - Project files: only when you explicitly save in the editor (or trigger the save shortcut), the currently open file is written. Before saving, the app verifies the path stays inside the root and the file is untruncated UTF-8 text, and uses a sha256 `contentHash` optimistic lock (a conflict returns 409, keeps the draft, and never overwrites external changes). Writes are atomic (temporary file + rename) and preserve a UTF-8 BOM, CRLF line endings, and file permissions. The app never modifies other project files on its own.
  - Plugin-owned state: `state.json` (selected project directory, expanded directories, selected file, hidden-file toggle) and `ai-state.json` (AI session ID and bounded message history, up to 200 messages of 20,000 characters each) in this Mini App's own data directory (`context.dataDir`), written atomically. No other content in the project directory is modified or deleted.
- **Network**: none. The app makes no outbound network requests, contacts no external hosts, and sends no telemetry; all data stays on the local machine.
- **Processes**: the bundled Node service (`miniapp/node/server.mjs`) started by MiniMax Code, plus read-only invocations of the local `git` binary when viewing Git changes or diffs (`git status`, `git diff`, `git ls-files`, and similar read-only subcommands). Calls use `execFile` with direct arguments (no shell), keep paths isolated with `--`, and bound output size. On Windows, and only when you click **Run BAT** on a `.bat` file, the app starts that file through `cmd.exe` in a new console window (working directory is the file's folder). On macOS, clicking **Run Shell Script** on a `.sh`/`.bash`/`.zsh` file writes a one-time `.command` wrapper script in the system temp directory (cleaned up after about five minutes) and opens it through the system Terminal in a new window; on Linux it tries installed terminal emulators (`gnome-terminal`, `konsole`, `xfce4-terminal`, `x-terminal-emulator`, `kitty`, `alacritty`, `xterm`) and requires a graphical desktop session. Scripts run with your user privileges, so run only trusted scripts. The app never runs scripts automatically and does not run a script type on unsupported platforms. Outside a Git repo or without `git`, the Git view degrades gracefully.
- **Agent access**: only when you click an AI action, send a question, or click **Hand to Agent to execute** does the app start one Agent turn through the host `window.miniapp.agent` API in the current chat session. Prompts include the project root, relative file path, and (when relevant) the selected line range and snippet or a diff summary. **Hand to Agent to execute** only forwards the requested change to the host Agent, which modifies files through its own approval flow; the app does not apply AI patches itself and only re-reads the target file to show a local comparison afterwards. The app itself calls no external model API, stores no credentials, and does not read conversation content (it only uses the `workspaceDir` returned by `window.miniapp.session.get()`).
- **HTML preview isolation**: the main page fetches the HTML and its local assets through the read-only `/preview/` route and inlines them, then hands the document to an `iframe` with `sandbox="allow-scripts allow-modals allow-popups"` (without `allow-same-origin`) via `srcdoc`. It runs in an opaque origin, so it cannot read or modify the editor DOM or storage, or call `/api/*`. The inlined document carries a CSP that blocks script-initiated network requests (`connect-src 'none'`, i.e. `fetch`/XHR/WebSocket and similar) and form submission (`form-action 'none'`), and disallows `<object>` embedding; external http/https resources explicitly referenced by the page (CDN scripts, images, fonts, external iframes) can still load. Preview only trusted HTML files.
- **Device access**: no microphone, camera, notifications, or host navigation access.
- **State location**: the plugin's own data directory managed by MiniMax Code, not the project directory. Deleting `state.json` / `ai-state.json` resets the remembered view state and AI session.

## Package layout

```text
minimax-ide-tree/
├── .minimax-plugin/
│   └── plugin.json        # plugin manifest (name, version, icon, metadata)
├── package.json           # Mini App declaration entry (mcode.miniApp)
├── icon.png
├── README.md
├── README.zh-CN.md
├── LICENSE
└── miniapp/
    ├── miniapp.json       # Mini App declaration (surface, permissions, engines)
    ├── client/            # page payload: index.html, app.css, app.js
    └── node/              # Node runtime payload: server.mjs
```

The package has no third-party runtime dependencies and uses Node built-in modules and browser APIs only.

## License

MIT — see [LICENSE](LICENSE).
