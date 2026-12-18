# Фокус дня (`fokus-dnya`)

A Mini App for a one-task-a-day system kept in two Markdown files on your disk. It shows the task of
the week with its "why", the first step and the minimum version for a zero day; lets you switch the
current priority, drop thoughts into an inbox, mark the day, and read the journal with the streak.
The page is in Russian and edits the same files you write by hand, so nothing lives in a second
place.

## Install

1. Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
   directory as `fokus-dnya/` (`~/.minimax/plugins/fokus-dnya/` by default; the root README's
   Install section explains where that directory is).
2. Set the environment variable `FOKUS_DNYA_DATA_DIR` to the folder that holds your `ФОКУС.md` and
   `ЖУРНАЛ.md`, then start MiniMax Code so that it inherits the variable.
3. Ask the Agent to "Открой фокус дня".

Without the variable the page shows a message and reads nothing.

## Data files

`ФОКУС.md` needs three `##` sections:

- «Дело недели» with the lines `**Дело:**`, `**Зачем:**`, `**Первый шаг ≤ 10 минут:**` and
  `**Минимальная версия на нулевой день:**`;
- «Приоритеты» with a numbered list; the current item carries `**Сейчас в фокусе.**`;
- «Свалка» with a bullet list, `- (пусто)` when it is empty.

`ЖУРНАЛ.md` holds a Markdown table whose first column is the date (`YYYY-MM-DD`) and whose third
column is one of `сделано`, `нулевой день`, `нет`.

## Tested environment

- MiniMax Code 3.1.26 on Windows 10 (x64). The page was opened through the Agent and reading the
  files, adding and removing an inbox item, switching the priority, the "Изменить дело" form, and
  both themes were exercised against the author's own files. The published package differs from
  that build only in how it finds the folder (`FOKUS_DNYA_DATA_DIR` instead of a fixed path) and in
  keeping the file mode on write; both are covered by `tests/focus-service.test.mjs`, run on
  Node.js 22. Not verified: the three result buttons («Сделано», «Нулевой день», «Не сделано») were
  not pressed against a real journal, and the package was not installed from this directory on
  macOS.

## Data & access

- Files read: `ФОКУС.md` and `ЖУРНАЛ.md` inside the folder named by `FOKUS_DNYA_DATA_DIR`. No other
  file is read, and no path ever comes from the page.
- Files written: the same two files, in place. Each write goes to `<file>.tmp` in the same folder
  and is then renamed over the original; the original file mode is kept, and writes are serialized
  inside the Node process. Edits replace single lines: the four task fields, the
  «Сейчас в фокусе» mark, inbox items, and one journal row per date. No backups are made and there
  is no undo.
- Locating the files: MiniMax Code has no supported API for reading files outside the plugin, so the
  Node entry reads them directly with `node:fs` at the folder you set. This relies on the layout of
  your own files, which MiniMax Code knows nothing about.
- Network: none.
- Processes: none.
- Agent turns: none. Conversations read: none. Tools and Connectors called: none.
- Microphone, camera, notifications: not used.
- Host navigation: not read. File extensions handled: none.
- State: nothing is stored in `context.dataDir`; the page keeps the light or dark theme choice in
  the browser's `localStorage` under `fokus-theme`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the root README tables
miniapp/miniapp.json          Payload roots, Node entry, page route, window
miniapp/client/index.html     The page served at /
miniapp/client/app.js         Page logic: fetch to the Node routes, rendering, 10-minute timer
miniapp/client/style.css      Light and dark theme
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/focus-service.mjs  Reads and edits the two Markdown files
tests/focus-service.test.mjs  Node test for the file service
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
