# LOL Comp Advisor (`lol-comp-advisor`)

A champion-draft board for the Chinese (Tencent) server of League of Legends. Enter the
champions the enemy has already picked, choose the role you need, and the board recommends
which champion to pick next, which champions to ban, and where your own line-up is weak. It
can also read the champion-select session from the League Client running on this machine, so
both teams and the bans update on their own during the pick phase.

Every number comes from a verified public data source — the 101 CN server ranking and the
OP.GG tier list. Nothing is generated or invented. The page UI is in Chinese, because the
data and the game client it talks to are the Chinese server.

## What it does

- **Pick recommendation** — scores every champion for the role you need and shows why each
  suggestion was made: version tier, win rate, CN pick rate, who you out-match.
- **Ban recommendation** — proposes bans against the enemy line-up and the current pick rate.
- **Comp gaps** — points out the roles your team still lacks and the enemy pick that hurts you.
- **Live client sync** — reads the champion-select session from the local League Client
  (both the international build and the Tencent/WeGame build) and keeps the draft in sync.
- **On-demand data refresh** — pulls the current CN tier list, per-lane win / pick / ban rates,
  the measured match-ups and the duo partners from the data station, merges them into the
  dataset and keeps the result in the Host's private data directory.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `lol-comp-advisor/` (`~/.minimax/plugins/lol-comp-advisor/` by default), restart
MiniMax Code, and ask the Agent to open the "LOL 阵容推荐助手" Mini App.

The board works without a League Client as well: enter the line-ups by hand with the picker.

## Data sources

| Source | What it provides |
| --- | --- |
| 101 data station (CN server) | CN tier list, per-lane win / pick / ban rate, CN lanes, measured match-ups, duo partners |
| OP.GG tier list | Global tier list, win / pick / ban rate per lane, measured match-ups |

Champion names, titles and the portrait identifiers come from Riot's public Data Dragon. That
is static text only: it never reaches the scoring code.

Every number that influences a recommendation comes from the 101 CN ranking and the OP.GG tier
list. Earlier builds also blended in the official Tencent champion list and the GamGem
Master+ snapshot; both are gone, because their tier lists and match-ups came from other
servers and pulled the advice away from the Chinese server. The CN lane and pick-rate signals
that used to come from the official Tencent list now come from the 101 board itself.

`miniapp/node/data/champions.json` holds the bundled dataset built from those sources and is
the offline baseline. The **拉取最新数据** button refreshes the tier list and rates, the
**完整更新** button additionally re-measures every match-up and duo pair.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11. Installed from this directory and opened through the Agent.
  Checked: pick and ban recommendations, comp gap hints, the live client sync, and both refresh
  buttons (the full update rebuilt 2310 match-up rows and 2772 duo rows without a failure).
- The live sync was verified against the Tencent (WeGame) Chinese client; the champion-select
  session, both teams and the bans were read correctly.
- The CN numbers were checked against the 101 data station ranking and the OP.GG tier list
  against the OP.GG page; the Chinese champion names were checked against Riot's Data Dragon.

## Data & access

- **Files read (own package)**: `miniapp/node/data/champions.json` (bundled dataset),
  `miniapp/client/index.html` (the page it serves) and the refreshed dataset in the Host's
  private data directory.
- **Files read (game client, optional, only for the live sync)**: the League Client files
  `LeagueClient/lockfile` and `LeagueClient/LeagueClientUx.log`. They are looked up under
  `D:\WeGameApps`, `C:\Riot Games\League of Legends` and
  `C:\Program Files\Riot Games\League of Legends`; the app then talks to the client over
  loopback on `127.0.0.1` at the port the client reports. These files are never written to and
  nothing else on the machine is read.
- **Files written**: only `lol-comp-advisor-snapshot.json` in the Host's private data directory
  (`context.dataDir`), written atomically through a temporary file in the same directory. No
  other file is written and the game client is never modified.
- **Network**: `mlol.qt.qq.com` (101 data station rankings, match-ups and duo partners),
  `op.gg` (tier list page) and `ddragon.leagueoflegends.com` (champion names and portraits,
  from Riot's public Data Dragon CDN). The live client connection is loopback only.
- **Processes**: none — no child process is spawned and no shell command is run.
- **Agent turns**: none. **Conversations read**: none. **Tools or Connectors called**: none.
- **Microphone, camera, system notifications**: not used.
- **Host navigation read**: not used. **File extensions handled**: none.
- **State**: the refreshed dataset lives in the Host's private data directory; the page keeps the
  current line-up in the browser `localStorage` under `lol-comp-state`.

## Notes and limits

- The board judges the Chinese server first: the CN tier list leads the version strength
  (0.65 against 0.35 for the global OP.GG list), the CN per-lane win rate wins over the global
  one, and the measured CN match-ups win over the OP.GG ones. The global list only fills the
  gaps the CN board does not cover.
- Champion portraits are not bundled in this package, because they are Riot assets. The page
  loads them from Riot's public Data Dragon CDN at runtime and shows the champion name when the
  network is unavailable.
- The 101 data station rate-limits its gateway from time to time. When a refresh cannot reach
  it, the bundled dataset stays in use and the board keeps working; the status line on the page
  reports which source answered.
- The recommendations are statistics, not guarantees. A real draft order usually matters more
  than any tier list.

## Files

```text
.minimax-plugin/plugin.json      Plugin manifest
package.json                     Mini App declaration
catalog.json                     Catalog entry (en + zh-CN)
miniapp/miniapp.json             Payload roots, Node entry, page route
miniapp/client/index.html        The page served at /comp
miniapp/node/server.mjs          Node entry: start(context) → { dispose }
miniapp/node/data/champions.json Bundled champion dataset (173 champions)
icon.png                         Plugin icon
```

## License

[MIT](./LICENSE)

[English](./README.md) | [简体中文](./README.zh-CN.md)
