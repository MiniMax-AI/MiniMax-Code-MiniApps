# Mail

English | [简体中文](README.zh-CN.md)

Connect your own IMAP / SMTP mailbox in MiniMax Code. Read, reply, compose rich text, download attachments, and save local drafts. The Chinese interface and mail parser are adapted from [Dela](https://github.com/Chang-Yo/Dela); this app runs independently and has no university-specific settings.

![Mail folders and message list, with the account label redacted](docs/preview.png)

## Install and use

Requires MiniMax Code **3.1.20 or later**. Install this plugin directory (`plugins/chang-yo/mail`) through MiniMax Code's local-directory or GitHub installer, then open **邮箱**. The package includes all runtime dependencies; users do not need Node.js or npm.

Enter your email address, login name, password or app password, and IMAP / SMTP hostnames and ports. Choose TLS or STARTTLS as required by your provider. Hostnames must not include a URL scheme or path. SMTP may use separate credentials. **连接并同步** checks both connections and syncs mail without sending a test message. OAuth-only accounts are not supported.

Use **保存草稿** to save before leaving the app; unsaved editor contents can be lost if the Host reloads a hidden page. Review recipients and contents before clicking **发送**. Disable the sent-copy option if your provider already saves sent messages.

In a local MiniMax conversation, attach **邮箱** using `@` to make its MCP tools and `mail` Skill available. The seven tools are `mail_status`, `list_mail_folders`, `search_mail`, `read_mail`, `sync_mail`, `list_mail_drafts`, and `prepare_email`. Agents can read mail and prepare text drafts. Sending and adding outgoing attachments require user action in the app; there is no MCP tool for sending mail, deleting messages, or retrieving passwords. Attaching the app lets the conversation and its model process mail returned by the tools.

## Scope

- One connected account at a time. Account caches are isolated. Logging out removes credentials but leaves local mail and drafts.
- Cache the newest 300 messages per folder; search covers cached subjects, senders, and available previews. Message bodies are fetched as needed, up to 2 MB each; up to 100 bodies are retained.
- Rich text, replies, inline compose images, attachment upload/download, local drafts, and a local trash. Trash operations do not delete the original messages on the server. Received `cid:` images currently show a placeholder.
- Optional IMAP sent copies and persisted send receipts help prevent repeated submissions. If delivery is uncertain, check the mailbox before retrying; failure to save a sent copy does not resend the message.
- Limits: 10 MB per attachment, 20 MB of attachments per outgoing message, 200 MB of staged attachments, and 200 local drafts.

## Tested environment

Manual testing: **MiniMax Code 3.1.24.242**, Windows 11 IoT Enterprise LTSC **10.0.26100**, x64. On 2026-12-10, the author reported that the main features worked in end-to-end use of version 0.1.0. This 0.1.1 community package changes documentation and packaging only; its application source is unchanged.

Automated tests use Node **24.21.0** on Windows with synthetic accounts and local TLS IMAP / SMTP servers. They cover MIME/attachments, local drafts, send receipts, partial and uncertain delivery, account isolation, HTTP/MCP, HTML sanitization, and the built plugin entry. They do not access a real mailbox or use browser automation. The upstream [Check](https://github.com/Dela-Agent-Project/mail-miniapp/actions/runs/48555988809) and [Release](https://github.com/Dela-Agent-Project/mail-miniapp/actions/runs/48556365368) runs passed for the 0.1.0 runtime.

macOS/Linux, other real mail providers, long-running sync, and hidden-page reclaim have not been manually verified. The author's report does not certify every item in the [acceptance checklist](docs/acceptance.md).

## Data & access

**Files and storage:** account settings, mail cache, local drafts/trash, send receipts, and attachments are stored under the Host-provided `context.dataDir`. Mail contents and attachments are ordinary local files, not encrypted as a whole. Windows credentials are encrypted for the current Windows user with DPAPI; on other systems credentials remain in process memory and must be entered again after the process stops. The app reads its own bundled assets, uploads only files selected by the user, and offers attachment downloads through the page. It does not inspect Host files or unrelated directories. Browser storage contains folder-display preferences, not credentials or mail contents.

**Network:** the Node process connects directly to the user-configured IMAP and SMTP hosts and ports. TLS certificates are verified and STARTTLS is required to succeed. The HTTP/MCP server binds only to the Host-provided loopback address and port. Received HTML is sanitized and shown in an isolated iframe; remote images are blocked by default. Enabling remote content may contact image/font hosts specified in that message and disclose the user's network address. Following an email link contacts its destination. There is no app analytics or telemetry endpoint.

**Processes and Host access:** on Windows, a hidden system `powershell.exe` process invokes DPAPI to encrypt/decrypt credentials; secrets travel over stdin, not command-line arguments. The app does not run Agent turns, read conversations or Host navigation, call Host tools or Connectors, access a microphone/camera, use notifications, or register file handlers. No optional Host permissions are requested. Providing MCP tools does not itself grant access to every conversation.

## Build and license

The ready-to-run plugin is `plugins/chang-yo/mail`; the complete build project and tests are in [`sources/chang-yo/mail`](../../../sources/chang-yo/mail/). From that source directory, using the Node version in `.node-version`:

```sh
npm ci
npm run check
npm run build
npm run package
npm run verify:package
```

The output is `packages/mail` inside the source project. See [development](docs/development.md) for reproduction and [architecture](docs/architecture.md) for module boundaries. The independent development repository is [Dela-Agent-Project/mail-miniapp](https://github.com/Dela-Agent-Project/mail-miniapp).

Released under [GPL-3.0-only](LICENSE). [NOTICE](NOTICE) retains the Dela and UI authors; bundled dependency licenses are in `THIRD_PARTY_NOTICES.txt` and `LICENSES/`.
