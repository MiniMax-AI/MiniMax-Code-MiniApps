# Third-party notices

AirTerm bundles the following third-party code inside its runtime payload. The full licence texts
are kept next to the code, as their terms require.

## noVNC - MPL-2.0 (core library)

- Files: miniapp/client/vendor/novnc/** (including core/** and the bundled vendor/pako/**)
- Licence: Mozilla Public License 2.0 for the core library. The licence text and the per-file
  headers are shipped unmodified: novnc/docs/LICENSE.MPL-2.0, together with LICENSE.BSD-2-Clause,
  LICENSE.BSD-3-Clause and LICENSE.OFL-1.1 (the OFL entries cover the fonts noVNC ships) and AUTHORS.
- Source: https://github.com/novnc/noVNC - the files are as shipped, minus the ones this app does
  not load.
- MPL-2.0 is file-level copyleft: those files stay under MPL-2.0. They are unmodified here, so the
  shipped files are the source. If you modify any vendored noVNC file, publish that file under MPL-2.0.

## pako - MIT

- Files: miniapp/client/vendor/novnc/vendor/pako/** (bundled with noVNC)
- Licence: MIT - novnc/vendor/pako/LICENSE
- Copyright (C) 2014-2016 by Vitaly Puzrin

## Apache Guacamole client library (guacamole-common-js) - Apache-2.0

- Files: miniapp/client/vendor/guacamole-common.min.js (minified build, unmodified)
- Licence: Apache License 2.0 - guacamole-common-js-LICENSE.txt
- Source: https://guacamole.apache.org/

## IronRDP - MIT

- Files: miniapp/client/vendor/ironrdp/rdp_client.js, rdp_client_bg.wasm, NOTICE.md, LICENSE
- Licence: MIT - ironrdp/LICENSE
- Copyright (c) 2026 Marc-Andre Moreau
- Source: https://github.com/Devolutions/IronRDP (wasm-bindgen build, unmodified)

## xterm.js and the fit addon - MIT

- Files: miniapp/client/vendor/xterm.mjs, xterm.css, addon-fit.mjs, LICENSE-xterm.txt
- Licence: MIT - LICENSE-xterm.txt
- Copyright (c) 2017-2019 The xterm.js authors; (c) 2014-2016 SourceLair; (c) 2012-2013 Christopher Jeffrey

## ssh2 - MIT

- Files: miniapp/node/vendor/ssh2.cjs (bundled into one CommonJS file, logic unmodified)
- Licence: MIT. The bundle keeps its header: ssh2 1.17.0 - bundled for the Mini App payload (MIT)
- Copyright (c) 2012-2024 Brian White
- Source: https://github.com/mscdex/ssh2

## Notes for reviewers

- No package manager at runtime: every dependency above is vendored, and there is no node_modules.
- One third-party file is modified: in guacamole-common.min.js the microphone capture path of
  its audio recorder was removed (the two statements that requested navigator media access, and
  the polyfill that assigned it). AirTerm never records audio, and this keeps the page from
  asking for a device permission the app does not declare. Nothing else in that file changed; the
  Apache-2.0 text ships next to it. noVNC, pako, IronRDP, xterm.js and ssh2 are unmodified.
- The BEGIN PRIVATE KEY marker inside miniapp/node/vendor/ssh2.cjs belongs to ssh2 own unit-test
  fixture (a throwaway Ed25519 key), not to a credential.
