# Gear Measurement Scheme Selector

A Mini App that turns a gear-measurement requirement into a defensible equipment shortlist.
Record the workpiece, the target tolerance, the laboratory space, the environment and the budget;
the app scores every candidate machine against hard constraints and soft criteria, then writes a
main device recommendation, a set of complementary device roles, and site, environment and
auxiliary-equipment configuration lists.

The included library covers 15 machines across contact, optical, hybrid, X-ray CT and laser
confocal measurement principles, with each numeric value carrying an evidence grade and an explicit
"not yet verified" marker where a first-party source was not available.

## What it does

- **Requirement capture** — workpiece class, module, outer diameter, face width, target tolerance,
  annual volume, judgement type, laboratory space, environment conditions, budget ceiling and the
  acceptance criteria you must require from the vendor.
- **Filterable comparison table** — search by brand, model or use case; filter by role (main-device
  candidate, complementary device, excluded), measurement principle and evidence grade; sort by any
  score column.
- **Two decision modes** — accuracy-first (accuracy 0.50 / stability 0.25 / fit 0.15 / cost 0.10)
  and stability-first (accuracy 0.30 / stability 0.40 / fit 0.20 / cost 0.10). The active weights
  are printed under the table so the ranking is reproducible.
- **Hard-constraint gating** — coverage, space, environment and measurement-principle compatibility
  are gates, not weights. A machine that cannot legally make the requested judgement is reported as
  a mismatch instead of being quietly ranked lower.
- **Main device plus complementary roles** — a machine that cannot judge but can measure waviness,
  screen at line rate, inspect internals or profile a cutting edge is routed to that role rather
  than discarded.
- **Configuration lists** — site works, environment controls and auxiliary equipment, each item
  stating its basis (which device attribute or requirement produced it).
- **Shareable output** — export the current comparison, recommendation and configuration lists as a
  standalone HTML document or a Markdown file that leaves the app entirely.
- **Optional online refresh** — fetch the vendor's current product page and show the specification
  snippets found. The built-in verified library is never overwritten, and a failed fetch keeps the
  built-in value and says so.

## How to install and open it

1. Copy this package into the MiniMax Code plugin directory, or publish it as a local Mini App
   package.
2. Open MiniMax Code and select the "Gear Measurement Scheme Selector" Mini App from the plugin
   panel, or ask the Agent to open it.
3. Fill in the requirement form on the left, then press **Generate recommendation**.

The Mini App runs entirely on the local machine. No account, API key or external service is
required for the core workflow.

## Tested environment

- MiniMax Code 3.1.2 or later — this package declares `surface.window`, which requires that
  version. Tested on MiniMax Code desktop, Windows 10 (10.0.19045) x64, Electron managed Browser
  surface.
- Node.js v24.15.0.
- Client acceptance exercised in the opened Mini App page:
  - Initial render of the comparison table with all 15 devices, 7 satisfying the hard constraints,
    7 routed to complementary roles and 1 excluded.
  - Role, principle and evidence-grade filters; text search; column sorting.
  - Switching between the accuracy-first and stability-first decision modes.
  - The recommendation, configuration-list and saved-scheme tabs, including the empty state.
  - Saving a scheme, reloading the page and confirming the scheme persisted, then deleting it.
  - HTML and Markdown export, both containing the device table and the data-provenance notice.
  - The online refresh action against real vendor pages, including a candidate that fails and falls
    back to the built-in value.
  - Console errors and failed/4xx/5xx network requests: none.
- The comparison table is wide by design and scrolls inside its own container; the page itself does
  not scroll horizontally.

## Data & access

- **Files read**: none outside the plugin package. The Node entry reads only its own
  `miniapp/client/` files to serve the page.
- **Files written**: durable state under the Host-provided `context.dataDir` only
  (`selection-state.json`, written atomically through a temporary file and rename). Saved schemes
  and refresh timestamps live there. Nothing is written to the workspace package at runtime.
- **Network hosts**: the optional refresh action contacts vendor web pages only — Klingelnberg,
  Gleason, Mahr, ZEISS, Marposs, DWFritz, Starrett, Nikon, Lasertec, Creaform and Hali. The URLs are
  listed in `miniapp/node/devices.mjs`. No other outbound request is made, and no data is uploaded.
- **Spawned processes**: none.
- **Agent turns**: none. The app runs no Agent turns and declares no `agentAccess`.
- **Conversations read**: none. The app declares no `session.read`.
- **Tools called**: none. The app declares no `toolAccess`.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **Connector providers**: none declared; the app does not use any Host Connector.
- **Declared access in `miniapp/miniapp.json`**: `surface.window` only (window size for the
  pop-out window). No other access is declared, and none is used.

## Accuracy and data provenance

The built-in library separates what is verified from what is not:

| Grade | Meaning |
| --- | --- |
| A | First-party vendor page fetched during authoring |
| B | Authoritative secondary source, or a certification announcement carried by several outlets |
| C | Distributor or reseller page repeating vendor claims |
| D | Inference, or a vendor claim not independently confirmed |

Every device entry shows its evidence grade in the table. Values marked as unverified are shown as
such rather than replaced with an estimate. Prices are reported as "not yet verified" because these
machines are sold on quotation and no public price source exists.

Two limits are stated in the app itself and repeated in every export: a published MPE is a maximum
permissible error under ISO 10360-2, not the measurement uncertainty required by ISO 14253-1; and
the ISO gear inspection standards do not define an optical method, so an optical system's authority
to make a final conformity decision has to come from an enterprise specification or customer
acceptance.

## License

MIT. See [LICENSE](LICENSE).
