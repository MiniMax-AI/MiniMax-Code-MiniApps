# Cangshu Zhitou (仓鼠智投)

[简体中文](README.zh-CN.md)

A lightweight market dashboard for MiniMax Code: watchlists, A-share and US market overviews,
dark-market contracts, US funds, stock/ETF search, quote details with intraday and K-line charts,
news, and optional AI analysis through MiniMax Code's built-in model.

## What it does

- **Watchlist**: save up to 50 A-share, US, HK, ETF and index symbols; quotes and add/remove.
- **A-share / US markets**: indices, advance/decline distribution, rankings (A-share), search,
  and quote detail pages with intraday, 5/15/30/60-minute and daily/weekly/monthly K-lines,
  MA5/10/20/60, volume, MACD, fund flow and related news.
- **Dark market**: contract list, quotes, plates and 24h/UTC fund flow.
- **US funds**: hot/all fund lists, market themes and FX reference.
- **News**: 7×24 flash news, watchlist-related news and an AI daily briefing.
- **AI**: the detail page can run **AI 研判** and the news page can run **AI 今日简报**. Both call
  `window.miniapp.agent.run`; the first call asks for Agent permission. If the permission is turned
  off in plugin settings, the page reports `PERMISSION_DENIED` and the rest of the app keeps working.

## Install and open

1. Copy this directory, including the hidden `.minimax-plugin/`, to the MiniMax Code plugins
   directory as `cangshu-zhitou/` (`~/.minimax/plugins/cangshu-zhitou/` by default).
2. Restart MiniMax Code, confirm the plugin is enabled, then ask the Agent to "Open Cangshu Zhitou"
   or open it from the Mini App list.

Requires MiniMax Code 3.1.20 or later (the package uses `permissions` and `window.miniapp`).

## Tested environment

- MiniMax Code 3.1.30.266 on Windows 11 (x64).
- Verified: `npm run validate` reports `plugins/jared73/cangshu-zhitou: OK`, `examples/hello-miniapp: OK`
  and `repository: OK`; the equivalent installed package is reported `running` by MiniMax Code
  (Host inspect).
- `npm test` on this Windows 11 machine: 113 passed, 2 failed, 2 skipped. Both failures are `EPERM`
  creating symlinks in `test/files.test.mjs` because the local account lacks symlink privilege;
  they are unrelated to this package.
- Not verified in this pass: the dashboard tabs and interactive flows (not re-exercised during this
  packaging pass), live third-party quote endpoints at submission time, and the AI 研判 / AI 今日简报
  Agent flow end to end (requires network access and an Agent permission prompt).

## Data & access

- Files: reads its own `miniapp/client/` assets; writes and reads `watchlist.json` in the
  Host-provided `context.dataDir`. No Host files are read.
- Network (HTTPS from the Node service): `api2.huangjinetf.com` (quotes, rankings, dark-market and
  fund data), `hq.sinajs.cn` and `quotes.sina.cn` (A-share quotes and K-lines), and
  `searchapi.eastmoney.com`, `push2his.eastmoney.com`, `search-api-web.eastmoney.com`,
  `np-anotice-stock.eastmoney.com`, `newsapi.eastmoney.com` (search, K-lines, news and
  announcements). No user credentials are sent; the Eastmoney suggest URL carries the fixed public
  web token used by Eastmoney's own site.
- Agent turns: declares `permissions.agent: ["run"]`; the page calls `window.miniapp.agent.run`
  for AI 研判 and AI 今日简报. No conversations are read; no tools or Connectors are called.
- Processes, microphone, camera, notifications, Host navigation, file handlers: none.
- State: watchlist in `context.dataDir/watchlist.json`; page UI preferences in `localStorage`
  (`yj-hero-expanded`) and `sessionStorage` (`yj-return-tab`).

## License

[MIT](./LICENSE)
