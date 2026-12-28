# UI Motion Library (`ui-motion-library`)

A reference library of 32 UI interaction and motion patterns. Every pattern ships a **runnable
demo**, **copy-ready HTML, CSS, and JavaScript**, and two notes: when to use it, and what to watch
out for.

[简体中文](README.zh-CN.md)

## What it does

- **32 patterns in 7 categories** — entrances and exits, hover and press, navigation and switching,
  loading and progress, feedback and notifications, data and forms, and signature techniques
  (CSS scroll-driven reveals, text scrambling, gradient sheen).
- **A global easing-curve editor.** Drag the two cubic-Bézier control points and every demo tagged
  *follows the global curve* retimes at once. A duration slider (80–800 ms) and five curve presets
  (standard, decelerate, accelerate, symmetric, linear) sit next to it.
- **One click to copy** the HTML, CSS, or JavaScript of any pattern.
- **Category filter, keyword search, and replay-all.**
- **Light and dark themes** that follow the system setting, with a manual override.
- **Respects `prefers-reduced-motion`** — the rule reaches into every demo's shadow root, and
  the `requestAnimationFrame` demos settle on their final value instead of animating — with a
  manual switch in the toolbar.

Every demo runs inside its own Shadow DOM, so the library's styles never leak into each other and
the copied code works as-is in your own project.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `ui-motion-library/` (`~/.minimax/plugins/ui-motion-library/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent
to "Open the UI Motion Library".

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (10.0.26200, 64-bit). The package was installed from this
  directory, published to the Host runtime, and opened in the app.
- Client acceptance exercised: initial render (32 pattern cards, 7 category sections, semantic
  headings and controls), the JavaScript-driven demos (count-up resolving to 12,840; text scramble
  restoring its source text; badge increment 3 → 4), the accordion and drawer open/close, the tab
  indicator moving to the selected tab, the code-panel tabs, and copy-to-clipboard.
- Global controls verified: a curve preset rewrote `--mo-ease` on the page, the duration slider
  moved from 320 ms to 520 ms through real keyboard input, the category filter narrowed the list,
  the search for "滑入" matched exactly three cards, the reduced-motion switch set
  `data-reduce="true"`, and the theme switch produced a correct light rendering.
- The page console reported no errors and no network request failed during that acceptance.
- Not verified: macOS and Linux clients, and behaviour in clients older than 3.1.29.

## Data & access

- Files: the Node entry reads only its own `miniapp/client/index.html` at startup. It writes no
  files, and it never reads a file outside this package.
- Network: none. The page loads no external resource and makes no request; all markup, styles,
  scripts, and the icon are part of this package.
- Processes: none. The package starts no child process.
- Agent turns: none. The package declares no `permissions.agent` grant and never calls the Agent.
- Conversations read: none. It declares no `permissions.session` grant.
- Tools and Connectors called: none. It declares no `permissions.tool` or `permissions.connector`
  grant and calls no tool.
- Microphone, camera, and notifications: not used.
- Host navigation read: not used.
- File extensions handled: none.
- State: the page stores view preferences only (duration, easing curve, theme, selected category,
  search text, and the reduced-motion preference) in the browser's `localStorage` under
  `ui-motion-library.v1`. The package keeps no server-side state and never writes to
  `context.dataDir`.
- Permissions: `miniapp/miniapp.json` declares no grant because the package calls no Host API.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/client/client-api.ts  Type declarations for the page APIs; not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
LICENSE                       MIT
```

## License

[MIT](./LICENSE)