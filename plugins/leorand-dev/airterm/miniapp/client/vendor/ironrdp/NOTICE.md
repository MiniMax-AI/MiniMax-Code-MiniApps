# NOTICE — IronRDP wasm (RDP engine)

This directory vendors a prebuilt copy of **ironrdp-wasm 1.3.0**, the RDP
protocol stack used by AirTerm's built-in remote desktop engine. It is a static
asset: no build step, no package manager, no `node_modules`.

| File | Bytes | Origin |
| --- | --- | --- |
| `rdp_client.js` | 73,193 | `ironrdp-wasm@1.3.0/pkg/rdp_client.js` (wasm-bindgen glue, unmodified) |
| `rdp_client_bg.wasm` | 5,126,726 | `ironrdp-wasm@1.3.0/pkg/rdp_client_bg.wasm` (unmodified) |
| `LICENSE` | — | `ironrdp-wasm@1.3.0/LICENSE` (MIT, unmodified) |

- Upstream: IronRDP (https://github.com/Devolutions/IronRDP), wasm bindings
  published as `ironrdp-wasm` on npm.
- License: **MIT** — reproduced verbatim in `LICENSE` next to this file.
- Load path in the page: `client/js/rdp-wasm.js` imports
  `/vendor/ironrdp/rdp_client.js`, whose default export instantiates
  `rdp_client_bg.wasm` from the same directory.
- Serving: the gateway (`node/server.mjs`) serves `.wasm` as
  `application/wasm` and negotiates `br`/`gzip` from `Accept-Encoding`
  (5,126,726 B raw → ~1.26 MB brotli) — the payload is never re-encoded into
  another form and the file on disk stays byte-identical to upstream.
- CSP: instantiating wasm needs `'wasm-unsafe-eval'` in `script-src`; the
  gateway sends it. No `SharedArrayBuffer` and no COOP/COEP are required
  (measured — see `docs/M16-RDP-wasm接入.md`).

## Upgrading

1. `npm pack ironrdp-wasm@<version>`, extract, and replace both binary files.
2. Check the license file first — a version bump may change it.
3. Re-run `experiments/m16/protocol-harness.mjs` (it drives the real gateway
   handshake) and then a real session in the host app: the RDCleanPath request
   format is versioned (this build speaks version 3390), so a mismatch shows up
   immediately as an error from the gateway.
4. Update the byte counts in this table.
