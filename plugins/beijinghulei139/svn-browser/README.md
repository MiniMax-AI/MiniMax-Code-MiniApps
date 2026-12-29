# SVN Repository Browser

A read-only Subversion browser that runs inside MiniMax Code: enter a repository URL, username and password, then browse remote directories and read file contents without checking out a working copy.

English | [简体中文](README.zh-CN.md)

## What it does

- **Connection form** — enter the repository URL, username and password, with an optional **Ignore HTTPS certificate errors** checkbox for intranet servers with self-signed certificates. Public repositories can leave the username and password empty. `http`, `https`, `svn`, `svn+ssh` and `file` URLs are accepted.
- **Directory browsing** — the root and connected URL are shown together with the latest revision (`HEAD rNNN`). Directories are listed before files, with size, last-changed time and author. Click a folder to enter it; use the breadcrumb or **上一级** (Up) to go back.
- **File preview** — click a file to read it at `HEAD`. Text is shown in a monospace viewer; UTF-8 is decoded first and GB18030 is used as a fallback, so older Chinese-encoded files still render. Common images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.ico`) are shown inline up to 2 MB. Files over 4 MB are truncated with a visible notice, and binary files show their size instead of content.
- **Recent commits** — the last 20 commits of the current path are listed below the panes with revision, author, time and message.
- **Readable errors** — authentication failures, unreachable hosts, untrusted certificates, missing paths and 403 responses are mapped to short Chinese messages instead of raw svn stderr.
- **Theme and layout** — follows the system light/dark preference; below 960 px the two panes stack into one column.
- **Credentials stay in memory** — the password is sent to the local Node runtime over the loopback page route and passed to `svn` through stdin (`--password-from-stdin`) with `--no-auth-cache`. It is never written to disk, logged or echoed back. Only the repository URL, username and certificate checkbox are remembered in page `localStorage`.

The interface text is Simplified Chinese only. The app is read-only: it never commits, updates or modifies a repository.

## Requirements

- MiniMax Code **3.1.2 or later** (the manifest declares `surface.window`).
- A local `svn` command-line client **1.10 or newer** (`--password-from-stdin` was added in 1.10). On macOS install it with `brew install subversion`; on Windows install Subversion or TortoiseSVN with command-line tools. The runtime looks for `svn` on `PATH`, then `/opt/homebrew/bin/svn`, `/usr/local/bin/svn`, `/usr/bin/svn` and the default TortoiseSVN/Subversion install paths; set the `SVN_BINARY` environment variable to point at a specific executable.
- No other dependency: the Node entry uses only Node.js built-ins (`node:http`, `node:child_process`, `node:fs`).

## Install and open

1. Install the plugin package in MiniMax Code (local install or community plugin list), then open **SVN 仓库浏览器** from the plugin list or ask the Agent, for example “打开 SVN 仓库浏览器”.
2. Fill in the repository URL, username and password, then click **连接仓库**. On success the workspace shows the repository root and `HEAD` revision.
3. Click a folder to enter it, click a file to preview it, and use **刷新** to re-read the current directory; **切换仓库** returns to the connection form.
4. Because the password is never stored, reopening or restarting the Mini App asks for the password again; the address and username are prefilled.

The package ships ready-to-run files under `miniapp/`; installing and running needs no build step.

## Tested environment

- **MiniMax Code 3.1.30 on macOS 27.3.1 (arm64)**, with Subversion 1.14.5 (`/opt/homebrew/bin/svn`).
- **Client acceptance in the app**: the page renders the connection form, connects to a public HTTPS repository (`https://svn.apache.org/repos/asf/abdera/java`, `HEAD r1942898`), lists directories, enters a subdirectory, previews `README` text in the file preview, shows 20 commit entries, and maps a missing path to the message “该路径在仓库中不存在”. Dark and light themes were checked; a live repository with username and password authentication was connected from the page.
- **Automated API checks** (`node dev/verify.mjs`, 18/18 passed): a local `file://` fixture created with `svnadmin` (listing, Chinese file names, text content, log); a local `svnserve` repository requiring a password (correct credentials, wrong password → `AUTH_FAILED`, anonymous access → `AUTH_FAILED`); a public HTTPS repository; and rejection of path traversal (`..`), unsupported URL schemes and invalid revision numbers.
- **Not verified**: the error branch when no `svn` executable exists at all; repositories using client certificates; the single-column layout below 720 px was only checked statically (CSS), not in a narrow window; images and binary files were not exercised on a real repository; `file://` URLs were exercised, but `svn+ssh` URLs were not.

## Data & access

- **Processes spawned**: the local `svn` executable, for `info --xml`, `list --xml`, `cat` and `log --xml`, always with `--non-interactive --no-auth-cache`. The password, when given, is written to the child process's stdin and is never placed on the command line. Each call times out after 30 seconds; running child processes are killed on shutdown.
- **Network**: the process only contacts the Subversion server(s) referenced by the repository URL the user enters (plus anything Subversion itself resolves for that URL, such as a redirect target). `svn` also reads the user's local Subversion configuration (`~/.subversion` on macOS/Linux, `%APPDATA%\Subversion` on Windows); the plugin writes nothing there and disables auth caching for its own calls.
- **Files read/written**: the Node entry reads only its own package files under `miniapp/client` to serve the page. No user files are read and no files are written to disk. `context.dataDir` is not used.
- **Page storage**: `localStorage` key `svn-browser:view.v1` holds the last repository URL, username and certificate checkbox state. The password and repository contents are kept only in page memory.
- **Agent / sessions / tools / devices**: none. The plugin does not declare or use `permissions`, does not run Agent turns, does not read conversations, does not call tools or Connectors, does not use the microphone, camera or notifications, and does not read Host navigation state.

## Files

- `.minimax-plugin/plugin.json` — plugin manifest (name `svn-browser`, category `Code`).
- `package.json` — Mini App declaration.
- `miniapp/miniapp.json` — payload roots, Node entry, page route `/dashboard`.
- `miniapp/node/server.mjs` — Node entry: page routes and the SVN read operations (`/api/test`, `/api/list`, `/api/file`, `/api/log`).
- `miniapp/client/index.html`, `app.css`, `app.js` — the page.
- `catalog.json` — community catalog entry.
