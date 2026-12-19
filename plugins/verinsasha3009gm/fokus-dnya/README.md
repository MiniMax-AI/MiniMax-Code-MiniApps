# Фокус дня (`fokus-dnya`)

A Mini App for a one-task-a-day system kept in Markdown files on your disk. It shows the plan of
the day (one task with its "why", first step and minimum version, plus a morning, a day and an
evening slot), lets you plan tomorrow in the evening, switch the current priority, drop thoughts
into an inbox, take an inbox item into tomorrow's plan, mark any day, flag a shift day, read the
system rules, and see the last seven days with the streak. Without a plan for today it falls back
to the task of the week from `ФОКУС.md`. A second tab repeats flashcards with spaced repetition
from `fokus-cards.json`, a third tab counts calories from `fokus-food.json`, and a fourth tab runs the
7-minute workout circuit with a step timer and keeps a workout log in `fokus-workout.json`.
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

`СИСТЕМА.md` is optional. Its `##` sections «Правила», «Как идёт день» and «Чего не делаем» are
shown in a collapsed block under the task; without the file the block is hidden.

`fokus-data.json` is created the first time you flag a shift day or save a plan. It holds the dates
marked as shift days and one plan per date (`YYYY-MM-DD`). Plans older than 30 days are dropped on
the next save.

## Flashcards

The «Карточки» tab shows one card at a time: the question, then the answer after «Показать ответ»,
then three ratings. Cards due for review come first; new cards follow until the daily limit is
reached. A deck can be chosen in the list, and the counters show how many cards are due, how many
new cards are left today and how many cards the deck holds.

- Ratings: «Снова» brings the card back today, «Хорошо» multiplies its interval by its ease,
  «Легко» also raises the ease. Keyboard: Space or Enter shows the answer, 1, 2 and 3 rate it.
- «Новых карточек в день» sets the daily limit (1 to 200, 20 by default).
- «Добавить свою карточку» adds a card in plain text; line breaks are kept and the text is
  escaped.
- Card text may contain simple formatting (`b`, `i`, `br`, `ruby`, `span` with a safe `style` and
  similar tags). Everything else, including scripts and event handlers, is removed before a card
  reaches the page.

`fokus-cards.json` holds the cards. It is created by the first rating, the first added card or the
first limit change, and it can also be written by hand:

```json
{
  "version": 1,
  "newPerDay": 20,
  "cards": [
    {
      "id": "1",
      "deck": "Мои карточки",
      "front": "Что такое стек?",
      "back": "Область памяти с принципом LIFO.",
      "due": "",
      "ivl": 0,
      "ease": 2.5,
      "reps": 0,
      "lapses": 0,
      "last": ""
    }
  ],
  "days": { "2026-12-19": { "newDone": 0, "reviews": 0 } }
}
```

An empty `due` marks a card as new; a date (`YYYY-MM-DD`) is the day it is due. `days` counts the
new cards and reviews of each day and is trimmed to the last 60 days. The package ships no cards
and no importer: an Anki `.colpkg` file can be converted into this file with a script of your own.

## Calories

The «Калории» tab shows the calories of one day: the total, the entries with their meal, a strip of
the last seven days ending on the chosen day, and the day picker. A day can be today or any past
day; a future date is refused.

- «Добавить запись» adds an entry with a name, its calories and an optional meal (завтрак, обед,
  ужин, перекус). Each entry can be deleted.
- «Дневная норма» sets a daily target from 1 to 10000 kcal; 0 means no target, and only the total
  is shown. With a target the tab also shows what is left or how much is over.
- Entries recorded from a chat photo are marked with «≈»: their calories are an estimate.
- A local script can write the same file without opening the page; the package itself ships no
  such script.

`fokus-food.json` holds the entries and is created by the first entry or the first norm change:

```json
{
  "version": 1,
  "norm": 0,
  "days": {
    "2026-12-19": {
      "items": [
        { "id": "1", "name": "Гречка отварная, 200 г", "kcal": 220, "meal": "обед", "source": "photo" }
      ]
    }
  }
}
```

`source` is `manual` for entries typed in the page and `photo` for estimates. Days older than 365
days are dropped on the next write.

## Workouts

The «Тренировки» tab runs the 7-minute workout: 12 bodyweight exercises, 30 seconds each with a
10-second rest between them, one to three rounds. A round takes 7 minutes 50 seconds. The circuit
is the one published by Klika B. and Jordan C. in ACSM's Health & Fitness Journal (2013); the
optional warm-up follows the NHS warm-up routine and takes about 6 minutes.

- The plan for the day is chosen with the rounds list and the «Разминка» switch.
- The timer walks the steps on its own: warm-up moves, then work and rest in every round, with a
  30-second pause between rounds (this pause is added by the app; the published circuit has none).
  «Старт» and «Пауза» stop and resume it, «Дальше» skips to the next step, «Сброс» starts over. A
  short beep marks each change of step.
- «Отметить тренировку» records the chosen date with the number of rounds and the time; «Снять
  отметку» removes it. The tab shows the last seven days, the totals and a journal of the last 30
  workouts. A future date is refused.
- Every exercise comes with a short description and the muscles it works; the list needs a chair
  and a wall.

`fokus-workout.json` is created by the first recorded workout:

```json
{
  "version": 1,
  "days": {
    "2026-12-19": { "rounds": 2, "warmup": true, "seconds": 1320 }
  }
}
```

Days older than 365 days are dropped on the next write. The package ships no workout data.

## Tested environment

- MiniMax Code 3.1.26 on Windows 10 (x64). The page was opened through the Agent and reading the
  files, adding and removing an inbox item, switching the priority, the "Изменить дело" form, the
  rules block, the seven-day strip, choosing a past date in the date field, the "Смена сегодня"
  switch on and off, the plan editor for tomorrow (opened with the task of the week prefilled and
  closed without saving), and both themes were exercised against the author's own files. The
  «Карточки» tab was opened with 1756 cards in `fokus-cards.json`: the counters, the deck list,
  choosing one deck and going back to all decks, and showing the answer were checked
  in the page. The «Калории» tab was opened on an empty day: the date, the total, the week strip,
  the empty-day message and the add form were checked in the page. The «Тренировки» tab was opened on an
  empty log: the date, the week strip, the plan line, the timer («Старт», «Дальше», «Пауза»,
  «Сброс») and the exercise lists were checked in the page, and the console and the network showed
  no errors. The published package differs from that build only in how it finds the folder
  (`FOKUS_DNYA_DATA_DIR` instead of a fixed path); both are covered by
  `tests/focus-service.test.mjs`, run on Node.js 22. Not verified: the three result buttons
  («Сделано», «Нулевой день», «Не сделано») were not pressed against a real journal, no plan was
  saved against the author's own files, the "В фокус" button of the inbox was not pressed because
  the inbox was empty, the three rating buttons, the add form and the limit form were not used
  against the author's own cards, the calorie add form, the delete button and the norm form were
  not used against the author's own files, the workout "Отметить тренировку" and "Снять отметку" buttons were
  not pressed against the author's own files, and the package was not installed from this directory on macOS.

## Data & access

- Files read: `ФОКУС.md`, `ЖУРНАЛ.md`, and, when present, `СИСТЕМА.md`, `fokus-data.json` and
  `fokus-cards.json`, `fokus-food.json` and `fokus-workout.json` inside the folder named by
  `FOKUS_DNYA_DATA_DIR`. No other
  file is read, and no path ever comes from the page.
- Files written: `ФОКУС.md`, `ЖУРНАЛ.md`, `fokus-data.json`, `fokus-cards.json`, `fokus-food.json` and
  `fokus-workout.json`, in place. Each
  write goes to `<file>.tmp` in the same folder and is then renamed over the original; the
  original file mode is kept, and writes are serialized inside the Node process. Edits replace
  single lines: the four task fields, the «Сейчас в фокусе» mark, inbox items, and one journal row
  per date. A row can be written for today or any past date; a future date is refused. A new row
  for a past date takes the current task of the week as its task, or the task of that day's plan
  when there is one. A plan can be saved for today or any of the next 14 days; a past date is
  refused. `fokus-cards.json` is rewritten as a whole on every rating, added card or limit change,
  `fokus-food.json` on every added or removed entry and on every norm change, and
  `fokus-workout.json` on every recorded or removed workout.
  No backups are made and there is no undo.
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
miniapp/client/app.js         Page logic: fetch to the Node routes, rendering, tabs, 10-minute timer
miniapp/client/style.css      Light and dark theme
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/focus-service.mjs  Reads and edits the Markdown files and the shift-day store
miniapp/node/cards-service.mjs  Flashcard queue, ratings, own cards and the daily limit
miniapp/node/html-safe.mjs    HTML cleanup used for card text
miniapp/node/food-service.mjs   Calorie entries per day, the daily norm and the week strip
miniapp/node/workout-service.mjs  The 7-minute circuit, the warm-up and the workout log
tests/focus-service.test.mjs  Node test for the file service
tests/cards-service.test.mjs  Node test for the card service
tests/food-service.test.mjs    Node test for the calorie service
tests/workout-service.test.mjs Node test for the workout service
tests/server.test.mjs         Node test for the page and its HTTP routes
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
