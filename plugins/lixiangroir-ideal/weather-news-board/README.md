# 天气 · 新闻看板

A standalone Mini App that shows live weather, A-share and international commodity quotes, and seven
switchable news columns in one dashboard page.

- **实时天气** — current temperature, weather condition, apparent temperature, humidity and wind
  speed, plus a three-day forecast with precipitation probability. The city can be typed in Chinese
  (for example `南京`); **切换** cycles through the places that share that name.
- **自选股** — a personal watchlist of A-share codes, index names (`沪深300`, `科创50`) and
  international symbols (gold, silver, crude oil, Bitcoin futures, SGE gold 9999). Prices refresh
  on their own interval, separately from the news interval, and the card ends with a
  count of the rising, falling and unchanged entries.
- **按名称搜索** — the watchlist input also accepts a name. Typing `银行` lists 招商银行, 平安银行
  and the other matches; typing `沪深` puts 沪深300 first. The candidate list is picked with the
  mouse or with the arrow keys and Enter.
- **拖动排序** — every watchlist entry carries a grip handle in its top-left corner. Drag it to move
  the entry to another place in the list, in the two-column grid as well as in the narrow one. The
  handle is a real button, so with it focused the arrow keys move the entry up and down. The new
  order is written to the watchlist file, so it survives a reload and a restart.
- **新闻关键词筛选** — a filter field under the news tabs narrows the current column down to the
  entries that mention the words you typed. Words separated by spaces are combined with "or", the
  match covers the title, the summary and the source, and it does not care about case. The field is
  a view preference, so the filter is still there after a reload.
- **一键按涨跌幅排序** — two buttons above the watchlist sort the entries by what they did today:
  **涨幅** puts the biggest gainers first, **跌幅** puts the biggest losers first. The new order is
  written to the watchlist file like a dragged order, so it survives a reload. An entry whose quote
  is unavailable is put at the end, and entries with the same change keep their relative order.
- **新闻** — seven tabs: 要闻, 时政, 科技, 财经, 热榜 (Toutiao hot board), 抖音 (a feed of short
  videos) and 知乎日报. The refresh button in the top bar re-fetches the selected column right away,
  skipping the 60-second server cache.
- **抖音短视频** — the 抖音 tab is not a list of hot search words but a video feed: one video fills
  the card, scrolling down brings the next one, and the page keeps pulling more as you reach the
  end. The weather and the watchlist step aside while this tab is open, so the video gets the whole
  board. Videos start muted, because browsers do not allow sound without a click — the speaker button
  above the feed turns it on. The title under each video links to the post on douyin.com.
- **缓存优先渲染** — the page paints the values it saw last before it asks the service for new
  ones. A panel that stays open next to the work window therefore shows its contents right away
  instead of empty cards while the service starts up, and it keeps showing them when the service
  is not there at all. While cached values are on screen a chip in the top bar says
  **缓存 · 多久之前**, so it is always clear how old the numbers are; the chip disappears as soon
  as live data arrives.
- **新内容不打断阅读** — a refresh that brings new articles does not replace the list you are
  reading. A bar above the list says **↑ N 条新的** instead, and nothing moves until you click it;
  clicking it swaps in the new column. The refresh button in the top bar is an explicit request, so
  it applies the new column right away.
- **三套刷新节奏** — the news follows the interval you pick in the top bar (15 s to 5 min), the
  quotes follow their own, and the weather follows a fixed ten-minute round. A panel that is left
  open for hours does not need the current conditions every minute, and asking the upstream that
  often is what makes it fail in the first place. The refresh button in the top bar still fetches
  everything at once.

The whole page reacts to the width of its container rather than to the window size, so it looks the
same whether it is opened in a narrow side panel or on a wide screen. The watchlist is laid out as a
grid that reflows to the available width, so every entry stays on screen instead of pushing the rest
below the fold.

When the container is narrow enough that the board can only be one column, the page tightens itself
into a scannable density on its own: the watchlist moves to the top, because a price is what is
looked at most; the weather card keeps the current conditions and the three-day outlook but drops
the hourly steps and the feels-like / humidity / wind row; the news column keeps the headlines and
drops the summaries; and the long hint under the watchlist disappears. Below 560 px of panel width
the page padding tightens as well, from 24 px to 14 px. There is no switch to flip and nothing to
configure — the same board is a full dashboard on a wide screen and a side panel you can scan at a
glance in a narrow one, while the two- and three-column layouts keep every element they had.

Each card carries its own resize handle in its bottom-right corner. Drag it to set that one card's
width and height: the weather card can be made narrow and short while the watchlist card stays wide,
and every size is remembered separately. The current size is shown while dragging, the content
scrolls inside a card whose height was set by hand, clicking a handle restores that single card to
the automatic size, and a **reset** button in the top bar puts every card back. When the weather
card and the watchlist card sit side by side and neither was sized by hand, they keep the same
height and the space that frees up is filled row by row with the hourly forecast. The three-column
layout applies the same rule explicitly, and there the two cards end up exactly as tall as the
taller of the two. Sizes restored from the browser storage are clamped to the current container, so
a size saved on a wide screen can never squash a card on a narrow one. The cards that share a row are kept inside the container as well: when their widths no longer fit, the part that sticks out over the minimum width is taken back in proportion, so equally wide cards still shrink evenly and a wide card stays wider than a narrow one instead of both being clamped to the same ceiling, and while a card is being dragged its neighbour gives way instead of letting the board run past the edge. The widths that come out of that are rounded with the largest-remainder method, so the row fills the container exactly instead of ending one pixel too wide and losing that pixel at the right edge. The size shown while dragging is the size that is actually applied.

Each card carries a focus button in its header: it hides the other two and gives that card the
whole board, and the same button — or **Exit focus** in the top bar — brings the full board back.

While a card is being resized, every card that shares its row shows the width range it can still
take, so it is visible when a neighbour has already given everything it can. The size badge shows
the same range next to the current size.

The resize handle is a real button: with it focused, the arrow keys change the width and the
height of that card — Shift makes the step larger — and Home puts the card back to its automatic
size.

Precious metals are always shown in **CNY per gram**. The raw USD-per-ounce quote and the FX rate
used for the conversion are kept in the row's tooltip, so the displayed number and the source
figure can be compared.

The board also keeps working while its own service is still coming up. The Host stops the Mini App
process whenever the page is hidden, so a page that is brought back to the front can find the
service gone. The page's requests share one backoff sequence instead of retrying on their own:
while the service's reachability is still unknown only the first request is actually sent, the
others wait for it to find out whether the service is there, and once the service is known to be
down no further request is sent at all — a single shared recovery chain probes it once per round.
A service that never comes up therefore costs seven requests in total (one first try plus six
backoff probes) instead of the twenty-one three endpoints would spend retrying separately. The
backoff is 0.4 s, 0.8 s, 1.6 s, 3.2 s, 6.4 s and 10 s, and after that it drops to one probe every
30 s, so the title bar's "service not ready, still retrying" notice stays true. A request that does
reach the service but fails because of an upstream source is not retried, so a broken source never
looks like a broken service. When the service comes back the page re-fetches all three endpoints by
itself. Adding or removing a watchlist entry waits for the same recovery, which is safe because
both operations are idempotent on the server.

The name search runs against the market's public search endpoint, not against a downloaded list.
One request returns the candidates for what was typed, and the names it finds are written to
`security-index.json` in the Host-provided data directory, so a name that was looked up before is
matched locally and offline. Downloading the whole market list was the obvious alternative, but
that takes close to a hundred pages of requests, and the upstream drops the connection after that
much traffic — and once it does, the quote endpoint the dashboard itself uses stops answering as
well. One request per search cannot do that. The upstream address is fixed: one path, a fixed set
of query parameters, and only the code, the name and the kind of each match are kept. The user
input is never forwarded anywhere else. A name is matched as a substring, and the candidates are
ordered by an exact name first, then a name prefix, then a name substring, with everything else
keeping the upstream order. When the upstream is unreachable the search falls back to the locally
known names and the built-in index and ETF names, so the input keeps working.

The reorder is sent to the server as a new order for the list that is already there, and the server
only accepts a permutation of it: the same entries, none of them twice, and nothing that is not
already in the watchlist. The reorder endpoint therefore cannot be used to add or remove entries
behind the allow list, and `tests/watchlist-order.test.mjs` pins that down. The drag itself is built
on pointer events instead of the HTML5 drag-and-drop API, because the panel the Mini App runs in
does not reliably deliver those; the move, the release and the cancel listeners sit on the window, so
the drag keeps following the pointer when it leaves the card. If the server refuses the new order,
the list is rendered again from the order the server still holds, so the board and the stored
watchlist cannot drift apart.

The one-click sort reuses that same route: the entries are ordered in the page by their change
percentage and the result is sent as the new order, so nothing on the server had to change for it.
Entries whose quote is unavailable carry no change percentage and are put at the end; entries with
the same change keep the order they had, so one click never shuffles the list around. The comparison
rules live in their own `<script id="wnb-stock-sort">` block, and `tests/stock-sort.test.mjs` takes
that block apart and runs it under Node's built-in test runner, like the layout and the filter.

The news filter runs entirely in the page. The column is fetched exactly as before and the filter
only decides which of those entries are shown, so it never asks the upstream for less and never
makes it answer more often. The matching rules live in their own `<script id="wnb-news-filter">`
block, and `tests/news-filter.test.mjs` takes that block apart and runs it under Node's built-in
test runner, the same way the layout arithmetic is tested — so the rules can be checked without
opening the app, and the tests cannot drift away from the code that runs.

The width arithmetic is kept apart from the DOM: the client carries the pure functions in a
`<script id="wnb-layout">` block, and `tests/layout.test.mjs` takes that block apart and runs it
under Node's built-in test runner. The tests cover the column breakpoints, the per-row width
ceiling, the proportional pull-back, the exact rounding of the result and the clamping, so a
change to the layout rules can be checked without opening the app:

```sh
node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"
```

That block is the code the page itself runs, so the tests and the app cannot drift apart.

## Install and open

1. Install the plugin in MiniMax Code.
2. Open the **天气 · 新闻看板** Mini App from the plugin entry, or ask the Agent to open it.

The app needs no configuration, no account, and no build step. Everything it shows is fetched
live from public sources at runtime.

In the watchlist, add a six-digit A-share code (`600519`), a prefixed code (`sh600519`, `sz000001`,
`bj430047`), the name of an index (`上证指数`, `沪深300`, `创业板指`, `科创50`, `中证500`, `北证50`) or
of one of the common ETFs (`沪深300ETF`, `创业板ETF`, `科创50ETF`), or the name of a supported symbol
(`黄金`, `伦敦金`, `黄金9999`, `白银`, `原油`, `比特币`). Any other name is searched: the input then
lists the matching securities and the one that is picked is added. Index codes carry their exchange
explicitly, because `000001` is 平安银行 in Shenzhen and 上证指数 in Shanghai. Codes are validated
against a fixed allow list on the server; anything else is rejected.

## Tested environment

- MiniMax Code **3.1.19** on **Windows 11** (Windows 10.0.26200, x64), Node.js 24.16.0.
- Client acceptance exercised: published and opened the Mini App; confirmed the page is not blank
  and that landmarks, headings, tabs, and controls are reachable; drove the layout through CSS
  container queries at 420 px, 640 px, 1100 px, and 1440 px container widths and confirmed the
  dashboard reflows from one column to two to three, that every watchlist entry stays inside its
  card, that no width produces horizontal overflow, and that the watchlist packs into as many
  columns as the available width allows; repeated the check at 320 px, 400 px, 560 px and 900 px of
  panel width to cover the compact mode and confirmed that the watchlist moves to the top, that the
  hourly steps and the feels-like / humidity / wind row are gone, that the news summaries and the
  hint under the watchlist are dropped, and that the page padding tightens from 24 px to 14 px below
  560 px; confirmed that the wide layouts keep every element;
  measured a height difference of 0 px between the weather
  card and the watchlist card in the two-column layout, with the hourly forecast growing and
  shrinking to the space that is actually free; confirmed the same 0 px difference in the
  three-column layout at 1100 px, where all six hourly steps stay visible; loaded a page with an
  out-of-range saved size and confirmed the card was clamped back into the container (5000 x 8 came
  back as 495 x 220) instead of rendering as an extremely wide, flat card; loaded a board whose two
  cards had been sized by hand so that they no longer fitted (260 px + 495 px inside a 734 px
  column) and confirmed the wider card was pulled back to 458 px and that the board's scroll width
  matched its client width, so nothing was cut off on the right; repeated that check with all three
  cards set to 900 px at 640 px and 1100 px container widths; three cards stored at 900 px inside a
  1052 px column settle at 340 px each rather than 260/260/500 px, so the cards that share a row
  shrink evenly; a handle dragged past the right edge made the neighbour card shrink to its minimum
  width instead of letting the board overflow, and the size shown in the drag badge was the one
  actually applied (458 px) rather than the one the pointer had reached (751 px); a vertical
  scrollbar appearing once the content had rendered took 15 px off the available width, and the
  stored sizes were pulled back to match; dragged the resize handle of each of the three cards
  in turn and confirmed that the card took exactly the dragged width and height, that the other two
  cards kept their own sizes, that a card with a hand-set height scrolls its content inside, and
  that the sizes were stored per card; clicked one handle to reset that single card and used the
  top-bar reset button to clear all three; reloaded the page and confirmed the per-card sizes came
  back; checked the dark theme; added and removed watchlist
  entries; switched every news tab, including the new 抖音 column — it became a video feed: the
  first video played inside the card, scrolling down brought the next one, the weather and the
  watchlist cards stepped aside, the speaker button turned the sound on, and the title under the
  video linked to its Douyin post page; confirmed that one auto-refresh cycle advances the quote
  timestamp and the price; confirmed that two news requests without the refresh flag return the
  same timestamp while the same request with it returns a new one; read back all seven news columns
  and the quote list and confirmed every returned link starts with https; reloaded the page and
  confirmed the watchlist, the selected tab, and the theme persisted; made the service
  unreachable and confirmed the request count did not triple — that round cost nine requests (the
  three concurrent failures while the service was still believed up, plus six backoff probes that
  used a single address), and the title bar said the service was not ready and still retrying; put
  the real requests back and confirmed the probe succeeded, the page re-fetched all three
  endpoints by itself, the notice disappeared and the status line went back to "weather updated ·
  news updated · quotes updated"; the never-came-up path is covered by the package's own tests —
  seven requests in total (one first try plus six backoff probes) with a 0.4/0.8/1.6/3.2/6.4/10 s
  backoff that drops to one probe every 30 s; checked the release order on a cold start in the
  network log — the first request (weather, 2.7 s) went out on its own and news and quotes only
  started after it finished, so nothing was held up; added a watchlist entry while the service was down
  for 3 s and confirmed the write waited for the service and was applied once it came back, then
  removed the entry again; entered focus mode on the weather card and confirmed that the other two cards
  were hidden, that the focused card took the full 734 px board width, that the top bar offered
  **Exit focus**, and that leaving focus mode brought all three cards back; dragged a card handle
  and confirmed that every card in the same row showed the width range it could still take
  (260–458 px) while the card in the row below showed none, and that the size badge carried the
  same range without being cut off at the viewport edge; resized a card from the keyboard and
  confirmed that ArrowRight widened it by 16 px, Shift+ArrowRight by 64 px, ArrowDown grew the
  height by 16 px, Shift+ArrowLeft narrowed it by 64 px, and Home put the card back to its
  automatic size with a confirmation toast; typed 沪深300 into the watchlist and confirmed that the
  row that appeared was 沪深300 on sh000300 with a live quote, and that 科创50ETF resolved to
  sh588000; walked the rest of the index and ETF list through the API one by one and confirmed that
  上证指数 (sh000001), 深证成指 (sz399001), 创业板指 (sz399006), 科创50 (sh000688),
  上证50 (sh000016), 中证500 (sh000905), 中证1000 (sh000852), 创业板50 (sz399673),
  北证50 (bj899050), 沪深300ETF (sh510300), 上证50ETF (sh510050), 创业板ETF (sz159915),
  科创50ETF (sh588000), 证券ETF (sh512880) and 中概互联网ETF (sh513050) each returned a quote;
  confirmed that an unknown name is rejected with the allow-list message and that the watchlist was
  left unchanged afterwards; typed 银行 into the watchlist and confirmed the candidate list came
  back with twelve matches — 浦发银行 (sh600000), 华夏银行 (sh600015), 民生银行, 招商银行, 无锡银行
  and the rest, with the sector result (银行Ⅱ) filtered out — that ArrowDown moved the selection to
  华夏银行 and that Enter added it, the new row showing sh600015 with a live quote and the count
  moving to five entries; removed that entry again and confirmed the watchlist went back to four;
  queried the search endpoint directly and confirmed 银行 returns twelve candidates in about 0.2 s;
  checked the fallback with the upstream unreachable and confirmed the locally cached names, the
  cached index names and the built-in index and ETF names are each returned in turn; dragged the grip
  handle of the last watchlist entry up to the first place in the two-column grid and confirmed that
  the entry moved to the front, that the request that stores the new order answered 200, and that the
  new order was in the watchlist file afterwards; moved an entry down one place with the arrow keys
  on the focused handle and confirmed that it moved, that the focus stayed on that handle after the
  list was rendered again, and that the request answered 200 as well; restarted the Mini App and
  confirmed that the order came back the way it was left; put the watchlist back into its original
  order afterwards; typed A股 into the news filter and confirmed that the one entry mentioning it
  stayed, the counter reading 1 / 30 条; two words separated by a space are combined with "or" and
  returned three entries, one of which matched through its summary rather than its title; a word
  that matches nothing produced the 没有匹配「…」的新闻 notice and a counter of 0 / 30 条 instead of
  an empty list; the clear button brought all thirty entries back and the counter disappeared;
  switching to the 科技 column kept the filter and recounted it against that column (14 / 70 条);
  anthropic and ANTHROPIC returned the same two entries, so the match does not care about case; the
  same filter worked on the 热榜 column, whose entries have no summary and are matched on their
  title alone; the Mini App was restarted and the filter, the column and the counter all came back
  the way they were left; with 上证指数 at +1.89 %, 伦敦金 at +0.01 %, 工商银行 at -1.10 %, 中科软 at
  +1.70 % and 罗莱生活 at +2.47 %, the 涨幅 button put them in exactly that descending order and the
  跌幅 button in exactly the reverse one; both requests answered 200 and the new order was in the
  watchlist file afterwards; pressing 涨幅 again on an already sorted list left the order alone and
  said so instead of sending a request; the Mini App was restarted and the sorted order came back the
  way it was left, and the watchlist was then put back into its original order; Console showed
  0 errors and 0 warnings; the network showed no failed requests.
- Client acceptance for the cache: opened the page and confirmed that the board was already
  painted with the previous values while the live request was still in flight, with the top-bar
  chip reading 缓存 · 刚刚; confirmed that the chip disappeared and the status line went back to
  天气已更新 · 新闻已更新 · 行情已更新 once the live data had arrived; cut the connection inside
  the page and confirmed that the values stayed on screen, that the top bar counted the retries
  down and then said 服务未就绪, and that the news badge switched to 来源异常; restored the
  connection and confirmed that the board returned to live data on its own; switched the news
  column and confirmed that the two columns were cached separately.
- **News updates that do not interrupt (1.0.18):** one article was added to the column on the wire,
  and the next automatic refresh put a bar reading `↑ 1 条新的` above the list while the list itself
  stayed exactly as it was — the first entry was still the same one. Clicking the bar swapped in the
  new column, the first entry became the new article and the bar disappeared. Pressing the refresh
  button in the top bar applied the new column right away, without a bar, because that is an
  explicit request.
- **Refresh cadences (1.0.19):** with the news interval set to 15 s, the requests that went out
  over two and a half minutes were the news column and the quotes only — the weather endpoint was
  not asked again, because it now has its own ten-minute round. The refresh button in the top bar
  still fetched the weather, the news and the quotes together.
- **One shared backoff (1.0.20):** while the service was unreachable the page stopped retrying
  each endpoint on its own. The three endpoints now share one backoff sequence: the first request
  goes out on its own to find out whether the service is there, the others wait for that answer,
  and once it is known to be down nothing is sent at all except one probe per backoff round. A
  service that never comes up costs seven requests in total instead of twenty-one. The title bar
  can therefore say 「服务未就绪，正在重试…」 truthfully, because the probing never stops: after the
  six backoff steps it drops to one probe every 30 s, and when the service returns the page
  re-fetches the weather, the news and the quotes by itself.
- **Widths that keep their proportion (1.0.21):** a board 754 px wide with the three cards stored at 900, 600 and 300 px settled at 402, 336 and 300 px — the wide card stayed wider than the narrow one instead of both cards in the row being clamped to the same ceiling, and the two cards in the first row filled the board exactly (402 + 336 + 16 px of gap = 754 px) with the board's scroll width matching its client width, so nothing was cut off on the right. Dragging the weather card's handle to the right edge settled it at 478 px, exactly the upper bound the badge had shown (260–478), sent the neighbour card down to its 260 px minimum and left the scroll width equal to the client width. The default layout was measured the same way: the two columns came out at 226.198 px and 511.802 px, which is the board width minus the 16 px gap, with the fractional widths kept and no overflow. The Console showed 0 errors and 0 warnings.
- **A first paint that admits it is still loading (1.0.24):** the page was reopened with the 抖音
  tab still selected, and for the second before the first page of videos arrived the video area
  read 「暂时没有取到视频，请稍后重试。」 — the column was known, but the page had not marked the
  video column as still loading, so it drew the wording for a failed source. It now reads
  「正在取视频…」 while the first page is on its way, and the six cards that came back were the six
  the feed had actually served. The Console showed 0 errors and 0 warnings.
- **A video feed that survives a refresh (1.0.25):** three problems in the short-video column were
  fixed. A feed request that fails now clears the 「正在取视频…」 state instead of leaving the column
  stuck on it — the request to the upstream was forced to fail on purpose and the column then read
  「暂时没有取到视频，请稍后重试。」 instead of spinning forever, and the next page could be asked for
  again. Loading the next page now appends the new cards to the ones already on screen instead of
  redrawing the whole list: the first page carried 5 cards, scrolling to the bottom brought in 5 more,
  and the first card was still the same element afterwards, so the video that was playing was never
  thrown away. The background refresh no longer touches this column: with the refresh interval at one
  minute the list was still the same 10 cards with the same first element 85 seconds later, and the
  news timestamp still read the time of the first load. A page that comes back after the user has
  switched to another column is dropped instead of being written into the column they left, and a
  page that only repeats items already seen ends the pagination instead of asking for the same page
  again. On the server the content cache is capped at 64 entries and drops expired ones, so the
  page-by-page keys of the video feed cannot pile up. The package tests stayed at 135 cases and
  passed, the repository validator reported `weather-news-board: OK`, and the Console showed 0 errors
  and 0 warnings.
- Not verified: the Baidu hot-board fallback and the Sina/Tencent quote fallbacks were exercised
  only against their endpoints directly, because the primary sources kept succeeding and the
  fallback branches never ran in the live app.
- Not verified: the video feed comes from an undocumented endpoint of the Douyin app. It answered with
  a full page of videos here, but Douyin may change it or ask for more parameters without notice.
  The package treats an empty or malformed answer as a failed source — the column shows 「来源异常」
  like any other broken source — instead of inventing entries. The video links are signed and expire
  after a while, so they are deliberately kept out of the offline cache: a cached page would come
  back with links that no longer play.
- The package's own self-tests live in `tests/` — `layout.test.mjs` for the layout arithmetic,
  `security-aliases.test.mjs` for the index and ETF names, `security-index.test.mjs` for the
  name search, `watchlist-order.test.mjs` for the reorder validation, `news-filter.test.mjs`
  for the news filter, `stock-sort.test.mjs` for the change-percentage sort, `cache.test.mjs`
  for the cache rules, `news-update.test.mjs` for the "do not interrupt the reader" rules,
  `douyin-feed.test.mjs` for the Douyin video-feed shaping, and `retry.test.mjs` for the service
  connectivity and backoff rules — and
  run with
  Node's built-in test runner:
  `node --test "plugins/lixiangroir-ideal/weather-news-board/tests/*.test.mjs"` — 135 cases, all
  passing on Node.js 24.16.0. The repository's `npm run check` only runs the repository's own
  tests, so this command has to be run separately.
- The package declares no `agentAccess`, `toolAccess`, `deviceAccess`, `hostAccess`, or
  `surface.window`, so no minimum client version beyond the base Mini App runtime is required.

## Data & access

- **Files read** — `miniapp/client/index.html` from the installed package, served on the assigned
  loopback port.
- **Files written** — `watchlist.json` and `security-index.json` in the Host-provided
  `context.dataDir`, written atomically (temporary file plus rename). The directory location is
  opaque and chosen by the Host. `security-index.json` holds the names the name search has looked
  up so far — code, exchange and name only — and is rewritten as new names come in.
- **Browser storage** — `localStorage` holds the view preferences (the selected news tab, the
  news filter keywords, the two refresh intervals, the current city, the light/dark theme, and the
  per-card width and height that were dragged) and one cache entry under
  `weather-news-board:cache:v1`. That cache holds the last payloads that came back from the
  service — the weather of the current city, the news columns that were opened, and the watchlist
  with its quotes — so that the page can be painted before the service answers. It is replaced on
  every successful fetch, it is ignored once it is older than seven days, and it holds at most
  four news columns. It stays in the browser profile of this panel and is never sent anywhere.
- **Network hosts** (all read-only, outbound HTTPS from the Node service):
  `wttr.in`, `geocoding-api.open-meteo.com`, `www.chinanews.com.cn`, `www.ithome.com`,
  `sspai.com`, `www.yicai.com`, `www.toutiao.com`, `top.baidu.com`, `news-at.zhihu.com`,
  `push2.eastmoney.com`, `hq.sinajs.cn`, `qt.gtimg.cn`, `searchapi.eastmoney.com`,
  `aweme.snssdk.com`, `www.douyin.com`. The video and cover files themselves are fetched by the
  page from the eight CDN suffixes the package allows — `*.douyinvod.com`, `*.douyincdn.com`,
  `*.douyinpic.com`, `*.amemv.com`, `*.bytecdn.com`, `*.byteimg.com`, `*.ixigua.com` and
  `*.zjcdn.com` — those requests come from the browser, not from the Node service.
- **Spawned processes** — none. All upstream calls are made with the Node runtime's own `fetch`.
  The Node process prefers IPv4 when it resolves a host, because the quote host is sometimes
  reachable only over IPv4 on desktop networks.
- **Agent turns** — none. The app never starts an Agent run.
- **Conversations read** — none.
- **Tools called** — none.
- **Microphone, camera, notifications** — not used.
- **Host navigation read** — not used.
- **Declared access** — none beyond the standard Mini App runtime. The manifest declares no
  `hostConnectorAccess` provider, no `agentAccess`, no `toolAccess`, no `deviceAccess`, and no
  `hostAccess`.

[简体中文](README.zh-CN.md)
