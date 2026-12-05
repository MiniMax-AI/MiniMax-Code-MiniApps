# Daily News Briefing (`miniapp-52d26296-e0f9-462a-ab2f-e917d2508233`)

English | [简体中文](README.zh-CN.md)

A daily briefing page for MiniMax Code. It collects news from overseas and independent outlets, leaves out
Chinese-mainland official media, and adds "on this day in history", "people of the day" and a "picture of the
day" from Chinese Wikipedia. The page refreshes itself every hour and marks what is new since you last looked.

## What it shows

- **Today's news** — headlines from six feeds: BBC 中文, 德国之声 (DW), 法广 RFI, 中央社, 纽约时报中文网 and a
  Google News aggregation. Items published by Chinese-mainland official media are removed (a list of central
  and local official outlets, their domains, a `XX日报` pattern and every `.gov.cn` host), duplicates are
  merged, and the rest is sorted by time. The status bar shows how many items were filtered, and a details
  panel names the outlets that were blocked.
- **On this day in history** — the events and holidays on today's date page of Chinese Wikipedia.
- **People of the day** — the featured article, plus the people born and the people who died on this date,
  each with a short extract and a thumbnail, newest year first.
- **Picture of the day** — the image Wikipedia features for today.

The page also has keyword search, source filters, a theme switch (system / light / dark), keyboard tab
navigation, and a button that marks new items as read.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as
`miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/` (`~/.minimax/plugins/` by default; the root README's Install
section explains where that directory is). Restart MiniMax Code and ask the Agent to "打开每日新闻简报".

## Use

The page opens on the 今日要闻 tab. Items that arrived since your last visit carry a 新 badge, and a banner at
the top says how many there are; 标为已读 clears them. The page refreshes every hour, and also when the day
changes or the stored data is stale; a countdown shows when the next refresh is due, and 刷新 fetches now.
If one feed fails, the page says so and keeps the rest.

## Tested environment

- MiniMax Code 3.1.23 on Windows 10.0.26300 x64. Installed from this directory, opened through the Agent, and
  checked in the side panel: all four tabs, keyword search, source filters, the empty state, light and dark
  themes, keyboard tab navigation, manual refresh, the new-item banner, read state surviving a reload, and view
  state restored after reopening.
- Requires MiniMax Code 3.1.20 or later, because the manifest declares `engines.mcode`.
- Not tested: macOS, and MiniMax Code versions other than 3.1.23.

## Data & access

- Files: reads only its own `miniapp/` payload. Writes `briefing-state.json` (the last snapshot and the read
  state) under the plugin's `context.dataDir`, replacing it atomically. Writes nothing else.
- Browser storage: `localStorage` keeps view preferences (active tab, filters, search text, theme).
- Network: GET requests only, to `feeds.bbci.co.uk`, `rss.dw.com`, `www.rfi.fr`, `feeds.feedburner.com`,
  `cn.nytimes.com`, `news.google.com` and `zh.wikipedia.org`; the page loads thumbnails and the picture of
  the day from `upload.wikimedia.org`. No account, no credentials, and nothing is sent anywhere else.
- Processes: none.
- Agent turns, conversations and tools: none. The Mini App declares no `permissions`.
- Microphone, camera and notifications: not used. New items are announced inside the page only.
- File extensions opened: none. It does not read which MiniMax Code page you are on; it reads the Host theme.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, window size
miniapp/client/index.html     The page served at /briefing
miniapp/client/app.js         Tabs, search, filters, refresh timer, read state
miniapp/client/styles.css     Layout and the light and dark themes
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }, routes, hourly refresh
miniapp/node/news.mjs          RSS parsing, the official-media filter, dedupe, sorting
miniapp/node/sources.mjs      The six feeds and the block lists
miniapp/node/wiki.mjs         Chinese Wikipedia: date page, featured feed, people
miniapp/node/store.mjs        Snapshot persistence under context.dataDir
miniapp/node/http.mjs         Small fetch helper with a timeout and retries
miniapp/node/miniapp-api.ts   Type declarations for the runtime context; not loaded at runtime
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
