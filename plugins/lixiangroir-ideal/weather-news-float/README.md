# 天气 · 行情挂件

A small desktop widget that keeps the three things you look at most — the weather outside, the
quotes you care about, and the headlines you skim — on top of your work window. It opens in the side panel
like any Mini App, and one button pops it out into its own always-on-top window that you can leave
there for the rest of the day.

- **Weather** — the current temperature and condition, what it feels like, the humidity, the wind
  speed and a three-day outlook with the chance of rain. The city is typed in Chinese in the weather
  card; when several places share that name, the first one the geocoder answers with is used.
- **Your quotes** — a short watchlist, one row per entry: the name, the price, and the change with
  a triangle and a signed number, so the direction never depends on colour alone. Red is up and
  green is down, the mainland convention.
- **A few headlines** — the 要闻 column from China News Service and the 科技 column from IT Home. Each
  headline links to the original article.

## Requirements

The package declares `surface.window`, so it needs **MiniMax Code 3.1.2 or later**. On older
clients the package is rejected at install time — that is the cost of having a real desktop window
instead of a page in the side panel.

## Opening it

Open **天气 · 行情挂件** from the plugin entry, or ask the Agent to open it. It then lives in the
side panel next to the conversation.

Inside the panel the button in the top bar pops the page out into its own window (360 × 560 by
default, resizable, always on top, no title bar). The window can be dragged by the strip at the
top, and the same button — or Cmd/Ctrl+W, which the Host handles — brings the page back to the
  side panel.

Two more switches sit in the bottom bar:

- **置顶** turns the always-on-top flag on and off.
- **鼠标穿透** lets mouse events fall through to whatever is underneath, so the widget never gets in
  the way of the work window. A window that ignores the mouse cannot be clicked either, so moving
  the pointer over the widget switches the flag off again by itself.

## The watchlist

The list starts with four indices — 上证指数, 沪深300, 创业板指 and 科创50 — so there is something on
screen before you configure anything. Add an entry by typing a six-digit A-share code (`600519`), a
prefixed code (`sh600519`, `sz000001`, `bj430047`) or the name of a common index (`沪深300`,
`创业板指`, `科创50`, `上证50`, `中证500`, `中证1000`, `北证50`, `深证成指`, `上证指数`). Anything else is
rejected: the route accepts a fixed allow list and cannot be used as a general proxy.

The list is stored in the Host-provided data directory and survives a restart. This widget is a
separate package from the 天气 · 新闻看板 dashboard, so it keeps its own list — the dashboard is
where names, precious metals, crude oil and Bitcoin live.

## Tested environment

- MiniMax Code **3.1.24** on **Windows 11** (Windows 10.0.26200, x64), Node.js 24.16.0.
- The package's own self-tests live in `tests/` and run with Node's built-in test runner:
  `node --test "plugins/lixiangroir-ideal/weather-news-float/tests/*.test.mjs"` — 16 cases, all
  passing. They cover the input allow list, the market prefixes, the price and change formatting, the
  direction of a quote and the weather shaping, so the rules can be checked without opening the app.
- Client acceptance: published and opened the Mini App; confirmed the page is not blank and that
  the weather, the quotes and the news all render; typed a city into the weather card and confirmed
  that the place changed; checked the light and the dark theme; confirmed that the pop-out button
  moves the page into its own window and that the button there brings it back to the side panel;
  confirmed the always-on-top switch follows the window state and that turning on the click-through
  switch turns it off again as soon as the pointer moves over the widget; added an entry to the
  watchlist and removed it again; switched between the two news columns; confirmed that the board
  shows no horizontal overflow at the narrowest window the package allows.
- Not verified: the widget was only exercised with the quote source that answers first — there is
  no second quote source behind it, so a failing source shows that one row as unavailable rather
  than silently showing a stale number.

## Data & access

- **Files read** — `miniapp/client/index.html` from the installed package, served on the assigned
  loopback port.
- **Files written** — `watchlist.json` in the Host-provided `context.dataDir`, written atomically
  (temporary file plus rename). The directory location is opaque and chosen by the Host.
- **Browser storage** — `localStorage` holds the view preferences: the theme and the news column,
  and the city typed into the weather card.
- **Network hosts** (all read-only, outbound HTTPS from the Node service): `api.open-meteo.com`,
  `geocoding-api.open-meteo.com`, `push2.eastmoney.com`, `www.chinanews.com.cn`, `www.ithome.com`.
- **Spawned processes** — none. All upstream calls are made with the Node runtime's own `fetch`.
- **Agent turns** — none. The app never starts an Agent run.
- **Conversations read** — none.
- **Tools called** — none.
- **Microphone, camera, notifications** — not used.
- **Host navigation read** — not used.
- **Declared access** — none beyond the standard Mini App runtime. The manifest declares no
  `hostConnectorAccess` provider, no `agentAccess`, no `toolAccess`, no `deviceAccess`, and no
  `hostAccess`.

[简体中文](README.zh-CN.md)
