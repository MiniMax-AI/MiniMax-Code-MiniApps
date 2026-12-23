# AI Infra Architecture Guide

English | [简体中文](README.zh-CN.md)

An interactive reader for the AI inference infrastructure stack, built around the official documentation of **Mooncake**, **NIXL**, and **NCCL**. It explains how KV cache storage, point-to-point data transfer, and collective communication layers fit together: 7 chapters, 4 inline architecture diagrams, a component comparison table, an 8-question closed-book self-test with optional notes, and locally saved reading progress. The interface is in Chinese.

![Overview with reading progress and chapter cards](docs/preview-home.png)

![Mooncake chapter with an inline architecture diagram](docs/preview-reader.png)

## What you can do

- **全景地图 (Overview)**: see the chapter list, reading progress, quiz score and a resume button.
- **章节阅读 (Reader)**: read 7 chapters with inline SVG diagrams, tables and links to the official documentation:
  1. 坐标系 — six layers × two planes (control plane and data plane).
  2. Mooncake — Transfer Engine, Store, EP & PG, Conductor, and a reading order for the docs.
  3. NIXL — Transfer Agent, Memory Section, backend plugins, Metadata Handler and the five-step transfer flow.
  4. NCCL — collectives, topology awareness, tuning switches, and where it sits in TP / PP / EP / DP.
  5. 放在一起看 — which component to use for which problem, and three easy-to-confuse boundaries.
  6. 官方文档阅读路线 — 20 ordered reading items for the three projects and related public courses.
  7. 来源与边界 — source list and reading boundaries.
- **闭卷自测 (Self-test)**: 8 open questions; write optional notes, reveal a reference answer, then mark the question as “我答对了” or “还需要复习”.
- **学习进度 (Progress)**: chapter and quiz status, recent chapter, notes count, and a guarded reset dialog.

All guide content ships with the package. The app makes no external requests, runs no Agent turns, and needs no Connector.

## Install and open

1. Copy this package folder into your MiniMax Code plugins directory (or install it through the MiniMax Code plugin import flow).
2. Ask MiniMax Code to open **AI Infra 系统架构导读**, or open it from the plugin list. The page is served at `/dashboard`.

## Tested environment

- MiniMax Code **3.1.29** on macOS (darwin 25.5.0, arm64).
- Requires **MiniMax Code 3.1.20 or newer** (`engines.mcode: ">=3.1.20"`; the page optionally reads the Host's effective light/dark theme through `window.miniapp.host.ui`).
- Client acceptance in MiniMax Code 3.1.29: opened the overview, opened a chapter and rendered its inline diagram, marked a chapter as read, revealed a self-test answer, wrote a note, marked the question as correct, checked the progress view, reloaded the page to confirm the active view and data persisted, cancelled the reset dialog and then confirmed reset (test data removed afterward). No console errors or failed network requests were observed.
- Additional local checks: Node.js 26.4.0 HTTP smoke test of the state API (validation, atomic persistence across restart, reset); Chromium emulation of dark `prefers-color-scheme` and a 390 px narrow viewport with no page-level horizontal overflow.
- Not verified: Windows, hosts older than 3.1.20, screen-reader walkthroughs, and the Host theme subscription inside the desktop panel (local `prefers-color-scheme` emulation was checked instead).

## Data & access

- **Declared permissions**: none (`permissions` is not set in `miniapp/miniapp.json`).
- **Files read**: the Node entry reads the static files bundled in `miniapp/client/` (`index.html`, `app.mjs`, `styles.css`, `guide-content.mjs`) at startup and serves them from memory.
- **Files written**: `progress.json` in the Host-provided `context.dataDir` (chapter read flags, last visited chapter and time, per-question result `correct`/`review`, and note text up to 4000 characters). Writes are atomic (temporary file + rename). If the state file cannot be parsed, it is renamed to `progress.json.corrupt-<timestamp>` and a fresh state is used.
- **Browser storage**: `localStorage` key `infra-guide.prefs.v1` keeps view preferences only (active view, current chapter, scroll position) for restoring the view on reload.
- **Network**: no outbound requests from Node or page code. Clicking an external link in a chapter opens the official documentation in a new tab (hosts: github.com, kvcache-ai.github.io, docs.nvidia.com, arxiv.org, usenix.org, lmsys.org, docs.vllm.ai, developer.nvidia.com, github.io).
- **Processes**: no child processes; one `node:http` server listening on `context.listen`.
- **Agent / sessions / tools / Connectors**: none used.
- **Device / Host access**: no microphone, camera, notifications or file handlers; no Host navigation reads. The page optionally subscribes to the read-only Host theme via `window.miniapp.host.ui`.
- **State location**: durable state lives in `context.dataDir/progress.json`; no runtime state is kept in the plugin package.

## License

MIT — see [LICENSE](LICENSE).
