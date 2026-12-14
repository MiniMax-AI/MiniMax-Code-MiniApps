# Outfit Coach (`outfit-coach`)

A Mini App that gives you complete outfits by occasion for your height and weight, with a search
keyword and a shopping entry for every item, plus an AI option that writes a custom outfit on request.

## What it does

- Six occasions (work, date, weekend, sport, travel, formal), two complete outfits each. Every item
  lists the garment, the fit and material to look for, a search keyword, and a price range.
- Every item has three shopping entries that open a search result page in your browser (JD,
  Xiaohongshu, Taobao) and a button that copies the keyword, so you can paste it into any shopping
  app. Clicking an entry also copies the keyword.
- A body profile (height, weight, per-item budget, body-type option). Items above the budget are marked. The body-type option adds fit rules and goes into the AI prompt; it does not change the preview images.
- "AI 定制": runs one Agent turn with your profile, the selected occasion and an optional note,
  streams the plan into the page, and lets you continue, cancel or save it.
- "我的清单": saved outfits and saved AI plans, stored on this machine.

The app does not read prices or stock. Prices, stock and sizes are whatever the opened platform
shows. The outfit preview images show an AI-generated virtual model wearing the pieces. They are
illustrations, not product photos, and the model is not a real person.

The page is in Chinese.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `outfit-coach/` (`~/.minimax/plugins/outfit-coach/` by default; the root README's
Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open 穿搭教练".

Requires MiniMax Code 3.1.20 or later.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (build 10.0.26300). Installed from a workspace package and
  opened through the Agent.
- Exercised in the app's Browser: initial view and layout, switching all six occasions, saving an
  outfit and reloading the page, changing the budget (items above it are marked), copying a keyword,
  one AI generation with save, a follow-up turn that was cancelled, and the console and network
  logs (no errors, no failed requests). All twelve preview images load. The body-type option was
  selected, saved, and still applied after a reload.
- Not verified: dark theme rendering (both themes are defined; only the light theme was looked at),
  the "在对话中查看" button, the in-page tool-approval and questionnaire cards, and opening the
  JD / Xiaohongshu / Taobao links from the page.

## Data & access

- Files: reads its own `miniapp/client/*` and `miniapp/node/server.mjs`. Writes one JSON file,
  `state.json`, in the Host-provided `context.dataDir` (body profile, saved outfits, saved AI
  plans), written atomically.
- Network: the app makes no requests. The shopping entries are ordinary links to
  `search.jd.com`, `www.xiaohongshu.com` and `s.taobao.com` that open in your browser when
  you click them.
- Processes: none.
- Agent turns: `permissions.agent: ["run"]`. One turn per click on "生成一套" or "在上一套上调整",
  through `window.miniapp.agent.run`. The page streams the reply, shows any
  `permission.requested` for a decision in the page, and offers `agent.open` when the Agent asks
  a question.
- Conversations read: none. `permissions.session` is not declared.
- Tools and Connectors called: none.
- Microphone, camera, notifications: not used.
- Host navigation read: not used. The page follows the Host theme through `host.ui.subscribe`.
- Clipboard: writes the search keyword when you click a shopping entry or "复制关键词".
- State: `context.dataDir/state.json`, plus the selected occasion in the page's `localStorage`.
- Minimum client: MiniMax Code 3.1.20 (`permissions`, `window.miniapp`).

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/styles.css     Page styles
miniapp/client/app.js         Page logic
miniapp/client/data.js        Occasions, outfits, fit rules and body-type options
miniapp/client/images/        Twelve AI-generated outfit previews (a virtual model wearing each outfit)
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
