# Cutline SoundCraft Wasm bridge

The packaged `miniapp/client/soundcraft/dsp.wasm` links the unmodified
[`soundcraft-dsp` v0.21.0](https://github.com/storytold/soundcraft/tree/8e700934fd37f74377b21d8625329ac517012e54/crates/dsp)
crate. Copyright (c) 2026 ArtCraft Team and the SoundCraft contributors.
Distributed under the [MIT license](../../miniapp/client/soundcraft/LICENSE-MIT).
`Cargo.toml` pins the release commit and `Cargo.lock` pins dependencies.
To verify the upstream tag, compare the revision returned by
`git ls-remote https://github.com/storytold/soundcraft.git refs/tags/v0.21.0`
with the `rev` field in `Cargo.toml`.

## Rebuild

Use Rust 1.96.0 with the `wasm32-unknown-unknown` standard library, Git and Node.js.
From the Cutline package root, run these commands in PowerShell. The first build
fetches dependencies from GitHub and crates.io. The installed module works offline.

```powershell
cargo build --manifest-path tools/soundcraft/Cargo.toml --locked --release --target wasm32-unknown-unknown --target-dir tools/soundcraft/target
Copy-Item tools/soundcraft/target/wasm32-unknown-unknown/release/cutline_dsp.wasm miniapp/client/soundcraft/dsp.wasm
node --test tests/soundcraft-dsp.test.mjs
```

For an isolated build, extract the matching `rust-std-1.96.0-wasm32-unknown-unknown.tar.xz`
from [Rust distributions](https://static.rust-lang.org/dist/) and set
`CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS` to `--sysroot <path>` where
`<path>` is the extracted `rust-std-wasm32-unknown-unknown` directory containing
`lib/rustlib`. The build directory can also be outside the repository.

## Worklet ABI

Compile once and instantiate the module with zero imports. `create(sampleRate, kind)`
returns a positive handle or zero for an unknown kind. `left(handle)` and `right(handle)`
return byte offsets for two `Float32Array(memory.buffer, offset, 128)` views.
Create handles before taking views, since allocation can grow `memory` and detach
previous views. Fill both channels and call `process(handle, frames, p0, p1, p2, p3)`
once per block. It processes the first 1–128 frames in place. Use zero for unused
parameters. Continue feeding zeros for tails. Call `destroy(handle)` once, then
discard the handle and views. Freed slots can be reused.

| Kind | Upstream processor | Parameters in order |
| --- | --- | --- |
| 0 | Compressor | Threshold −60…0 dB, ratio 1…20, attack 1…100 ms, release 10…1000 ms. Default 6 dB knee and zero makeup. |
| 1 | Room Reverb | Mix and room size 0…1 become 0…100%. Damping 0…1 sets the HF cutoff to `20000 × 20^(-damping)` Hz. Pre-delay stays 10 ms and decay stays 1.2 s. |
| 2 | Maximizer | Ceiling −12…0 dB, release 10…1000 ms. Threshold stays 0 dB. Sample-peak limiting adds `round(sampleRate × 0.0015) − 1` frames of latency. |
| 3 | Stereo LoudnessMeter | Ignores parameters and leaves input untouched. |

`integrated(handle)`, `momentary(handle)` and `short_term(handle)` return gated
integrated, 400 ms and up-to-3 s loudness in LUFS. Read them at 100 ms intervals.
All start at −144 until 400 ms of audio has arrived. `true_peak(handle)` returns
the running 4× oversampled maximum in dBTP. `reset_meter(handle)` clears the
measurement history. Queries return `NaN` for non-meter handles.
