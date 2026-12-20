# iPhone Interface (`miniapp-c7069059-7166-44a3-a655-6bc7619f133c`)

English | [简体中文](README.zh-CN.md)

iPhone Interface shows an iPhone simulator or USB-connected real iPhone inside a phone frame on macOS. It supports live USB video with automatic screenshot fallback, device zoom and layout controls, and optional real-device touch control through the iPhone Use plugin. The interface is in Chinese.

## What it does

- **Sidebar device picker**: groups devices into real iPhones (真机), started simulators (模拟器 · 已启动), and shut-down simulators (模拟器 · 未启动). Rows show model, OS/runtime version, transport, and connection state. Only iPhone simulators are listed; iPads are filtered out. Shut-down simulators can be booted from the sidebar.
- **Live USB video**: for a USB-connected physical iPhone, the Node service starts a small local AVFoundation/CoreMediaIO helper and streams the phone screen as MJPEG over the authenticated local connection. The first video frame is compared with a device screenshot for orientation and content before live mode is shown. The status line reports the live source, measured FPS, page processing latency, and resolution.
- **Automatic screenshot fallback**: simulators, wireless devices, and unavailable or mismatched USB video sources use on-demand screenshots (simctl/devicectl plus sips JPEG conversion). A stalled USB stream is detected after several seconds without frames and falls back to screenshot polling. Manual refresh can retry USB live video after a fallback.
- **Refresh controls**: the sidebar has a 实时投屏 (live mirroring) switch, a 截图回退 (screenshot fallback) interval selector (0.5, 1, 2, or 5 seconds), and a manual 刷新画面 button. Pausing stops automatic requests; manual refresh while paused captures one frame and remains paused. Changing the screenshot interval does not reconnect an active live video stream. Automatic refresh stops while the page is hidden and resumes when visible again.
- **View controls**: zoom out, fit to window, zoom in, fullscreen, a collapsible shortcut rail, and a pure-screen mode. Controls hide while the page is not ready.
- **Device control**: on a selected real iPhone, 开启控制 asks the iPhone Use MCP service for readiness and enables tap, drag/swipe, toolbar directional swipes, Back, and Home actions. 控制中 exits and immediately revokes the control token, including during an in-flight gesture. Page visibility loss or page close also revokes it. One gesture runs at a time and actions are not retried automatically.
- **Persistence**: selected device, automatic refresh switch, and screenshot interval are saved by the Node service and restored after reload or restart. The sidebar scroll position is kept in page localStorage.

## Requirements

- macOS with Xcode or the Xcode command line tools so `/usr/bin/xcrun` can run `simctl` and `devicectl`, and `/usr/bin/sips` and `/usr/bin/swiftc` are available.
- For a real iPhone over USB: connect with a cable, unlock it, and trust the computer. Live USB video capture also requires macOS video (camera) capture permission for the Host process.
- For real-device touch control: the official Phone Use plugin (`iphone_use` MCP server) must be installed, enabled for this Mini App, and its iPhone Use service must be running and bound to the selected device. On macOS this may require the user's own Xcode Apple-account signing setup; credentials are never requested by this Mini App.
- MiniMax Code 3.1.20 or later. The package declares `engines.mcode` as `>=3.1.20`.

## Install

1. Copy this whole plugin directory (including the hidden `.minimax-plugin/` folder and `miniapp/`) into `<dataDir>/plugins/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/`, by default `~/.minimax/plugins/`. Do not include the `plugins/zxcvbnm2002/` author level.
2. Restart MiniMax Code and confirm that “iPhone 界面” is listed and enabled on the Plugins page. If you want touch control, also enable Phone Use and allow this Mini App to call it.
3. Open it by asking the Agent “打开 iPhone 界面” or through the example query “打开 iPhone 界面，查看已连接的模拟器或真机”.

## Use

- Choose a real iPhone or a started simulator under 真机 or 模拟器 · 已启动 in the sidebar.
- Choose 启动 on a simulator under 模拟器 · 未启动 to boot it.
- Use the 实时投屏 switch under 设备与显示 to pause or resume automatic mirroring. Use the 截图回退 selector to choose the fallback interval, and 刷新画面 for an immediate refresh (or to retry USB live video after fallback).
- To control a real iPhone, select it, wait for its screen, click 开启控制, and use clicks/drags on the screen or the toolbar Back/Home/swipe buttons. Click 控制中 to exit control. The page stays in live mirror mode during gestures and control changes.
- If a screenshot capture fails, the phone frame shows the reason and a 重试 button.

## Tested environment

- MiniMax Code 3.1.27 on macOS 27.2.1 (Apple Silicon), with the Xcode command line tools installed.
- Real device: a USB-connected iPhone 16 Pro on iOS 27.3, displaying its 1206 × 2622 screen.
- Simulators: iOS 27.2 iPhone simulators were listed and booted; iPads were filtered out.
- Client acceptance exercised: device switching, simulator boot, light/dark theme, pausing auto-refresh (zero frame/stream requests while paused), single manual screenshot refresh while paused, resuming USB live video, and zoom/fit/fullscreen controls.
- Live video and control acceptance exercised: USB AVFoundation live video displayed at roughly 34–57 FPS with about 16–67 ms page processing latency; real-device swipe and Home actions kept the same live stream without falling back to screenshots; exiting control updated the button and UI immediately and the stream continued updating. Offline regressions covered paused device selection, one-shot manual refresh, 5-second interval FPS statistics, local versus toolbar swipe regions, transient frame decode tolerance, control revocation during a pending gesture, and a stalled-capture simulation that ended the stream after about 3.5 seconds.
- Not verified: systems other than macOS; multiple USB iPhones connected at once (the service refuses ambiguous capture sources); long-duration stability across hours; physical unplug behavior while streaming; other iOS versions; control on simulators or wireless devices.

## Data & access

- **Declared permissions**: `permissions.tool: ["call"]`. The Node service calls tools only from the `iphone_use` MCP server when the user enables and uses real-device control: `pua_setup` (status), `pua_ready`, `pua_tap`, `pua_swipe`, `pua_observe` (tree for Back), and `pua_press_button` (Home). No Agent turns, conversation reads, Connectors, microphone, notifications, or Host navigation reads are used. `window.miniapp.host.ui.subscribe` is used read-only for theme.
- **State**: the Node service writes `state.json` in the Host-provided `context.dataDir` (selected device id, automatic refresh switch, screenshot interval), using a temporary file and rename. Temporary PNG/JPEG screenshots and the compiled USB capture helper are stored under `<dataDir>/tmp/` and removed as appropriate; the helper binary is removed on stop. The page stores only the sidebar scroll position in `localStorage`. Control tokens are kept in memory only and are not persisted.
- **Files read**: the package's own `miniapp/client/*` and Node files (`server.mjs`, `usb-stream.mjs`, `usb-capture.swift`); temporary capture files under `<dataDir>/tmp/`.
- **Network**: no external hosts. The page talks only to its own Node service through the Host's authenticated loopback address.
- **Processes** (spawned with argument arrays, no shell; device identifiers come from the enumerated device list or the current host device binding):
  - `/usr/bin/xcrun simctl list devices --json`
  - `/usr/bin/xcrun simctl boot <simulator-udid>` (only when the user clicks 启动)
  - `/usr/bin/xcrun simctl io <simulator-udid> screenshot <png>`
  - `/usr/bin/xcrun devicectl list devices --omit-deprecated-fields-in-json --json-output -`
  - `/usr/bin/xcrun devicectl device capture screenshot --device <device-udid> --destination <png>`
  - `/usr/bin/sips -s format jpeg -s formatOptions 82 -Z 1400 <png> --out <jpg>`
  - `/usr/bin/swiftc -O -framework AVFoundation -framework CoreMediaIO -framework CoreVideo -framework CoreImage -framework ImageIO -o <helper> usb-capture.swift` (first use of USB video)
  - `<helper> <device-udid> <device-name>` for an approved USB iPhone screen source; the helper exits on SIGTERM.
- **Agent turns, conversations, Connectors**: none. **iPhone Use tools**: see declared permission above when control is used. **File handlers**: none.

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
miniapp/node/server.mjs       Node service: device discovery, capture, state, control
miniapp/node/usb-stream.mjs   USB video capture process and frame stream management
miniapp/node/usb-capture.swift Native AVFoundation/CoreMediaIO screen capture helper
```

## License

[MIT](./LICENSE)
