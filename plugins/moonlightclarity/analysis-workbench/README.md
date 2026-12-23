# Analysis Workbench (`analysis-workbench`)

Work through a hard question with your Agent, in the open. The question, the possible answers, the
evidence, the sources it came from and the methods used to test it are in one place that you and the
Agent edit at the same time. This is the Analysis tab of
[BLACKICE](https://github.com/MoonlightClarity/BLACKICE) as a Mini App. It does not need BLACKICE.

It was made to get models out of their default way of thinking about complex topics. The question is made
unfamiliar and visible: instead of answering straight away, the model splits it into rival explanations,
says what would overturn each one, and looks at its own reasoning as a picture. The vocabulary, such as
"key judgment" and ICD-203, comes from intelligence analysis. That is only the method; use it for bugs,
plans, research or decisions.

- **Five views of one analysis.** A report, a map, an outline, a matrix of evidence against hypotheses,
  and a single picture. The Agent can look at that picture too, unless you switch it off.
- **What bears on what.** Link items as supporting, contradicting, qualifying, causing and more, with a
  weight, and mark the evidence that separates the explanations. The matrix counts how much stands
  against each hypothesis. That count is not a probability.
- **Sources with pages.** Add PDFs or text, quote them by page, and rate how reliable they are. A quote
  is refused unless the page really contains it.
- **581 methods.** Key assumptions check, premortem, competing hypotheses, devil's advocacy and others
  from [Catalyst](https://github.com/MoonlightClarity/Catalyst), each a list of steps to answer. Change
  them, write your own, and keep them for next time.
- **Gaps to look at.** Choose how deep the analysis should go, from quick triage to adversarial, and
  see what is still missing. These are fixed rules, not a model's opinion.
- **A way back.** Undo recent changes, save checkpoints, and return to them. A checkpoint is saved
  before the Agent first changes an analysis it did not create.
- **Take it with you.** Export as Markdown or JSON, import JSON, or put the analysis in the chat input.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `analysis-workbench/` (`~/.minimax/plugins/analysis-workbench/` by default). Restart
MiniMax Code and ask:

> Open Analysis Workbench and help me work out why sign-ups dropped last week.

You can also open it and build an analysis by hand; it works without the Agent.

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (3.1.20 or later is needed): used by its maintainer, and everything
  they tried worked. MiniMax Code's own Agent, on MiniMax-M3.1-Flash, built an analysis with 33 items,
  65 links, 19 quotes from 3 sources, and 3 methods with every step answered.
- Windows 11, outside MiniMax Code, on Node.js 22: the automated tests, and the page in Microsoft Edge
  from 400 to 1440 px wide, light and dark, including edits by hand while the Agent's tool changed the
  same analysis, and a Host stand-in for the theme and **Ask in chat**.
- Agent use: Claude Haiku 5.5, connected to the tool server in Claude Code with this skill, completed a
  root-cause analysis and a premortem.
- **Not tested yet:** macOS, and the Chinese catalog text by a Chinese reader.

## Data & access

- Files: reads its own package files. Reads and writes its private data directory (`context.dataDir`).
  When the Agent adds a source by path, the app also reads that one file: only `.pdf`, `.txt`, `.md`,
  `.csv`, `.tsv` or `.log`, up to 10 MB. It is not limited to a folder. A source is stored as text, not as a
  copy of the file. The page itself reads only files you choose.
- Network: none. The link to BLACKICE opens in your browser when you press it.
- Processes: none. PDF text is read, and the picture for the Agent is drawn, in a worker thread
  inside the app, with a time limit.
- Agent turns: none started by the app. It offers one tool, `analysis`, that your Agent can call, and a
  skill that explains how to use it. What the Agent reads through it, including source text and the
  picture, goes to the model you use, like any other tool result.
- Conversations, other tools, Connectors, microphone, camera, notifications, Host navigation: not used.
- Chat input: text is added only when you press **Ask in chat** and confirm.
- State: one JSON file per analysis, one for its checkpoints, one for folders, and one for the methods you
  keep. Undo covers the last 20 changes to each analysis and is lost when the app stops; checkpoints are
  kept. Deleting an analysis removes it and its checkpoints for good, after asking. The Agent cannot
  delete an analysis. The browser remembers which analysis and view you had open.

## Development

No build step and nothing to install. Run the tests with Node.js 22 or later:

```text
npm test
```

`miniapp/node/analysis-*.mjs`, `pdf-*.mjs` and `miniapp/client/analysis.*` come from BLACKICE 3.0.9. A
note at the top of each file that was changed says what is different.

## Credits and license

[Apache-2.0](./LICENSE). Made from [BLACKICE](https://github.com/MoonlightClarity/BLACKICE) and
[Catalyst](https://github.com/MoonlightClarity/Catalyst). Includes
[PDFium](https://pdfium.googlesource.com/pdfium/) through
[@hyzyla/pdfium](https://github.com/hyzyla/pdfium) 3.0.0, unmodified, and the Oxanium typeface. See
[NOTICE](./NOTICE).
