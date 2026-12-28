# Skydive Computer Use (`skydive-cu-miniapp`)

English | [简体中文](README.zh-CN.md)

A macOS console for the Skydive floating capsule and its independent AI cursor. It shows whether
the floating overlay, native helper, system permissions and frontmost app are ready, lets you
start, collapse, expand or restart the overlay (also `⌥⌘S`), previews the AI cursor once, chats
with the Mini App's own AI in the page (streaming replies, stop, new chat, tool-approval and
questionnaire cards, open in the Host side panel), and puts a draft instruction into the chat
composer for you to review before sending. The interface is in Chinese.

## What you can do

- **Status cards**: floating capsule state (expanded / collapsed / not running), native helper
  version and last AI cursor action, Accessibility and Screen Recording permission state, and the
  current frontmost application.
- **Capsule controls**: start the overlay when it is not running, collapse it to the small top
  orb or expand it again, restart the overlay process, and read the result of each action in the
  page and in the recent-actions table.
- **AI cursor test**: briefly shows the blue AI cursor and click ripple once at the center of the
  main display without moving your own mouse pointer.
- **AI chat**: write a message and send it with Enter (Shift+Enter for a new line) or a preset
  chip, then read the Agent's reply as it streams. Stop a running turn, start a new conversation,
  open the current conversation in the Host side panel, and answer the Agent's tool-approval and
  questionnaire cards in the page: allow once / deny, single or multiple choice with free-text
  "other", and Plan review Markdown. The conversation id and history (up to the last 80 user,
  assistant and tool-name entries) are saved in `dataDir/chat.json`; pending approval and question
  cards are temporary and are not restored after a reload. The composer draft is kept in
  `localStorage`.
- **Send to main chat**: edit an instruction, then click "填入对话输入框". MiniMax Code shows its
  own confirmation dialog and only appends the text to the chat draft after you confirm; it never
  sends the message. The draft is saved locally and restored after a reload.
- **Recent actions**: the last 20 capsule and cursor operations with time, label and result.

## Install

Requires MiniMax Code 3.1.20 or later on macOS, plus Xcode Command Line Tools (`swiftc`) to
compile the bundled Swift helper on first use.

To install it, copy this directory (including the hidden `.minimax-plugin/`) into the MiniMax
Code plugins directory as `skydive-cu-miniapp/` (`~/.minimax/plugins/skydive-cu-miniapp/` by
default), restart MiniMax Code, then open "Skydive 电脑操作" from the Mini App entry or ask the
Agent to open it. The companion `skydive-cu` plugin is not required: this package compiles and
reuses the same cached helper on its own. The AI chat runs its turns with the Agent (and model) of
the chat this Mini App is open in, or the primary Agent outside a chat, in the Mini App's own
hidden sessions.

## Tested environment

- MiniMax Code 3.1.30 on macOS 27.2.1 (arm64), Swift 6.4.4. Installed through the Host
  `miniapp publish` flow, opened in the side panel, and exercised in the in-app Browser
  (549 × 754 viewport).
- Exercised: initial page load (status cards, floating overlay, helper v2.2.2, both permissions
  granted, frontmost app, version v2.3.0); the AI chat card with an empty state; chat draft saved
  across a reload; preset chip filling the composer; a real Agent turn that streamed and ended
  with the reply "你好" (the stop button was visible and enabled, send and new-chat disabled during
  the run, and the transcript was saved to `dataDir/chat.json`); a follow-up turn in the same
  session that remembered the earlier reply; a reload that restored the conversation history; a
  Markdown reply rendered as a heading, list and inline code with raw `<img onerror>` text
  escaped as plain text (no `img` or `script` element created, no dialog or console error);
  stopping a long reply while it streamed (partial text kept with the note "已停止" and feedback
  "已停止。"); a real `ask_user` questionnaire rendered as a single-choice card, its required
  validation when submitted empty, the mutual exclusion between a radio option and "other" text,
  and the answered summary "你更喜欢哪一个？：甲" followed by the Agent reply "甲"; two chained
  questionnaires (single choice "红", then multiple choice "苹果" plus "other" text "橙子",
  summary "水果？：苹果、橙子") and the final Agent reply; "在侧栏打开" showing
  "已在侧栏打开对话。" with the session tab visible in the Host side panel; a reload that kept
  the 15 persisted entries while dropping the temporary question cards; the "填入对话输入框"
  Host confirmation dialog opened and cancelled ("已取消，没有填入任何内容。"); "新对话"
  clearing the feed, showing "已开始新对话。", saving an empty `chat.json` and staying empty
  after a reload.
- Server smoke (`node` against the package entry with a temporary `dataDir`): `GET /api/chat`
  empty state, `POST /api/chat` sanitizing roles, statuses and tool names, truncating text to
  20,000 characters and keeping the newest 80 entries, 400 responses for malformed JSON,
  non-object bodies and oversized bodies, persisted data reloaded by a fresh server instance, and
  `/console`, `/api/capsule` and 404 behaviour unchanged.
- No console messages at warn/error level and no failed, 4xx or 5xx requests were recorded during
  the Browser checks.
- Not verified: the tool-approval card's "允许一次" / "拒绝" buttons against a real Host
  `permission.requested` event (every tool call in the test session was allowed without a prompt,
  so only the card rendering code and the `agent.reply` call path are reviewed, not exercised
  end-to-end); questionnaire expiry and `result_unknown` recovery paths; confirming the
  composer-append dialog and checking that the text lands in the draft (only the cancel path was
  exercised); a first-run `swiftc` compile from an empty helper cache (the helper was already
  compiled in this cache by the companion plugin); dark-theme rendering; a wider window than the
  549 px side panel; Intel Macs or other macOS versions.

## Data & access

- **State in `context.dataDir`**:
  - `actions.json`: the last 20 capsule and cursor operation records (`ts`, `action`, `label`,
    `ok`, `detail`), written atomically as each operation completes.
  - `chat.json`: the AI chat transcript — `{ sessionId, messages }`. `sessionId` is the
    Mini App's own session id (trimmed to safe characters, at most 128 characters). `messages`
    holds at most the last 80 entries, each either `{ role: "user" | "assistant", text, status? }`
    (text truncated to 20,000 characters; assistant status `done`, `error`, `aborted` or
    `interrupted`) or `{ role: "tools", names }` (up to 20 tool names, 80 characters each).
    Permission and questionnaire cards are not saved. Writes are atomic (temp file + rename).
- **Shared cache outside `dataDir`** (`~/Library/Caches/mcode-skydive-cu/`): this package shares a
  cache directory with the companion `skydive-cu` plugin so both use one helper binary and one
  floating overlay. This path is application-defined, not a MiniMax Code Host API.
  - `cu-<hash>`: the compiled native helper (`swiftc -O <bundled cu.swift> -o <tmp>` on first use,
    then chmod 755 and rename).
  - `octopus-sprite.webp`: copied from `miniapp/node/assets/` for the overlay artwork.
  - `servers/<pid>`: an empty lease file created for this Node process while it runs and removed
    on exit, so the overlay stays alive while the Mini App is running.
  - Reads `chat.pid`, `agent-cursor.json` and `agent-target.json`; writes `agent-cursor.json` when
    the AI cursor test runs. The helper writes `chat.pid`, `chat.state`, `chat.expand` /
    `chat.collapse` flags and removes its PID file when it exits. These files hold only process
    and cursor coordinates/kind/timestamp data.
- **Browser storage**: `localStorage` keys `skydive-cu.draft` (unsent "填入主对话" text) and
  `skydive-cu.chat.draft` (unsent AI chat message text); each key is removed when its field is
  empty.
- **Processes**: on first use runs `swiftc -O` to compile the bundled Swift source; runs
  `cu-<hash>` with `doctor` and `chat --status` / `chat --expand` / `chat --close`; starts a
  detached `cu-<hash> chat --daemon` overlay process that exits about 3 seconds after the last
  lease file disappears. Arguments are passed as arrays, never through a shell, and no user input
  is placed on a command line.
- **Native helper scope**: this Mini App only invokes the `doctor` and `chat` commands above. The
  bundled Swift source also contains screenshot, input, and voice commands used by the companion
  command-line tool; this Mini App never invokes them and never requests microphone, camera or
  notification access.
- **Network**: none. The Node process makes no outbound requests; the page calls only its own
  same-origin routes `/console`, `/api/state`, `/api/capsule`, `/api/cursor-test` and
  `/api/chat`.
- **Agent access**: the manifest declares `permissions.agent: ["run"]`. The page uses
  `window.miniapp.agent` — `run`, `answer`, `reply`, `cancel` and `open` — to run turns in this
  Mini App's own hidden sessions, which have the Agent's full capabilities (files, shell, Skills
  and MCP servers such as `skydive-cu`); message text is sent to the Agent and model through the
  Host like a normal chat turn. The page renders permission and questionnaire cards itself and can
  show the session tab in the Host side panel with "在侧栏打开". It does not read or list the
  user's conversations, does not call `session.*`, does not call tools or Connectors directly, and
  does not use Host navigation. Inside a hidden session the Agent cannot control Mini Apps and
  `@`-mentions do not cold-start other apps. `window.miniapp.host.composer.append` uses the Host's
  own confirmation dialog to append text to the current chat draft; this page does not send
  messages through it.

## Files

```text
.minimax-plugin/plugin.json       Plugin manifest
package.json                      Mini App declaration
miniapp/miniapp.json              Payload roots, Node entry, page route, permissions, engines bound
miniapp/client/index.html         Console page served at /console
miniapp/node/server.mjs           Node entry: HTTP routes, native helper bridge, action log, chat store
miniapp/node/native/cu.swift      Bundled Swift source for the floating overlay and AI cursor
miniapp/node/assets/octopus-sprite.webp  Overlay mascot artwork
icon.png                          Plugin icon
README.md / README.zh-CN.md       Documentation
catalog.json                      Bilingual catalog metadata
LICENSE                           MIT license
```

## License

[MIT](./LICENSE)
