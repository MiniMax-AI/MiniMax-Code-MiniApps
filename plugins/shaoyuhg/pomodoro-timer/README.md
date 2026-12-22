# Pomodoro Timer (`pomodoro-timer`)

A focus timer for MiniMax Code. Focus sessions (25 minutes by default) alternate with short and
long breaks, a task list keeps the task you are working on on the dial, and the daily counters
record how much you actually focused. Everything runs locally: no account, no network, no server.

[简体中文](./README.zh-CN.md)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `pomodoro-timer/` (`~/.minimax/plugins/pomodoro-timer/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the
Agent to "打开番茄钟" or "Open Pomodoro Timer". The page then opens in the File Panel and can be
popped out into its own window.

## Features

- **Focus / short break / long break** cycles. The long break arrives after every fourth focus
  session; the dot row under the dial shows how many of them are done.
- **A countdown that stays correct.** The Node service hands the page an absolute end time, so
  switching tabs, sleeping the machine, or the Host reclaiming the runtime never skews the
  remaining time.
- **Task list.** Add a task, tick it off, click its text to make it the task shown on the dial,
  delete it, or clear the finished ones.
- **Daily focus stats**: finished focus sessions, focused minutes, and completed tasks, with a
  reset button.
- **Settings**: focus, short break and long break length, how many focus sessions a long break
  follows, auto-start of the next segment, an end-of-segment chime, and a desktop notification.
- **Dark and light theme**, following the system preference, with an explicit toggle.
- **Keyboard**: `Space` starts and pauses, `R` resets, `1` / `2` / `3` switch mode. While a
  button has focus, `Space` activates that button instead.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (x64). Installed from this directory, opened through the
  Agent, page rendered.
- The Client acceptance exercised: initial render and structure; start, pause, reset, skip and
  mode switching; a full one-minute focus segment running to its end and moving the app to the
  short break with the counters updated; adding, completing, selecting and deleting tasks; the
  empty state; the settings dialog saving a new duration; the light and dark themes; keyboard
  operation; and the countdown surviving a page reload. Console and network logs were clean.
- Not verified: macOS and Linux clients, the pop-out window sizing, and the desktop notification
  actually appearing (the permission prompt was exercised, the banner was not observed).

## Data & access

- **Files**: the Node entry reads only its own `miniapp/client/` assets. It writes one JSON
  file (`state.json`) in the `dataDir` the Host injects, using a temporary file and a rename so
  an interrupted write cannot corrupt it. The page keeps the chosen theme in the browser's
  `localStorage`.
- **Network**: none. The Mini App never contacts an external host.
- **Processes**: none spawned.
- **Agent turns**: none. The Mini App never runs an Agent turn.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone / camera**: not used.
- **Notifications**: used, and declared as `device: ["notifications"]`. The app asks for
  permission in the browser and shows a system notification when a segment ends. Turning the
  switch off in the plugin details keeps the app running; it simply stops showing notifications.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **State location**: the Host-provided `dataDir` for the timer, tasks and statistics; browser
  `localStorage` for the theme choice. Nothing is uploaded.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/app.css        Styles and the --mcode-* theme variables
miniapp/client/app.js         Timer, task list, settings and the API client
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
icon.png                      Plugin icon
catalog.json                  Catalog entry used to generate the root README tables
```

## License

[MIT](./LICENSE)
