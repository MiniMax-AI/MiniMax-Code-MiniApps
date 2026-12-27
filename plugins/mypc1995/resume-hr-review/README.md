# Resume HR Review Workbench (`resume-hr-review`)

Reviews a résumé from an HR point of view and produces a report you can hand to a recruiter.

The page takes three inputs:

- **Résumé** (required) — `.pdf`, `.docx`, `.txt`, `.md`, `.html`
- **Interview notes** (optional) — the same formats
- **Report style sample** (optional) — a sample report or style sheet used as a structural reference

It then does two things.

**Machine cross-checks** (deterministic, every finding backed by the original text):

| Area | What it looks for |
| --- | --- |
| Timeline | Overlapping jobs, education overlapping full-time work, inverted date order, gaps, declared years vs. the actual span, project records outside the employment window, projects that stop long before the current role |
| Metrics | One label carrying two different numbers, a median above its mean, percentages out of range, duration metrics with no stated statistic (mean / median / P95) |
| Wording | Technical terms that appear in only one of the two documents, and a self-built versus platform-provided contradiction about the same technology |
| Files | No text layer (scanned or encrypted PDF), parse failure, unsupported format |

Every finding is graded on four levels: **通过 / 注意 / 无法核对 / 不通过**. "Unable to verify" is a real
outcome here — the app never invents a number or assumes a fact the documents do not contain.

**An Agent turn** produces the review itself: a seven-dimension score with a fixed weight set, the role
match, highlights, risks with severity and evidence, improvement actions with their expected score gain,
30-second wins, a role comparison, what not to spend time on, the questions an interviewer will ask, and
the data the candidate still has to supply. The agent may disagree with a machine finding; when it does,
the report says so and explains why.

The report is editable in the page and saved back to the app's own data directory. It exports to PDF
through the browser print dialog, and to a standalone HTML file.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as
`resume-hr-review/` (`%USERPROFILE%\.minimax\plugins\resume-hr-review\` on Windows,
`~/.minimax/plugins/resume-hr-review/` on macOS and Linux). Restart MiniMax Code and ask the Agent to
"Open Resume HR Review Workbench".

The first evaluation asks for the `agent:run` permission once ("Allow this time" / "Always allow"). Without
it the machine cross-checks still run, and the report states plainly that the model review could not be
produced instead of showing an empty score.

### Optional: pick files from a local folder

Set `MINIAPP_RESUME_LIBRARY` to one folder and the page lists the documents inside it, so you can load a
résumé without re-uploading it. Only files directly in that folder are listed, the folder is never
searched recursively, and the path is never published anywhere.

```powershell
$env:MINIAPP_RESUME_LIBRARY = "D:\Resumes"
```

## Tested environment

- MiniMax Code 3.1.30 on Windows 11 (10.0.26300). The package declares `"engines": { "mcode": ">=3.1.20" }`
  because it uses `permissions` and `surface.window`.
- Client acceptance exercised: initial structure and visual baseline; rendering of the four-level check
  results, the timeline table and the evidence lists; loading all three document roles; a full evaluation
  with a real Agent turn producing a report; editing a report field and saving it; the weighted total
  recomputing after a manual score change; the evaluation history surviving a page reload; console without
  errors and no failed network requests.
- Not verified in an automated run: the operating-system print dialog behind "Export PDF" (the print
  stylesheet is in place, the dialog itself needs a manual save), and the app on macOS and Linux.

## Data & access

- **Files**: reads the documents the user uploads or picks from the folder above; accepted extensions are
  `.pdf`, `.docx`, `.txt`, `.md`, `.markdown`, `.html`, `.htm`, `.csv`, `.json`; maximum 20 MB per upload.
  Writes nothing outside the plugin's own data directory.
- **Network**: none. The page talks only to its own Node service on the assigned loopback port.
- **Processes**: none. The runtime payload has no dependencies; PDF and DOCX text extraction is implemented
  on Node built-ins.
- **Agent**: one Agent turn per evaluation (`context.agent.run`) to produce the review. Tool permissions
  raised during that turn are rendered in the page and answered only after the user chooses allow-once or
  deny. No other Agent or session API is used.
- **Conversations read**: none. **Tools called**: none. **Connectors**: none.
- **Microphone / camera / notifications**: not used. **Host navigation read**: not used.
- **State**: parsed documents and generated evaluations live in the Host-owned `context.dataDir` under
  `documents/` and `evaluations/`, written atomically. That location is treated as opaque and is not
  published.
- **Page API**: the page uses no `window.miniapp` method.

## How the score is computed

The seven dimensions and their weights are fixed in the code and shown in every report:

| Dimension | Weight |
| --- | --- |
| Role match and depth of experience | 20% |
| Quantified results | 20% |
| Differentiated highlights | 15% |
| Stability and career shape | 15% |
| Presentation and parseability | 10% |
| Education and credentials | 10% |
| Team leadership | 10% |

The total is recomputed from the dimensions after every edit, so a manual score change moves it
immediately. Dimensions the review could not verify are excluded from both the sum and the weight base,
and the report says how many were missing.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Bilingual catalog entry
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard (no build step)
miniapp/node/server.mjs       Node entry: start(context) → { dispose }; routes and domain wiring
miniapp/node/lib/extract.mjs  Dependency-free PDF / DOCX / text extraction
miniapp/node/lib/checks.mjs   Deterministic cross-checks (timeline, metrics, wording, files)
miniapp/node/lib/analysis.mjs Fixed rubric, Agent prompt, model-output normalisation
miniapp/node/lib/store.mjs    Atomic JSON persistence in the data directory
miniapp/node/miniapp-api.ts   Type declarations for the runtime context (not loaded at runtime)
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
