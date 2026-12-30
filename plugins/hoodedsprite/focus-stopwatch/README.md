# Focus Stopwatch

A timed work block for MiniMax Code. Press Start, work for the block length (25 minutes by
default), and when the block ends the app appends the block to a spreadsheet you choose, writes one
line describing the task, and closes MiniMax Code so the next task gets the attention.

It is for people who log their work in a sheet and lose the thread when a session runs long.

## What it does

- **Start block** runs the clock. The default block is 25 minutes; 15, 45 and 50 are in the picker.
- **At the end of the block** an Agent turn opens the spreadsheet from your settings, reads its
  header row and appends one row: `Date | Area | Project | Segment | Time (Minutes)`. If your sheet
  uses `Date | Task | Minutes | Source`, the row is written in that shape instead. The date is
  written the way your sheet already writes dates, and Area and Project keep the spelling of your
  existing rows.
- **Segment** is one short line naming the task, taken from the note you typed when the block
  started.
- **Close MiniMax Code** runs last, after the row is written, when the switch is on. It closes
  the app by killing its own process, so a quit confirmation cannot hold it open.
- **Today** shows the minutes this app logged today against a budget you set, so a line of work
  that runs long is visible while it runs.
- **Stop and log** ends a block early. The minutes used are logged and the app does not close.

## Install and use

1. Copy this plugin folder into your MiniMax Code plugin directory, or install it from the plugin
   manager.
2. Open **Focus Stopwatch**.
3. Fill in **Area**, **Project**, **What are you working on?** and, if you want the block logged,
   the **Spreadsheet to log into** URL. Press **Save settings**.
4. Press **Start block**. When the block ends the row is written and the app closes.

Settings and the block history live in the Mini App's own data directory and survive a reload.

## Tested environment

- MiniMax Code 3.1.30 on macOS 26.5.2 (Darwin 25.5.0), Apple silicon.
- The manifest declares `permissions.agent`, so the package needs MiniMax Code 3.1.20 or later.
- The row write and the close were both exercised live on macOS: a five-minute block wrote its
  row into a Google Sheet and read it back cell by cell, and the close terminated MiniMax Code's
  own process. The pull request says exactly what was tested and what was not.

## Data & access

- **Files read**: none outside this plugin folder and the Mini App data directory. The runtime
  reads its own client page, and its own `state.json` and `config.json`.
- **Files written**: `state.json` and `config.json` inside the Mini App data directory. Nothing
  else on disk.
- **Network hosts**: the spreadsheet URL you type in the settings, opened by the Agent turn in a
  browser. The app itself contacts no host.
- **Spawned processes**: on macOS a detached `/bin/sh` that reads the app's own process id with
  `lsappinfo` and kills that process, and `taskkill` on Windows, detached, and only when the close
  switch is on.
- **Agent turns**: one turn in the Mini App's own session when a block ends and a spreadsheet URL is
  set, and one turn when you press **Check the spreadsheet**. The end-of-block turn writes the row;
  the app closes MiniMax Code itself once that turn reports back, when the switch is on.
- **Conversations read**: none. The turn runs in the Mini App's own session and does not read your
  chats.
- **Tools and Connectors called**: none by the app. The Agent turn uses the host browser to open the
  spreadsheet you configured.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **Where state is stored**: the Mini App data directory, `state.json` and `config.json`.
