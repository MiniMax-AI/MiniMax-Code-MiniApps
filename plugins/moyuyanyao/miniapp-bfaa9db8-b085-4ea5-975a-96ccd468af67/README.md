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
  interpolated reference: a block-displacement detector catches a model that writes shifted
  blocks, and a per-model SSIM floor catches a model that collapsed. The floor is per model on
  purpose — a real reconstruction deviates from plain interpolation far more than a sharpening
  pass does, so a single global threshold would reject every genuine super-resolution and fall
  back to the fast channel.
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

### Adding the write-accurate models

The bundled `realesr-animevideov3` weights are the fast video model. For a *photographic*
reconstruction — the `realesrgan-x4plus` family, fixed 4x — run the helper script, which
downloads the official upstream release and unpacks it outside the package:

```bash
node scripts/install-realesrgan-models.mjs --dest "D:/Real-ESRGAN"
```

The weights are deliberately not committed: `realesrgan-x4plus.bin` alone is 31.9 MB, larger
than the 16 MiB per-file ceiling a package may contain. The script is a helper you run yourself;
the app never downloads anything.

Then open the app, go to **Schemes → AI engine → External engine directory**, paste the target
directory and press **Apply**. The model list then shows `realesrgan-x4plus` and
`realesrgan-x4plus-anime` next to the bundled model, and the app uses that directory instead
of the bundled engine for every subsequent run.

## Use

1. Open the app and add a material root (the default roots are the user's Desktop and Documents).
2. Tick the files you want, then pick a scheme in **Schemes** and set the target resolution,
   the channel and the retention flags. If you installed the write-accurate models, point
   **External engine directory** at them first.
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
- **480p → 1080p with a real reconstruction.** A 480x854 @ 60 fps episode was upscaled to
  1080x1922 through the AI channel on an Intel Arc 140T GPU over Vulkan, using the
  `realesrgan-x4plus` model at its fixed 4x: every frame is reconstructed at 1920x3416 and
  then scaled to the target size with Lanczos. Frame rate, audio track and metadata are preserved.
- **Sharpening and reconstruction are measurably different.** On the same frame, SSIM against the
  interpolated reference is **0.985** for the sharpening pass and **0.894** for the x4plus
  reconstruction — the neural pass rebuilds the image instead of sharpening it. Region metrics
  separate them as well: the sharpening pass roughly triples the halo ratio (0.002 → 0.126),
  while the reconstruction raises structured detail without the halo (0.048).
- **Throughput.** The 4x reconstruction of one 480x854 frame takes about 15.6 s on that GPU;
  the bundled `realesr-animevideov3` model upscales a 720x1280 frame 2x in about 1.6 s.
  A full episode therefore takes hours at 4x and minutes at 2x/3x.
- **Thread split.** The engine keeps the upstream default thread split (`-j 1:2:2`). With a
  single processing thread (`-j 1:1:1`) the 4x models die with an access violation on the
  tested Intel driver, so that setting must not be hardened into the code.
- `surface.window` is declared, which requires MiniMax Code 3.1.2 or newer.

### Not verified

- The package ships only the `realesr-animevideov3` weights; the `realesrgan-x4plus`
  models are installed through the helper script and were exercised from an external engine
  directory, not from inside the package payload.
- A full-length episode was not processed end to end at 4x; the batch run covered a 2 s excerpt
  of a 480p source (120 frames).
- 4K targets were not timed end to end.
- The soft-subtitle track carry-over path was not exercised, because the test material carried
  no soft subtitle streams.
- The cloud-compute path is not implemented; both channels run locally.

## Data & access

- **Files read:** video files inside the material roots the user selects, the bundled
  `miniapp/client/` and `miniapp/node/` payloads, and — only when the user configures
  one — the external engine directory with the Real-ESRGAN executable and model weights.
  Source videos are opened read-only and are never moved, renamed or deleted.
- **Files written:** the output directory (default: an `outputs/` folder inside the Mini App
  data directory, or a directory the user chooses), one file per processed video, suffixed
  `.SR-fast.` or `.SR-ai.` with the container extension. Nothing is written next to the source
  unless the user points the output directory there.
- **State:** schemes, the material index and the run history are stored in the Mini App data
  directory (`context.dataDir`), written atomically. Temporary frame folders are created there
  and removed when a run ends.
- **Network:** the app itself makes no HTTP request and contacts no remote service. The optional
  helper script `scripts/install-realesrgan-models.mjs` is run by the user, not by the app,
  and downloads the official release from
  `https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/` when it is not given
  a local archive.
- **Processes:** `ffmpeg`, `ffprobe` and the `realesrgan-ncnn-vulkan` binary (bundled or
  from the external engine directory) are spawned as child processes with argument arrays, for
  the duration of the requested work.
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
