# Gesture Guitar (`gesture-guitar`)

Play guitar with your hands in front of the camera. Your left-hand pose picks the note, your right
hand plucks it, and the app scores you in real time against a built-in song. Hand tracking, the
hand model, and the audio synthesis all run on your machine, so it works offline and no video
leaves it.

[简体中文](README.zh-CN.md)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `gesture-guitar/` (`~/.minimax/plugins/gesture-guitar/` by default; the root README's
Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open Gesture Guitar".

## Usage

1. Pick an input source at the top of the stage: **Camera**, **Video file** (drop or choose a
   recorded clip), or **Demo** (keyboard only: `1`–`7` select the note, `Space` plucks).
2. Click **Start** (开始演奏). In Camera mode the page turns the camera on at that point and shows
   the live preview. Click **Stop** (停止) to end the session and release the camera.
3. Left hand sets the pitch: 1–5 extended fingers = Do/Re/Mi/Fa/Sol, thumb and pinky out (index
   and middle closed) = La, closed fist = Si.
4. Right hand: a single-finger flick plucks the current note. The side panel changes the pitch
   source, strum scope, trigger hand, strum gesture, volume, sustain, and left/right swap.
5. Songs: choose a song and a speed, then click **Play** (播放). The app plays the melody and shows
   numbered notation with lyrics; follow along and it counts hits and combo. Turn off
   **Guide tone** (引导音) to play unaided.

The tone is synthesized in real time with Karplus-Strong physical modelling; there are no samples.

## Tested environment

- Minimum client version: MiniMax Code 3.1.9. `miniapp/miniapp.json` declares
  `deviceAccess: ["camera"]` (3.1.9) and `surface.window` (3.1.2); older clients reject the package.
- Verified on MiniMax Code 3.1.24-preview.5852 (internal preview build; macOS 26.6.2, arm64), from
  the installed package opened through the host:
  - The page rendered and the bundled hand model loaded (GPU delegate).
  - Demo mode: pressing `3` selected Mi (E4); `Space` triggered a strum.
  - Song mode: "Twinkle, Twinkle, Little Star" played (92 BPM, 56 notes) and stopped cleanly.
  - Console: no errors. Network: 10 requests, all to the host's loopback port; none external.
- Not verified in that session: camera hand tracking (needs a real camera and the user's
  permission), video-file mode, audible output, the public 3.1.x release build, and Windows.

## Data & access

- Camera: Camera mode calls `navigator.mediaDevices.getUserMedia({ video })` only after you click
  **Start**. Frames are processed in the page by the bundled hand model; they are not recorded,
  stored, or sent anywhere. **Stop** ends every track.
- Microphone: not used (`audio: false`).
- Notifications: not used.
- Files: the Node entry reads only its own `miniapp/client` payload. In Video file mode the page
  reads the local video file you choose or drop through an object URL; it is never uploaded or
  written back. Nothing is written anywhere.
- Network: none. The hand model, WASM, song data, and synthesis are bundled; the app works offline.
- Agent turns, conversations, tools, host navigation: none. The manifest declares only
  `deviceAccess: ["camera"]`.
- Processes: none spawned.
- State: in-memory only (audio engine and page state); nothing is persisted.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, device access
miniapp/client/               Page: gesture tracking, mapping, audio synthesis, songs
miniapp/client/vendor/        MediaPipe Tasks Vision runtime, WASM, and hand model
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }, serves the page payload
miniapp/node/miniapp-api.ts   Type declarations for the runtime context; not loaded at runtime
icon.png                      Plugin icon
catalog.json                  Bilingual catalog entry
```

## Third-party

MediaPipe Tasks Vision (Apache-2.0) is bundled under `miniapp/client/vendor/`. See
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## License

[MIT](./LICENSE)
