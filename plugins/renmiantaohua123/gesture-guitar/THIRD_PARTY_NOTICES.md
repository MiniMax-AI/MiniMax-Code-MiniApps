# Third-party notices

Gesture Guitar bundles the third-party runtime files below under `miniapp/client/vendor/`.
They are redistributed as published upstream, under their own license.

## MediaPipe Tasks Vision

- Upstream: the `@mediapipe/tasks-vision` npm package and the MediaPipe project
  (https://github.com/google-ai-edge/mediapipe)
- License: Apache License 2.0. Full text: `miniapp/client/vendor/LICENSE-MEDIAPIPE.txt`
- Bundled files:
  - `miniapp/client/vendor/vision_bundle.mjs` — MediaPipe Tasks Vision runtime
  - `miniapp/client/vendor/wasm/vision_wasm_internal.js`
  - `miniapp/client/vendor/wasm/vision_wasm_internal.wasm`
  - `miniapp/client/vendor/wasm/vision_wasm_nosimd_internal.js`
  - `miniapp/client/vendor/wasm/vision_wasm_nosimd_internal.wasm`
  - `miniapp/client/vendor/hand_landmarker.task` — MediaPipe Hand Landmarker model (float16)

Everything else in this package (page code, gesture mapping, audio synthesis, song data, and the
Node entry) is first-party code under the package `LICENSE`.
