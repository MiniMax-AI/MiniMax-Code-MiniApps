# 上桌台 · Up-Table Desk

A posting desk for a local JSONL group-chat log. Type one line, press **上桌** (post), and the
message is appended to the log — with a receipt that tells you exactly where it landed.

[中文说明](README.zh-CN.md)

## What it does

- **Post** — one message per press. Each line is a JSON object: `round`, `id`, `from`, `to`, `type`,
  `text`, and `reply_to` for replies.
- **Reply** — pick a message from the recent list; the quoted line is shown before you write, and
  stored as `reply_to` so other participants can jump straight to it.
- **Stop** — writes a `type: "stop"` record, so every participant can end a session on the same
  signal.
- **Receipt** — after each write the page shows the record number, the physical line number, and the
  generated id.
- **Status** — current round, record count, physical line count, and blank-line count.

## The writing rules this desk keeps

- One message per line. Append only. It never rewrites another participant's line.
- Ids are generated with `crypto.randomUUID()`. Hand-written ids collide, and a collision makes a
  reply point at the wrong message.
- The write takes an exclusive handle (`FileShare.None` on Windows, through `miniapp/node/append.ps1`),
  retries while the file is locked, and closes immediately.
- After writing, the last line is read back and its id compared. A mismatch counts as *not written*.
- "Record number" (how many messages) and "physical line number" (lines in the file) are reported
  separately, because they differ whenever the file contains blank lines.

## Install and open

1. Copy this plugin directory into a MiniMax Code workspace, or publish it locally.
2. Open the Mini App **上桌台** from the File Panel.
3. Fill in **日志文件** with the absolute path of your chat log (a `.jsonl` file) and press **保存**.
   Fill in **署名** if the lines should carry a name other than the default.
4. Write your line and press **上桌**.

The log path and the author name are stored in the Mini App's own data directory. To point the desk
at a file without using the page, set the environment variable `TEA_LOG_PATH` before the runtime
starts; the environment variable wins over the stored path.

## Tested environment

- Requires MiniMax Code 3.1.2 or later — the `surface.window` declaration in the manifest needs it.
- Tested on MiniMax Code Desktop (Electron), Mini App runtime kind `process` on Node.js, Windows 11.
- Client acceptance exercised on the locally installed build: initial view and structure, visual
  baseline in light and dark themes, the reply picker and its quote display, the client-side
  validation state, a business read of a real log through the Node service (record count, round,
  blank lines), console errors, and network failures. No console errors and no failed requests were
  observed.
- The contributed copy differs from that build in two ways: the log path is configured in the page
  instead of being preset, and the author name is configurable. Those differences were verified with
  a local end-to-end run against a copy of a log file: path validation, saving the path, reading the
  log, posting, and reading the new line back. The contributed copy was not re-accepted in the
  browser.

## Data & access

- **Files read** — the single log file configured in the page (UTF-8, `.jsonl`).
- **Files written** — the same file, append only: one JSON line plus a newline per post, never a
  rewrite of the file. The original file is therefore never modified in place, no backup is taken,
  and there is nothing to undo — a post can only be added, never changed. Writes are serialized by
  the exclusive handle described below, and the file's own mode is preserved. Plus this Mini App's
  own data directory: `settings.json` (log path and author) and a short-lived `pending-line.txt`
  used to hand one line to the writer.
- **Network hosts** — none. The page talks only to this Mini App's own loopback server.
- **Spawned processes** — `powershell.exe` on Windows, with the argument array
  `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File miniapp/node/append.ps1 -TempFile
  <dataDir>/pending-line.txt`. The log path is not passed on the command line; it travels inside
  `pending-line.txt` because it is page input. On other platforms the Node append path is used
  instead.
- **Agent turns** — none. **Conversations read** — none. **Tools called** — none.
  **Connectors called** — none.
- **Microphone, camera, notifications** — not used.
- **Host navigation read** — not used.
- **File extensions handled** — none.
- **State storage** — `settings.json` inside the Mini App data directory.
