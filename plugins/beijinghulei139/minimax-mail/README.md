# MiniMax Mail

A local-first, multi-account AI email client that runs inside MiniMax Code. It keeps your mailboxes in a local encrypted store, syncs over IMAP/POP3, sends over SMTP, and offers right-click AI actions on the message body: summarize, translate with side-by-side wording, extract todos, draft a reply, or ask a custom question.

English | [简体中文](README.zh-CN.md)

## Screenshots

All screenshots and the GIF use the built-in demo mailbox; the one real account row visible in the sidebar has its address blurred.

![Three-column main window: accounts and folders on the left, message list in the middle, reading pane with attachments on the right](docs/screenshots/inbox.png)

*The main window: accounts and folders, message list, and the reading pane.*

![Animated demo: opening the right-click menu in the message body, translation loading with the original text already shown, then the original and Chinese translation aligned side by side](docs/screenshots/translation-demo.gif)

*Right-click translation: the original text appears immediately, the translation loads, and the panel scrolls into view.*

![Translation result: English original and Chinese translation aligned sentence by sentence in two columns](docs/screenshots/translation.png)

*The translation panel after completion: original and translation aligned segment by segment.*

## What it does

- **Multiple mail accounts** — add any number of accounts, with presets for QQ, 163, Gmail, Outlook and other common providers (hosts, ports and security modes filled automatically); test a connection and list folders per account.
- **IMAP / POP3 / SMTP** — IMAP includes UTF-7 folder-name handling, incremental UID sync, and batch history paging (30 older messages per click) without running `UID SEARCH ALL` on large mailboxes; POP3 keeps UIDLs and can fetch older messages in batches; SMTP supports SSL/STARTTLS/plain with AUTH PLAIN/LOGIN.
- **Reading and actions** — three-column layout, plain-text / sanitized HTML view switch, attachment download, star, unread, delete to trash, reply, forward, compose, drafts, and attachments (20 MB per attachment / 28 MB total).
- **Right-click AI menu in the message body** — summarize the message, translate to Chinese or English, extract todos, draft a reply, or ask a custom question. With text selected, only the selection is analyzed.
- **Sentence-aligned translation panel** — original and translation are shown side by side, aligned segment by segment (`segments` are translated in order and returned as an equal-length array). The original appears immediately on click while the right column shows "翻译中…" (translating); subject, sender, recipient and date header lines are stripped; the panel scrolls to the top of the reading pane, fits the visible height, and scrolls internally.
- **Host AI by default, optional custom AI** — the default AI source is the MiniMax Code Host AI (`permissions.agent: ["run"]`, using the model and quota of the signed-in account). A custom OpenAI Chat Completions-compatible endpoint can be configured in Settings → AI Settings. AI search turns a natural-language question into keywords, sender and date range, then searches local mail.
- **Local full-text search** — `from:`, `subject:`, `is:unread`, `is:flagged`, `has:attachment`, `after:`, `before:`.
- **MCP tools** — exposes an MCP endpoint at `/mcp/mail` with `list_accounts`, `search_mail`, `read_mail`, `sync_mail`, `send_mail`, `mark_mail`, `ai_summarize_mail`, `ai_translate_mail`, `ai_search_mail`.
- **Demo data** — one click loads or clears a demo mailbox and synthetic messages for offline exploration; the demo account is read-only (sync and send are refused).

## Requirements

- **MiniMax Code 3.1.20 or later** (the manifest declares `permissions`, which is accepted from 3.1.20). Tested with 3.1.31.268 on Windows 10.0.26300 x64 — see [Tested environment](#tested-environment).
- **Windows x64** for the bundled native backend (`miniapp/node/bin/minimax-mail.exe`, built from the Rust backend). No macOS/Linux backend binary is bundled and no build step is needed to install the package.
- A mailbox reachable over IMAP/POP3/SMTP with an authorization code or app password. OAuth2 is not supported.
- The interface is Simplified Chinese only.

## Install and open

Copy the package directory (including the hidden `.minimax-plugin/`, `package.json`, `miniapp/` and `icon.png`) into the MiniMax Code plugins directory, or install it from the plugin marketplace / local install. Restart MiniMax Code and open **MiniMax Mail** from the plugin list, or ask the Agent (for example "打开 MiniMax Mail 查看我的邮件").

1. **Add an account** — click **＋ 添加** or **⚙ 设置 → 邮箱账户 → ＋ 新建账户**, pick a provider preset (or fill in IMAP/POP3/SMTP manually), enter the email address and authorization code, then save and use **测试连接** / **读取文件夹**. Enable IMAP/SMTP (or POP3/SMTP) in the mailbox's web settings first.
2. **Sync and load history** — select a real account and click **⟳ 刷新** for the latest batch. Click **加载更早的历史邮件（每批 30 封）** at the bottom of the message list to fetch another 30 older messages from the server and append them. Locally cached but not yet shown messages appear via **加载更多邮件**.
3. **AI settings** — open **⚙ 设置 → AI 设置**. The default source is **自动（优先使用 MiniMax Code 宿主 AI）**, which needs no API key; the Host controls whether `agent:run` is enabled in the plugin details. To use another provider, choose **自定义 OpenAI 兼容接口**, enter the base URL (up to `/v1`; `/chat/completions` is appended), model, default output language and API key, then use **测试 AI 连接**.
4. **Right-click AI** — right-click inside the reading pane and choose summarize / translate to Chinese / translate to English / extract todos / draft reply / custom question. For translation, the panel shows the original first, then aligns each segment with its translation.
5. **AI search** — type a natural-language question in the top search box (for example "上周财务发的关于发票的未读邮件") and click **✦ AI 检索**.

## Tested environment

- **MiniMax Code 3.1.31.268 on Windows 10.0.26300 (x64)**: the package was published, inspected and opened through the Host; verified the initial empty state, loading and clearing demo data, opening a message, the right-click AI menu, right-click translation (original text shown immediately, equal-length segment alignment with matching first-row alignment, panel scrolled to the top of the reading pane and fully visible, content scrolls internally), AI summarize, AI search, local search/filter, compose dialog, and persistence after reload. Browser console had no errors or warnings and no failed/4xx/5xx network requests.
- **Rust backend tests**: 11/11 unit tests passed (AES-256-GCM round trip and tamper detection, storage, search syntax, MIME parsing, HTML sanitization, POP3/SMTP loopback). Release self-check confirms a normal PE import table and prints `MINIMAX_MAIL_READY`.
- **Node proxy smoke test**: static assets, bootstrap, demo data add/clear, message list/detail and `remote=1`, local search, mark read/flag, AI settings read/write with the key never echoed, draft add/delete, MCP `initialize` / `tools/list` / `tools/call`, and `dispose()` finishing in well under 2 seconds.
- **Mailbox history paging**: verified against a real 139 IMAP mailbox — locally cached messages grew 32 → 62 → 92 → 126 in batches of 30, with no duplicates, gaps or crash.
- **Real 163 mailbox**: POP3 connection test and `INBOX` sync succeeded (265 server messages fetched in batches without duplicates), message reading worked, and SMTP sending plus POP3 receipt of the sent message succeeded. IMAP login against that account was rejected by the server because IMAP service was not enabled on that account; public IMAP receiving is therefore not verified.
- **Host AI path**: AI connection test, right-click summarize and AI search were verified using the current Host model.

Not verified:

- macOS or Linux hosts (the bundled native backend is Windows x64 only).
- The custom OpenAI-compatible AI endpoint against a real third-party provider (no third-party API key was available on the test machine); the settings form and error handling are implemented.
- IMAP receiving against a public server that has IMAP enabled; the 163 account tested had only POP3/SMTP enabled.

## Data & access

### Files read and written

All durable state lives in the plugin's own data directory (`context.dataDir`, supplied by the Host); its location is treated as opaque and no file outside it is written.

| Path under `context.dataDir` | Contents |
| --- | --- |
| `mail-backend/mail.redb` | Local redb database with tables for accounts, settings, messages, attachments, sync state and drafts. Account passwords/authorization codes and any custom AI API key are stored AES-256-GCM encrypted; cached message bodies, headers and attachments are stored in the same database. |
| `mail-backend/master.key` | 32 random bytes used as the AES-256-GCM key for the encrypted credentials above. It sits beside the database, so there is no master password: anyone who can read the data directory can decrypt the stored credentials. Treat the data directory as sensitive. |
| `runtime-lifecycle.log` | Lightweight lifecycle log (start, dispose, unexpected backend exit, with PIDs, ports and an error tail; truncated at 256 KiB). Contains no credentials or message content. |

The Node entry reads its own bundled client files (`miniapp/client/index.html`, `app.css`, `app.js`) into memory at startup and reads the package version from `.minimax-plugin/plugin.json` or `package.json`. It locates the backend binary in this order: `MINIMAX_MAIL_BACKEND_BIN` (if set), `miniapp/node/bin/minimax-mail.exe` inside the package, then `~/.minimax/bin/minimax-mail.exe`; only the bundled binary is shipped. The backend opens its database and key only under `context.dataDir/mail-backend`.

### Network

- The local backend makes **outbound connections to the mail servers you configure** (IMAP, POP3 or SMTP host and port, using TLS when configured) to test connections, list folders, sync/fetch messages and attachments, and send mail. Requests happen on user actions (refresh, load older mail, open/refresh a message, download an attachment, send).
- HTML messages have remote images blocked by default; clicking **显示远程图片** fetches the remote images through the backend for that view.
- If a custom OpenAI-compatible AI endpoint is configured, the backend sends an outbound HTTPS request to the configured base URL (`/chat/completions`). The default Host AI path does not call a model API directly: the Node entry runs `context.agent.run`, and the Host handles the model request.
- The page makes same-origin requests only, to the Node listener on `context.listen` (`/api/*`, `/mcp/mail`). Static assets are served locally from the package. No CDN, telemetry, analytics or update checks.
- The Node entry and the backend communicate over the loopback interface only: the backend listens on `127.0.0.1` on a random port with a per-run random `x-mail-token`; the Host AI loopback bridge listens on `127.0.0.1` on a random port with a per-run random secret. Neither is persisted.

### Processes

- The Node entry spawns one child process: the bundled `miniapp/node/bin/minimax-mail.exe` backend, with `MINIMAX_MAIL_DATA_DIR`, `MINIMAX_MAIL_HOST=127.0.0.1`, `MINIMAX_MAIL_PORT=0`, `MINIMAX_MAIL_TOKEN` and (when the Host exposes it) the Host AI bridge address/secret. If the backend exits unexpectedly, the Node entry restarts it on the same data directory. No shell or other external binary is spawned. `dispose()` closes the HTTP server, socket connections and the backend process.

### Agent, sessions, tools and devices

- **Agent turns**: `permissions.agent: ["run"]` is declared, and the Node entry calls `context.agent.run({ text })` only when you trigger an AI action (right-click summarize/translate/todos/reply/custom question, AI search, or the AI-backed MCP tools below). Each call sends one combined system/user prompt containing the relevant email text or search request and returns text plus model id; the plugin does not log the prompt or response. The Host controls the `agent:run` grant (shown in the plugin details); errors such as `PERMISSION_DENIED` / `APPROVAL_REQUIRED` are shown to the user and the app keeps running.
- **Conversation reading**: none. `permissions.session` is not declared and no session API is listed or read.
- **Tools, Connectors and MCP**: no `permissions.tool` or `permissions.connector` calls, and no external Connector is used. The package **exposes its own MCP server** named `minimax-mail` (`servers.mcp.json` with a placeholder URL, mounted through `miniapp/miniapp.json` `mcpEndpoints` at `/mcp/mail` while the Mini App runtime is running). Its tools — `list_accounts`, `search_mail`, `read_mail`, `sync_mail`, `send_mail`, `mark_mail`, `ai_summarize_mail`, `ai_translate_mail`, `ai_search_mail` — can read, sync and send mail from the accounts you configured and call the Host AI; the Host Agent can invoke them when the endpoint is mounted.
- **Microphone, camera, notifications**: none. `permissions.device` is not declared; no `getUserMedia` or `new Notification`.
- **Current Host page navigation**: not read. `permissions.host` is not declared.
- **File extensions**: none; no `fileHandlers` are registered.
- **Browser storage and clipboard**: `localStorage` key `minimax-mail-eyecare-v1` stores only the eye-care display toggle; no credentials. The "copy result" button uses `navigator.clipboard.writeText` for generated AI text; the app never reads the clipboard.

### Limitations

- **Windows x64 only** for the bundled native backend; the package does not include the Rust source or a build script.
- **Real IMAP receiving not verified** (the tested 163 account had IMAP disabled); POP3/SMTP and 139 IMAP history paging were verified.
- **Custom AI endpoint not verified against a real third-party provider**; the default Host AI path was verified.
- **MCP server requires the Mini App runtime**: `servers.mcp.json` contains a placeholder URL; the Host maps `/mcp/mail` to the running instance through `mcpEndpoints`. Starting `server.mjs` outside the Host is not supported.
- **Single-user local storage**, no multi-device sync, no OAuth2 (authorization code/app password only).
- Attachments are limited to 20 MB per attachment / 28 MB total; local search covers locally synced messages only.

## License

[MIT](./LICENSE)
