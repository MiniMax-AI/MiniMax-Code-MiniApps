# Execution Model Comparison Board

English | [简体中文](README.zh-CN.md)

Compare several candidate execution models under one guidance model. You enter the candidates, the task type, the evaluation dimensions and their weights, score every candidate by hand, and add a short note to each score. The app then builds a comparison table, a weighted ranking, the tasks each model suits, and the conditions for switching away from the leader, and it keeps each finalized round as a reusable selection rule.

It works only from what you type: it does not call a model API, read live prices, or import benchmark results.

## Install

Copy this directory, including the hidden .minimax-plugin folder, into the MiniMax Code plugins directory as miniapp-8f9e6317-7549-466c-886a-c9055decd318 (by default ~/.minimax/plugins/), restart MiniMax Code, and ask the Agent to "打开执行模型比较台".

## How the comparison is computed

- Scores are 0–10 per dimension. Weights are 0–100 and are normalized, so they do not have to sum to 100.
- A dimension counts only when every candidate has a score in it; the page shows how many dimensions are still waiting.
- Weighted score = sum(score × weight) / sum(weight) × 10, on a 0–100 scale.
- The close range is 5 points. A dimension is an advantage or a weak spot when it is at least 0.5 points away from the field mean.
- Switch conditions move weight between dimensions and report the shift, or the required score, that would let the runner-up overtake the leader.

## Tested environment

- MiniMax Code 3.1.26 on Windows 11 (win32 10.0.26300). The package was published from a local workspace and opened in the side panel.
- Checked: the initial view, scoring 3 candidates across 5 dimensions, the comparison table and ranking, finalizing a round, the rule library and history, duplicating and deleting a round, and reloading the page with the scores still present. No console errors and no failed requests.
- Not checked: layout at a narrow (~480 px) panel width, and the clipboard copy buttons.
- surface.window (the pop-out window declaration) requires MiniMax Code 3.1.2 or later. The package declares no other newer feature.

## Data & access

- Files: reads its own miniapp/client/index.html. Writes compare-state.json in the Host-owned data directory, using a temporary file and rename.
- Network: none. The page only calls its own Node entry on the loopback address the Host assigns.
- Processes: none.
- Agent turns: none; the app never calls the Agent API.
- Conversations: none read.
- Tools and Connectors: none declared or called.
- Device: no microphone, camera, or notification use.
- Host navigation: none read.
- State: all rounds, the active round, and the draft scores live in compare-state.json. The page stores only the last open tab in localStorage.

## Files

| Path | Purpose |
| --- | --- |
| .minimax-plugin/plugin.json | Plugin manifest |
| package.json | Mini App declaration |
| miniapp/miniapp.json | Payload roots, Node entry, page route, pop-out window |
| miniapp/client/index.html | The page served at /dashboard |
| miniapp/node/server.mjs | Node entry: start(context) returns dispose |
| icon.png | Plugin icon |

## License

[MIT](./LICENSE)
