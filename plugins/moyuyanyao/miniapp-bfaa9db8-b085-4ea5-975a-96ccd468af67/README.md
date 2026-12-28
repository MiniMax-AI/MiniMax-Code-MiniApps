# Short-Drama Video Super-Resolution Workbench (`miniapp-bfaa9db8-b085-4ea5-975a-96ccd468af67`)

Batch-upscale local video files with a real neural super-resolution model, and put the result side
by side with a plain sharpening pass on **the same frame**, so you can see the difference instead
of taking it on faith.

It is built for short-form drama production: one *scheme* (target resolution, model, codec,
retention flags) is applied to many episodes at once, and every run is archived with the exact
parameters so a whole season stays consistent.

## What it does

- **Material library.** Point it at folders and it lists every video it finds, with the probed
  resolution, duration, codec, audio and rotation. The scan runs in the background; metadata is
  filled in progressively.
- **Two channels, one frame.** The comparison view renders three images at identical pixel size
  from the same source frame: the *interpolated original*, a *plain sharpening* pass
  (Lanczos + unsharp), and the *AI super-resolution* result. Zoom, pan and region selection are
  synchronised across all three, so a pixel in one pane is the same pixel in the others.
- **Region metrics that separate sharpening from reconstruction.** For the whole frame or a
  selected rectangle, the app measures laplacian sharpness, high-frequency detail ratio, edge
  strength, **halo/overshoot ratio** and highlight clipping. Sharpening raises laplacian energy
  *and* creates halo lobes around contours and subtitles; neural super-resolution raises detail
  without them. The numbers make that difference auditable instead of a matter of taste.
- **Output integrity check.** Every AI batch verifies the first super-resolved frame against an
  interpolated reference. A model that produces corrupted output is stopped instead of being
  written to the deliverable, and the run can fall back to the fast channel automatically.
- **Schemes and history.** A scheme stores the target resolution, model, scale, container, codec,
  CRF, preset and retention flags. Each finished run is archived with the full parameter snapshot
  and can be exported as JSON.

## Requirements

- **FFmpeg and ffprobe on `PATH`.** They are called, not bundled. Any recent build works; the
  app also accepts explicit paths in its settings.
- **A Vulkan GPU for the neural channel.** The bundled Real-ESRGAN ncnn-vulkan binary runs on
  Intel, AMD and NVIDIA hardware. Without a usable GPU, only the fast interpolation channel works.
- **Disk space.** The neural channel works on decoded frames in temporary chunks, so the peak
  extra usage is about the size of the output, not the size of the source.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-bfaa9db8-b085-4ea5-975a-96ccd468af67/`
(`~/.minimax/plugins/miniapp-bfaa9db8-b085-4ea5-975a-96ccd468af67/` by default).
Restart MiniMax Code and ask the Agent to open **Short-Drama Video Super-Resolution Workbench**.

The `realesrgan-ncnn-vulkan` binary and the `realesr-animevideov3` weights are bundled under
`miniapp/node/engine/realesrgan/` (about 9.6 MB). Their licenses and attribution are in
[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

## Use

1. Open the app and add a material root (the default roots are the user's Desktop and Documents).
2. Tick the files you want, then pick a scheme in **Schemes** and set the target resolution,
   the channel and the retention flags.
3. Press **生成对比** on a file in **Comparison** to see the same frame through all three
   channels, then drag a rectangle over a subtitle or a textured area to compare the metrics
   for that region only.
4. Press **开始批处理** to run the scheme over every ticked file. The queue shows per-file
   progress and can be cancelled.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11 (x64). Installed from this directory, opened through the
  Agent, and exercised through the in-app browser: library scan, metadata probing, three-way
  frame comparison, region selection and metric recomputation, zoom controls, scheme saving,
  a queued batch of two files through the fast channel, and the run history.
- Super-resolution itself was exercised on an Intel Arc 140T GPU through Vulkan with the
  bundled `realesr-animevideov3` model: 2x upscaling of a 720x1280 frame in about 1.6 s per
  frame, verified output at 1080x1920 with the source frame rate and audio track preserved.
- `surface.window` is declared, which requires MiniMax Code 3.1.2 or newer.

### Not verified

- The `realesrgan-x4plus` and `realesrgan-x4plus-anime` models produced corrupted output
  (displaced blocks) on the tested Intel GPU driver. They are therefore **not** bundled. The app
  detects this class of failure and refuses the output; the general models can still be supplied
  through an external engine directory.
- 4K targets and long episodes were not timed end to end.
- The soft-subtitle track carry-over path was not exercised, because the test material carried
  no soft subtitle streams.
- The cloud-compute path is not implemented; both channels run locally.

## Data & access

- **Files read:** video files inside the material roots the user selects, plus the bundled
  `miniapp/client/` and `miniapp/node/` payloads. Source videos are opened read-only and are
  never moved, renamed or deleted.
- **Files written:** the output directory (default: an `outputs/` folder inside the Mini App
  data directory, or a directory the user chooses), one file per processed video, suffixed
  `.SR-fast.` or `.SR-ai.` with the container extension. Nothing is written next to the source
  unless the user points the output directory there.
- **State:** schemes, the material index and the run history are stored in the Mini App data
  directory (`context.dataDir`), written atomically. Temporary frame folders are created there
  and removed when a run ends.
- **Network:** none. The app makes no HTTP requests and contacts no remote service.
- **Processes:** `ffmpeg`, `ffprobe` and the bundled `realesrgan-ncnn-vulkan` are spawned as
  child processes with argument arrays, for the duration of the requested work.
- **Agent turns, conversations, tools, Connectors:** none. The app declares no permissions and
  reads no user conversation, runs no Agent turn, and calls no tool or Connector.
- **Microphone, camera, notifications:** not used.
- **Host navigation read:** not used.
- **File extensions handled:** `.mp4`, `.mov`, `.mkv`, `.avi`, `.webm`, `.flv`,
  `.m4v`, `.ts`, `.wmv`, `.mpg`, `.mpeg` are listed as material; `.mp4`, `.mkv`
  and `.mov` are produced as output.

## License

[MIT](./LICENSE). Bundled third-party components keep their own licenses; see
[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
