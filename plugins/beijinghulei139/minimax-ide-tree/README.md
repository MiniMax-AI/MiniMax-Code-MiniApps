# MiniMax-ide-tree

A lightweight code workbench for MiniMax Code. Browse the project tree, Git changes, and search results on the left; view, edit, and review diffs on the right. A built-in AI assistant can answer questions about the open file or diff and hand its suggestion to the host Agent to execute, then show the resulting change. The plugin also bundles the `ide-tree-guide` Skill so the host Agent can guide you through the workbench's common tasks.

中文说明见 [README.zh-CN.md](README.zh-CN.md)。

## Demos

![Call flow click-to-preview demo: click a box in the call flow diagram to preview that file's code below the diagram](docs/demo-call-flow.gif)

| Git review | One-click project run |
| :---: | :---: |
| ![Git review demo: inspect Git changes on the left and unified diffs on the right, then hand them to AI for review](docs/demo-git-review.gif) | ![One-click project run demo: hover ▶️ next to the project name to see the detected launch command](docs/demo-run-project.png) |

> The demos use a synthetic demo project (`ide-tree-demo`). The overview screenshot also shows the project tree, syntax highlighting, symbol outline, import jump, one-click comments, and the one-click project run entry:

![MiniMax-ide-tree interface preview: project tree on the left, source code with symbol outline and import references on the right, and the ▶️ one-click run button next to the project name](docs/preview.png)

### Call flow in real projects

| `jjzhwebms` · `app.py` | `bdc-agents` · `database.py` |
| :---: | :---: |
| ![Call flow for app.py in the jjzhwebms project: 3 caller files on the left and 6 callee files on the right](docs/demo-real-app-py.jpg) | ![Call flow for database.py in the bdc-agents project: 6 caller files on the left and no downstream calls, with the call flow panel outlined in red](docs/demo-real-database-py.jpg) |

![Call flow for akshare_service.py in the jjzhwebms project: 8 caller files on the left and 3 callee files on the right](docs/demo-real-akshare-service-py.jpg)

> Real-project screenshots of the call flow panel: callers of the current file are listed on the left and files the current file calls on the right, with arrows showing call direction. Drag boxes to rearrange the layout, or click a box to preview that file's code directly below the diagram.

**At a glance**

- **Read code**: project tree, syntax-highlighted file viewer, global search, symbol outline, import navigation, image preview, rendered Markdown preview, sandboxed HTML preview, and read-only Git changes with diffs.
- **Work with AI**: Explain / Review / Generate tests on the current file, selected lines, or a Git diff; add concise Chinese comments to source files with one click; hand a suggestion to the host Agent to edit the file and review the resulting comparison.
- **Callable by the Agent**: a managed MCP server (`idetree.*`) lets the host Agent list directories, search, read line ranges, inspect symbols/imports, and read Git status/diffs without opening the page. All tools are read-only and scoped to the current project root.
- **Edit and run**: after enabling the matching switches, edit and save files, run Shell/BAT scripts, click **▶️** next to the project name to detect the project type and launch it in a system terminal, and export Markdown to PDF / Word.
- **Safe by default**: read-only out of the box, no network requests and no code uploads; file writes, script execution, and opening arbitrary directories are off until enabled in **Access settings**.

## Quick start

1. **Install and enable the plugin**: install **MiniMax-ide-tree** from the plugin marketplace (or follow [Install and open](#install-and-open) to place the package manually) and make sure it is enabled.
2. **Open the workbench**: open MiniMax-ide-tree from the installed card on the Mini Apps ("轻应用") page, the `+` entry in a session's right-hand panel, or an `@` mention in the composer.
3. **Start using it**: the page loads the current session's project directory automatically. Click a file on the left to read it; when you need to edit, run scripts, or switch directories, open **Access settings** in the top-right corner and enable the switches you need.

## Usage guide

### 1. Browse the project and read code

- Click a directory on the left to expand or collapse it; click a file to view its source with line numbers and syntax highlighting on the right.
- Type a file name or keyword into the search box to search names and text across the project; click a result to open the file, jump to the matching line, and highlight it.
- For supported source files, click a symbol in **Outline & references** to jump to it, or click an import/require reference to open the target file. Click the 👀 icon before the panel title to expand or collapse it.
- The header shows the current project directory name and path; click **Refresh** to re-read the current session's project directory and sync the title and tree. Expanded directories, the selected file, the hidden-file toggle, and the project directory are remembered across reloads and restarts.

### 2. Review Git changes with AI

- Open the **Git changes** tab in the sidebar to list modified, staged, and untracked files; click a file to view its unified diff with old/new line numbers and `+N −M` counts.
- Switch between working-tree and staged diffs; untracked files get a synthesized diff.
- Click **Explain**, **Review**, or **Generate tests** in the file or diff toolbar to send the current content to the host Agent, or click **Open in file** to jump to the source.
- Outside a Git repository or when `git` is unavailable, the app shows a notice and degrades gracefully without affecting other features.

### 3. AI assistant, one-click comments, and hand to Agent

- **Explain / Review / Generate tests**: select some lines in the file view (optional) and click a toolbar button, or open the **AI panel** on the right and ask a free-form question. Selected lines attach their line range and snippet as a reference to the host-session Agent turn.
- **One-click comments**: open a supported program or configuration file and click **一键加注释**; the host Agent directly adds concise Chinese comments without changing executable code, logic, or formatting. The app then re-reads the file and shows a line-level comparison. Markdown, plain text, plain JSON, `.env`, binary/image, and truncated files do not show this button.
- **Hand to Agent to execute**: click **Hand to Agent to execute** below an AI reply and the host Agent applies the suggestion to the current file; the app snapshots the file before the run and shows a line-level comparison (**Change after Agent run**) afterwards. You can return to the file view at any time and Git status refreshes.
- The host asks once for `agent: run` the first time you use an AI action; if AI buttons are unavailable, check that this permission is enabled in the plugin details.

### 4. Edit and save files

- First enable **Allow writing project files** in **Access settings**, then click **Edit** in the file toolbar.
- The line-numbered editor supports Tab indentation, `Ctrl/⌘+S` to save, and `Esc` to cancel; leaving with unsaved changes asks for confirmation.
- Saving uses an optimistic content-hash lock: if the file changed on disk, the save is rejected with a conflict notice, the draft is kept, and **Reload latest** is offered.
- This first release edits only untruncated UTF-8 plain text files (≤256 KB, ≤4,000 lines); saves preserve a UTF-8 BOM, CRLF/LF line endings, and file permissions.

### 5. Preview images, documents, and HTML

- Click PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, or TIFF images to see a preview with dimensions, size, and format; click the image to toggle between fit-to-window and actual size. Images over 20 MB show a notice.
- Open a `.pdf` or `.docx` file for a read-only preview in the workspace: PDF renders in the built-in viewer (`iframe`); DOCX is parsed locally into paragraphs, tables, and text (layout and images are ignored), and macros or scripts are never run; a single ZIP entry is inflated with a 32 MB output limit. Files over 20 MB are not loaded and show a notice.
- Open a `.html` or `.htm` file and click **Preview HTML** to render it in a sandboxed `iframe` on the right; page scripts and same-directory relative assets (CSS, JS, images, fonts, media) are supported. Click **Back to source** or **Exit preview** to return.
- The preview runs in an opaque-origin sandbox whose CSP blocks page-initiated network API requests (`fetch`/XHR/WebSocket) and form submission; explicitly referenced http/https resources still load, so only preview trusted HTML files.

### 6. Run scripts and ▶️ one-click project run

- First enable **Allow running local scripts** in **Access settings**.
- Opening a `.sh`, `.bash`, or `.zsh` file shows **Run Shell Script** (macOS / Linux); opening a `.bat` file shows **Run BAT** (Windows). The button is disabled with a platform hint when the system does not match.
- The **▶️** button to the right of the project name detects the launch command on load, directory switch, and **Refresh**; hover to see the command that will run:
  - **Node / Web**: reads `package.json` scripts in the order `dev` → `start` → `serve` → `develop` → `preview`, and picks npm / pnpm / yarn / bun from the lockfile.
  - **Python**: detects `manage.py` (`runserver`), `main.py`, `app.py`, and `run.py`, preferring the project's `.venv` / `venv` / `env` interpreter.
  - **Java**: Maven Spring Boot (`spring-boot:run`, preferring `mvnw` when present) or `exec-maven-plugin` with `<mainClass>` (`exec:java`); Gradle Spring Boot (`bootRun`) or the `application` plugin (`run`).
  - **Go / Rust / .NET**: `go.mod` → `go run .`; `Cargo.toml` → `cargo run`; `*.csproj` → `dotnet run`.
  - **Root launch scripts**: `start.sh` / `run.sh`, or `start.bat` / `run.bat` on Windows.
- Clicking ▶️ opens a system terminal window in the project root and runs the detected command (macOS Terminal; Linux tries common terminal emulators; Windows opens a new `cmd` window), keeps the window open after exit or errors, and shows `已启动：…` or the failure reason next to the button. When no project is recognized, the local lookup fails, or the switch is off, the button is disabled and hovering ▶️ explains why it cannot be clicked and what is needed to enable it.
- Only fixed command templates derived by the server from project manifests are executed; the page cannot pass an arbitrary command. Commands run project code with your user privileges, so only run trusted projects.

### 7. Export Markdown to PDF / Word

- Enable **允许保存导出文档** (Allow saving exported documents) in **Access settings** first (off by default; while off, export saving returns HTTP 403 `export_save_disabled`); then open a `.md` file to show **导出PDF格式** (Export PDF) and **导出Word格式** (Export Word) in the file toolbar. The new file is saved into the Downloads folder (`~/Downloads`). If the Downloads folder is unavailable, the export fails with an error instead of falling back to the home directory, and existing files are never overwritten.
- Existing files are never overwritten; a numbered suffix such as `name (1).pdf` is added on conflict.
- PDF pages are A4 page images (text is not selectable or searchable); Word output is an editable `.docx` file. Markdown files over 256 KB or 4,000 lines export only the loaded part with a notice.

### 8. Open another project directory

- Enable **Allow opening any directory** in **Access settings**, then click 📁 before the project name to open the directory picker.
- Browse subdirectories, click **↑ Up** to go to the parent directory, or type an absolute path and press Enter / click **Go**; click **Select current directory** to switch projects and update the title, path, and tree.
- While the switch is off, only the current session's project directory opens automatically. If the session has no project directory or `session: read` is off, enable the switch and enter the path manually.

### 9. Let the Agent call MCP tools

- The plugin declares a managed MCP server named `idetree` at `/mcp/idetree`. The host Agent can call eight read-only tools without opening the page: `idetree.tree`, `idetree.search`, `idetree.read_lines`, `idetree.outline`, `idetree.imports`, `idetree.call_graph`, `idetree.git_status`, and `idetree.git_diff`.
- The tools reuse the workbench's path validation and read-only logic: only files inside the current project root are accessible, `..` traversal and symlink escapes are rejected, and there are no tools for writing files, running scripts, or switching directories.
- `idetree.read_lines` uses 1-based inclusive line numbers and returns at most 400 lines per call, with `hasMore` / `truncated` when the range is shortened. `idetree.search` returns both filename hits and line-numbered text hits.
- The full tool contract and error codes are in the bundled Skill `skills/ide-tree-guide/SKILL.md`. These tools add no new data access scope and do not affect the four local access switches.

### 10. Zoom the whole workbench (MacBook)

- On a MacBook, press `Command +` (`⌘+`, or `⌘=` on some keyboards) to zoom the whole workbench in, `Command -` (`⌘-`) to zoom out, and `Command 0` (`⌘0`) to restore 100%.
- Zoom applies to the entire interface: the project tree, toolbar, code viewer, symbol outline, Git diff, and AI panel all scale together. It only changes the display scale and never modifies project files.
- Each step is 10%, within a 60%–200% range. The scale is remembered across refreshes and restarts. On Windows / Linux, use `Ctrl+` / `Ctrl-` / `Ctrl0`.

### 11. Show an ER diagram for a SQL file

- Open a `.sql` file and click **显示ER图** / **Show ER Diagram** in the file toolbar. The file view switches to an ER diagram generated locally from the current SQL text.
- The parser understands `CREATE TABLE`, columns, primary keys and foreign keys for MySQL/PostgreSQL/SQLite-style scripts. Unsupported statements are skipped and reported above the diagram.
- The diagram view supports zoom, drag, table details, refresh from disk, export to SVG/PNG, and returning to the source code.

### 12. Code call hierarchy

- Click **代码调用层次图** in the top toolbar (left of **Refresh**) to scan the current project and open a layered call graph in a dialog: every function appears once, layers grow upward with the entry point at the bottom, and curved arrows with arrowheads point upward/rightward from caller to callee.
- The scan is read-only and local: it detects function definitions and calls with language-agnostic heuristics, resolves calls against project symbols, and shows calls that cannot be matched as grey external nodes.
- The dialog opens in **File** mode: methods are folded into file nodes, cross-file edges are weighted by call count, and unmatched calls are folded into one grey external node. Click a file to drill into its methods plus one hop of callers/callees.
- Switch to **Method** mode for the full function-level graph, or **Focus** mode to see only one function with two levels of upstream/downstream calls; clicking any node in Focus mode makes it the new centre, and **Reset focus** returns to a representative entry point.
- Single-click a node to highlight its chain; double-click to open the file at the definition line. The toolbar also offers zoom, fit, and SVG/PNG export.
- Documentation and data files (`.md`, `.json`, `.yaml`, etc.) are skipped so code examples in docs do not become fake nodes.
- Large projects are bounded: at most 3000 files, 20 MB of source, 1500 nodes and 200 external nodes are analyzed, and the dialog reports what was skipped or truncated.

### 13. File call flow

- Open a file and click **调用流** right after the **生成测试** button in the file toolbar to expand the call flow panel below the toolbar; the button stays selected and switching to another file automatically shows that file's call flow panel, until **调用流** or the panel's **关闭** is clicked again.
- The panel lists other files that call the current file on the left, other files the current file calls on the right, and the current file in the centre; each file name is drawn as a box, and curved arrows between boxes show file-to-file calls (direct calls among all visible files are included).
- Every box can be dragged and the curved arrows are redrawn live; **刷新** rescans the project and **关闭** collapses the panel.
- Click any box (a press-to-release movement under 5 pixels counts as a click, dragging still moves the box) to expand a read-only file content preview directly below the call flow diagram: monospace text with syntax highlighting and line numbers, capped at 360 px high with its own scrollbar. The preview header shows the file path, size, line count and language, plus **在主视图打开** and **收起**. Clicking the current file box reuses the content already loaded in the main pane; other files are read through the local read-only `GET /api/file` endpoint, with notices for loading, read errors, binary/image/document files and truncated large files. The selected box is highlighted, clicking it again does not reload, switching the main file clears the selection and preview, and refreshing the call graph re-reads the selected file if it is still in the graph.
- It reuses the local read-only project call graph analysis (same source as **代码调用层次图**) and makes no network requests.

### 14. Rendered Markdown preview

- Opening a `.md` / `.markdown` file shows a **预览Markdown** button in the file toolbar (after **Edit** and before **导出PDF格式**). Clicking it switches the whole file view to a rendered reading view; the preview toolbar offers **返回源码**, the export buttons, and a **目录** toggle.
- Supports headings (h1–h6), paragraphs, bold / italic / strikethrough, inline code, fenced code blocks (language label, syntax highlighting, horizontal scroll, and a **复制** button), ordered / unordered / nested lists, task lists (read-only checkboxes), tables (horizontal scroll), blockquotes, horizontal rules, and YAML front matter (collapsed as a metadata block).
- A table of contents on the right lists h1–h4 headings; clicking one scrolls to it and highlights the heading, and the **目录** toolbar button shows or hides it. No TOC is shown when the document has no headings.
- Relative images are loaded from inside the project through the existing read-only `GET /api/image` route and fall back to a text placeholder on failure; `http(s)` external images are not loaded automatically (staying offline) and render as a `[图片：description]` placeholder link.
- `#anchor` links scroll to the matching heading; relative links such as `./other.md` or `../README.md` open the project file in the app; `http(s)` / `mailto` links open in a new window; links that escape the project root render as non-clickable text.
- Rendering happens entirely in the browser with no third-party libraries and no new server endpoints; large files keep the 256 KB / 4,000-line truncation and only render the loaded part. Switching files, entering edit mode, opening a Git diff / change comparison, or switching projects exits the preview; clicking **Refresh** keeps the preview and re-reads the latest content from disk.

## Button reference

| Location | Button / entry | Action | Requirement |
| --- | --- | --- | --- |
| Project header | 📁 | Open the directory picker and switch projects | **Allow opening any directory** on |
| Next to the project name | ▶️ | Detect the project type and launch it in a system terminal | Recognized manifest and **Allow running local scripts** on |
| Top right | Refresh / Show hidden files / Access settings | Re-read the directory and file / toggle hidden files / open access switches | None |
| Left tabs | Files / Git changes | Switch between the file tree and Git changes | None |
| Left search box | Search file names or content | Global search with jump to matched line | None |
| File toolbar | Edit | Edit and save the file | **Allow writing project files** on |
| File toolbar | 一键加注释 | Host Agent adds Chinese comments and shows a comparison | `agent: run` granted |
| File toolbar | Explain / Review / Generate tests / AI panel | Ask the host Agent to explain, review, generate tests, or answer freely | `agent: run` granted |
| File toolbar | Preview HTML / Back to source / Exit preview | Sandboxed HTML preview or return to source | Current file is `.html` / `.htm` |
| File toolbar | 预览Markdown / 返回源码 / 目录 | Render the Markdown reading view, return to source, or toggle the table of contents | Current file is `.md` / `.markdown` and not editing |
| File toolbar | 导出PDF格式 / 导出Word格式 | Export Markdown to PDF / Word in Downloads | Current file is `.md` |
| File toolbar | Run Shell Script / Run BAT | Run the current script in a system terminal | **Allow running local scripts** on and matching platform |
| Above the file view | 👀 Outline & references | Expand or collapse symbol outline and import references | None |

## FAQ

**Why don't I see my project directory after opening?**
The page uses the current session's project directory automatically. If the session has no project directory or `session: read` is off, enable **Allow opening any directory** in **Access settings**, then click 📁 and pick a directory or enter an absolute path in the page.

**Why are some buttons greyed out or not responding?**
- **▶️ one-click project run**: hover for the reason. The button is disabled when no supported project entry is recognized or **Allow running local scripts** is off.
- **Edit**: **Allow writing project files** is off.
- **Run BAT / Run Shell Script / ▶️**: **Allow running local scripts** is off, or the platform does not match (BAT is Windows-only; shell scripts run on macOS / Linux).
- **一键加注释 / Explain / Review / Generate tests**: `agent: run` is switched off or not granted in the plugin details.

**Which projects can one-click run launch, and what command will it run?**
It supports common Node / Web projects (npm/pnpm/yarn/bun scripts `dev`, `start`, `serve`, `develop`, `preview`), Python entry files, Maven/Gradle Java projects, Go, Rust, .NET, and root `start.sh` / `run.sh` (or `start.bat` / `run.bat` on Windows). Hover the ▶️ button to see the detected command; commands are built by the server from project manifests and the page cannot pass an arbitrary command.

**Does the plugin modify my files or upload my code automatically?**
No. The app makes no outbound network requests and sends no telemetry; it starts in read-only mode for browsing, search, previews, and Git diffs. Files are written, terminals are opened, or host Agent turns are started only after you enable the matching switch and explicitly click save / export / run / an AI action. See [Data & access](#data--access) for details.

**A file is truncated, garbled, or cannot be edited. What now?**
- Files are read up to 256 KB and 4,000 lines; larger files are truncated with a notice and are read-only.
- Text decoding supports UTF-8, GB18030, and UTF-16 with BOM; binary files show a placeholder.
- Editing and saving support only untruncated UTF-8 plain text and preserve the BOM, CRLF/LF line endings, and file permissions.

**Why can't I copy or search text in an exported PDF?**
The PDF is laid out on a canvas and embedded as page images, so its text is not selectable or searchable. Use **导出Word格式** to export an editable `.docx` when you need editable text. Exported files are always created in Downloads without overwriting an existing file with the same name. Exporting also requires **允许保存导出文档** (Allow saving exported documents) in **Access settings**; if `~/Downloads` is unavailable, the export fails with an error.

**Why does HTML preview restrict some requests?**
HTML preview runs in an opaque-origin sandbox whose CSP blocks page-initiated network API requests (`fetch`/XHR/WebSocket) and form submission; http/https external resources explicitly referenced by the page (CDN scripts, images, fonts) still load. Only preview trusted HTML files; pages or assets over 20 MB are refused.

**How do I reset the remembered directory, AI conversation, or access switches?**
These are kept in the plugin's own data directory (managed by MiniMax Code, not the project directory) in `state.json`, `ai-state.json`, and `preferences.json`. Delete the matching file to reset it: deleting `preferences.json` turns all local access switches back off.

**Which systems and client versions are supported?**
Verified on the MiniMax Code 3.1.27 desktop app on macOS (Apple silicon); requires MiniMax Code 3.1.20 or later. BAT execution on Windows and terminal launch on Linux depend on the corresponding desktop environment; see [Tested environment](#tested-environment).

## Recent updates

- **1.9.4**: added real-project call flow screenshots (`app.py` and `akshare_service.py` from `jjzhwebms`, `database.py` from `bdc-agents`) to the README demo section; no functional changes.
- **1.9.3**: added real UI demos to the top of the README (a call flow click-to-preview GIF, a Git review GIF, and a one-click project run screenshot); no functional changes.
- **1.9.2**: fixed valid `.docx` files larger than about 64 KB failing with `invalid_docx` (the EOCD scan now searches the last 64 KB from the end of the file); DOCX decompression now caps output at 32 MB to guard against high-compression-ratio ZIP payloads; `POST /api/export-save` is now gated behind a default-off **允许保存导出文档** switch (`allowExportSave`, returns 403 `export_save_disabled` while off), and an unavailable `~/Downloads` returns an error (`downloads_unavailable`) instead of falling back to the home directory.
- **1.9.1**: package metadata fix for the plugin marketplace: `.minimax-plugin/plugin.json` now lists 3 example queries (the submission guideline allows at most 3) and the version is bumped to 1.9.1; no functional changes.
- **1.9.0**: click-to-preview in the call flow panel — clicking any box (movement under 5 px counts as a click; dragging still repositions the box) expands a read-only preview of that file directly below the diagram, with syntax highlighting, line numbers and its own scroll area. The preview header offers **在主视图打开** and **收起**; the current file reuses the already loaded content while other files are read through the local read-only `/api/file` endpoint, with notices for loading, errors, binary/image/document files and truncated large files.
- **1.8.0**: added a rendered Markdown preview — `.md` / `.markdown` files get a **预览Markdown** button in the file toolbar that switches the whole file view to a rendered document with headings, emphasis, highlighted code blocks with copy, lists, task lists, tables, blockquotes, front matter, an h1–h4 table of contents with a toggle, local images, in-app relative links, and external links opened in a new window. It reuses the existing Markdown parser entirely in the browser with no third-party libraries and no new server endpoints, and **Refresh** keeps the preview while re-rendering the latest content.
- **1.7.0**: added a **调用流** (Call Flow) button after **生成测试** in the file toolbar; it opens a call flow panel below the toolbar with files that call the current file on the left, files the current file calls on the right, draggable file boxes, and curved arrows for file-to-file calls.
- **1.6.0**: added read-only PDF/DOCX preview (PDF renders in the built-in viewer, DOCX is parsed locally into paragraphs and tables; files over 20 MB are not loaded); changed the call hierarchy graph to grow bottom-up with the entry point at the bottom and arrows pointing from caller to callee.
- **1.5.0**: added a project-wide code call hierarchy graph in a dialog, with file/method/focus granularity, file drill-down, chain highlighting, code jumping and SVG/PNG export; added the read-only `idetree.call_graph` MCP tool.
- **1.4.1**: fixed the ER diagram colours — table boxes now use an explicit white background with black text in every theme, instead of theme variables that SVG presentation attributes could not resolve.
- **1.4.0**: added a local SQL ER diagram view for `.sql` files, with table/field/primary-key/foreign-key rendering, zoom, drag, field details, SVG/PNG export, refresh and return-to-code.
- **1.3.1**: added whole-workbench zoom: `⌘+` zooms in and `⌘-` zooms out on a MacBook, with `⌘0` restoring 100% (`Ctrl+` / `Ctrl-` / `Ctrl0` on Windows / Linux). Steps are 10% within a 60%–200% range, and the scale is persisted with the view state.
- **1.3.0**: added a managed MCP server (`idetree`) exposing seven read-only tools to the host Agent (directory listing, search, line-range reads, symbol outlines, imports, Git status, and diffs). The tools reuse the workbench's path boundary and read-only logic; the bundled Skill and bilingual docs were updated.
- **1.2.12**: added the bundled `ide-tree-guide` Skill so the host Agent can guide users through opening the workbench, browsing and searching code, Git and AI actions, and permission-gated editing or project runs.
- **1.2.11**: when the **▶️ one-click project run** button is disabled, its hover tooltip now explains why (no launch entry recognized, **Allow running local scripts** is off, run state lookup failed, and so on) and what condition enables it.
- **1.2.10**: added **▶️ one-click project run** next to the project name, auto-detecting Node/Web, Python, Java, Go, Rust, .NET, and root launch scripts and running them in a system terminal; added the Chinese usage guide and interface preview image.
- **1.2.9**: added Markdown export to PDF / Word and one-click Chinese comments for source files.
- **1.2.6–1.2.8**: added the 📁 directory picker, the 👀 outline toggle, and project title/path sync.

## Feature reference

- **Project tree and viewer**: lazily loaded directory tree on the left; click a directory to expand or collapse it and a file name to view its content with line numbers and syntax highlighting. The header title shows the current project directory name, and clicking **Refresh** after switching projects re-reads the current session's project directory and updates both the title and the tree. Toggle hidden files, refresh the tree and the open file, and restore the expanded directories, selected file, hidden-file toggle, and project directory after a reload or restart. The 📁 button before the project name opens a directory picker (requires **Allow opening any directory**; while off, clicking it explains how to enable the switch). The picker lists subdirectories, supports going up one level or navigating to a typed absolute path, and selecting a directory switches the current project and updates the header title, path, and tree.
- **Image preview**: clicking a common image file (PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, TIFF) shows the image directly on the right with dimensions, size, and format; click the image to toggle between fit-to-window and actual size. A notice is shown when loading fails or the image exceeds the 20 MB preview limit. SVG is editable text and still opens as source.
- **HTML preview**: opening a `.html` or `.htm` file shows a **Preview HTML** button in the top toolbar. Clicking it renders the page on the right in a sandboxed `iframe`, supporting page scripts and same-directory relative assets (CSS, JS, images, fonts, media; the main page fetches and inlines them, and nested local HTML iframes are inlined recursively). Click **Back to source** or the top **Exit preview** button to return to the source view. The preview runs in an opaque-origin sandbox and its CSP blocks network API requests (`fetch`/XHR/WebSocket) and form submission, so it cannot reach the editor API; relative link navigation inside the preview is intercepted with a notice. Pages or assets over 20 MB are refused. The button is not shown for non-HTML files, or in edit, Git diff, and change-comparison views.
- **Global search**: search file names and text content across the project (common dependency/build directories such as `.git` and `node_modules` are skipped; the hidden-file toggle applies). Clicking a result opens the file, scrolls to the matching line, and highlights it.
- **Symbol outline and import navigation**: extracts a symbol outline (functions, classes, methods, constants/variables, headings, etc.) for JavaScript/TypeScript, Python, Java/Kotlin/Groovy/C#, Go, Rust, and Markdown files; clicking a symbol scrolls the code view to it and highlights the line. Recognizes import/require/from references in JS/TS, Python, Java/Kotlin/Groovy, and Go, and relative paths or Python relative imports jump to the target file. Outlines and references use lightweight parsing for navigation only. Click the 👀 icon before **Outline & references** to expand or collapse the panel.
- **Direct editing and saving (opt-in, off by default)**: first enable **Allow writing project files** in the top **Access settings** dialog (while off, **Edit** is disabled and `POST /api/file` returns HTTP 403 `writes_disabled`). Once enabled, click **Edit** in the file toolbar to open a line-numbered editor with Tab indentation, `Ctrl/⌘+S` to save, and `Esc` to cancel; leaving with unsaved changes asks for confirmation. Saving uses an optimistic content-hash lock: if the file changed on disk, the save is rejected with a conflict notice, the draft is kept, and **Reload latest** is offered. Saves preserve a UTF-8 BOM, CRLF/LF line endings, and file permissions. The first release edits only untruncated UTF-8 plain text files (≤256 KB, ≤4,000 lines); GB18030/UTF-16, binary, or truncated files stay read-only.
- **Run BAT (Windows, opt-in, off by default)**: first enable **Allow running local scripts** in the top **Access settings** dialog (while off, `POST /api/run-bat` returns HTTP 403 `script_execution_disabled`). Opening a `.bat` file shows a **Run BAT** button in the toolbar above the content area. On Windows, clicking it launches the file through `cmd.exe` in a new console window (working directory is the file's folder; the window stays open after completion). The button is not shown for non-`.bat` files; on non-Windows systems it is disabled with a hint naming the current platform; while editing it is disabled until the file is saved and editing exits. BAT paths containing cmd special characters are refused.
- **Run shell script (macOS / Linux, opt-in, off by default)**: first enable **Allow running local scripts** in the top **Access settings** dialog (while off, `POST /api/run-shell` returns HTTP 403 `script_execution_disabled`). Opening a `.sh`, `.bash`, or `.zsh` file shows a **Run Shell Script** button in the toolbar above the content area. On macOS, clicking it runs the script in a new Terminal window (the interpreter is chosen from the shebang or extension among sh/bash/zsh, the working directory is the file's folder, and the exit code is shown before an interactive shell keeps the window open). On Linux it tries common terminal emulators in order (`gnome-terminal`, `konsole`, `xfce4-terminal`, `x-terminal-emulator`, `kitty`, `alacritty`, `xterm`) and needs a graphical desktop session. The button is not shown for non-shell files; on Windows it is disabled with a hint naming the current platform; while editing it is disabled until the file is saved and editing exits.
- **One-click project run (opt-in, off by default)**: the header shows a **▶️** button to the right of the project name whenever a project directory is open. On load, project switch, and **Refresh**, the local server inspects only project-root manifests to pick a fixed launch command: `package.json` scripts (`dev` → `start` → `serve` → `develop` → `preview`; npm/pnpm/yarn/bun chosen from the lockfile), Python entry files (`manage.py` → `runserver`, `main.py`, `app.py`, `run.py`, using the project's `.venv`/`venv`/`env` Python when present), Java (`pom.xml` with Spring Boot → `mvn spring-boot:run` or `./mvnw`, `exec-maven-plugin` with `<mainClass>` → `exec:java`; Gradle Spring Boot → `bootRun`, `application` plugin → `run`), Go (`go.mod` → `go run .`), Rust (`Cargo.toml` → `cargo run`), .NET (`*.csproj` → `dotnet run`), and root launch scripts (`start.sh`/`run.sh`, or `start.bat`/`run.bat` on Windows). Hovering the button shows the detected command; when no runnable project is recognized it is disabled with an explanation, and while **Allow running local scripts** is off it is disabled with a hint and `POST /api/run-project` returns HTTP 403 `script_execution_disabled`. Clicking it opens a system terminal window in the project root and runs the command (macOS Terminal via a temporary `.command` wrapper that runs the user's login shell so toolchain PATH settings load; Linux terminal emulators; Windows a new `cmd` window), keeping the window open after exit or errors and showing a success/error status next to the button. Only recognized command templates are executed; the page cannot pass an arbitrary command.
- **Rendered Markdown preview**: opening a `.md` / `.markdown` file shows a **预览Markdown** button in the file toolbar; clicking it switches the whole file view to a rendered reading view (with **返回源码**, the export buttons, and a **目录** toggle). It reuses the AST from `window.IdeTreeExport.parseMarkdown` and creates DOM nodes one by one, never writing raw Markdown into `innerHTML`; supported blocks are headings, paragraphs, emphasis/strikethrough, inline code, fenced code blocks (language label, syntax highlighting, copy button), lists and task lists, tables, blockquotes, horizontal rules, YAML front matter, a right-hand h1–h4 table of contents (click to scroll and highlight), local images (`GET /api/image`, placeholder on failure), and links (anchors scroll in-page, relative project paths open in the app, external links use `target="_blank"`, links escaping the root are not clickable). External images are never loaded automatically, keeping the offline guarantee; preview state is not persisted and exits on file switch, editing, diff, or project switch, while **Refresh** keeps it and re-renders the latest content.
- **Markdown export**: opening a `.md` file shows **导出PDF格式** (Export PDF) and **导出Word格式** (Export Word) buttons in the file toolbar. The page renders the Markdown to a paginated A4 PDF (canvas layout, pages embedded as JPEG images) or an OOXML `.docx` entirely with browser APIs and no third-party libraries, then saves the new file into the user's Downloads folder (`~/Downloads`) through the local `POST /api/export-save` route (requires enabling **允许保存导出文档** in **Access settings**, off by default; an unavailable Downloads folder returns an error instead of falling back to the home directory); existing files are never overwritten (a numbered suffix is added on conflict). Files larger than the 256 KB / 4,000-line read limit export only the loaded part with a notice. PDF text is rendered as page images and is not selectable or searchable.
- **Git changes view**: the **Git changes** sidebar tab lists modified, staged, and untracked files with status badges. Clicking a file shows its unified diff with old/new line numbers and `+N −M` counts; switch between working tree and staged diff, with synthesized diffs for untracked files. Send a diff to the AI (**Explain**, **Review**, **Generate tests**) or **Open in file**. Degrades gracefully with a notice outside a Git repository or when `git` is unavailable.
- **AI assistant and persistence**: run Explain, Review, or Generate tests on the current file, selected lines, a local change comparison, or a Git diff, or ask a free-form question. Selected lines attach their line range and snippet as a reference to a host-session Agent turn. The panel streams replies, supports stop / new conversation / open session, and renders tool-approval cards and questionnaires. The AI session (session ID and message history) is persisted in the plugin's own data directory and restored after a reload or reopen.
- **One-click comments**: program and configuration files (Java, Python, JavaScript/TypeScript, Kotlin, Groovy, C/C++, C#, Go, Rust, PHP, Ruby, Swift, shell, batch, YAML, properties, XML, HTML, Vue/Svelte, CSS/SCSS/Less, SQL, Dockerfile, Makefile, and JSONC) show a **一键加注释** button in the file toolbar. Clicking it starts one host Agent turn that directly edits the file to add concise Chinese comments at the file header and main/key positions using the language's legal comment syntax, without changing executable code, logic, or formatting; afterwards the app re-reads the file and shows the line-level comparison view, and the reply does not add a duplicate **Hand to Agent to execute** button. Markdown, plain text, plain JSON, `.env`, binary/image, and truncated files do not show the button.
- **Hand a suggestion to the Agent**: each AI reply offers **Hand to Agent to execute**, asking the host Agent to apply the suggestion to the current file. The app snapshots the target file before the run, re-reads it afterwards, and shows a line-level comparison (**Change after Agent run**); you can return to the file view at any time and the Git status refreshes.
- **Encoding and large files**: text decoding covers UTF-8, GB18030 (used by Chinese Windows `.bat`/`.cmd` and legacy text files), and UTF-16 with BOM; `.bat`/`.cmd` files get batch syntax highlighting. Binary files show a placeholder, files over 256 KB or 4,000 lines are truncated with a visible notice, and directory listings are capped at 5,000 entries.
- Follows the host light/dark theme and interface language, and adapts to narrow windows.

## Install and open

- **From the plugin marketplace** (once listed): install and enable **MiniMax-ide-tree**, then open it from the Mini Apps ("轻应用") page installed card, the `+` entry in a session's right-hand panel, or by `@` mention in the composer.
- **Manual install**: copy the whole package directory (including the hidden `.minimax-plugin` folder) into the MiniMax Code data directory under `plugins/minimax-ide-tree/` (by default `~/.minimax/plugins/minimax-ide-tree/`). Restart MiniMax Code, confirm the plugin is enabled, then open it as above.
- **From a package folder or ZIP**: hand it to the Agent to publish as a finished Mini App package.

When the page opens, it automatically uses the current session's project directory. To work on another directory, first turn on **Allow opening any directory** in the top **Access settings** dialog (off by default), then click the 📁 button before the project name and pick a directory (or enter an absolute path in the page). If the session has no project directory, or session reading is not permitted, the same switch and path entry apply.

## Permissions

- `session: read` — used only to read the current session's project directory path. It is requested once by the host when the page first loads and can be enabled or disabled per permission in the plugin details.
- `agent: run` — used by the AI assistant to start Agent turns through the host Agent API, and by **一键加注释** / **Hand to Agent to execute** to ask the host Agent to add comments or apply a suggestion to a file. The host asks once when you first trigger an AI action; it can be enabled or disabled per permission in the plugin details. The host Agent's own reads, edits, and commands are still approved by the host per request.
- If `session: read` is off, the app still works after enabling **Allow opening any directory** in **Access settings** and entering a directory path manually on the page. If `agent: run` is off, browsing, search, export, and (when enabled) editing still work; only the AI assistant, **一键加注释**, and **Hand to Agent to execute** are unavailable.

## Local access switches

Non-read-only host operations are disabled by default. The top **Access settings** dialog shows four switches; changing one stores it in `preferences.json` in the plugin's own data directory, and the Node service enforces it on the matching route, returning HTTP 403 while the switch is off:

- **Allow writing project files** (`allowFileWrites`, default off): enables the **Edit** button and `POST /api/file`. While off, `POST /api/file` returns 403 `writes_disabled` and project files are never modified.
- **Allow saving exported documents** (`allowExportSave`, default off): enables saving documents generated by **导出PDF格式** / **导出Word格式** to the Downloads folder through `POST /api/export-save`. While off, the route returns 403 `export_save_disabled` and writes nothing. When the Downloads folder (`~/Downloads`) is unavailable (not a directory or cannot be created), the route returns 500 `downloads_unavailable` and never falls back to writing into the home directory.
- **Allow running local scripts** (`allowScriptExecution`, default off): enables **Run BAT**, **Run Shell Script**, and the header **▶️** one-click project run (`POST /api/run-bat`, `POST /api/run-shell`, `POST /api/run-project`). While off, all three routes return 403 `script_execution_disabled` and no process or terminal is started.
- **Allow opening any directory** (`allowCustomRoot`, default off): enables the 📁 directory picker (`GET /api/dirs`) and choosing a directory other than the current session's project directory through `POST /api/root`. While off, both routes return 403 `custom_root_disabled`, and the only accepted root is the current session's project directory: the server verifies the path against the session's `workspaceDir` returned by the host session API (`session: read`). Any other path, or a request without that verification, returns 403 `custom_root_disabled`.

With all four switches off (the default), the app is read-only for project files: it browses, searches, previews images and sandboxed HTML, and shows read-only Git diffs of the current session's project directory without writing project files or starting host processes. Markdown export requires its own **Allow saving exported documents** switch and then only creates a new document in the Downloads folder (it never edits project files and does not require **Allow writing project files**). Every `/api/*` route also rejects non-loopback `Host` headers and cross-origin `Origin` headers with 403 `forbidden_origin`.

## Tested environment

- MiniMax Code 3.1.27 desktop app on macOS (Apple silicon).
- Requires MiniMax Code 3.1.20 or later (`engines.mcode` in `miniapp/miniapp.json`).
- The MCP endpoint is covered by `node --test tests/server.test.mjs` (initialize, tool list for all eight tools, search and line reads, tree/outline/imports, the call-graph route and caching, Git status/diffs, and error codes for no root, path traversal, and symlink escapes). Tool discovery and calls from inside the host client have not yet been verified.
- Client acceptance on the tested version covered (over 1.2.3–1.2.9; from 1.2.5 the write and script features require enabling their switch first): automatic loading of the current project tree, nested directory expansion and collapse, file selection with highlighted content and line numbers, binary-file placeholder, hidden-file toggle, state restore after reload, global search with line-jump highlight, symbol outline navigation and import jumping, opening a GBK-encoded `.bat` file as text, image preview, Git status plus working-tree/staged/untracked diffs, direct editing and `Ctrl/⌘+S` save, conflict keeping the draft after an external change, AI session restore after reload, **Hand to Agent to execute** showing the resulting comparison, **Run BAT** shown only for `.bat` files and disabled with a hint on non-Windows platforms, **Run Shell Script** shown only for shell scripts, **Preview HTML** shown only for HTML files and rendering pages with relative assets in the sandbox, and clean browser console and network logs (no errors, no failed requests). Actually launching a BAT through `cmd.exe` on Windows needs to be verified on a Windows host; terminal emulator launch on Linux needs to be verified in the corresponding desktop environment. Version 1.2.5's default-off **Access settings** dialog was checked on the same client (all switches off by default, **Edit** disabled until **Allow writing project files** is enabled, then disabled again when turned off), and the server-side 403 behavior is covered by `node --test tests/server.test.mjs` (file writes, script execution, and custom root switching return HTTP 403 in the default read-only mode; file writes succeed after the switch is enabled). The 1.2.6–1.2.8 header title/path sync, 📁 directory picker, and 👀 outline toggle were checked on the same client: the header title shows the project directory name and **Refresh** syncs the current session's project, with the 📁 button before the project name; with **Allow opening any directory** on, the picker browses subdirectories, goes up one level, navigates to a typed absolute path, and switches the project, while with the switch off it shows the gate notice and links to **Access settings**; clicking 👀 collapses and expands **Outline & references**, with clean browser console and network logs. `node --test tests/server.test.mjs` also covers `GET /api/dirs` returning 403 by default and listing subdirectories plus switching to a custom root after the switch is enabled. Version 1.2.9 was checked on the same client: the **导出PDF格式** / **导出Word格式** buttons appear only for Markdown files, save `README.pdf` (9 pages, first page visually checked for headings, bold, inline code, links, and Chinese text) and `README.docx` (valid OOXML archive with readable Chinese content) into `~/Downloads` without overwriting existing files, and the **一键加注释** button appears for a temporary Python file, calls the host Agent to add concise Chinese comments while leaving executable code unchanged, and opens the comparison view; Markdown export on a large truncated file and `.docx` rendering in Microsoft Word were not separately verified. Version 1.2.10 was checked on the same client: at the workspace root without a recognized manifest the **▶️** button is disabled with an explanation tooltip; after switching to a temporary Node fixture (`package.json` `dev` script) the button is enabled with the detected command, clicking it shows `已启动：npm run dev` and opens a macOS Terminal window in the project root that runs `npm run dev`, prints the script output and `[Process exited with code 0]`, and stays open at the project directory prompt with no suspended jobs; switching back restores the disabled state. `node --test tests/server.test.mjs` covers Node/Python/Java/Go/root-script detection, the unrecognized/no-root states, and the default HTTP 403 for `POST /api/run-project`. Actual Python/Java/Go project launches and Windows/Linux terminal launch were not separately verified. Version 1.2.11 was checked on the same client: with no launch entry, hovering ▶️ shows the unrecognized reason and supported manifest list; on a temporary Node fixture with **Allow running local scripts** off, hovering shows why it cannot be clicked and where to enable it, and turning the switch back on restores the clickable button with the detected command. Version 1.2.12 adds the bundled `skills/ide-tree-guide/SKILL.md` Skill and passes the community repository `npm run check` and `npm run validate` checks (Skill frontmatter, manifest reference, and package layout).

- Version 1.8.0's rendered Markdown preview was checked on the same client: `.md` files show **预览Markdown** alongside the export buttons; previewing the Chinese/English READMEs renders headings, paragraphs, bold text, inline code, the local image (`docs/preview.png` loads correctly), blockquotes, tables, and code blocks; the right-hand TOC lists h1–h4 headings, clicking **Data & access** scrolls smoothly to that section and highlights it, and the toolbar **目录** button hides and restores the TOC; **Refresh** keeps the preview and re-renders it, and **返回源码** returns to the source view. A temporary Markdown fixture further verified the YAML front matter block, heading anchor de-duplication (a repeated heading gets `md-代码块-2`), `js` code block highlighting and copy button, where clicking **复制** switches the button to **已复制** for 1.5 seconds and the system clipboard (`pbpaste`) matched the code block exactly; nested lists, read-only task list checkboxes, and table column alignment; clicking the in-page anchor **跳到页面底部** scrolled to **底部章节** (heading got `is-target` highlight, the TOC item **底部章节** became active, and the URL hash stayed unchanged); a relative link opening `README.md` in the app (exiting preview), external links with `target="_blank"`, external images shown as placeholders without loading, and inline `<script>` not executing; out-of-root link rejection, front matter, and anchor parsing are covered by `node --test tests/markdown-preview.test.mjs`, and the full `node --test tests/*.test.mjs` passes. The light theme was tested with `data-theme="light"` and visually checked in a screenshot: white background, `#171717` text, `#fafafa` code/TOC/quote surfaces, and blue links all render correctly. Because the Electron panel viewport cannot be resized directly by the Agent, the narrow layout was verified by loading the real app in a same-origin 800px iframe: the media query matched, `.md-preview-body` became `column-reverse`, the TOC moved above the document (full width, `max-height` about 28vh, zero left border, 1px bottom border), the document padding became 18px, and the **目录** button hid and restored the TOC. The browser console and network logs showed no errors or failed requests.

## Data & access

- **Files read**: directory listings and file contents inside the selected project directory only. The rendered Markdown preview reuses the already-loaded Markdown text and reads relative images through the existing read-only `GET /api/image` route (path validated against the root, supported image formats only, 20 MB each); external images and links are never fetched automatically. Reads are confined to the selected root (paths are resolved and validated against the root), capped at 256 KB per file, 4,000 lines, and 5,000 entries per directory; image previews also validate the path against the root and only read supported image formats up to 20 MB each. Read-only PDF/DOCX preview reads documents inside the project root through the local `GET /api/document` route (path validated against the root; PDF returns raw `application/pdf` bytes, DOCX parses only paragraphs, tables, and text from `word/document.xml` and returns an escaped HTML fragment, with a 32 MB cap on the inflated entry; 20 MB per file). HTML preview reads the page and same-directory relative assets through the local read-only `/preview/…` route and inlines them into a sandboxed `srcdoc` (restricted MIME types by extension, 20 MB per file, at most 200 inlined assets and 25 MB total) and only accepts paths inside the project root. Global search also stays inside the selected root (it does not follow symbolic links, skips dependency/build directories, reads at most 512 KB per file for content matches, and caps scanned files and total bytes). When **Allow opening any directory** is on, the directory picker reads subdirectory names through the read-only `GET /api/dirs` route (directories only, hidden directories skipped, at most 500 entries per listing; starts from the current project directory or the user's home directory when no path is given).
- **Files written**:
  - Project files (opt-in, off by default): written only after **Allow writing project files** is enabled in **Access settings** and you explicitly save in the editor (or trigger the save shortcut); the currently open file is written. Before saving, the app verifies the path stays inside the root and the file is untruncated UTF-8 text, and uses a sha256 `contentHash` optimistic lock (a conflict returns 409, keeps the draft, and never overwrites external changes). Writes are atomic (temporary file + rename) and preserve a UTF-8 BOM, CRLF line endings, and file permissions. The app never modifies other project files on its own.
  - Exported documents (user action): clicking **导出PDF格式** or **导出Word格式** on a Markdown file sends the generated PDF or DOCX bytes from the page to the local `POST /api/export-save` route, which creates a new file in the user's Downloads directory (`~/Downloads`) only after **Allow saving exported documents** is enabled (default off; while off the route returns 403 `export_save_disabled`). If Downloads is unavailable, the route returns an error (`downloads_unavailable`) instead of falling back to the home directory. Existing files are never overwritten — a numbered suffix such as `name (1).pdf` is used on conflict — and the base name is sanitized to exclude path separators and control characters. The route is bounded to 48 MB per document and is only triggered by the explicit export button click.
  - Plugin-owned state: `state.json` (selected project directory, expanded directories, selected file, hidden-file toggle, UI zoom scale), `ai-state.json` (AI session ID and bounded message history, up to 200 messages of 20,000 characters each), and `preferences.json` (the four local access switches, all defaulting to off) in this Mini App's own data directory (`context.dataDir`), written atomically. No other content in the project directory is modified or deleted.
- **Network**: none. The app makes no outbound network requests, contacts no external hosts, and sends no telemetry; all data stays on the local machine.
- **Processes**: the bundled Node service (`miniapp/node/server.mjs`) started by MiniMax Code, plus read-only invocations of the local `git` binary when viewing Git changes or diffs (`git status`, `git diff`, `git ls-files`, and similar read-only subcommands). Calls use `execFile` with direct arguments (no shell), keep paths isolated with `--`, and bound output size. Local script execution is disabled by default (see [Local access switches](#local-access-switches)); while **Allow running local scripts** is off, `POST /api/run-bat`, `POST /api/run-shell`, and `POST /api/run-project` return HTTP 403 `script_execution_disabled` and no process or terminal is started. `GET /api/run-project` is read-only detection: it only reads root-level manifests and file names inside the selected project root to choose a fixed launch command. Once the switch is enabled, on Windows, and only when you click **Run BAT** on a `.bat` file, the app starts that file through `cmd.exe` in a new console window (working directory is the file's folder). On macOS, clicking **Run Shell Script** on a `.sh`/`.bash`/`.zsh` file writes a one-time `.command` wrapper script in the system temp directory (cleaned up after about five minutes) and opens it through the system Terminal in a new window; on Linux it tries installed terminal emulators (`gnome-terminal`, `konsole`, `xfce4-terminal`, `x-terminal-emulator`, `kitty`, `alacritty`, `xterm`) and requires a graphical desktop session. Clicking the header **▶️** button runs the server-detected project command through the same terminal paths (macOS/Linux temporary `.command` wrapper in the project root using the user's login shell; Windows new `cmd` window), reusing the existing `.bat`/`.sh` launch path for root launch scripts; arguments containing cmd special characters are refused on Windows. The page cannot supply a command and detection only uses fixed templates derived from the project manifests. Commands run project code with your user privileges, so enable the switch and run only trusted projects. The app never runs scripts automatically and does not run a script type on unsupported platforms. Outside a Git repo or without `git`, the Git view degrades gracefully.
- **Agent access**: only when you click an AI action, send a question, click **一键加注释**, or click **Hand to Agent to execute** does the app start one Agent turn through the host `window.miniapp.agent` API in the current chat session. Prompts include the project root, relative file path, and (when relevant) the selected line range and snippet or a diff summary. **一键加注释** asks the host Agent to edit the target file directly to add Chinese comments (the Agent's edit runs through its own approval flow), and **Hand to Agent to execute** forwards the requested change to the host Agent; the app does not apply AI patches itself and only re-reads the target file to show a local comparison afterwards. The app itself calls no external model API, stores no credentials, and does not read conversation content (it only uses the `workspaceDir` returned by `window.miniapp.session.get()`). From 1.3.0, the host Agent can also use the managed MCP tools to read directories, line ranges, symbols/imports, and Git status/diffs inside the same project root; these tools are read-only and add no write or execution capability.
- **HTML preview isolation**: the main page fetches the HTML and its local assets through the read-only `/preview/` route and inlines them, then hands the document to an `iframe` with `sandbox="allow-scripts allow-modals allow-popups"` (without `allow-same-origin`) via `srcdoc`. It runs in an opaque origin, so it cannot read or modify the editor DOM or storage, or call `/api/*`. The inlined document carries a CSP that blocks script-initiated network requests (`connect-src 'none'`, i.e. `fetch`/XHR/WebSocket and similar) and form submission (`form-action 'none'`), and disallows `<object>` embedding; external http/https resources explicitly referenced by the page (CDN scripts, images, fonts, external iframes) can still load. Preview only trusted HTML files.
- **Device access**: no microphone, camera, notifications, or host navigation access.
- **State location**: the plugin's own data directory managed by MiniMax Code, not the project directory. Deleting `state.json` / `ai-state.json` / `preferences.json` resets the remembered view state, AI session, and access switches (all switches return to off).

## Package layout

```text
minimax-ide-tree/
├── .minimax-plugin/
│   └── plugin.json        # plugin manifest (name, version, icon, metadata, MCP declaration)
├── servers.mcp.json       # managed MCP server declaration (streamable-http)
├── package.json           # Mini App declaration entry (mcode.miniApp)
├── icon.png
├── README.md
├── README.zh-CN.md
├── LICENSE
├── docs/
│   └── preview.png        # usage guide preview image (synthetic demo project)
├── skills/
│   └── ide-tree-guide/
│       └── SKILL.md       # bundled Skill: Agent usage guide
├── miniapp/
│   ├── miniapp.json       # Mini App declaration (surface, permissions, engines)
│   ├── client/            # page payload: index.html, app.css, app.js, call-graph.js, command-palette.js, er-diagram.js, export.js, markdown-preview.js, tabs.js
│   └── node/              # Node runtime payload: server.mjs, call-graph.mjs, document-preview.mjs
└── tests/
    └── *.test.mjs         # server.test.mjs default read-only checks plus markdown-preview / er-diagram / call-graph unit tests
```

The package has no third-party runtime dependencies and uses Node built-in modules and browser APIs only.

## License

MIT — see [LICENSE](LICENSE).
