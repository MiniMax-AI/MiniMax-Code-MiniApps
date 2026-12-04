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
- **By teacher** — a ranking where each bar carries the current average, a mark for the historical
  average and the participation of that teacher's own students. Clicking a bar filters the whole
  page by that teacher.
- **By term** and **by programme** — the same comparison across course terms and specialisms.
- **By item** — the profile of the 17-item instrument, current average against historical.
- **Heatmap** — every course against every item; selecting a cell opens the course detail with
  the 17 items, the difference against the historical value and the course's comments.
- **Comments** — the students' free-text answers, verbatim.
- **Data notes** — the anomalies the dashboard found in the file itself (courses without a
  historical baseline, courses whose response count differs from the number of students
  summoned, co-taught courses, courses split between several teachers, and columns the
  dashboard ignores).

All filters — term, programme, teacher, item and a free-text search over teachers, courses and
comments — apply at once and recompute every section.

**Naming the round.** The page shows the period carried by the workbook. When the workbook names
one — `Promedio 2026A`, `Promedio 2027A` — the *Período* field displays it and stays read-only, so
a period remembered in the browser can never mislabel the round. When the workbook names no period
(`Promedio actual`), the field is yours: it renames the round for the whole page — the headline
figure, the legends, the chart titles and the course detail — without touching the file. The value
is remembered in the browser, and an empty field keeps the wording of the workbook.

## Install and open

1. Download or clone this directory.
2. In MiniMax Code, open the Plugins panel and install the package, or copy
   `plugins/<author>/teacher-evaluation-dashboard/` into your MiniMax Code plugin folder.
3. Ask the Agent to "Open the teacher evaluation dashboard", or pick it in the File Panel.

The page opens at `/dashboard`.

**Importing your own round.** *Importar Excel* replaces the bundled workbook; *Restaurar datos
originales* brings the bundled one back. *Descargar plantilla* downloads the workbook currently
in use, so it can be opened in a spreadsheet, edited (renaming the period column, adding a
participation column, removing a column) and imported back.

## Workbook layout

The Node service reads the workbook at startup with a small built-in XLSX reader, so the package
has no runtime dependencies. The instrument is fixed by contract and never inferred from the
file; the shape of the file around it is not:

- Sheet `Estadística` with one row per course and item, with the items numbered `1` to `17`.
  `Reactivo` holds the number followed by the item text.
- The columns `ID programa`, `ID especialidad`, `ID profesor`, `Semestre`, `Reactivo`,
  `Histórico`, `Comentarios`, `Participaron` and `Convocados` are required; common alternative
  spellings are accepted.
- The column with the average of the period is found by shape: any header of the form
  `Promedio <period>` (`Promedio 2026A`, `Promedio 2027A`, …). The period is read from that
  header and shown throughout the page, so the same package analyses any round without being
  edited. A header that names no period — `Promedio actual` — is accepted too, so a template can
  be reused every semester without renaming anything; the page then speaks of "Promedio actual"
  until a period is typed in the *Período* field.
  A file with two period columns is rejected with a message naming both, and a header that looks
  like a misspelling is pointed out with the right spelling.
- An optional column whose name refers to the participation percentage (for example
  `Participación %`) declares the participation of each teacher and is used in place of the
  calculated one.
- Extra columns are ignored and listed as a data note, so an edited template imports without
  being reshaped.
- Sheet `Padrón` (optional) with `ID`, `Nombre`, `Materia`, `Programa`, `Especialidad`, `Semestre`.
  When `ID especialidad` is empty in the evaluation sheet, the programme from `Padrón` is used.

A workbook that does not honour the contract is rejected with an explicit message that names
what is missing, so a wrong file never silently produces a wrong dashboard.

## How the numbers are computed

- **Average** — the mean of the per-item averages, one per course and item, not weighted by the
  number of responses.
- **Difference against historical** — computed only over the records that have a historical
  baseline, so both sides of the comparison describe the same records.
- **Participation** — counted per group of (course, teacher), so a course that is taught by
  several teachers keeps the students of each one; the groups are then summed over the
  selection. When the file declares a participation percentage per teacher, that value is used
  instead of the calculated one and the difference is reported.

## Tested environment

- Minimum client: MiniMax Code 3.1.2 — the package declares `surface.window` and nothing that
  arrived later. It declares no `permissions` and no `engines` bound.
- Tested on MiniMax Code 3.1.22 on Windows 11 (x64).
- Client acceptance in that session: initial render and structure, cross-filtering by term,
  programme, teacher, item and free text, the course detail dialog, heatmap navigation, the
  empty state, the light and dark themes, importing a workbook and restoring the bundled one,
  the template download, the period field (read-only when the workbook names a period, editable
  when it does not), plus console and network checks. The Node service was exercised directly
  against the bundled workbook and its output was compared record by record with an independent
  read of the same file. A workbook renamed to a different period, with an extra column and a
  declared participation percentage, was imported and rendered as well. Workbooks headed
  `Promedio actual`, `Promedio 2027A` and `Promedio 2026B` were imported in turn to check that
  the period of the workbook always wins over a period remembered in the browser.

## Data & access

- **Files read** — `miniapp/node/data/estadistica.xlsx`, the bundled synthetic demo workbook
  (read-only). A workbook you import is read once and then stored by the app, not read from
  anywhere else.
- **Files written** — `context.dataDir` only: an imported workbook is stored there as
  `imported-source.xlsx`, written atomically, and **Restore original data** deletes it. Filter,
  theme and period choices are kept in the page's local storage.
- **Network hosts** — none. The Node service listens only on the Host-assigned loopback port and
  serves the page and its own routes, including `/api/template`, which returns the workbook in
  use as a download for editing.
- **Processes** — none. No external program, shell command or package is started.
- **Agent turns** — none. **Conversations read** — none. **Tools or Connectors called** — none.
- **Microphone, camera, notifications** — not used. **Host navigation** — not read.
- **File extensions handled** — `.xlsx`, through the page's own file input. This is not a Host
  file handler: opening an `.xlsx` in MiniMax Code does not launch this app.

## License

MIT — see `LICENSE`.
