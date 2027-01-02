# Transparent Drawing Board

A transparent canvas that floats over your MiniMax Code page or over the whole desktop, so you can sketch with the mouse while whatever is behind it stays visible. Shaky strokes can be snapped into straight lines, smooth curves or corner-keeping polylines; the current page and strokes can be merged into a note image; and a rough sketch can be sent to the H3 image model to become a finished illustration.

[简体中文](README.zh-CN.md)

## Features

- **Freehand drawing**: pen, eraser, line, arrow, rectangle and ellipse tools, eight preset colors plus a custom color, stroke size 1–24, undo/redo and clear. Strokes and preferences are saved automatically and restored next time.
- **Correction mode**: hand-drawn strokes are turned into straight lines, smoothed curves, or polylines that keep sharp corners (for outlines such as hair); crossing strokes are trimmed where they meet.
- **Desktop overlay**: pops the canvas into a frameless transparent always-on-top window on the desktop so you can draw over any application; pin/unpin, fit to screen, toggle transparency, and return to the side panel.
- **Note image**: in the overlay window on Windows, “存笔记图” captures the screen behind the window and composites your strokes on top into one PNG note.
- **H3 image generation**: “H3 生图” sends the sketch to the H3 image model with one of five styles (anime cel, black-and-white manga, watercolor, impasto, refined line art) plus optional text direction; the result is shown in the app and kept in a local gallery.

## Install

Copy this folder (including the hidden `.minimax-plugin/`, `package.json`, `icon.png` and `miniapp/`) into your MiniMax Code plugins directory as `miniapp-075b444c-654b-4995-b7ae-30a8d8130f46/` (`~/.minimax/plugins/` by default). Restart MiniMax Code and open it from the Mini App list, or ask the Agent to open `透明画板` (Transparent Drawing Board).

## Tested environment

- MiniMax Code 3.1.31 on Windows 11 (x64).
- Installed from this package and opened at `/dashboard`; exercised drawing with the tools, correction mode (line straightened, curve smoothed, hair-like stroke turned into a polyline that keeps its corners), note image in the desktop overlay (2240×1260 PNG composited from the screen and strokes), and H3 image generation end to end (sketch uploaded, image generated, saved and shown in the gallery).
- macOS and Linux were not tested. The note image feature is Windows-only (it uses PowerShell screen capture); the rest is platform-neutral.

## Data & access

- **Files read**: its own package files under `miniapp/client/`; `drawing.json` and generated images inside `context.dataDir`; and, for H3 image generation, files of the local MiniMax Code installation: it looks in `MCODE_DATA_HOME` (default `~/.minimax`) for `bin/mcode-tools-cn.cmd` or `bin/mcode-tools-global.cmd` (directly or one directory below `bin/`), parses `MCODE_AUTH_BROKER_ENDPOINT` and `MCODE_AUTH_BROKER_CAPABILITY_FILE` from them, reads the capability file, and connects to the local auth-broker named pipe to lease an access token. It also reads those two environment variables when set. This uses Host files that have no supported API and relies on an unspecified internal layout; it may stop working if that layout changes.
- **Files written**: only inside `context.dataDir`: `drawing.json` (strokes and preferences), `ai/` (temporary sketch input, removed after upload), `generated/gen-*` (generated images), `exports/` (exported PNGs and note images), `captures/` (temporary screen captures, removed after reading) and `capture-screen.ps1` (the capture script written on startup).
- **Network**: `https://agent.minimax.cn/minimax-cloud/api/v1/connectors/tools/call` (matrix image tools: `matrix_upload_temp_url`, `matrix_generate_image`, `get_asset_url`); the sketch PNG is uploaded to the signed upload URL (`upload_host`) returned by that API, and the generated image is downloaded from the asset URL returned by it. No other hosts are contacted.
- **Processes**: on Windows, spawns `powershell.exe` with `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File <dataDir>/capture-screen.ps1` to capture a screen region when the user clicks “存笔记图”. Arguments are passed as an array; geometry travels in environment variables, not the command line.
- **Agent turns**: none. **Conversations read**: none. **MCP / Connector tools through permissions**: none; the app calls the image-generation HTTP API itself from Node using the leased token. **Microphone, camera, notifications**: none. **Host navigation read**: none.
- **State**: `drawing.json` in `context.dataDir`.
- **Permissions**: `miniapp/miniapp.json` declares `engines.mcode: ">=3.1.20"` and no `permissions` grants; the page uses `window.miniapp.window` to move, resize, pin and pop out its own window.

## License

[MIT](./LICENSE)
