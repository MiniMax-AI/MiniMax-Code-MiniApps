# Rust Fit Judge

A Mini App that answers one question: **should this project be written in Rust?**

You describe the project (type, key characteristics, how experienced the team is with Rust, how
much schedule pressure there is). The Mini App returns a verdict, the reasoning behind it, the
risks to watch for, a concrete next step, and which language fits better if Rust is not the answer.

It is built for the rule of thumb "use Rust whenever Rust is the right tool" — and for the part
people usually skip: naming the cases where that rule is wrong.

## What it does

- 14 project types (CLI tools, collectors and agents, gateways, daemons, log pipelines, embedded,
  web services, FFI libraries, mobile, desktop GUI, ML, scripts, and so on), each with its own
  strengths, caveats, and alternative languages.
- 9 project characteristics (performance sensitive, concurrency heavy, single-file distribution,
  long-term maintenance, C FFI, compliance, Python-ecosystem dependency, highly dynamic business
  rules, patching a legacy system) that shift the verdict in either direction.
- Two context factors that decide whether the recommendation is realistic: team Rust experience and
  schedule pressure.
- Four verdicts — 强烈推荐用 Rust / 推荐用 Rust / 可以用 Rust，但不是最优 / 不建议用 Rust — each with
  its own reasoning list, risk list, and next step.
- A Markdown summary you can paste straight into a ticket or a meeting note.
- A verdict history stored in the Mini App data directory, with load-back and delete.
- Five short sections on common misconceptions about Rust.

## How to install and open it

1. Install or build the package so that a plugin named `rust-fit-judge` exists.
2. Open the Mini App from the Mini App list in MiniMax Code, or ask the Agent to open
   "Rust 适用性判定器".
3. Pick a project type, tick the characteristics that apply, adjust the two sliders, and read the
   verdict. Use **保存本次判定** to keep a verdict, **复制结论** to copy the Markdown summary.

## Tested environment

- MiniMax Code 3.1.29.262 on Windows 11 Professional (build 26300).
- Client acceptance exercised: initial view and semantic structure, live re-render of the verdict
  across three different input combinations, saving a verdict, reloading the page and confirming the
  record survived, deleting the record and confirming the empty state returned, page console and
  network checks (no console errors, no failed or 4xx/5xx requests).
- Node-side acceptance exercised separately: `GET /judge`, `GET /api/records`, `POST /api/records`,
  `DELETE /api/records/:id`, rejection of unknown project types and out-of-range values, and 404 for
  unknown routes.
- Not verified: macOS and Linux clients; behaviour of the clipboard button on a host without
  clipboard permission; the appearance of the page in dark colour scheme on a host whose system
  theme is dark (the dark palette ships in the stylesheet but was only reviewed in the light theme
  on this machine).

## Data & access

- **Files read**: none outside the Mini App package itself.
- **Files written**: the Mini App data directory (`dataDir`), in a single `records.json` file that
  holds saved verdicts (project type, selected characteristics, team experience, schedule pressure,
  creation time). Writes are atomic (temporary file plus rename).
- **Network hosts**: none. The Mini App makes no outbound request and talks to no external service.
- **Spawned processes**: none.
- **Agent turns**: none. The Mini App does not call the Agent.
- **Conversations read**: none.
- **Tools called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **Declared permissions in `miniapp/miniapp.json`**: none (`mcpEndpoints` is empty and no
  `permissions` group is declared).
- **Browser storage**: the current input selection (project type, characteristics, sliders) is kept
  in the page's `localStorage` under `rustfit.view.v1` so the board opens on the last state you
  looked at. It is a view preference only; no verdict or business data is stored there.
