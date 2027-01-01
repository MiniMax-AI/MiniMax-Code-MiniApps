# Cutline for MiniMax Code

[简体中文](README.zh-CN.md)

Edit video inside MiniMax Code, or hand the cut to the Agent in your chat.

Cutline brings the media bin, timeline, captions, motion graphics, colour, audio and export into one Mini App. Work directly in the editor, ask the Agent to change the timeline for you, and take over whenever you like.

![Cutline editor in English: media bin, program monitor, inspector and multi-track timeline](docs/editor-en.png)

Cutline is a community-maintained adaptation of [FableCut](https://github.com/ronak-create/FableCut), not an official FableCut release or an upstream-endorsed project.

## Install and open

1. Install the complete `cutline` directory as a local Plugin in MiniMax Code, keeping its hidden `.minimax-plugin` folder.
2. Open Cutline from the Mini App launcher, or ask the Agent to open it. The Host manages the service.
3. Install `ffmpeg` and `ffprobe` separately for media analysis, audio processing and video encoding, add them to the system PATH, then restart the app.

Cutline 0.3.0 raises the minimum to **MiniMax Code 3.1.20** for the current Host APIs and permission format. Upgrade older clients before installing. The editor follows the Host language until you choose English or Simplified Chinese under **Settings → Appearance → Language**.

### Open files and caption speech

Choose Cutline when opening a supported file in MiniMax Code. Media goes into the current project bin. UTF-8 SRT and WebVTT files become editable captions on the current timeline. Check the active project first.

For optional offline transcription, put `whisper-cli` (whisper.cpp) and `ffmpeg` on PATH and set `CUTLINE_WHISPER_MODEL` to the absolute path of a compatible local model file. Restart MiniMax Code so it inherits those settings. Select imported audio or video clips on the timeline, open **Transcript**, choose the spoken language and start transcription. Keep the editor open. Review the timed words before creating captions or cutting by phrase. The environment variable selects the model. You can also import subtitles directly and export captions as SRT or WebVTT.

## From footage to finished video

1. **Import media.** Add video, audio or images; the originals stay untouched.
2. **Build the timeline.** Arrange, split and trim clips, then layer titles, images, shapes and audio.
3. **Refine the result.** Add captions, transitions and motion graphics, then adjust picture and sound.
4. **Review and export.** Play the cut, choose a preset or custom settings, and render.

You can also ask in chat:

- “Cut this video down to 30 seconds, remove the pauses and add Chinese captions.”
- “Give the three guests simple lower thirds.”
- “Lower the music and export both a vertical version and a high-quality master.”

Manual and Agent-driven edits operate on the same project, so you can take over at any point.

### Mix with SoundCraft

![Audio workspace with a video monitor, track and bus faders, master meters and an insert rack](docs/audio-workspace.png)

Open **Audio**, choose **FX** on a track, bus or the master and insert a SoundCraft compressor, room reverb or limiter. Clip effects live in the inspector. Use the diamond next to a control to automate it. Switch an insert off to compare the dry signal while keeping its settings. Changes stay in the current Cutline sequence.

Reset the master meter before playing a passage. It measures the monitored output since reset. For a repeatable measurement, ask the Agent to render the passage and check `audio.soundcraftLoudness` in `cutline_audit`. The Agent can inspect the mix, edit a single insert against the current revision and read it back. An edit made in the meantime requires a fresh inspection.

Cutline bundles [SoundCraft DSP 0.21.0](https://github.com/storytold/soundcraft/tree/v0.21.0/crates/dsp) as local WebAssembly. Preview and offline mixdown share the processors. The limiter controls sample peaks and adds 71 frames at 48 kHz. Check true peaks separately and leave space for reverb tails inside the export range. The [build notes](tools/soundcraft/README.md) cover the embedded subset and its license. The desktop DAW, native plugin hosts and separate SoundCraft sessions are outside this integration. No additional installation, network connection or permissions are needed.

### Point the Agent at a spot

Right-click a clip, an empty spot on a track, the ruler, a marker or a file in the Project bin and choose **Send to chat**. MiniMax Code asks you to confirm, then adds a short reference to the chat input: clip and media ids, tracks, timeline seconds and frame, the open sequence and composition, and the project revision. Type what you want changed after it and press Send. A clip reference also carries the moment you right-clicked, so "split here" or "the caption at this point" lands where you meant. The text stays in the draft until you send it, and you can edit it first.

## Choose an export method

![Cutline export dialog in English: range, presets, video and audio settings](docs/export-en.png)

| Method | Best for | What to know |
| --- | --- | --- |
| **Export in the editor** | Watching progress or creating several versions | Keep the Mini App open during the render |
| **Agent standalone export** | Rendering after closing the panel or delivering from a fixed snapshot | The Agent manages the background task; one file per job |

Standalone export needs a local Chrome or Edge installation and uses the project snapshot captured when the job is prepared. Use a new job for later edits. The finished file passes a full decode check; after reviewing it, clean up the job folder to reclaim disk space.

## Limits

- Generate images, video, speech and music with other tools, then import the files into Cutline.
- Ask the Agent to find beats, build highlights, reframe a copy for vertical viewing or turn selected ranges into short sequences. Review the results before export. Saved workflows hold reusable instructions.
- The project service is shared across conversations, so confirm the active project before coordinating edits. The plugin does not read conversation content or other sessions.
- For long or high-resolution renders, test a short section first.

## Reviewing an edit from chat

Ask for the shot under the playhead, a sheet of cuts, a short mixed preview, or a comparison with a saved version. Open the editor for live selection and playhead requests. When the page is busy saving or several windows disagree, specify a time or clip ID.

- `cutline_inspect` summarizes the edit and queries intervals, shots, captions, source references, dialogue and review notes. Legacy text tracks are candidates. After checking one, use `fablecut_captions` with `export` and `legacyTracks` to include its plain text without changing the project.
- `cutline_preview` renders a temporary snapshot in a separate local browser. It returns a frame, a timecoded contact sheet, an MP4 or a WAV. Choose tracks, mute captions or adjust monitor levels in the snapshot. `vision` adds local measurements to stills, including person-mask coverage and possible text overlap. Inspect the images before assigning a character or action.
- `cutline_audit` reports technical review candidates and coverage. Follow `next` for dense or long edits. Source-track measurements approximate the mix. Pass a completed current `previewJob` to measure the rendered mix and its true peak. Speech checks use existing transcripts.
- `cutline_review` compares versions and tracks issues, decisions, roles and acceptance history separately from the timeline. Compare the suggested ranges before reusing earlier checks. Review history uses its own revision counter.

## Tested environment

- Cutline 0.4.0 retains the MiniMax Code 3.1.20 minimum. On Windows 11 with Node.js 26.10, headless Chromium and FFmpeg 8, tests covered a manual insert followed by a live MCP change, metering, automation, compressed WAV preview and recovery from missing worklet code. This release's Audio workspace still needs verification in the installed Host and on macOS.

- Cutline 0.3.0 targets MiniMax Code 3.1.20 or later. The local server and real English speech transcription with Whisper tiny were tested on Windows 11 with Node.js 26.10 and FFmpeg 8.
- Chromium opened a synthetic video via the simulated file bridge. Local Whisper produced timed words, the editor placed two captions and the standalone runner exported a 640×360 H.264/AAC file. FFmpeg decoded the entire output.
- On Windows 11, the installed Mini App reopened an existing project unchanged. Host MCP checks covered live selection, version comparison, a composited contact sheet, a three-second MP4 preview, isolated WAV audio and rendered loudness. The renderer also checks standard Windows browser locations when the Host omits ProgramFiles. Native file dispatch, notifications, window restoration, macOS and sustained high-resolution workloads remain unverified.

Run `npm test --prefix plugins/klarkxy/cutline` from the repository root for plugin tests, and `npm run check` for repository validation.

## Data & access

- **State:** projects, media copies, versions, caches and exports live in the Host-provided private data directory; export-job copies remain until you clean them up.
- **Files:** local paths use the MiniMax Code process's file permissions and can point outside the private data directory. `fablecut_frame` reads a supplied absolute path, `/media/…` or `/library/…` source in place. `fablecut_import_media` and `fablecut_analyze_reference` copy accepted media from supplied paths into managed storage; originals stay unchanged. `fablecut_import_project` reads `project.json` and the referenced media in the folder the user supplies, then copies those assets into this installation. Projects and exports are written to the private data directory.
- **File opens.** `files.subscribe` receives `.mp4`, `.mov`, `.webm`, `.mkv`, `.wav`, `.mp3`, `.m4a`, `.srt` and `.vtt`. Cutline calls `fablecut_import_media` for media and reads subtitle text directly (UTF-8, up to 2 MiB). `fablecut_captions` can also read a supplied absolute subtitle path. File handling covers import, with no general file manager.
- **Network and processes.** The editor and MCP endpoint use the Host-assigned local address. HTTPS imports contact the supplied host and validated redirects. Standalone export runs Node and Chrome or Edge under Agent control with external requests blocked. Media operations run `ffmpeg` and `ffprobe`. Optional `whisper-cli` reads the configured local model and processes only imported media. Temporary WAV and JSON files are cleaned up under `context.dataDir`. Transcripts and saved workflows remain there. Transcription needs no CDN or remote service.
- **Review data.** On request a visible editor can report its playhead, selection IDs and composition path in memory. Under `context.dataDir`, `review-<projectId>` stores revisioned notes and `previews/<jobId>` stores results and job state. Preview calls launch a local Node worker and Chrome or Edge, and use the existing FFmpeg tools. Standalone Node must be available on PATH for Electron hosts. If a preview fails to stop on Windows, Cutline can use `taskkill.exe` on its own running preview worker and child processes. Note storage requires a filesystem with hard-link support. Completed preview files remain available for review. Audit decode caches are bounded and in memory.
- **Chat and tools.** The Agent can call 32 MCP tools from chat. Cutline starts no Agent turns and reads neither conversations nor Host navigation. It calls no Connectors or Host tools. **Send to chat** uses `host.composer.append` to add a confirmed draft reference. It can include project and clip names, media filenames, track names, IDs, times, marker labels and the first line of a title. You decide when to send it.
- **Window and devices.** `host.ui.subscribe` receives theme and language. Preferences use local storage. On hide the editor saves the playhead and zoom in session storage by project and sequence for restoration on reload. The only requested grant is `device.notifications`. While the editor is hidden it can announce completed editor exports and transcriptions. Click the notification to focus the window. Enable notifications in plugin settings if needed. No microphone or camera is used.

## Upstream and maintenance

The original copyright and MIT terms are retained in [LICENSE](LICENSE). See [upstream.json](upstream.json) for provenance, [PATCHES.md](PATCHES.md) for the maintenance process, and the [Skill](skills/cutline/SKILL.md) with its references for Agent workflows.
