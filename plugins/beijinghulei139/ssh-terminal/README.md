# Minimax SSH

A local SSH workbench that runs inside MiniMax Code: keep servers in one list, open an interactive terminal without leaving the conversation, and manage saved credentials locally.

English | [简体中文](README.zh-CN.md)

## Screenshots

All screenshots and the GIF use synthetic data: servers are named as demo environments, hosts sit on RFC 5737 documentation ranges (`203.0.113.x`, `198.51.100.x`) or a loopback test fixture (`127.0.0.1`), and no real host, account or credential appears in any of them.

![Welcome screen: saved server cards, QUICK CONNECT with masked endpoints, recent connections and the theme gallery](docs/screenshots/01-welcome.png)

*The welcome screen: saved servers and category cards on the left, QUICK CONNECT category or server cards laid out two, three or four per row depending on window width, and the 10-theme gallery at the bottom. Addresses are masked by default.*

![Clicking the eye icon on one QUICK CONNECT card reveals its IP and port while the other cards stay masked](docs/screenshots/02-masking.png)

*The eye button on a QUICK CONNECT card reveals that one address; the other cards and the history list stay masked.*

![Connected terminal in the 极光绿 dark theme, with live CPU and memory usage in the sidebar](docs/screenshots/03-terminal-dark.png)

*Connected session in the 极光绿 dark palette: the open 演示环境 category card shows the active server with live CPU and memory usage; the terminal header address is masked by default too.*

![The eye button in the workspace terminal header reveals the address while the sidebar, category card and history stay masked](docs/screenshots/06-workspace-masking.png)

*The eye button in the terminal header reveals that header's address only; the sidebar, QUICK CONNECT and history stay masked.*

![The same connected terminal in the 云白 light theme](docs/screenshots/04-terminal-light.png)

*The same session in the 云白 light palette — page and terminal colours switch together and the header stays masked.*

![Theme menu open, listing all 10 eye-care palettes](docs/screenshots/05-themes.png)

*All 10 built-in eye-care palettes.*

![Animated demo: switching through all 10 colour palettes while the terminal stays connected](docs/screenshots/demo-themes.gif)

*Switching through all 10 eye-care palettes on a live session.*

![Encrypted backup and restore dialog with master-password fields, a backup file picker and merge or replace import options](docs/screenshots/07-backup.png)

*The encrypted backup dialog: export the server list with a master password, or import a backup file by merging with or replacing the local list.*

## What it does

- **Server categories** — group saved servers under your own category names (up to 50 categories, each name up to 40 characters; one default category **未分类** always exists, can be renamed but not deleted). Both the sidebar **服务器** list and the **常用服务器** (QUICK CONNECT) panel show category cards first and its own **＋ 新建分类** card; click a category to open it and see only the servers in that category, and use **← 全部分类** to go back. Every server card has a move button ("移动到分类") that opens a dialog to pick the target category, and **分类管理** in the sidebar heading adds, renames or deletes categories, and a small edit icon right after every category name (in the sidebar category cards, the **常用服务器** category cards and the back row of an opened category) opens a rename dialog for that category. Only an empty category (no servers in it) shows a delete button and can be deleted; a category that still holds servers shows no delete button — move its servers to another category first. The 未分类 default category can be renamed but never deleted, and deleting a category never deletes servers. Typing in the search box searches across all categories regardless of the open category. Categories are stored locally with the servers and travel with the encrypted backup.
- **Server list** — add, edit and delete servers (up to 200), with search by name, IP or username. Every server in the left sidebar list is drawn as a bordered rounded card showing the name, endpoint and last-connected time.
- **Address masking with an eye toggle** — IP address and port are hidden by default in the sidebar server cards, in **QUICK CONNECT** (常用服务器, the first three servers ordered by most recent connection; never-connected servers fall back to their creation time), in the recent-connection list and in the terminal header of the open session in the workspace. The username stays visible, the host is shown as `***.***.***.***` and each port digit as `@` (for example `tester@***.***.***.***:@@@@@`). Each eye button reveals only its own item or area — the workspace button reveals only the terminal header; click again to hide it. The state lives in the page, resets on reload, and the workspace address is hidden again when switching servers. Masking is a display convenience, not a security boundary: the full address stays stored locally.
- **Interactive terminal** — xterm.js 6.0.0 with the fit addon 0.11.0, 6000 lines of scrollback, 13.5 px font. Typing works directly in the terminal, including Chinese input methods (committed candidate text is sent to the remote PTY); a command bar below the terminal sends a whole line, which suits long or non-ASCII commands. The PTY is resized to follow the window. Buttons: clear local screen, reconnect, disconnect. `Ctrl+Shift+C` copies the current terminal selection with `navigator.clipboard.writeText`.
- **Multiple tabbed windows** — the terminal header of an open session has an **开新窗** (new window) button: it opens another independent window for the same server (its own SSH session and terminal content) while the original window stays unchanged. Open windows are shown as tabs above the terminal ("窗口 1 · server name" and so on); click a tab to switch. Each window keeps its own output and input independently — switching to another tab never loses a window's content, and background windows keep receiving output. Up to 6 windows can be open at once (matching the server-side session limit). Clicking **断开** in a window closes only that window's tab; the other tabs stay, and closing the last one returns to the welcome screen.
- **Upload files and folders to the current directory** — while connected, click the upload button in the terminal header to pick one or more local files, click the folder button to pick a local folder, or drop files or folders directly onto the terminal area; they are streamed over the SFTP subsystem of the same SSH connection into the server directory the terminal is currently in. Folder uploads keep the relative directory structure: each file is sent with its relative path and missing parent directories are created on the server; existing directories are merged into, while an existing file is never overwritten silently: a dialog asks first, and its **后续不再询问** checkbox before the overwrite button makes this and later uploads in the same page overwrite same-named files without asking again (reloading the page restores the prompts); a same-named directory is refused as a file target. Empty folders are skipped. The target directory comes from a read-only probe first (the login shell's working directory read from Linux `/proc` on the same connection), then falls back to the directory tracked from `cd` commands typed in the terminal, and finally to the home directory. Progress appears in the toast; the per-file limit is 512 MB; file contents are streamed and never buffered to a local temporary file.
- **Live resource status bars** — while a session is connected, its server card in the sidebar shows three status groups: CPU usage; memory usage with total and free memory (using `MemAvailable`, falling back to `MemFree+Buffers+Cached`); and disk usage with total and free space on the root filesystem `/`. The values are read inside the SSH session from Linux `/proc/stat`, `/proc/meminfo` and `df -Pk /` (the app runs `LC_ALL=C sh -c 'cat /proc/stat /proc/meminfo 2>/dev/null; echo __SSH_DISK__; df -Pk / 2>/dev/null'` on its own), first sampled 1.2 s after connecting and then every 4 s; servers kept connected by other multi-window tabs show the same status bars. Where metrics are unavailable (for example a non-Linux host) the card reads "资源占用不可用" and the terminal keeps working; if only `df` is unavailable the disk items show `—`.
- **Encrypted credentials** — passwords are encrypted with AES-256-GCM before they reach the local SQLite file. A stored password is never returned to the page or written to logs; editing a server with an empty password field keeps the existing password. The add/edit dialog has a show/hide toggle for the value you are typing.
- **Encrypted backup and restore** — the **备份** button in the top bar opens a dialog that exports all saved servers (id, name, host, port, username, password, host key fingerprint, timestamps) into one JSON file encrypted in the Node process with AES-256-GCM, using a 256-bit key derived from a master password you enter with scrypt (N=32768, r=8, p=1, random 16-byte salt; the derived key and passphrase are never stored or logged). Keep the exported file anywhere you like — for example upload it to the MiniMax Code 资料空间 (Space) — and on another computer choose that file in the same dialog, enter the same master password, and import: **合并导入** merges by server id (same-id entries are overwritten from the backup, other local servers stay) and **替换当前列表** clears the local list first. Decryption, payload parsing and validation of every record finish before any database write in a single transaction, so a wrong master password or damaged file leaves the local list unchanged and reports an error; imported passwords are re-encrypted with the local key. SSH sessions of replaced or removed servers are closed. There is no automatic cloud sync: uploading and downloading the file is manual, and forgetting the master password makes a backup unrecoverable.
- **Host key pinning (trust on first use)** — the SSH host key fingerprint (SHA-256) is recorded when the first connection succeeds. A later connection presenting a different fingerprint is refused before authentication. After a legitimate reinstall or key rotation, edit the server, tick **清除已保存的主机指纹** and connect again to trust the new key.
- **Recent connections** — the last 20 connections (name, endpoint snapshot, time) appear in the sidebar; entries for deleted servers remain marked "已删除". **清空记录** clears the history.
- **Themes** — 10 eye-care palettes applied to both the page and the terminal: 极光绿 (dark aurora green), 云白 (light cloud white), 霞光橙 (dark warm orange), 同温层蓝 (light stratosphere blue), 南极星蓝 (deep antarctic blue), 星灰 (dark graphite gray), 曙光金 (light dawn gold), 云初黄 (light morning yellow), 银河紫 (dark galaxy purple) and 深空黑 (deep-space black). Each palette carries its own background, surface, text, accent and full 16-colour terminal set. The choice is saved server-side and cached in `localStorage` for the next load.
- **Version badge** — the current version (for example `v1.1.20`) appears right after **Minimax SSH** in the top-left brand area. It is read from the running server's `/api/meta` `version` (kept identical to the plugin manifest and `APP_VERSION`) rather than hard-coded in the page; it refreshes on load, when the page returns to the foreground and every 30 seconds, so a new release shows its new version without editing page code.

## Requirements

- MiniMax Code **3.1.2 or later** (the manifest declares `surface.window`, accepted from 3.1.2). Tested with 3.1.30.266 — see [Tested environment](#tested-environment).
- An SSH server reachable from the machine running MiniMax Code. Only password authentication is supported (including `keyboard-interactive` servers that ask for a password); private keys are not supported.
- CPU and memory cards need a Linux remote host with `/proc`; other hosts connect normally without the numbers.
- File upload needs the SSH server to allow the SFTP subsystem (OpenSSH enables it by default); a server without SFTP still supports the terminal.
- Nothing else is required on the client: the SSH client (`ssh2`) and the terminal (`xterm.js`) are bundled; no `ssh` binary or external process is used.

## Install and open

1. Install the plugin package in MiniMax Code (plugin marketplace or local install), then open **Minimax SSH** from the plugin list or ask the Agent (for example "打开 Minimax SSH，连接我保存的服务器"). The interface is Simplified Chinese only.
2. Click **添加服务器**, fill in name (optional), IP or hostname, port (default 22), username and password, then choose **仅保存** or **保存并连接**.
3. Start a connection from a sidebar server card, a QUICK CONNECT card, a recent-connection entry, or **连接最近使用** on the welcome screen.
4. Type in the terminal or in the command bar; click **断开** to end the session. Connecting to another server switches to it and disconnects the current session first. Click **开新窗** in the terminal header to open another independent window for the same server, switch between windows with the tabs above the terminal, and disconnect a window to close its tab automatically.
5. Pick a palette from the gallery or the top-right menu to switch page and terminal colours together.
6. To group servers, click **分类管理** in the sidebar **服务器** heading to add a category, then use the move button on a server card to put servers into it; click a category card to open it. Categories and their names are included in the encrypted backup and recreated by name on import.
7. To back up servers, click **备份**, enter and confirm a master password (at least 8 characters), and save the downloaded `minimax-ssh-backup-YYYYMMDD-HHmm.json` file — for example upload it to the MiniMax Code 资料空间 (Space). On another computer open the same dialog, choose that file, enter the same master password, select **合并导入** (merge) or **替换当前列表** (replace, also tick the confirmation checkbox) and click **解密并导入**.

The package ships the built runtime files under `miniapp/`; installing and running needs no build step.

## Tested environment

Tested by the author on:

- **MiniMax Code 3.1.30.266** on **Windows 10.0.26300** (x64): the package installs and opens, the 10 themes switch and persist, address masking and the eye toggles work in the sidebar, QUICK CONNECT, recent connections and the workspace terminal header, and a loopback SSH connection works against the synthetic fixture.
- **SSH end to end**: a local `ssh2`-based test server on loopback (`127.0.0.1`) — password login, Chinese echo through a real PTY, `/proc/stat` and `/proc/meminfo` metric parsing, session close, host-key mismatch rejection and fingerprint reset, and SFTP upload (UTF-8 file name, binary content, overwrite confirmation, same-named directory refusal, relative-path folder upload creating and merging directories, invalid-path rejection, current-directory probe and `cd` fallback) (automated `tests/protocol.test.mjs`).
- **Server categories**: automated Node loopback test — schema migration from the previous version, creating, renaming and deleting categories, duplicate/empty/over-long names rejected, the default category refusing deletion, moving a server between categories, deleting a category moving its servers to **未分类**, category names exported in the backup and recreated on import into a fresh data directory (including backups without category names) — plus the page dialogs in Chromium on macOS (category cards, opening a category, moving a server, adding, renaming and deleting a category, cross-category search).
- **Encrypted backup and restore**: automated Node loopback test — export/import round-trip with UTF-8 passwords and host fingerprints, exported JSON contains no plaintext host, account, password or master password, wrong master password and tampered ciphertext rejected with zero rows written, merge overwrites matching ids and keeps local-only servers, replace removes them — plus the page dialog in Chromium on macOS (export download, wrong-password error, successful import).
- **Multi-window tabs**: verified in the Mini App inside the local MiniMax Code desktop window — **开新窗** opens a new window with its own SSH session for the same server, commands typed in each window stay independent, switching tabs keeps both windows' content, **开新窗** inside a new window opens a third window, disconnecting a new window closes only its tab and returns to the remaining window, disconnecting the main window lets the remaining window take over the workspace, and closing every window returns to the welcome screen.
- **Rounded server cards and resource status bars**: verified in the Mini App inside the local MiniMax Code desktop window against a real Linux server — every card in the left server list is a bordered rounded card, and the connected card shows status bars for CPU usage, memory usage with total/free memory, and disk usage with total/free space; when the main window disconnects while another window keeps the same server connected, the sidebar card keeps showing the status bars collected by that window. The Node loopback tests also cover the `MemFree+Buffers+Cached` fallback and `df -Pk /` field parsing.

Not verified:

- The backup dialog inside the MiniMax Code desktop window; the dialog was exercised in Chromium against the local Node process.
- macOS or Linux as the hosting operating system.
- The category dialogs inside the MiniMax Code desktop window; they were exercised in Chromium against the local Node process.
- Real OpenSSH servers on remote machines; the end-to-end runs used the loopback test fixture only, and non-Linux hosts were not tested for the metrics card.
- Private-key or certificate authentication (not supported) and port forwarding (not supported).
- SFTP upload and current-directory probing against a real remote OpenSSH server: the end-to-end runs used the local loopback fixture and its in-memory SFTP responder.

## Data & access

### Files read and written

The plugin's own data directory (`context.dataDir`, managed by the Host) holds all persistent state; its location is treated as opaque. Node does not open any other file path. The page reads only the backup file you choose in the import file picker (sent to the local Node process for decryption) and writes an exported backup through the browser's normal download, so the exported file lands wherever your browser saves downloads or wherever you move it afterwards.

| File | Contents |
| --- | --- |
| `ssh-terminal.sqlite` (plus `-wal` / `-shm` while WAL mode is active) | `servers`: name, host, port, username, AES-256-GCM encrypted password, host key fingerprint, category id, timestamps. `categories`: category id, name, timestamps. `connection_history`: name/host/port/username snapshot, connected time, ended time. `settings`: selected theme. |
| `secret.key` | 32 random bytes used as the AES-256-GCM key, created with mode `0600` where supported. A failed `chmod` on Windows is ignored; there the Host's per-user data directory is the protection. |
| Exported backup file (only when you click **导出加密备份**) | JSON envelope with format/version, scrypt parameters and salt, AES-256-GCM iv/tag/ciphertext; the ciphertext is the encrypted server list including passwords and each server's category name. The master password is not stored in the file. |

**The local database has no master password and no lock state.** The key sits next to the ciphertext, so anyone who can read the data directory can decrypt the stored passwords. Encryption keeps secrets from being readable as plain text in the SQLite file or a copied data directory; treat the data directory as sensitive. The exported backup file is different: it is encrypted with a key derived from the master password you enter, and the file is useless without that password, though anyone holding both the file and the password can decrypt it. There is no automatic cloud sync; move the file to another computer yourself (for example through the MiniMax Code 资料空间).

### Host identity

The bundled `ssh2` client verifies the server host key through `hostVerifier`. When a host is reached for the first time, its SHA-256 fingerprint is stored on the server record once the connection succeeds; a later connection that presents a different fingerprint is refused, and the recorded fingerprint is kept. To accept a changed host key after a reinstall or rotation, open the server in edit mode, tick **清除已保存的主机指纹**, save and connect again. Editing the host or port also clears the stored fingerprint.

### Network

- The Node process opens an **outbound TCP connection** to the saved host and port of the server (default port 22). The SSH client uses a 15 s ready timeout, a keepalive every 15 s and at most 3 unanswered keepalives.
- While connected, the app runs only two kinds of commands on its own: the metrics probe `LC_ALL=C cat /proc/stat /proc/meminfo 2>/dev/null` (every 4 s, 5 s timeout, at most 32 KiB of output), and a read-only directory probe when you open an upload or ask for the current directory (it finds the login shell sharing the SSH connection in `/proc` and `readlink`s its working directory; 2.5 s timeout, at most 4 KiB of output). Everything else on the connection is what you type.
- Files you choose for upload (including relative paths inside folders) are sent only to the same-origin route `POST /api/sessions/:id/upload` on the local Node process and then written to the server over the same SSH connection's SFTP channel, creating missing parent directories on the server; nothing goes to any third party and uploaded content is not stored in the local data directory.
- The page only calls **same-origin** routes on the Mini App's own Node listener: `/api/*` JSON routes (including `POST /api/backup/export` and `POST /api/backup/import`, which carry the backup ciphertext and master password only between the page and the local Node process) and the NDJSON stream `/api/sessions/:id/stream`. Scripts and styles are served locally from the package; no CDN or remote resources are loaded.
- No telemetry, analytics, update checks or requests to any other host.
- No child processes or external binaries are spawned; SSH (`ssh2`) and SQLite (Node's built-in `node:sqlite`) run in-process.

### Agent, sessions, tools and devices

- **Agent turns**: none. The manifest declares no `permissions` or `agentAccess`, and the app never calls `window.miniapp.agent`. The Agent opens the Mini App by name from the `exampleQueries` in `plugin.json`.
- **Conversation reading**: none. Session access is not declared and no conversation is listed or read.
- **Tools, Connectors and MCP**: none. `plugin.json` has empty `apps`, `mcpServers` and `skills`; `miniapp.json` has `mcpEndpoints: []`.
- **Microphone, camera, notifications**: none; no `getUserMedia` and no `new Notification`.
- **Current Host page**: not read; navigation access is not declared.
- **File handlers**: none; the app claims no file extension.

### Clipboard and browser storage

- Clipboard: `Ctrl+Shift+C` in the terminal writes the current selection with `navigator.clipboard.writeText`; the app does not read from the clipboard.
- `localStorage` key `ssh-terminal.theme`: the selected theme id, cached so the page paints in the right palette before settings load.
- `sessionStorage` key `ssh-terminal.active-session`: `{ sessionId, serverId }` of the open session, so a page reload can restore the terminal while the Node process still holds the session. Neither key contains credentials.

### Third-party components

Bundled into the runtime payload (no `node_modules` is shipped):

- **xterm.js 6.0.0** and **@xterm/addon-fit 0.11.0** — MIT.
- **ssh2 2.0.0** — MIT (bundled into `miniapp/node/server.mjs`).

### Limitations

- **Password authentication only.** No private keys, certificate authentication, agent forwarding or port forwarding.
- **Upload only.** No download, directory browsing or resume; empty folders are not created; one file may be up to 512 MB and a session allows at most 3 concurrent uploads (the page uploads sequentially). Current-directory detection depends on Linux `/proc` and SFTP, so it can be unavailable on non-Linux hosts, servers without SFTP, or a sub-shell after `sudo -i`; in that case the `cd` record or the home directory is used, and the path shown in the page is authoritative.
- **One visible session at a time.** The workspace shows one terminal; connecting to another server disconnects the current session first.
- **CPU and memory are whole-host and Linux-only** (read from `/proc/stat` and `/proc/meminfo`), not per-container or per-process; they show "资源占用不可用" when unavailable.
- **Host keys are trusted on first use without a prompt.** The first fingerprint is accepted automatically; verify the host yourself on first connection if that matters to you.
- **Masking is cosmetic.** Server cards, QUICK CONNECT, history and the workspace terminal header hide the address in the UI, but the address is stored in full, each eye reveals what you ask it to show, and the revealed state resets on reload.
- **No master password for the local credential store** (see Data & access); only the exported backup file is protected by the master password you enter.
- **No automatic backup sync**: exporting and importing an encrypted backup file is manual, and forgetting the master password makes a backup unrecoverable.
- **Categories are a name and an id only** (no nesting, icons or per-category settings); servers belong to exactly one category, **未分类** cannot be deleted, only empty categories can be deleted from the page, and at most 50 categories with names of up to 40 characters are allowed.
- **The interface is Simplified Chinese only**; there is no language setting.
- **Session lifetime is tied to the Node process.** The Host may stop an on-demand Mini App while it is not visible; a session still attached in the page is restored after a reload while the process keeps it, a detached session is closed after 10 minutes, and finished sessions are dropped after 30 seconds.
