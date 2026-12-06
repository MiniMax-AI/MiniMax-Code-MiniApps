# Website Redesign Pipeline

Turns "one more round of the website redesign" into a repeatable pipeline.

You give it four inputs — a design direction, palette tokens, the section order, and the
placeholders that are still open (ICP number, filing number). It copies your site, applies the
changes to the copy, runs the layout self-checks, and hands back a deployable static site, three
viewport screenshots, a print-ready PDF and a delivery zip.

Every run is computed from that run's own inputs. No result is carried over from the previous
run, and nothing is hardcoded per site.

## What it does

| Stage | Behaviour |
| --- | --- |
| Build copy | The site is copied to `.design/runs/<runId>/website/`; your live files are never modified. |
| Design plan | A free-text design direction is translated by a real Agent turn into `:root` token values and, if you asked for copy changes, exact line replacements. |
| Apply | Token values are written into the top `:root` block; same-colour variants (`--x-soft`) and the `@media print` variant follow automatically. Section order is applied and the chapter numbers and navigation are renumbered with it. Open placeholders are filled. |
| Self-check | Four gates, details below. Any failing gate fails the whole run. |
| Output | Deployable site, 1440 / 1100 / 390 screenshots, an A4 print PDF, and a delivery zip. |

### The four gates

1. **Contrast** — assertions are derived from the tokens your stylesheet actually declares in
   `:root` (text, accent, hairline, background roles, plus the `@media print` palette). Any value
   below the threshold fails the run with exit code 1.
2. **Layout** — the page is loaded in headless Chrome at three viewports and measured for
   horizontal overflow and distorted images.
3. **Pre-launch** — leftover placeholders, the share-card font, the single-accent rule and
   structural consistency (duplicate ids, dead anchors, navigation order).
4. **Copy diff & sensitive words** — every changed text line is diffed against the baseline, and
   words from the sensitive-word list are collected as candidates. A real Agent turn then judges
   each candidate: a word inside a "who this page is not for" list is legitimate, a changed amount
   is not.

## Requirements

- A static site project: an HTML entry page plus a stylesheet that keeps its palette in a top
  `:root` block.
- Node.js 18+ and Python 3 on `PATH` (the package spawns both: Node for the checks, Python for
  zipping). Chrome/Chromium is needed for the screenshot, layout and PDF stages.
- The Mini App calls an Agent, so `session.run` access must be enabled for it.

## Install and open

1. Install the plugin from the MiniMax Code community (or copy `plugins/syrens-hub/website-redesign-pipeline/`
   into a MiniMax Code plugin directory).
2. Open **Website Redesign Pipeline** from the plugin list.
3. Put your site root into the **site** field at the top (the directory that contains
   `assets/css/site.css`). It is remembered under the app's data directory. You can also pre-fill
   `miniapp/node/site.default.json`.
4. Fill in the four inputs and press **Run**.

## Configuration

`miniapp/node/pipeline.config.json`:

```json
{
  "directions": [
    { "id": "A", "name": "方向 A · 深色", "entry": "index.html", "css": "assets/css/site.css", "note": "…" }
  ],
  "keyTokens": [
    { "name": "--accent", "label": "强调色" },
    { "name": "--bg", "label": "底色" },
    { "name": "--text", "label": "主文字" }
  ],
  "tools": { "source": "package" }
}
```

- `directions` — the design directions your project offers. `entry` is the page, `css` is the
  stylesheet whose `:root` holds the tokens for that direction.
- `keyTokens` — the tokens the colour pickers in the UI edit.
- `tools.source` — `package` uses the check scripts shipped with this Mini App; `site` uses the
  ones in your project's `.design/` folder when they exist.

`miniapp/node/site.default.json` holds the default site root.

The check scripts also read, in this order:

- `.design/publish-rules.json` in your site, otherwise `miniapp/node/tools/publish-rules.json` —
  ICP pattern, share-card font, accent hue spread.
- `.design/compliance-words.txt` in your site, otherwise
  `miniapp/node/tools/compliance-words.txt` — the sensitive-word candidates.

You can also run the shipped scripts by hand:

```bash
SITE_DIR=/path/to/site ACTIVE_CSS=assets/css/site.css node miniapp/node/tools/check-contrast.mjs
SITE_ROOT=/path/to/site node miniapp/node/tools/capture.mjs layout
SITE_DIR=/path/to/site ACTIVE_CSS=assets/css/site.css node miniapp/node/tools/check-publish.mjs
```

## Tested environment

- MiniMax Code 3.1.19 (build 3.1.19.230) on macOS 27.2.1 (Apple Silicon).
- Client acceptance exercised: initial view and form structure, a full run with a design
  direction, a copy change, a section reorder and a placeholder fill, the four gates, the
  three-viewport screenshots, the print PDF, the delivery zip, the in-page preview of the built
  site, and restoring the last run after a page reload. No console errors and no failed network
  requests were observed.
- The Agent turns were exercised against the live runtime: the design-plan turn and the
  copy-review turn both returned usable results.

Not verified here: a full run on Windows or Linux. The code paths are written for both — Chrome is
looked up in the usual install locations, the temporary profile uses the OS temp directory, and
Python is invoked as `python` on Windows — but only macOS was exercised. Also not verified: sites
that keep their palette outside `:root`.

## Data & access

- **Files read**: the site directory you point at — HTML entry pages, stylesheets, and (if
  present) `.design/publish-rules.json` and `.design/compliance-words.txt`.
- **Files written**: only inside the site directory, under `.design/runs/<runId>/` (build copy,
  screenshots, PDF, report) and the delivery zip next to the site directory. Your live site files
  are never modified.
- **Network hosts**: none. Everything is local; the loopback address is chosen by the Host.
- **Spawned processes**: `node` (check scripts), `python3` (zip packaging), and headless Chrome
  for screenshots, layout measurement and the PDF.
- **Agent turns**: two per run at most — one to turn the design direction into a plan, one to
  judge the copy diff and the sensitive-word candidates. Both use `session.run`; no conversation
  history is read (`session.read` is not requested).
- **Tools called**: none through the tool bridge. The Agent may use its own tools; the Mini App
  itself does not.
- **Microphone / camera / notifications**: not used.
- **Host navigation read**: not used.
- **State**: the run index and the remembered site root are stored in the Host-provided data
  directory (`settings.json`, `runs.json`); the run records are written next to the site as
  `report.md` and `run.json`.

## License

MIT — see [LICENSE](LICENSE).
