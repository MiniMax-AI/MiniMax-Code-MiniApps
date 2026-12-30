# Office Training Check-in (`office-training-checkin`)

A daily mobility routine for desk workers, with check-in. Thirteen base exercises and nine optional
extras for rounded shoulders and anterior pelvic tilt, all standing or seated, no equipment. Every
exercise has an animated figure, step-by-step instructions and a follow-along player with rep
counting and timers. The page tracks today's progress, the streak, a four-week calendar, neck and
lower-back comfort trends, a 45-minute sit reminder and CSV export.

[简体中文](./README.zh-CN.md)

![Light theme](./docs/screenshot-light.png)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `office-training-checkin/` (`~/.minimax/plugins/office-training-checkin/` by default).
Restart MiniMax Code and ask the Agent to "Open Office Training Check-in".

## Use

- Tick **今日已做** beside an exercise, or press **跟练** to play it with a countdown, a rep counter
  and on-screen cues.
- **跟练今日全部** plays the whole base routine (about 13 minutes) and ticks each exercise as it
  finishes; **跟练本组** plays one group.
- Record neck and lower-back comfort from 1 to 5 and an optional note; the chart shows the last
  14 days.
- The calendar covers the last four weeks. Finishing 8 of the 13 base exercises counts as a
  check-in for that day.
- **久坐提醒** counts down 45 minutes and shows a banner when it is time to stand up.
- **主题** switches between system, light and dark.
- **导出 CSV** downloads every recorded day; **重置今日** clears today's record after a
  confirmation.

## Tested environment

- MiniMax Code 3.1.30 on macOS 27.2.1 (Apple silicon). Published from a workspace package and
  opened in the Mini App tab.
- In the app: initial render, ticking an exercise, reloading the page (the record survived),
  unticking it, light and dark themes, and layout at 1280 px, the side-panel width and 375 px.
- In a local headless Chrome run against the same build: the follow-along player (countdown, rep
  and timed modes, skip, pause, Escape), the reset-today confirmation, persistence across a
  reload, and a 33-assertion logic self-test.
- Not exercised: the CSV download reaching disk, the 45-minute reminder firing, and the audio cue
  (the test runs had no audio device).

## Data & access

- Files read: its own `miniapp/client/index.html` and `miniapp/client/plan.mjs`.
- Files written: one file, `state.json`, inside the Host-provided `context.dataDir`. Writes are
  atomic (temporary file in the same directory, then rename). A state file that cannot be parsed is
  renamed to `state.corrupt-<timestamp>.json` and kept, never deleted.
- Network: none. The page only calls its own Node service (`GET /api/state`, `POST /api/mutate`,
  `GET /api/export.csv`).
- Processes: none.
- Agent turns: none. Conversations read: none. Tools and Connectors called: none.
- Microphone, camera, notifications: none. The sit reminder is an in-page banner with an optional
  Web Audio beep.
- Host navigation read: none. File extensions handled: none.
- State: check-ins, comfort scores, notes, preferences (sound, animation, theme) and view state
  (scroll position, reminder countdown) live in `state.json` under `context.dataDir`. Nothing is
  stored in browser storage.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/client/plan.mjs       Exercise library and figure engine, shared by the page and the Node service
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/domain.mjs       State validation and atomic persistence
docs/screenshot-light.png     Light theme
docs/screenshot-dark.png      Dark theme
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
