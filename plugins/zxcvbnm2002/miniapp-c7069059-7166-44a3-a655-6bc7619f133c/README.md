# iPhone Interface (`miniapp-c7069059-7166-44a3-a655-6bc7619f133c`)

English | [简体中文](README.zh-CN.md)

iPhone Interface is a sidebar-driven screen viewer for iPhone simulators and real iPhones connected to a Mac. Pick a device in the sidebar and the main area shows its current screen inside a phone frame, refreshing automatically. Shut-down iPhone simulators are listed in the sidebar too, with a button to boot them and switch to them once they are ready.

The interface is in Chinese. It requires macOS with the Xcode command line tools (`xcrun` with `simctl` and `devicectl`, plus `sips`); on other systems the page shows an explanation instead of a device list.

## What it does

- **Sidebar device picker**: groups devices into real iPhones (真机), started simulators (模拟器 · 已启动), and shut-down simulators (模拟器 · 未启动). The selected device is marked, and each row shows the model, iOS or runtime version, transport, and connection state. Only iPhone simulators are listed; iPads are filtered out.
- **Live device screen**: the selected device's screen is captured on demand and shown inside a phone frame whose aspect ratio follows the captured screen. A status line shows the last update time, device resolution, and capture duration.
- **Refresh controls**: pause or resume automatic refresh, choose a 0.5, 1, 2, or 5 second pause between captures, or trigger a manual refresh. Automatic refresh stops while the page is hidden and resumes when it becomes visible again.
- **Boot from the sidebar**: shut-down iPhone simulators have a 启动 (Start) button. When the simulator has booted it becomes the selected device and its screen appears.
- **Automatic fallback**: if the selected device is shut down or disappears, the page switches to another available device.
- **Persistence**: the selected device, automatic refresh switch, and interval are saved by the Node service and restored after the page reloads or the Mini App restarts.
- **Theme**: follows MiniMax Code's light or dark appearance through `window.miniapp.host.ui`.

## Requirements

- macOS with Xcode or the Xcode command line tools installed, so `/usr/bin/xcrun` can run `simctl` and `devicectl`, and `/usr/bin/sips` is available.
- For a real iPhone: connect it with a cable, unlock it, and trust the computer.
- MiniMax Code 3.1.20 or later. The package declares `engines.mcode` as `>=3.1.20` because its page reads Host appearance through `window.miniapp.host.ui` and its manifest uses `surface.window`.

## Install

1. Copy this whole plugin directory (including the hidden `.minimax-plugin/` folder and `miniapp/`) into `<dataDir>/plugins/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/` — by default `~/.minimax/plugins/`. Do not include the `plugins/zxcvbnm2002/` author level.
2. Restart MiniMax Code and confirm that “iPhone 界面” is listed and enabled on the Plugins page.
3. Open it by asking the Agent “打开 iPhone 界面” or through the example query “打开 iPhone 界面，查看已连接的模拟器或真机”.

## Use

- Choose a real iPhone or a started simulator under 真机 or 模拟器 · 已启动 in the sidebar.
- Choose 启动 on a simulator under 模拟器 · 未启动 to boot it. The first frame may take a few seconds while the simulator finishes starting.
- Use 自动刷新 to pause or resume refreshing, 间隔 to choose the pause between captures, and 刷新画面 for an immediate capture.
- If a capture fails, the phone frame shows the reason and a 重试 button; the next automatic attempt runs after at least 3 seconds.

## Tested environment

- MiniMax Code 3.1.27 on macOS 27.2.1 (Apple Silicon), with the Xcode command line tools installed.
- Real device: a connected iPhone 16 Pro on iOS 27.3 over USB; capture and display of its 1206 × 2622 screen.
- Simulators: iOS 27.2 iPhone 16 Pro, iPhone 17e, iPhone 17, iPhone 18 Pro, iPhone 18 Pro Max, and iPhone Air were listed; iPhone 16 Pro and iPhone 17e were booted and viewed.
- Acceptance exercised: switching between the real device and a booted simulator from the sidebar, starting a shut-down simulator from the sidebar and being switched to it, pausing and resuming automatic refresh (no frame requests while paused), changing the interval to 2 seconds (two frame requests in 5 seconds), reloading the page and keeping the selected device and settings, shutting a viewed simulator down and seeing the page fall back to the real device, and light and dark themes. No console errors; API requests returned 200 (only intentionally aborted frame requests appeared as `net::ERR_ABORTED`).
- Not verified: the capture-failure overlay and the no-device empty state were not triggered in the live app (the API error responses were checked separately); unplugging a physical device while it is selected; systems other than macOS.

## Data & access

- **Declared permissions**: none. The package declares no `permissions` entries: it runs no Agent turns, reads no conversations, calls no tools or Connectors, uses no microphone, camera, or notifications, and does not read Host navigation. `window.miniapp.host.ui.subscribe` is used read-only for the theme and needs no grant.
- **State**: the Node service writes `state.json` in the Host-provided `context.dataDir` (selected device id, automatic refresh on or off, capture interval), using a temporary file and rename. Temporary PNG and JPEG screenshots are written under `<dataDir>/tmp/` and deleted after each capture; leftovers are removed on the next start. The page stores only the sidebar scroll position in `localStorage`.
- **Files read**: the package's own `miniapp/client/index.html`, `styles.css`, and `app.js`; temporary screenshot files under `<dataDir>/tmp/`.
- **Network**: no external hosts. The page only talks to its own Node service through the Host's authenticated loopback address.
- **Processes** (spawned with argument arrays, no shell, with timeouts; device identifiers come from the enumerated device list):
  - `/usr/bin/xcrun simctl list devices --json`
  - `/usr/bin/xcrun simctl boot <simulator-udid>` (only when the user clicks 启动)
  - `/usr/bin/xcrun simctl io <simulator-udid> screenshot <png>`
  - `/usr/bin/xcrun devicectl list devices --omit-deprecated-fields-in-json --json-output -`
  - `/usr/bin/xcrun devicectl device capture screenshot --device <device-udid> --destination <png>`
  - `/usr/bin/sips -s format jpeg -s formatOptions 82 -Z 1400 <png> --out <jpg>`
- **Agent turns, conversations, tools, Connectors**: none.
- **File handlers**: none.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Repository listing metadata (not used at runtime)
README.md                     This file
README.zh-CN.md               Chinese README
LICENSE                       MIT license
icon.png                      Plugin icon
miniapp/miniapp.json          Payload roots, Node entry, page route, window
miniapp/client/index.html     Page served at /dashboard
miniapp/client/styles.css     Page styles
miniapp/client/app.js         Page logic
miniapp/node/server.mjs       Node service: device discovery, capture, state
```

## License

[MIT](./LICENSE)
