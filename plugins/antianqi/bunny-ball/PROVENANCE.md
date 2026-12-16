# Provenance

## Code

All code in this package was written by the author ([antianqi](https://github.com/antianqi))
for this plugin. No third-party source file is vendored: the Node side uses only
Node built-ins, and the client is a single hand-written `index.html`.

## Assets

See [ARTWORK.md](ARTWORK.md) and `docs/asset-provenance.json`. Source material was
provided by the author. The source repository records no licence field for it; the
author confirms (2026-12-13) that it may be redistributed with this package.

## Host-derived content

To look like the host it lives next to, the client reproduces a small amount of
host UI: the icons of the permission-mode menu, the Chinese labels of the host's
menus, and the host's regular expression for one built-in plugin mention. The
host's internal identifiers (archive paths, bundle file names, module ids, i18n
keys, host version) are **not** shipped; `docs/host-align.json` keeps only which
UI elements were aligned and the measured numeric values. The author confirms
(2026-12-13) that the reproduced icons and labels may be shipped with the package.

## Host data the package depends on

The package reads host files that have no public API (host database, session
messages, host config, plugin cache, hook transcripts). This depends on the
host's unpublished internal layout and may break when the host changes; the full
list is in `README.md` under "Data & access".

## Licence

MIT, see [LICENSE](LICENSE).
