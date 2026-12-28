# Skydive Computer Use (`skydive-cu-miniapp`)

English | [简体中文](README.zh-CN.md)

A macOS console for the Skydive floating capsule and its independent AI cursor. It shows whether
the floating overlay, native helper, system permissions and frontmost app are ready, lets you
start, collapse, expand or restart the overlay (also `⌥⌘S`), previews the AI cursor once, and
puts a draft instruction into the chat composer for you to review before sending. The interface
is in Chinese.

## What you can do

- **Status cards**: floating capsule state (expanded / collapsed / not running), native helper
  version and last AI cursor action, Accessibility and Screen Recording permission state, and the
  current frontmost application.
- **Capsule controls**: start the overlay when it is not running, collapse it to the small top
  orb or expand it again, restart the overlay process, and read the result of each action in the
  page and in the recent-actions table.
- **AI cursor test**: briefly shows the blue AI cursor and click ripple once at the center of the
  main display without moving your own mouse pointer.
- **Ask the AI**: edit an instruction (preset chips fill the textarea), then click
  "填入对话输入框". MiniMax Code shows its own confirmation dialog and only appends the text to the
  chat draft after you confirm; it never sends the message. The draft is saved locally and
  restored after a reload.
- **Recent actions**: the last 20 capsule and cursor operations with time, label and result.

## Install

Requires MiniMax Code 3.1.20 or later on macOS, plus Xcode Command Line Tools (`swiftc`) to
compile the bundled Swift helper on first use.

To install it, copy this directory (including the hidden `.minimax-plugin/`) into the MiniMax
Code plugins directory as `skydive-cu-miniapp/` (`~/.minimax/plugins/skydive-cu-miniapp/` by
default), restart MiniMax Code, then open "Skydive 电脑操作" from the Mini App entry or ask the
Agent to open it. The companion `skydive-cu` plugin is not required: this package compiles and
reuses the same cached helper on its own.

## Tested environment

- MiniMax Code 3.1.30 on macOS 27.2.1 (arm64), Swift 6.4.4. Installed through the Host
  `miniapp publish` flow, opened in the side panel, and exercised in the in-app Browser.
- Exercised: initial page load and status cards (floating overlay, helper v2.2.2, both permissions
  granted, frontmost app); starting the capsule, collapsing it and expanding it again
  (expanded → collapsed → expanded, recent-actions table updated); the AI cursor test at
  `(735, 478)`; document draft saved across a reload and then cleared; the "填入对话输入框"
  confirmation dialog opened and cancelled (the page then showed its cancelled message).
- No console messages at warn/error level and no failed, 4xx or 5xx requests were recorded during
  these checks.
- Not verified: confirming the composer-append dialog and checking that the text lands in the
  draft (only the cancel path was exercised); a first-run `swiftc` compile from an empty helper
  cache (the helper was already compiled in this cache by the companion plugin); dark-theme
  rendering; Intel Macs or other macOS versions.

## Data & access

- **State in `context.dataDir`**: `actions.json`, the last 20 operation records
  (`ts`, `action`, `label`, `ok`, `detail`), written atomically as each operation completes.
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
- **Browser storage**: `localStorage` key `skydive-cu.draft` holds the unsent instruction text; it
  is removed when the textarea is empty.
- **Processes**: on first use runs `swiftc -O` to compile the bundled Swift source; runs
  `cu-<hash>` with `doctor` and `chat --status` / `chat --expand` / `chat --close`; starts a
  detached `cu-<hash> chat --daemon` overlay process that exits about 3 seconds after the last
  lease file disappears. Arguments are passed as arrays, never through a shell, and no user input
  is placed on a command line.
- **Native helper scope**: this Mini App only invokes the `doctor` and `chat` commands above. The
  bundled Swift source also contains screenshot, input, and voice commands used by the companion
  command-line tool; this Mini App never invokes them and never requests microphone, camera or
  notification access.
- **Network**: none. The Node process and page make no outbound requests; the page calls only its
  own same-origin `/api/state`, `/api/capsule`, `/api/cursor-test` and `/console` routes.
- **Agent turns, conversations, tools, Connectors**: none. `window.miniapp.host.composer.append`
  uses the Host's own confirmation dialog to append text to the current chat draft; this page does
  not read conversations or send messages. Host navigation read is not declared or used.

## Files

```text
.minimax-plugin/plugin.json       Plugin manifest
package.json                      Mini App declaration
miniapp/miniapp.json              Payload roots, Node entry, page route, engines bound
miniapp/client/index.html         Console page served at /console
miniapp/node/server.mjs           Node entry: HTTP routes, native helper bridge, action log
miniapp/node/native/cu.swift      Bundled Swift source for the floating overlay and AI cursor
miniapp/node/assets/octopus-sprite.webp  Overlay mascot artwork
icon.png                          Plugin icon
README.md / README.zh-CN.md       Documentation
catalog.json                      Bilingual catalog metadata
LICENSE                           MIT license
```

## License

[MIT](./LICENSE)
