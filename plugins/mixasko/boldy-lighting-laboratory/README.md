# Boldy Lighting Laboratory

A Three.js (r170) physical-lighting reference on a 3D mannequin, packaged as a Mini App. Thirteen illustrative lighting presets — overcast daylight, midday sunshine, dawn, sunset, moonlit night, starry night, incandescent interior, cool overhead office lighting, candlelight, fireplace, Christmas tree (coloured point lights), studio portrait and dramatic directional lighting — share one face, camera and neutral PBR material; only the lights, ambient, background and an explicit ACES tone-mapping exposure change.

Controls: key light (azimuth, elevation, intensity, colour), ambient / fill, exposure, camera orbit with Bust / Face close-up / Full body views, head yaw and pitch, 72 facial morph targets, deterministic flicker with freeze / resume, shadows on/off with bias sliders, light markers, Reset, and **saved lighting recipes** stored locally by the Node service.

The lighting setups are illustrative, not calibrated real-world measurements. There is no anime shading, custom-normal, SDF-map or shading-rig code.

> **The mannequin GLB is not included in this package.** Bring your own authorized copy (see “Provide the mannequin GLB”). The lab was built and tested for the pinned Boldy LOD1 GLB: 17,492,284 bytes, SHA-256 `0595c7f900d60fac12d3172cf06e76a3354b44d85a620fe498d55a1d164490b8`, 18,439 vertices / 36,874 triangles / 127 joints / 72 unnamed facial morph targets, no materials or UVs. Other GLBs may load, but the head-rotation control expects the `bone_113` joint and the morph picker assumes 72 morph targets. The source GLB has no body UVs or materials, so the page supplies one neutral PBR material (`#b7b7b7`, roughness 0.58, metalness 0.0) as a documented approximation and keeps the geometry and normals untouched.

## Provide the mannequin GLB

The Node service reads your GLB (read-only, into memory) from the first place that exists:

1. **Environment variable `BOLDY_LOD1_GLB`** — path to your own authorized `boldy-lod1.glb`. An absolute path is recommended; a relative path is resolved against the Mini App data directory. Set it for the MiniMax Code process before starting MiniMax Code (for example `setx BOLDY_LOD1_GLB "D:\\3d\\boldy-lod1.glb"` on Windows, then restart MiniMax Code), and reopen the Mini App.
2. **Data directory** — place `boldy-lod1.glb` in this Mini App's data directory (the Host-owned per-plugin data folder), then reopen the Mini App.

While no asset is configured the page stays usable but shows a setup message in the 3D stage instead of the mannequin. The service reports what it found at `/api/asset-info` (configured, source, byte size, SHA-256 and whether it matches the pinned Boldy LOD1). The GLB file is never written or modified.

## Install and open

- From this repository: copy `plugins/mixasko/boldy-lighting-laboratory/` (including the hidden `.minimax-plugin/`) into the MiniMax Code plugins directory as `boldy-lighting-laboratory/`, restart MiniMax Code, then ask the Agent to open **Boldy Lighting Laboratory** (or open it from the plugins list).
- From a workspace: run `/miniapp-creator` on a folder copy, or publish a package that adopts `miniapp/miniapp.json`.

## Use

1. Pick one of the 13 presets and compare the same face and camera across lighting setups (an “Edited” chip appears when a control differs from the preset defaults).
2. Adjust the key light, ambient/fill and exposure; switch to **Face close-up** and orbit, zoom or pan to inspect shadows.
3. Try **Candlelight**, **Fireplace** or **Christmas tree** with **Freeze time** / **Resume time** and the **Flicker** checkbox.
4. Try head yaw / pitch and the facial morph picker (the source morph targets have no names; labels show measured displacement).
5. Choose **Save current look**, name it, and the current preset, light edits, ambient/fill, exposure, head pose, morphs, camera and shadow settings become a recipe you can **Apply** or **Delete** later. **Reset** returns the selected preset's defaults, the Bust camera, neutral head and morphs, shadows on and time 0.

## Tested environment

- **MiniMax Code 3.1.27** on **Windows 10 (x64)**, in the in-app Browser (Electron), with the mannequin GLB supplied through `BOLDY_LOD1_GLB`.
- Page loaded with all 13 presets and the full Boldy LOD1 geometry (18,439 vertices / 36,874 triangles / 127 bones / 72 morph targets); the supplied asset's SHA-256 matched the pinned value; 0 console errors; every first-load request returned 200.
- Exercised with real input: preset switching, Face close-up / Bust camera views, Shadows on/off, head yaw slider, Flicker checkbox.
- Saved recipes: empty state, save dialog with blank-name validation, save, **page reload** (recipe still listed, active and re-applied), another preset clears the active state, Apply restores it, Delete dialog cancel / confirm, reload empty state. The recipe store also survived a Node service restart with the same data directory in a local stub-context test.
- Light and dark themes checked; the page follows `prefers-color-scheme` (`?theme=light` or `?theme=dark` forces one for inspection).
- Not verified in the contributing environment: rendering on a hardware-accelerated GPU (the in-app Browser used a software WebGL rasteriser on the test machine), and behavior with a GLB other than the pinned Boldy LOD1.

## Data & access

- **Files read:** its own payload under `miniapp/client`; the user-supplied mannequin GLB at the `BOLDY_LOD1_GLB` path or `<dataDir>/boldy-lod1.glb` when present (read-only, loaded into memory to serve to the page).
- **Files written:** `<dataDir>/recipes.json` — the saved lighting recipes, written atomically (temporary file in the same directory, then rename). Nothing outside the data directory is written; the GLB path is never written.
- **Network:** none outbound. All assets (page, styles, scripts, vendored Three.js r170, the supplied GLB, recipes API) are served by the Node process on its assigned loopback address. No remote hosts, CDNs, fonts or images.
- **Processes:** none spawned.
- **Agent turns / conversations read:** none.
- **Tools and Connectors called:** none. The manifest declares no `permissions` (no agent, session, tool, device, host or connector grants), so there is no microphone, camera, notification or Host-navigation access either.
- **File extensions handled:** none (`fileHandlers` omitted).
- **State:** recipes in `<dataDir>/recipes.json`; view preferences only (last preset, camera view, active recipe) in browser `localStorage` under `boldy-lighting-laboratory:view-v1`.
- **Node routes:** `/lab` (page), `/assets/*` (static payload files), `/api/asset-info`, `/assets/boldy/boldy-lod1.glb`, `GET /api/recipes`, `POST /api/recipes`, `DELETE /api/recipes/:id`.
- **Host page:** reads nothing about which page MiniMax Code is on.

## Files

```text
.minimax-plugin/plugin.json        Plugin manifest
package.json                       Mini App declaration (mcode.schemaVersion 2)
catalog.json                       Catalog listing (English + zh-CN)
miniapp/miniapp.json               Payload roots, Node entry, surface /lab, window options
miniapp/node/server.mjs            Node entry: start(context) -> { dispose }; static assets + recipes API + asset resolution
miniapp/client/index.html          Page served at /lab
miniapp/client/app.css             Styles (MiniMax Code visual baseline, light/dark variables)
miniapp/client/app.js              Three.js scene, light rig, controls, recipes UI, window.LAB test API
miniapp/client/presets.js          The 13 preset definitions and shared material/camera constants
miniapp/client/morph-data.js       Measured per-morph-target displacement labels (from the GLB deltas)
miniapp/client/lib/three.module.js             Three.js r170 (vendored, unmodified)
miniapp/client/lib/addons/...                  OrbitControls, GLTFLoader, BufferGeometryUtils (vendored)
miniapp/client/lib/THREE-LICENSE.txt           Three.js MIT license text
icon.png                           Plugin icon
```

## Third-party notices

- **Three.js r170** (`three.module.js`, `OrbitControls.js`, `GLTFLoader.js`, `BufferGeometryUtils.js`) — MIT License, Copyright © 2010-2024 three.js authors; license text in `miniapp/client/lib/THREE-LICENSE.txt`. The files are byte-identical vendored copies.
- The mannequin asset itself is not included in this package.

## License

[MIT](./LICENSE)
