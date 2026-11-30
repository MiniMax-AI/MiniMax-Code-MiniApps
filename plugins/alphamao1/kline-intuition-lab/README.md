# K线价格行为实战台 (`kline-intuition-lab`)

A price-action training board for Chinese A-share traders: it replays real daily candles and makes
you call each bar yourself, then scores you against a machine that was trained on the same rules.

It is for traders who want to train the one skill that reading charts cannot teach on its own:
committing to a position, bar by bar, and finding out afterwards whether the read was right.

## What it does

- **闯关模式 (Level mode)** — a 5-level run of blind calls. For every bar you decide buy, sell, or
  hold. The machine decides the same bar under the same rules (T+1 lock, 0.075% one-way commission,
  10% position granularity) and shows its card after yours, so the comparison stays honest.
- **形态练习 (Pattern drills)** — deliberate practice on five price-action motifs (强趋势回踩,
  区间震荡, 假突破, 关键位反转, 趋势加速), with positive and negative examples shown side by side.
- **PA-LightGBM** — a gradient-boosted model over 20 price-only features gives a 0–100 bullish
  win-probability score per bar, with a TreeSHAP explanation in plain Chinese naming the bars that
  drove the number.
- **赛后复盘 (Review)** — after a run you get a price-action structure diagnosis, an operating
  diagnosis, and a machine-learning comparison; the wrong bars land in a wrong-answer book, and the
  Agent can take a prepared deep-review prompt.
- **动态出题 (Dynamic levels)** — with the iFinD connector connected, the app pulls any A-share
  daily history and generates fresh levels for that symbol.

## Why it is useful

Reading a chart with hindsight is easy: every trend looks obvious after the fact. The gap this app
closes is decision quality under uncertainty — it removes hindsight, forces a commitment on every
bar, and keeps a record of your reasoning so you can measure it. The five-motif radar turns
"my sense is off" into a specific weakness you can drill next week.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `kline-intuition-lab/` (`~/.minimax/plugins/kline-intuition-lab/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent
to "打开 K线价格行为实战台，开始一局 5 关连续盲判对决。"

The level mode, the pattern drills, the PA-LightGBM scoring, and the review all work offline out of
the box. Only **动态出题** needs extra setup, described below.

### Optional: dynamic levels with iFinD

Dynamic level generation needs two things:

1. The **iFinD** plugin connected in MiniMax Code, so the app can pull daily history through the
   Host Connector.
2. A local **Python 3** environment with `numpy`, `pandas`, and `lightgbm` installed, because the
   level generator and the LightGBM inference run in Python. Set `MINIAPP_PYTHON` to point at a
   specific interpreter if `python` / `python3` is not the one you want.

Without both, every other mode still works and the app says so clearly when you ask for a dynamic
level.

## Tested environment

- MiniMax Code 3.1.19 on Windows 11. Installed from this directory, opened through the Agent, page
  rendered; level mode, pattern drills, and the review were exercised with the bundled data.
- The dynamic level path was exercised against a connected iFinD account on the same machine.
- Python 3 with `numpy`, `pandas`, and `lightgbm` present in the environment.

## Data & access

- **Files read:** the bundled package assets under `miniapp/` (client bundle, the built-in level
  pool `miniapp/node/data/curated_levels.json`, and the CSI 300 reference history
  `miniapp/node/data/hs300.csv` and `miniapp/node/data_v2/000300.SH_hs300.csv`).
- **Files written:** none inside the package. Match history, the motif radar, the wrong-answer book,
  and custom levels are written to the host-assigned `dataDir` as `pa_matches.json`,
  `pa_records.json`, `pa_wrongbook.json`, and `custom_levels.json`. Writes are atomic (temp file
  plus rename).
- **Network:** none of its own. The dynamic level path calls the iFinD market-data tool through the
  Host Connector (`hostConnectorAccess.providers: ["thsifind"]`), so credentials stay in the Host.
- **Processes:** spawns a local Python interpreter (`python` / `python3`, or `MINIAPP_PYTHON`) for
  level generation and model inference. Nothing is spawned for the offline modes.
- **Agent turns:** none. The app prepares a review prompt as text and hands it to the Agent only
  when you ask for it; it never starts a turn by itself.
- **Conversations read:** none. No `agentAccess` is declared.
- **Tools called:** only the iFinD market-data tool listed above, and only for dynamic levels.
- **Microphone, camera, notifications:** none used.
- **Host navigation:** not read. No `hostAccess` is declared.
- **State:** all durable state lives in the host-assigned `dataDir`.

## Files

```text
.minimax-plugin/plugin.json        Plugin manifest
package.json                       Mini App declaration
miniapp/miniapp.json               Payload roots, Node entry, page route
miniapp/client/index.html          The page served at /dashboard
miniapp/client/assets/             Built client bundle (no external CDN)
miniapp/node/server.mjs            Node entry: serves the page and the API
miniapp/node/engine.mjs            Game engine: bar-by-bar rules and scoring
miniapp/node/rules.mjs             Motif taxonomy and scoring constants
miniapp/node/review.mjs            Review text and the Agent review prompt
miniapp/node/store.mjs             Durable state in dataDir
miniapp/node/pa_levels.mjs         Level assembly and scoring helpers
miniapp/node/custom/ifind.mjs      iFinD pull and dynamic level generation
miniapp/node/custom/levels_helper.py  Python helper invoked for level generation
miniapp/node/custom/host-connector-value.mjs  Host Connector value decoder
miniapp/node/py/                   Price-action features, LightGBM engine, level scanner
miniapp/node/data/                 Built-in level pool and CSI 300 reference history
icon.png                           Plugin icon
```

## License

[MIT](./LICENSE)
