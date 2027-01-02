# Remote Sensing Digital Image Processing · Exam Sprint Board (`rs-exam-sprint`)

A single-page review board for a 《遥感数字图像处理》 (Remote Sensing Digital Image Processing)
final exam. It puts four kinds of material on one page instead of four open documents:

- **22 review questions**, each with an answer card: the answer structure, the full answer, the
  pitfalls to avoid, the slide pages it comes from, and how likely it is to be on the paper
- **7 chapters of close-read course notes** with the formulas, worked examples and errata
- **an exam-scope outline**: the question types and their marks, how to split the seven chapters, the
  short-answer memorisation list, five calculation templates, two essay frameworks, the terms to
  know by heart, the errata, the look-alike concepts that are easy to mix up, and a three-day plan
- **two quick-reference tables**: the core numbers and formulas, and the per-chapter self-test
  prompts

Everything is searchable from one box at the top. Each question can be marked *mastered*, and that
progress is kept across restarts.

The board is written for one course and one student, and it ships only that student's own compiled
study material: no courseware text, no lecture recording, no marks or roster data.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `rs-exam-sprint/` (`~/.minimax/plugins/rs-exam-sprint/` by default; the root README's
Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open 遥感数字图像处理 · 期末冲刺台".

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (10.0.26300). The full board — this build plus a
  courseware-text view that the published copy drops — was published from the workspace package and
  opened through the Agent, and every view was driven in the Browser.
- The published copy was verified separately by serving it over a local static server and driving it
  in the Browser: the overview and its four stat tiles; the 22 question cards with their chapter,
  type, marks, slide-page and likelihood tags; expanding a card to its answer structure, full answer
  and pitfalls; marking a question *mastered* and seeing the progress counter move to 1 / 22; the
  chapter filter, the type filter and the "unmastered only" filter; the 7 note chapters; the
  quick-reference tables; global search returning 10 grouped hits with no leftover Markdown noise in
  the excerpts; the light and dark themes. The console reported no errors and no warnings.
- Not exercised: other operating systems, older MiniMax Code builds, a phone or tablet viewport, and
  the single-file offline copy of the same content.

## Data & access

- Files: reads only its own `miniapp/client/` payload. Writes `progress.json` into
  `context.dataDir` (atomic write: temporary file, then rename).
- Network: none. The Node entry serves the page and one small JSON endpoint on the Host's loopback
  address; it makes no outbound request.
- Processes: none.
- Agent turns, conversations read, tools and Connectors called: none.
- Microphone, camera, notifications: none.
- Host navigation read: none.
- State: the mastered-question progress, stored in `context.dataDir/progress.json` and mirrored into
  the page's `localStorage`. The page also keeps the current view, the active chapter, open question
  cards and the theme in `localStorage`.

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
