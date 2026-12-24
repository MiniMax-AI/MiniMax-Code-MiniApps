# Blender Direct (`mcode-blender-miniapp`)

A Mini App port of [dsh-blender-plugin](https://github.com/sixtysevenlf/dsh-blender-plugin) 3.1.0-alpha.2 (`main`, R54 modeling skill). The Node service loads the upstream host plugin, supervises its loopback Gateway, and exposes six Agent tools over a managed Streamable HTTP MCP endpoint: `blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, and `blender_inspect`. The page is intentionally a minimal status page (title and one service status line); the app is used by the Agent through those tools and the bundled `blender-modeling` skill (R54 workflow, reference-image SOP, acceptance checklist, surface algorithms, multiview calibration and helper scripts).

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `mcode-blender-miniapp/` (`~/.minimax/plugins/mcode-blender-miniapp/` by default), restart MiniMax Code, and make sure the plugin is enabled. Alternatively publish the directory as a workspace package. Then ask the Agent to open "Blender 直连" (or "Blender Direct"), or just call one of the six tools.

- No Blender version is locked: the executable is taken from `blenderExe` in the config or auto-detected (Windows Program Files / Steam / PATH).
- GUI sessions need the bundled Blender addon `DSH Blender Bridge` v2.1.1 (protocol 13) from `miniapp/node/vendor/dsh-blender-plugin/blender/addon/dsh_blender_bridge.zip` installed and connected in Blender.
- Headless jobs (`blender_run` with `kind: "headless"`) only need a Blender executable.

## Configuration

On first start the plugin seeds `<dataDir>/dsh-blender.config.json` from its packaged defaults. Editable keys:

- `blenderExe`: absolute path to the Blender executable; omit to auto-detect.
- `gatewayPort` (default `29877`): loopback port of the upstream Gateway. Change it if another host already owns 29877; the addon can bind to this host from its discovered-host list or by a manual port.
- `addonHost` / `addonPort`: retained for compatibility; the 3.1 addon dials the Gateway and ignores them.

## Tested environment

- MiniMax Code 3.1.24 desktop on Windows 11 (x64): published locally through the Host, runtime ready, page opened; the status line read "服务运行中 · 6 个模型工具 · Gateway 端口 29878" (29878 was used locally because another host owned 29877), no console errors, no failed requests.
- MCP `tools/list` on the running service returned 6 tools (`blender_session`, `blender_op`, `blender_py`, `blender_see`, `blender_run`, `blender_inspect`).
- `blender_session(action="doctor")` responded; `ok=false` with "no Blender addon connected" because no Blender GUI was running.
- `blender_run(action="submit", kind="headless", script="print('HEADLESS {ok:1}')")` completed with `exit=0` and the expected stdout on Blender 5.2.6 LTS (Windows); `wait` and `collect` returned the result. `blender_op(action="help")` listed the action sets.
- Not verified: GUI addon sessions (`blender_py`, `blender_see`, `attach`), render jobs, other operating systems, and other Blender versions.

## Data & access

- Files: reads its own package files (`miniapp/client/*`, `miniapp/node/vendor/**`, bundled `skills/`). Reads and writes `<dataDir>/dsh-blender.config.json`, and the upstream runtime's data under `<dataDir>/blender-home/` and `<dataDir>/blender-work/` (config, logs, state, jobs, sessions, queue, render cache). Writes the upstream host endpoint record under the shared root `<shared root>/runtime/host-*.json` (default `$DSH_HOME/dsh-blender` or `~/.dsh/dsh-blender`) so the Blender addon can discover this Gateway. Reads the configured `blenderExe` or auto-detects Blender.
- Network: serves the page and `/api/info` on the Host-assigned loopback listener, and the managed MCP endpoint `/mcp/blender`; starts the upstream Gateway on `127.0.0.1:29877` (or configured `gatewayPort`); the optional Blender addon connects to that Gateway over WebSocket `/addon`. The plugin makes no outbound network requests.
- Processes: spawns the upstream Gateway child process (`lib/runtime/gateway.js --port <gatewayPort>`) and stops it on `dispose()`; `blender_run` jobs spawn headless/render Blender processes owned by that Gateway.
- Tools: exposes the six MCP tools above to the Agent. They execute arbitrary Python in the user's Blender session or in headless Blender processes, so treat the plugin as local code execution.
- Agent turns, conversations read, Connectors, microphone, camera, notifications, Host navigation read: none. No `permissions` are declared, and the Mini App does not use `window.miniapp`.

## Third-party components

- dsh-blender-plugin 3.1.0-alpha.2 (BSD-3-Clause): vendored runtime under `miniapp/node/vendor/dsh-blender-plugin/`, see its `LICENSE`.
- DSH Blender Bridge addon 2.1.1 (GPL-3.0-or-later): `miniapp/node/vendor/dsh-blender-plugin/blender/addon/dsh_blender_bridge.zip` and `LICENSE`.
- blender-modeling skill (MIT, see `skills/blender-modeling/LICENSE` and `NOTICE.md`).

## License

MIT for the adapter code, see `LICENSE`. Third-party components keep their own licenses, summarized in `THIRD-PARTY-NOTICES.md`.
