# Corgi Desk Pet (`corgi-pet`)

A pixel-art corgi that lives on your desktop in a small transparent window and keeps you on
track. The corgi is the reminder: at every meal, drink, nap and stretch it raises a bubble above
its head and asks you to do the same. The times and the intervals are yours to set — by default a
meal at 11:58 for one minute, a drink every half hour for ten seconds, a nap from 13:00 to 13:30,
and a ball every 45 minutes for one minute — and the pet also reacts to what your MiniMax Code
conversations are doing: a running task makes it sit down, a finished task makes it look over,
and a question that needs an answer makes it wait.

While it eats, the corgi keeps its head down and only lifts it once every 15 seconds.

The artwork is an original pixel spritesheet generated for this package. No collar, no tail.

![Corgi desk pet](screenshot.png)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `corgi-pet/` (`~/.minimax/plugins/corgi-pet/` by default; the repository README's
Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"打开柯基桌宠" ("Open Corgi Desk Pet").

No configuration is required: every routine time and interval can be changed in the app's own
settings panel, and the pet can be popped out of the side panel into its own always-on-top window.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (x64, build 10.0.26300). Published from this directory,
  opened through the Agent, and popped out into its own transparent always-on-top window; the
  sprite rendered and the task panel showed the running conversation.
- Exercised: every schedule window selected its own animation (eating, drinking, napping, ball);
  the routine and the appearance settings survived a reload and came back as the configured
  values; switching the app between side panel and desktop window worked; the page console stayed
  free of errors and warnings.
- Not verified: macOS, installing from the community plugins directory, and importing a
  third-party spritesheet.

## Data & access

- Files: reads only files inside its own package (`miniapp/client`, including the bundled
  `pets/corgi-pet` spritesheet). Writes `preferences.json`, `pets/<id>/` and a transient
  `.staging/` directory inside `context.dataDir`. It reads no Host file and no file outside its
  own package and its own data directory.
- Network: none. The only server is the loopback HTTP server the Host starts for this Mini App.
- Processes: none spawned.
- Agent turns: none. The app never runs an Agent turn and declares no `agent` permission.
- Conversations read: `session.list()`, `session.get(id)` and `session.observe({ all: true })`
  under `permissions.session: ["read"]`. It uses the title, the status and the final reply text
  of your conversations to show task reminders. It never writes to, answers or continues a
  conversation.
- Tools and Connectors: none called, and no Connector provider is declared.
- Microphone and camera: not used.
- Notifications: not used. The reminders are in-app cards drawn inside the Mini App window.
- Host navigation: not read. The app does not look at which Host view is open.
- File extensions: none. The app declares no `fileHandlers`.
- State: appearance and routine settings live in `window.localStorage` under
  `minimax-pet.schedule.v1` in the Mini App origin; server-side preferences live in
  `context.dataDir/preferences.json`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, surface, declared permissions
miniapp/client/               Page, sprite player, schedule engine, bundled spritesheet
miniapp/node/                 Node entry: start(context) -> { dispose }
catalog.json                  Repository listing entry
icon.png                      Plugin icon
NOTICE.md                     Provenance and attribution
```

## License

[MIT](./LICENSE)
