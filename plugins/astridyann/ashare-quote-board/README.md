# A-Share Quote Board (`ashare-quote-board`)

A minimal live quote board for Chinese A-shares: three index cards, a focus card for CATL
(300750) with PE(TTM), PB and market capitalisation, and a sortable watchlist of battery-chain
names. The Node entry fetches quotes over HTTPS and serves one page, and the page refreshes
itself every 20 seconds.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `ashare-quote-board/` (`~/.minimax/plugins/ashare-quote-board/` by default).
Restart MiniMax Code and ask the Agent to "Open A-Share Quote Board".

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (10.0.26300, x64). Installed from this directory, opened
  through the Agent, page rendered.
- Client acceptance exercised: the board rendered with live quotes for all three indices and all
  six watchlist names; sorting by PE(TTM) reordered the table and updated `aria-sort`; the name
  filter reduced the table to the matching row and restored every row when cleared; the refresh
  button updated the timestamp; the page console reported no errors and no request failed.
- The Eastmoney quote endpoint refused connections from the test network, so the board served
  Tencent Finance quotes instead; both sources returned the same values for every symbol shown.

## Data & access

- Files: reads `miniapp/client/index.html` and serves it as the page. Writes
  `<dataDir>/quote-snapshot.json`, the last quote snapshot, written atomically inside the Host's
  private `context.dataDir`; the page keeps its sort order and filter in browser `localStorage`.
- Network: outbound HTTPS GET to `push2.eastmoney.com` (primary), `qt.gtimg.cn` and
  `hq.sinajs.cn` (fallbacks), for quote data only. No credentials are sent and no account is
  required.
- Processes: none spawned.
- Agent turns: none; the board calls neither the Agent nor the tool API.
- Conversations read: none.
- Tools and Connectors called: none.
- Microphone, camera, notifications: not used.
- Host navigation read: not used.
- File extensions handled: none.
- State: `context.dataDir` for the quote snapshot; browser `localStorage` for view preferences.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /board
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
