# Kuaishou Live Assistant (快手直播助手)

A desktop-style control panel for Kuaishou livestream sellers, rebuilt as a Mini App with a
left navigation bar and seven pages. It covers account authorization and login-state checks,
product sourcing (keyword search / link import / local catalog / fixed product area), automatic
product adding and rotation, a live-stream follow assistant, a local run log, and an optional
AI auto-reply driven by the MiniMax Code Host's own subscription model.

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
- Gate checks re-run on this AI-enabled package: `node scripts/test-all.mjs` / `npm test`
  (82 test files, 1,117 assertions, 7 structure checks, 0 crashes / 0 failing sets), including
  tests that inspect the actual process `argv` spawned by vendored `playwright-core` (default
  headed and headless) to verify `--no-sandbox` is absent.
- Host Agent API verified: `permissions.agent: ["run"]` is accepted by the Host; `agent.models()`
  returns the real subscription model list, and one `context.agent.run` connectivity smoke turn
  returned `status: finished` with the text `SMOKE_OK`. The model exercised was **MiniMax-M4**.
  This is an Agent API connectivity check only; no full live-room auto-reply round trip with a
  real account and live danmaku has been performed.
- Not visually verified: the left sidebar in the declared 1180x820 desktop window. The in-chat
  browser used for acceptance has a fixed 584px viewport, which collapses the sidebar into a top
  bar; a real wide-window screenshot was not obtained. The sidebar layout at >=681px is supported
  by CSS source only.

## Data & access

- Files read/written: under the Host-provided `dataDir` (or `<pluginRoot>/.local-data` only when
  started standalone; no environment variable can redirect the data root outside it):
  `state.json`, `stats.json`, `catalog.json`, `collection.json`, `reply.json`, `jobs.log`,
  `logs/`, `secrets/`, `auth-profiles/`, `backend-profiles/`. `state.json` also stores the AI
  auto-reply settings (prompt, trigger/exclude keywords, rate, selected model, auto-send flag).
  Login cookies are written to `secrets/` in plaintext with restrictive file permissions;
  `backend-profiles/` holds per-account browser profiles created on first console open.
- Network hosts: `login.kwaixiaodian.com`, `cps.kwaixiaodian.com`, `zs.kwaixiaodian.com`, and
  the Kuaishou livestream assistant gateways used by the seller-live pages. No other network
  destination is contacted; no data is uploaded to the author. The Node process runs no server
  of its own: no self-hosted backend, telemetry, update check or analytics.
- Spawned processes: the local Chrome or Edge browser, launched through the vendored
  `playwright-core` (`chromium.launchPersistentContext`) with a persistent profile
  (`--user-data-dir`), `chromiumSandbox: true`, and first-party extra arguments
  `['--disable-blink-features=AutomationControlled']` (merged with `playwright-core`'s standard
  Chromium launch flags, plus `--headless` when headless), passed directly as an argv array
  without a shell. With `chromiumSandbox: true`, `--no-sandbox` is not appended to the spawned
  browser process arguments and Chromium's standard sandbox remains enabled. The bundled browser
  driver is included in the payload; no global npm install is required.

### Host Agent turns (AI auto-reply)

AI auto-reply is **off by default** and is the only feature that runs a Host Agent turn. When you
turn it on, for each barrage comment that no keyword reply matches, the package calls the Host's
built-in Agent (`context.agent.run`, declared as `permissions.agent: ["run"]`) to generate a reply.

- What is sent to the model: the comment text and the viewer's nickname, plus your configured
  prompt (or the built-in default) and a fixed instruction not to use tools. Nothing else from
  your machine is included.
- The model is the Host's current subscription model, or one you pick from the list the Host
  exposes via `agent.models()`. No external API key is required or used. The model exercised
  during acceptance was **MiniMax-M4**.
- The package reads no Host conversation history and calls no MCP or Connector tool itself. The
  prompt asks the model not to call tools; tool approval remains governed by the Host.
- AI auto-reply can be set to send automatically or to queue candidates for your confirmation.
  A send whose result is unknown is never retried automatically. With AI auto-reply off, no Agent
  turn is run and the page talks to its own Node entry over the Host's loopback port only.

- Conversations read: none. Tools/Connectors called by the package: none. Microphone, camera,
  notifications: none. Host navigation read: none.
- File extensions handled: `.json` (parsed via in-page cookie import; no Host `fileHandlers` are
  declared). Runtime state is stored only in the local data directory; cookies never enter
  exportable logs or responses.

Authored by [charlesnty612](https://github.com/charlesnty612). Development repository:
https://github.com/charlesnty612/kuaishou-live-tool

See [README.zh-CN.md](README.zh-CN.md) for the Chinese version.
