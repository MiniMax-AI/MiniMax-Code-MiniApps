# Java Review Board (`miniapp-31790415-da2f-4eb6-8b4f-de8e985a91d0`)

Paste numbered Java study material — questions, code snippets, concept lists — and the board turns
it into numbered entries. Every entry carries a short explanation, example code and common
pitfalls, plus a mastered / needs-review status, so the same list can be reviewed again and again.

- Numbering: `①②③④`, `(1)`, `1.` and `1、` are all recognised; a number inside a fenced code
  block never starts a new entry.
- Built-in library: anonymous inner classes, reference types and `String`, interface `extends`
  versus dependency, upcasting and polymorphism, `ArrayList` growth, double-brace initialisation.
  Each entry keeps the same three sections and answers offline, instantly.
- Agent generation: any other entry can be explained by the local MiniMax Code Agent on demand
  ("AI 讲解"); the reply is split into the same three sections and stored with the entry.
- Review: type a number such as `④` to jump to that entry; "开始复盘" walks the list (needs-review
  entries first), hides the explanation until you ask for it, and marks entries as you go.
- Storage: everything stays on this machine. No external account and no network request.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-31790415-da2f-4eb6-8b4f-de8e985a91d0/` (`~/.minimax/plugins/<plugin-id>/` by
default; the root README's Install section explains where that directory is). Restart MiniMax Code
and ask the Agent to "打开 Java 复盘本".

## Use

1. Paste numbered content into 导入内容 and press 解析并导入. Re-importing the same numbers updates
   those entries instead of duplicating them.
2. Type the entry you want to review (for example `④`) and press 定位.
3. Press 开始复盘: the explanation stays hidden until you press 显示讲解; mark the entry 已掌握 or
   需复习 and move on. Arrow keys page through the list, Space toggles the explanation, `1` / `2`
   mark the entry.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (build 10.0.26300, x64). Published from the workspace package,
  opened through the Host in the in-app Browser.
- Exercised in the opened page: parsing `①②③④` and `1.` entries (including a number inside a
  code block that was correctly ignored), import and re-import, locating `④`, the review overlay
  (hide/show explanation, marking, paging), status filters, the search empty state, light and dark
  themes, and a reload that kept every entry and status.
- One live Agent turn was exercised: an entry outside the built-in library was explained by the
  local Agent and stored with the three sections.
- The package declares `permissions` and `engines.mcode >= 3.1.20`, so it needs MiniMax Code
  3.1.20 or later.
- Not verified: a run that pauses on an Agent questionnaire, and the permission-denied path when
  the user switches "Agent 运行" off in the plugin settings.

## Data & access

- Files: reads its own `miniapp/client/` payload at start. Writes one JSON document
  (`state.json`, plus a temporary file while writing) in the Host-provided `context.dataDir`; a
  file that cannot be parsed is renamed to `state.corrupt-<timestamp>.json` and never silently
  overwritten.
- Network: none. The page and the Node service talk over the loopback port the Host assigns.
- Processes: none.
- Agent turns: `permissions.agent: ["run"]` — one `context.agent.run` turn per "AI 讲解" click,
  with the entry text as the prompt. The prompt asks the Agent to answer without tools; a run that
  pauses on a questionnaire is rendered in the page and continued with `context.agent.answer`.
- Conversations read: none.
- Tools and Connectors called: none.
- Microphone, camera, notifications: not used.
- Host navigation read: not used.
- File extensions handled: none.
- State: entries, statuses and explanations in `context.dataDir/state.json`; view preferences
  (filter, search, theme, expanded entries) in the page's local storage.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/styles.css     Page styles (light and dark)
miniapp/client/app.js         Page logic: import, locate, review, status, explanations
miniapp/node/server.mjs       Node entry: start(context) → { dispose }, HTTP routes, Agent turns
miniapp/node/parse.mjs        Numbered-content parsing and review-target matching
miniapp/node/knowledge.mjs    Built-in explanation library
miniapp/node/store.mjs        Durable state in context.dataDir (atomic writes)
miniapp/node/miniapp-api.ts   Type declarations for the runtime context; not loaded at runtime
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
