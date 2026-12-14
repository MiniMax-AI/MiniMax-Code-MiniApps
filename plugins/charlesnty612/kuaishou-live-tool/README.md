# Kuaishou Live Assistant (快手直播助手)

A desktop-style control panel for Kuaishou livestream sellers, rebuilt as a Mini App with a
left navigation bar and seven pages. It covers account authorization and login-state checks,
product sourcing (keyword search / link import / local catalog / fixed product area), automatic
product adding and rotation, a live-stream follow assistant, and a local run log.

This is a personal, single-user tool. It drives the Kuaishou merchant-live websites through a
local Chrome/Edge browser session. It is **Windows only**. Tasks run only while the Mini App is
running.

## Install and open

Install the package in MiniMax Code from this repository path, then open it by name
("快手直播助手" / "Kuaishou Live Assistant") or with the example query "打开快手直播助手".
The app opens on `/dashboard`.

Before first use, install Google Chrome or Microsoft Edge on the machine. Add a Kuaishou seller
account by scanning the login QR code inside the app, or import a cookie JSON exported from a
browser. Credentials are stored only in the local data directory.

## Tested environment

- MiniMax Code 3.1.23, Microsoft Windows 11 Pro (build 26200) x64.
- The package declares `engines.mcode: ">=3.1.20"`; use a client at or above that version.
- Client acceptance exercised: the seven navigation pages and their titles, the light theme
  (white cards, dark sidebar, purple accents), presence of all ten original sections, and the
  page-switching mechanism. Gate checks passed: `node scripts/test-all.mjs` / `npm test`
  (81 test files, 1,093 assertions, 6 structure checks), including tests that inspect the actual
  process `argv` spawned by vendored `playwright-core` (default headed and headless) to verify
  `--no-sandbox` is absent, plus a real Windows headless Chrome/Edge launch smoke test with
  `chromiumSandbox: true`.
- Not visually verified: the left sidebar in the declared 1180x820 desktop window. The in-chat
  browser used for acceptance has a fixed 584px viewport, which collapses the sidebar into a top
  bar; a real wide-window screenshot was not obtained. The sidebar layout at >=681px is supported
  by CSS source only.

## Data & access

- Files read/written: under the Host-provided `dataDir` (or `<pluginRoot>/.local-data` only when
  started standalone; no environment variable can redirect the data root outside it):
  `state.json`, `stats.json`, `catalog.json`, `collection.json`, `reply.json`, `jobs.log`,
  `logs/`, `secrets/`, `auth-profiles/`, `backend-profiles/`. Login cookies are written to
  `secrets/` in plaintext with restrictive file permissions; `backend-profiles/` holds per-account
  browser profiles created on first console open.
- Network hosts: `login.kwaixiaodian.com`, `cps.kwaixiaodian.com`, `zs.kwaixiaodian.com`, and
  the Kuaishou livestream assistant gateways used by the seller-live pages. No other network
  destination is contacted; no data is uploaded to the author.
- Spawned processes: the local Chrome or Edge browser, launched through the vendored
  `playwright-core` (`chromium.launchPersistentContext`) with a persistent profile
  (`--user-data-dir`), `chromiumSandbox: true`, and first-party extra arguments
  `['--disable-blink-features=AutomationControlled']` (merged with `playwright-core`'s standard
  Chromium launch flags, plus `--headless` when headless), passed directly as an argv array
  without a shell. With `chromiumSandbox: true`, `--no-sandbox` is not appended to the spawned
  browser process arguments and Chromium's standard sandbox remains enabled. The bundled browser
  driver is included in the payload; no global npm install is required.
- Agent turns: no Agent permission is declared and the business code does not call the Agent
  API; no Agent turn is started by this Mini App.
- Conversations read: none. Tools/Connectors called: none. Microphone, camera, notifications:
  none. Host navigation read: none.
- File extensions handled: `.json` (parsed via in-page cookie import; no Host `fileHandlers` are
  declared). Runtime state is stored only in the local data directory; cookies never enter
  exportable logs or responses.

See [README.zh-CN.md](README.zh-CN.md) for the Chinese version.
