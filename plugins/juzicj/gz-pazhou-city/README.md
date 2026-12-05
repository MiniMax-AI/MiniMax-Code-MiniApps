# 广州琶洲—广州塔 3D 场景

A third-person 3D walk through the Pazhou–Canton Tower waterfront of Guangzhou, built entirely from public map data. You move a character along real streets, cross the Pearl River on the 琶洲大桥 bridge, and watch traffic, street lights, trees and the day/night cycle run around you.

![The scene in daylight](docs/screenshot.png)

![The scene at night](docs/screenshot-night.png)

[English](README.md) | [简体中文](README.zh-CN.md)

## What it does

- **Real map geometry** — 957 buildings, 2,833 road ways, 27 water bodies (including the Pearl River), 171 green areas and 23 named landmarks come from OpenStreetMap and are converted offline into a single bundled scene file.
- **A city you can walk** — third-person character with WASD or arrow keys, Shift to run, Space to jump, click to lock the mouse and look around, Esc to release, mouse wheel to zoom the camera.
- **Time of day** — day, dusk and night (T key or the top-right button): sun position, sky, fog, window lights, street lights and car headlights all change.
- **Ambient life** — up to 400 cars driving the road network, 1,500 street lights and 3,000 street trees.
- **Navigation aids** — a circular minimap with a compass ring, a readout cluster with the current road, longitude/latitude, speed and frame rate, and collapsible help and data-attribution panels.
- **Honest data** — buildings that are not in OpenStreetMap are generated to fill empty blocks and are drawn in a different colour; the "隐藏推测建筑" button removes them so you can see exactly what the map contains.

## Install and open

1. Download or clone this directory: `plugins/juzicj/gz-pazhou-city/`.
2. In MiniMax Code, install the plugin folder (Plugins → add a local plugin, or copy the folder into your plugin directory).
3. Open "广州琶洲—广州塔 3D 场景" from the plugin list, or ask the agent to open it.

No build step is needed: three.js r187 is vendored in `miniapp/client/vendor/`, and the map data is bundled in `miniapp/client/data/scene.json`. The app makes no network requests at runtime.

## Controls

| Action | Key |
| --- | --- |
| Move | `W` `A` `S` `D` or arrow keys |
| Run | hold `Shift` |
| Jump | `Space` |
| Look around | click the scene to lock the mouse, `Esc` to release |
| Camera distance | mouse wheel |
| Toggle minimap | `M` |
| Cycle day / dusk / night | `T` |
| Hide generated buildings | the "隐藏推测建筑" button |

## Tested environment

- MiniMax Code 3.1.23 on Windows 11 (x64), Electron desktop build.
- Client acceptance was run in the Host's FilePanel browser: the scene loads and renders, and responds to movement, the time-of-day button and key, the minimap toggle, the generated-building toggle and the collapsible panels. The page console reported no errors and no failed network requests.
- Frame rate in the tested build: 60 FPS at a 1600x900 viewport, about 1.1M triangles per frame including the shadow pass.
- Not verified: other operating systems, other client versions, touch input, pointer lock inside a popped-out window, and very narrow panels.

## Data & access

- **Map data**: © OpenStreetMap contributors, licensed under the Open Database License (ODbL) 1.0. The bundled `miniapp/client/data/scene.json` is a derived dataset and stays under the same licence, so the attribution must be kept. See `docs/ATTRIBUTION.md`.
- **Third-party code**: three.js r187 (MIT), vendored under `miniapp/client/vendor/`.
- **Files read at runtime**: none; the scene file ships with the plugin.
- **Files written at runtime**: none.
- **Network hosts**: none at runtime. The OpenStreetMap extracts used to build the scene were downloaded during authoring through the public OSM API; the recipe is in `docs/ATTRIBUTION.md` and `tools/build_scene.py`.
- **Spawned processes**: none.
- **Agent turns**: none. **Conversations read**: none. **Tools or Connectors called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **State**: the app keeps no persistent state and writes nothing to the Host data directory.

## Licences

- Code in this directory: MIT, see `LICENSE`.
- Map data: ODbL 1.0, © OpenStreetMap contributors.
- three.js: MIT.
