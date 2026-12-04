# Teacher Evaluation Dashboard

Turns a teaching-evaluation workbook into an interactive analysis dashboard: the current-period
average for every teacher, term, programme and item, the historical average for comparison, the
participation rate, and the students' written comments.

The app ships with a **synthetic demo workbook**. Import your own `.xlsx` with the same layout to
analyse a real evaluation round; nothing leaves your machine.

![The dashboard with the synthetic demo workbook: the filters, the headline figures and the ranking by teacher](docs/preview.png)

The preview uses synthetic data. The app interface is in Spanish.

## What it shows

- **Headline figures** — average for the current period, the difference against the historical
  average, the participation rate, and how many written comments the selection contains.
- **By teacher** — a ranking where each bar carries the current average and a mark for the
  historical average. Clicking a bar filters the whole page by that teacher.
- **By term** and **by programme** — the same comparison across course terms and specialisms.
- **By item** — the profile of the 17-item instrument, current average against historical.
- **Heatmap** — every course against every item; selecting a cell opens the course detail with
  the 17 items, the difference against the historical value and the course's comments.
- **Comments** — the students' free-text answers, verbatim.
- **Data notes** — the anomalies the dashboard found in the file itself (courses without a
  historical baseline, courses whose response count differs from the number of students
  summoned, co-taught courses, courses taught by more than one teacher).

All filters — term, programme, teacher, item and a free-text search over teachers, courses and
comments — apply at once and recompute every section.

## Install and open

1. Download or clone this directory.
2. In MiniMax Code, open the Plugins panel and install the package, or copy
   `plugins/<author>/teacher-evaluation-dashboard/` into your MiniMax Code plugin folder.
3. Ask the Agent to "Open the teacher evaluation dashboard", or pick it in the File Panel.

The page opens at `/dashboard`.

## Workbook layout

The Node service reads the workbook at startup with a small built-in XLSX reader, so the package
has no runtime dependencies. It normalises the file into a fixed contract:

- Sheet `Estadística` with exactly ten columns: `ID programa`, `ID especialidad`, `ID profesor`,
  `Semestre`, `Reactivo`, `Histórico`, `Promedio 2026A`, `Comentarios`, `Participaron`,
  `Convocados`.
- One row per course and item, with the items numbered `1` to `17`. `Reactivo` holds the number
  followed by the item text.
- Sheet `Padrón` (optional) with `ID`, `Nombre`, `Materia`, `Programa`, `Especialidad`, `Semestre`.
  When `ID especialidad` is empty in the evaluation sheet, the programme from `Padrón` is used.

A workbook that does not match this contract is rejected with an explicit message instead of
being reshaped, so a wrong file never silently produces a wrong dashboard.

## How the numbers are computed

- **Average** — the mean of the per-item averages, one per course and item, not weighted by the
  number of responses.
- **Difference against historical** — computed only over the records that have a historical
  baseline, so both sides of the comparison describe the same records.
- **Participation** — the participants and students summoned summed over the courses in the
  selection.

## Tested environment

- Minimum client: MiniMax Code 3.1.2 — the package declares `surface.window` and nothing that
  arrived later. It declares no `permissions` and no `engines` bound.
- Tested on MiniMax Code 3.1.22 on Windows 11 (x64).
- Client acceptance in that session: initial render and structure, cross-filtering by term,
  programme, teacher, item and free text, the course detail dialog, heatmap navigation, the
  empty state, the light and dark themes, importing a workbook and restoring the bundled one,
  plus console and network checks. The Node service was exercised directly against the bundled
  workbook and its output was compared record by record with an independent read of the same
  file.

## Data & access

- **Files read** — `miniapp/node/data/estadistica.xlsx`, the bundled synthetic demo workbook
  (read-only). A workbook you import is read once and then stored by the app, not read from
  anywhere else.
- **Files written** — `context.dataDir` only: an imported workbook is stored there as
  `imported-source.xlsx`, written atomically, and **Restore original data** deletes it. Filter
  and theme choices are kept in the page's local storage.
- **Network hosts** — none. The Node service listens only on the Host-assigned loopback port and
  serves the page and its own routes.
- **Processes** — none. No external program, shell command or package is started.
- **Agent turns** — none. **Conversations read** — none. **Tools or Connectors called** — none.
- **Microphone, camera, notifications** — not used. **Host navigation** — not read.
- **File extensions handled** — `.xlsx`, through the page's own file input. This is not a Host
  file handler: opening an `.xlsx` in MiniMax Code does not launch this app.

## License

MIT — see `LICENSE`.
