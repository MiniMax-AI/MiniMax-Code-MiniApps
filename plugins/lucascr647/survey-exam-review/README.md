# Surveying Engineering A · Exam Sprint Board (`survey-exam-review`)

A single-page review board for a 《工程测量学A》 (Surveying Engineering A) final exam. It puts
four kinds of material on one page instead of four open documents:

- **26 review questions**, each with an answer-point card and the chapter it belongs to
- **14 chapters of close-read course notes** with formulas, tolerance tables and worked data
- **an exam-scope outline**: which chapters are on the paper, the three diagrams you must be
  able to draw, and the dedicated calculation and essay questions
- **a quick-reference table** of the numbers, formulas and per-chapter review prompts that
  matter in the last ten minutes

Everything is searchable from one box at the top. Each question can be marked *mastered*, and
that progress is kept across restarts.

The board is written for one course and one student, and it ships only that student's own
compiled study material: no courseware text, no lecture recording, no marks or roster data.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `survey-exam-review/` (`~/.minimax/plugins/survey-exam-review/` by default; the
root README's Install section explains where that directory is). Restart MiniMax Code and ask
the Agent to "Open 工程测量学A · 期末冲刺台".

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (10.0.26300). Published from the workspace package and
  opened through the Agent; the page rendered and every view was driven in the Browser.
- Client acceptance exercised: the overview, question, notes and quick-reference views; the
  question filter chips and the in-page filter box; expanding a question card; marking a
  question *mastered* and seeing the progress counter update; a reload keeping that progress;
  global search returning grouped hits and jumping to the matched question or chapter; the
  light and dark themes.
- Not exercised: other operating systems, older MiniMax Code builds, a phone or tablet
  viewport, and the single-file offline copy of the same content.

## Data & access

- Files: reads only its own `miniapp/client/` payload. Writes `progress.json` into
  `context.dataDir` (atomic write: temporary file, then rename).
- Network: none. The Node entry serves the page and one small JSON endpoint on the Host's
  loopback address; it makes no outbound request.
- Processes: none.
- Agent turns, conversations read, tools and Connectors called: none.
- Microphone, camera, notifications: none.
- Host navigation read: none.
- State: the mastered-question progress, stored in `context.dataDir/progress.json` and mirrored
  into the page's `localStorage`. The page also keeps the current view, the active chapter,
  open question cards and the theme in `localStorage`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Listing entry for the repository README
README.md                     This file
README.zh-CN.md               Chinese README
LICENSE                       MIT
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/client/styles.css     Theme variables, layout, component styles
miniapp/client/app.js         Rendering, search, filters, progress, theme
miniapp/client/content.json   The study content
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
