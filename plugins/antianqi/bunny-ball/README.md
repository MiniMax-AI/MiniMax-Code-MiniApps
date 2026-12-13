# Bunny Ball

*An extended form of Bunny: Bunny already saves a lot of attention, and the ball makes
it more flexible — something you can open anytime, anywhere, and the one entry point to
it. A desktop floating ball that mirrors your current Bunny session: drag it anywhere,
click it to open a chat window whose messages sync both ways with that session.*

English | [简体中文](README.zh-CN.md)

Author: [antianqi](https://github.com/antianqi) · Version: `1.4.0` ·
Plugin ID: `bunny-ball` · Category: `Productivity`

*The app interface is in Chinese.*

## What it does

- **One entry point to Bunny, openable anywhere.** Bunny Ball is an extended form
  of Bunny: Bunny already saves a lot of attention, and the ball makes it more
  flexible — a frameless, transparent, always-on-top window with a bunny avatar that
  stays within reach wherever you are. Drag it anywhere, it snaps to the screen edge,
  and its position is remembered across restarts.
- **Click it and it opens a chat window.** The window shows the same conversation
  as the Bunny session it is attached to.
- **Two-way sync.** A message you type in the ball is delivered to the target
  session as a real Agent turn, and the reply is read back into the window.
- **It follows what the session is doing.** Six Hook events
  (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SessionEnd) are
  written to the plugin's own data directory and pushed to the ball, so the ball
  can show whether the session is idle, thinking or working.
- **The Agent can drive it.** The package hosts an MCP server with nine tools
  (`send`, `status`, `target`, `say`, `reply`, `ask`, `float`, `mood`, `tasks`)
  so an Agent can deliver a message to the target session, read the delivery
  state, change the target, make the ball say one line, post a reply into the
  window, ask a multiple-choice question in the window, pull the floating window
  back, switch the ball's mood track, or read task progress.
- **No configuration.** It finds the machine's Bunny main session by itself; you
  can also pin a different target from the window.

## Install

Copy the whole `bunny-ball` directory, including the hidden `.minimax-plugin`
directory, into your MiniMax Code data directory:

```text
Repository: bunny-ball/
Install to: <dataDir>/plugins/bunny-ball/
Manifest:   <dataDir>/plugins/bunny-ball/.minimax-plugin/plugin.json
```

Then enable it in MiniMax Code's plugin list. Installing it registers six Hook
events for **every** local session, so read "Data & access" before you enable it.

## Usage

1. Open the ball from the plugin list (or ask the Agent to open it).
2. Click the ball to expand the chat window; click again to collapse it.
3. Type a message and send it — it is delivered to the target session and the
   reply comes back into the window.
4. The gear button in the input row is the permission-mode menu; the target
   selector pins which session the ball talks to.

## Tested environment

- **MiniMax Code 3.1.20** (inside channel, build `3.1.20-inside.173`) on
  **Windows 11 x64 (build 26100)**. Verified on Windows only — the package
  spawns PowerShell and uses WinForms dialogs, so it is not expected to work on
  macOS or Linux.
- The declared access switches (`agentAccess`, `toolAccess`, `deviceAccess`,
  `surface.window`) need MiniMax Code **3.1.6** or later.
- Installed from the staged package on the machine above; the ball opened, the
  window expanded, a message was delivered to the target session and the reply
  was read back.

## Data & access

**This package reads files inside the host's own data directory that have no
public API.** The host does not expose a supported way to do what the ball needs
(find the target session, mirror a pending question, show tool activity), so the
package reads the host's internal layout directly. **That layout is not
published, and a host update may break these reads** — the affected features then
degrade (the ball keeps working, the feature that needed the file does not).

What it reads, and why:

| What | Where | Why |
| --- | --- | --- |
| Host runtime database | `<dataDir>/v2/sqlite/runtime-state.sqlite` (opened read-only; if it cannot be opened, a copy is made in the system temp directory) | Find the Bunny main session, read session titles and run state |
| Host session messages | `<dataDir>/v2/sessions/<date>/<dir>/messages.jsonl` (tail, at most 8 MB) | Mirror the conversation and read the reply back |
| Host message rows | table `local_runtime_message_rows` in the database above (tool name and the head of the message body) | Show which tool the session is running |
| Pending questions | pending questionnaire rows in the database above (read-only) | Show the same question the host shows in the main conversation |
| Host config | `<dataDir>/config.yaml` (`permissionMode`) | Follow the host's permission mode instead of guessing |
| Host inventory | `<dataDir>/.builtin-skills`, `skills`, `agents/*/skills`, `plugins/*`, `mcp-runtime-names.json`, `v2/plugin-cache/official/*/plugin.json`, `bunny/spaces/*/meta.json` | List skills, plugins and spaces for the @-mention menu and the target picker |
| Hook transcripts | `%TMP%/minimax-plugin-hooks/transcripts/<sha256>.compatible.jsonl` and the `transcript_path` each Hook event carries | Fallback when the host stops dispatching Hook events for the target session |
| Agent task data | `<dataDir>/bunny/data/bunny.sqlite` (read-only; copied with its WAL file to the system temp directory) | Read task progress for the `tasks` tool |

What it writes: only its own plugin data directory (`state.json`, `events.jsonl`,
`commands.jsonl`, `results.jsonl`, `hostfacts.json`, `attachments/` and
similar), plus one temporary `.ico` file in `%TEMP%` when the tray icon starts.
It never writes to the host database or to host files.

Hooks and conversation content: the six Hook events above are registered for
**every** local session. `PreToolUse` and `PostToolUse` use `matcher: "*"`, so
they fire on **every tool call**. Each event writes one JSON line into the plugin
data directory; that line carries the session id, working directory, model,
permission mode, transcript path, and — for `UserPromptSubmit` and `Stop` — the
prompt text and the last assistant message. Nothing is uploaded.

Processes it starts: `powershell.exe` for the tray icon, for enumerating desktop
windows (8 s timeout), for bringing the host window to the front and setting the
clipboard, and for the WinForms file and folder pickers. Arguments are passed as
an array, never through a shell.

Network: loopback only. The Node service binds the port the host gives it and
the page talks to it with relative paths. `servers.mcp.json` points at
`http://127.0.0.1:9/mcp/bunny-ball` as a placeholder; the host routes the real
endpoint. **No outbound request to any host.**

Agent, sessions and tools: it declares `session.read` and `session.run`, runs
Agent turns (`context.agent.run`, `agent.create`, `agent.answer`), and calls one
host tool to reopen its own surface when the page has died. Relay prompts ask the
target session to run `session_send`.

Device: the microphone, for voice input (`getUserMedia({audio})`,
`miniapp.speech.transcribe`, with the Web Speech API as a fallback). No camera,
no system notifications, no screenshots, no screen recording, and it does not
read the MiniMax Code page you are currently looking at.

Attachments: when you attach a text file, its content is inlined into the
message, which means it is sent into the Agent turn.

## Known limits

- Windows only (see "Tested environment").
- Depends on the host's unpublished internal layout (see "Data & access").
- The ball's permission menu reuses the host's icons and the host's Chinese menu
  labels so that it looks the same as the host; the host's internal identifiers
  are not shipped.
- The self-test in `tests/` needs the development harness (`tools/`), which is
  not part of this package; see `tests/README.md`.
- Artwork provenance is documented in `ARTWORK.md` and `PROVENANCE.md`; the
  author confirms that the artwork and the reproduced host icons may be
  redistributed with this package.

## License

MIT — see [LICENSE](LICENSE).
