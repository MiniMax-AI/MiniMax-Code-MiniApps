# Vibe Learning

Ask one question and get an answer with a picture. The tutor explains while it draws the model behind the question — what the parts are, how they connect, which rule drives them — and for topics that happen in order the picture is a small deck you flip through one change at a time.

- **Steps, not a wall of text.** An answer can carry a step figure. The learning view starts on the first frame and pages forward; the pager, the arrow keys and the segment dots all move the same frame.
- **Ask about a passage.** Select text in an answer and ask about it. The thread opens in the right panel beside the answer and can be expanded to cover the whole column.
- **Restate to check yourself.** Explain the model in your own words. The app draws what you said, compares it with the correct figure, and keeps the corrected one as a mental model.
- **Every figure in one place.** The right panel's library tab collects every generated figure, opens any of them full screen, keeps step figures on their last frame (the review case) and exports the current frame as PNG.
- **Local only.** Projects, Q&A, notes and imported text sources live in this computer's Mini App data directory. Nothing is uploaded.

## Install and open

This package is a MiniMax Plugin that contains a Mini App (`package.json` → `mcode.miniApp`, `miniapp/miniapp.json`). It has no dependencies, no build step and no install scripts, so the host can import it as it is.

1. Import this directory, or a ZIP of it, in MiniMax Code, or copy it to `<dataDir>/plugins/<plugin-id>/` (the default `<dataDir>` is `~/.minimax`).
2. Enable the plugin and open **Vibe Learning** from the plugin list.
3. Type one question and press Enter. The first answer streams in together with its figure.

Requires MiniMax Code 3.1.20 or newer (`engines.mcode`), because the package declares `permissions.agent`. The window opens at 1100 × 760 and resizes down to 480 × 480.

## Tested environment

- MiniMax Code 3.1.26 on macOS 27.2.1 (arm64).
- Client acceptance at 1470 × 923, 2000 × 1200, 439 × 547 and in the dark theme: first-question flow, streaming, queued follow-ups, per-item stop, the step pager (learning view on frame 1, library on the last frame), the notes thread, the library tab, the full-view toggle, the figure viewer with keyboard paging, PNG export, and scroll restoration.
- The Node entry was exercised with a stub agent (fixed-latency deltas) for streaming, queueing, per-item stop, reload recovery and the first-answer-plus-brief chain. The current build was **not** re-run against a live model after the last changes.

## Data & access

- **Files.** Reads and writes only its own Mini App data directory: `topic.json`, one JSON file per Q&A, imported text sources under `sources/`, and nothing else. No file outside that directory is read, and no file of your own projects is written.
- **Network hosts.** The page talks to its own local Node process on the loopback address only. That process makes no outbound network calls.
- **Spawned processes.** One Node process (`miniapp/node/server.mjs`) holding the local port. No child processes.
- **Agent turns.** Yes — every answer is an Agent turn, declared as `permissions.agent: ["run"]` with `agentConcurrency: 2`. Answers submitted while one is running wait in a serial queue per project; the host still serialises runs of the same agent session.
- **Conversations read.** None.
- **Tools and Connectors called.** None.
- **Microphone, camera, notifications.** Not used.
- **Host navigation read.** None; the page only requests its own server (`/dashboard`, `/api/*`, `/icon.png`).
- **File extensions handled.** None — the Mini App does not register as a file handler and does not open local files.
- **Where state is stored.** In the Mini App data directory assigned by the host, read and written by the bundled Node process.
