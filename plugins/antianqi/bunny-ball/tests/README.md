# tests

This directory holds the plugin's self-test material. It is deliberately outside
the runtime payload (`miniapp/node`), so nothing here is loaded when the plugin
runs.

| File | What it is |
| --- | --- |
| `selftest.mjs` | The full self-test: it starts the real service against a mock context and asserts ~3 300 checks |
| `selftest-target.mjs` | Target-session checks, imported by `selftest.mjs` |
| `asset-check.mjs` | Minimal PNG decoder used to judge the mood assets by their pixels |
| `proofs/` | Decoded pixel proofs of the four mood tracks |
| `dev-harness.mjs` | Shim that loads the development harness (`tools/`) when it is present |
| `fullscreen-yield-check.mjs` | Fullscreen-yield self-check (Win32 probe + client yield state machine + guards + server route); runnable in the package: `node tests/fullscreen-yield-check.mjs` |
| `image-drag-guard-check.mjs` | Image drag-guard self-check (no-drag CSS, static/dynamic `img` attributes, capture-phase `dragstart` blocker, negative injections); runnable in the package: `node tests/image-drag-guard-check.mjs` |

## Running it

The full self-test needs the development harness — the judge harnesses, recorders
and injection scripts under `tools/` in the source repository — plus a real host
and a real Chrome for the live-window checks. That harness is **not** part of this
package: part of it quotes host internals, and the rest depends on the author's
machine.

So:

- In the source repository, run the full self-test from the plugin root:
  `node miniapp/node/selftest.mjs`.
- In this package, `node tests/selftest.mjs` prints why it is skipping and exits
  with status 0. It does **not** report a pass for the checks it cannot run.

Nothing in this directory is executed by the repository's `npm run check`, which
validates package layout, manifests, paths and the declared access against the
payload.
