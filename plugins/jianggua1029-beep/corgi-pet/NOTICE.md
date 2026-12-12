# Provenance and attribution

- Page runtime and Node runtime: adapted from MiniMax Pet 0.9.1
  (Copyright (c) 2026 MiniMax, MIT), from the MiniMax Code MiniApps repository
  (https://github.com/MiniMax-AI/MiniMax-Code-MiniApps, plugins/minimax-ai/minimax-pet).
  The upstream copyright and permission notice are reproduced in LICENSE.
- Sprite sheet: an original pixel corgi generated for this package, bundled at
  `miniapp/client/pets/corgi-pet/`. No collar, no tail.
- New in this package: the routine engine `miniapp/client/pet-schedule.mjs` and the
  routine settings section in the app's settings panel.
- Changed in this package: the Host API calls moved from the legacy
  `window.mcode.miniapp` and `agent.*` spellings to `window.miniapp` and `session.*`;
  the declared permissions were narrowed to what the code actually calls.
- `miniapp/client/vendor/markdown.mjs` is markdown-it (MIT); its notice is kept in
  `miniapp/client/vendor/markdown.LICENSE.txt`.
