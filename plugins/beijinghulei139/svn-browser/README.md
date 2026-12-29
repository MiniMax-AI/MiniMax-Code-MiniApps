# SVN Repository Browser

A read-only Subversion browser that runs inside MiniMax Code: enter a repository URL, username and password, then browse remote directories and read file contents without checking out a working copy. Every repository you connect to is saved locally so you can reopen it with one click.

English | [简体中文](README.zh-CN.md)

![Eye-care themes demo: switching through the eight themes on the workspace — 深空黑, 云白, 星灰, 同温层蓝, 极光绿, 曙光金, 霞光橙 and 银河紫](docs/demo-themes.gif)

| Connection page with a saved repository | The 护眼模式 · 配色 menu |
| --- | --- |
| ![Connection page in the 云白 theme with a saved repository card and the connection form](docs/preview.png) | ![护眼模式 · 配色 menu open over the 银河紫 theme, showing eight color swatches](docs/themes.png) |

![Workspace in the 曙光金 theme: directory listing, BUILDING file preview and recent commit history](docs/workspace.png)

## What it does

- **Connection form** — enter the repository URL, username and password, with an optional **Ignore HTTPS certificate errors** checkbox for intranet servers with self-signed certificates. Public repositories can leave the username and password empty. `http`, `https`, `svn`, `svn+ssh` and `file` URLs are accepted.
- **Saved repositories** — each successful connection is saved automatically to the plugin's private `context.dataDir` (`connections.json`, with the password encrypted using AES-256-GCM and a per-install key in `secret.key`). The connection screen lists the saved repositories; click one to reconnect directly without typing the password again, or delete it with a two-step confirmation on the trash button. Reconnecting the same URL and username updates the existing entry instead of adding a duplicate. The page calls later routes with an opaque `profileId`; the API never returns the password or its ciphertext.
- **Directory browsing** — the root and connected URL are shown together with the latest revision (`HEAD rNNN`). Directories are listed before files, with size, last-changed time and author. Click a folder to enter it; use the breadcrumb or **上一级** (Up) to go back.
- **Current directory URL with copy button** — the directory pane shows the full address from the connected URL down to the current directory (for example `svn://host/repos/project/trunk/docs`) and a copy icon that writes it to the clipboard, with a brief “已复制目录地址” confirmation; the address updates on every navigation.
- **File preview** — click a file to read it at `HEAD`. Text is shown in a monospace viewer; UTF-8 is decoded first and GB18030 is used as a fallback, so older Chinese-encoded files still render. Common images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.ico`) are shown inline up to 2 MB. Files over 4 MB are truncated with a visible notice, and binary files show their size instead of content.
- **Recent commits** — the last 20 commits of the current path are listed below the panes with revision, author, time and message.
- **Readable errors** — authentication failures, unreachable hosts, untrusted certificates, missing paths and 403 responses are mapped to short Chinese messages instead of raw svn stderr.
- **Theme and layout** — follows the system light/dark preference and offers 8 eye-care themes in the header **护眼模式 · 配色** (Eye-care themes) menu, named after NIO paint colors: **深空黑** (Deep Space Black, dark), **云白** (Cloud White), **星灰** (Star Grey), **同温层蓝** (Stratosphere Blue), **极光绿** (Aurora Green), **曙光金** (Dawn Gold), **霞光橙** (Glow Orange) and **银河紫** (Galaxy Purple). Each entry shows a color swatch and short description; the selected theme is stored in `localStorage` and restored on reload. The palette values are designed from the NIO color names and are not official NIO values. Below 960 px the two panes stack into one column.

The interface text is Simplified Chinese only. The app is read-only: it never commits, updates or modifies a repository. The password is passed to the local Node runtime over the loopback page route and forwarded to `svn` through stdin (`--password-from-stdin`) with `--no-auth-cache`; it is never written to logs, never echoed back in responses, and never placed on the `svn` command line. On disk it exists only as AES-256-GCM ciphertext in `connections.json`, with the key in `secret.key` (mode 600) in the same plugin data directory; the page keeps only the last URL, username and certificate checkbox in `localStorage`.

## Requirements

- MiniMax Code **3.1.2 or later** (the manifest declares `surface.window`).
- A local `svn` command-line client **1.10 or newer** (`--password-from-stdin` was added in 1.10). On macOS install it with `brew install subversion`; on Windows install Subversion or TortoiseSVN with command-line tools. The runtime looks for `svn` on `PATH`, then `/opt/homebrew/bin/svn`, `/usr/local/bin/svn`, `/usr/bin/svn` and the default TortoiseSVN/Subversion install paths; set the `SVN_BINARY` environment variable to point at a specific executable.
- No other dependency: the Node entry uses only Node.js built-ins (`node:http`, `node:child_process`, `node:fs`, `node:crypto`).

## Install and open

1. Install the plugin package in MiniMax Code (local install or community plugin list), then open **SVN 仓库浏览器** from the plugin list or ask the Agent, for example “打开 SVN 仓库浏览器”.
2. Fill in the repository URL, username and password, then click **连接仓库**. On success the repository is saved to the saved list and the workspace shows the repository root and `HEAD` revision.
3. Click a folder to enter it, click a file to preview it, use the copy icon beside the directory pane's address to copy the current directory URL, and use **刷新** to re-read the current directory; **切换仓库** returns to the connection screen with the saved list.
4. Next time, click a saved repository card to reconnect directly. Deleting a saved repository requires a second click on its trash button within 3 seconds.

The package ships ready-to-run files under `miniapp/`; installing and running needs no build step.

## Tested environment

- **MiniMax Code 3.1.30 on macOS 27.3.1 (arm64)**, with Subversion 1.14.5 (`/opt/homebrew/bin/svn`).
- **Client acceptance in the app**: the page renders the connection form and the saved-repositories list; connecting to a public HTTPS repository (`https://svn.apache.org/repos/asf/abdera/java`, `HEAD r1942898`) lists directories, enters a subdirectory, previews `README` text in the file preview, shows 20 commit entries, and maps a missing path to the message “该路径在仓库中不存在”. After **切换仓库**, the repository appears under 已保存的仓库 and clicking its card reconnects and reloads the directory and commit list; the trash button arms on the first click and removes the entry on the second. Entering `trunk` updates the directory address to `https://svn.apache.org/repos/asf/abdera/java/trunk`; the copy icon switches to a check mark and shows “已复制目录地址”. Dark and light themes were checked; a live repository with username and password authentication was connected from the page. The eye-care menu was opened and all eight NIO-named themes plus **跟随系统** were selected in turn; for each theme the theme attribute, computed background/surface/text colors, button label, selected menu entry, toast message and `localStorage` value were verified, and reloading restored the last choice. The workspace table, selected row, code preview and commit list were inspected in several themes, the menu was checked to fit all entries without scrolling at 1280×720, and Esc/arrow-key menu controls were exercised.
- **Automated API checks** (`node dev/verify.mjs`, 40/40 passed including the static theme checks for the eight eye-care styles, theme names, menu mount points and menu title): a local `file://` fixture created with `svnadmin` (listing, Chinese file names, text content, log); automatic saving on connect, `profileId`-only reads, duplicate suppression, `PROFILE_NOT_FOUND` for unknown ids, and no password or ciphertext in API responses; a local `svnserve` repository requiring a password (correct credentials, wrong password → `AUTH_FAILED`, anonymous access → `AUTH_FAILED`, wrong-password attempt does not overwrite the saved password); the saved `connections.json` contains no plaintext password and `secret.key` is mode 600; a public HTTPS repository; rejection of path traversal (`..`), unsupported URL schemes and invalid revision numbers; and after restarting the Node entry against the same `dataDir`, saved repositories are still listed and the encrypted password still decrypts for reads, while deleting an entry makes its `profileId` invalid.
- **Not verified**: the error branch when no `svn` executable exists at all; repositories using client certificates; `svn+ssh` URLs; images and binary files on a real repository; the single-column layout below 720 px was checked statically in CSS only; the clipboard contents after clicking the copy icon could not be read back by the test browser (clipboard read permission denied), so only the write call, the button state and the confirmation message were observed.

## Data & access

- **Processes spawned**: the local `svn` executable, for `info --xml`, `list --xml`, `cat` and `log --xml`, always with `--non-interactive --no-auth-cache`. The password, when given, is written to the child process's stdin and is never placed on the command line. Each call times out after 30 seconds; running child processes are killed on shutdown.
- **Network**: the process only contacts the Subversion server(s) referenced by the repository URL the user enters (plus anything Subversion itself resolves for that URL, such as a redirect target). `svn` also reads the user's local Subversion configuration (`~/.subversion` on macOS/Linux, `%APPDATA%\Subversion` on Windows); the plugin writes nothing there and disables auth caching for its own calls.
- **Files read/written**: the Node entry reads its own package files under `miniapp/client` to serve the page. It reads and writes `connections.json` and `secret.key` in `context.dataDir` (created if missing): `connections.json` holds saved repository ids, names, URLs, usernames, certificate flags and timestamps, plus the AES-256-GCM encrypted password; `secret.key` holds the 32-byte encryption key (mode 600). Writes go to a temporary file and are renamed into place. No other user files are read or written.
- **Page storage**: `localStorage` key `svn-browser:view.v1` holds the last repository URL, username and certificate checkbox state; `svn-browser:theme.v1` holds the chosen eye-care theme id (removed when following the system). Saved repositories and the decrypted password stay in the Node process; the page never receives the password, only a `hasPassword` flag.
- **Agent / sessions / tools / devices**: none. The plugin does not declare or use `permissions`, does not run Agent turns, does not read conversations, does not call tools or Connectors, does not use the microphone, camera or notifications, and does not read Host navigation state.

## Files

- `.minimax-plugin/plugin.json` — plugin manifest (name `svn-browser`, category `Code`).
- `package.json` — Mini App declaration.
- `miniapp/miniapp.json` — payload roots, Node entry, page route `/dashboard`.
- `miniapp/node/server.mjs` — Node entry: page routes, the SVN read operations (`/api/test`, `/api/list`, `/api/file`, `/api/log`) and the saved-repository routes (`GET /api/connections`, `POST /api/connections/delete`), plus the encrypted connection store.
- `miniapp/client/index.html`, `app.css`, `app.js` — the page.
- `docs/preview.png`, `docs/workspace.png`, `docs/themes.png`, `docs/demo-themes.gif` — screenshots and theme-switching demo used in this README (captured with a public test repository).
- `catalog.json` — community catalog entry.
