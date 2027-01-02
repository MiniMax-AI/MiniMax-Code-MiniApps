# Умная прога (`umnaya-proga`)

A Mini App that turns a 16-week strength training spreadsheet into a working program: you enter
your test-week result once, and the working weights for the following weeks are calculated for
you with the same formula the sheet used.

The page is in Russian.

![The program view](screenshot.png)

## What it does

- Two program variants from the source sheet: "Тестовые недели" (test weeks 4, 8, 12, 16) and
  "Тяжёлые недели" (heavy weeks 8 and 12, final week 16). Switch in the header.
- Three training days a week, six exercises per day, with the alternative exercise for each
  movement and the scheme for every week (sets × reps).
- "Тестовые недели": enter the weight and the repetitions of your failure set in test week 4
  (and the repetitions at failure in weeks 8, 12 and 16). The app then computes the working
  weights of weeks 5–16 with the formula from the sheet: 1RM = 100 × weight ÷ (101.3 − 2.67123
  × reps), multiplied by the week's coefficient and rounded up to 2.5 kg or 3 kg. It also shows
  the estimated 1RM and the estimated 12-rep max.
- "Сетка 16 недель": the whole program as one table — every exercise against every week.
- "Кардио": the 12-week cardio plan from the sheet (pulse zone, sessions per week, minutes per
  session) with the pulse ranges computed from 220 − age.
- "Правила": the training rules from the sheet — warm-up, preparation period, test week, heavy
  and test weeks, recovery, daily steps.

Everything stays on this machine; the app makes no network requests.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `umnaya-proga/` (`~/.minimax/plugins/umnaya-proga/` by default). Restart MiniMax
Code and ask the Agent to "Открой Умную прогу", or open it from the Mini App panel.

Nothing to configure. Start with the "Тестовые недели" tab: enter the weight and repetitions of
your failure set for the exercises you test, and the rest of the program fills in.

## Tested environment

- MiniMax Code 3.1.31 on Windows 11 (build 10.0.26300), installed from a workspace package and
  opened through the Agent.
- Exercised in the app's Browser: the initial view and layout, all five tabs, entering a test
  result (100 kg × 5 for the bench press) and the computed weeks 5–8 (80 kg, 87.5 kg, 75 kg and
  95 kg plus a 92.5 kg failure set), reloading the page and confirming the values were restored
  from the state file, clearing the test values again, and the console and network logs (no
  errors, no failed requests).
- Not verified: light theme rendering (both themes are defined; only the dark theme was looked
  at), the layout on a phone-sized viewport, and the second program variant beyond the header
  switch.

## Data & access

- Files: reads its own `miniapp/client/*` and `miniapp/node/server.mjs`. Writes one JSON
  file, `state.json`, in the Host-provided `context.dataDir` (program variant, selected week
  and day, age, and the test-week results), written atomically. The training program itself is
  bundled as static data in `miniapp/client/program-data.js`.
- Network: none. The page only talks to the app's own local server.
- Processes: none.
- Agent turns: none. `permissions.agent` is not declared.
- Conversations read: none. `permissions.session` is not declared.
- Tools and Connectors called: none.
- Microphone, camera, notifications: not used.
- Host navigation read: not used.
- File extensions handled: none.

## License

MIT — see `LICENSE`.
