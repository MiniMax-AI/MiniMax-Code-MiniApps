# Developing MiniApp Market

This directory is the source of the [installable community package](../../../plugins/charlesnty612/miniapp-market). Edit files here first. The release contains plain JavaScript, the Node runtime, HTML and CSS, manifests, user documentation, icon and license. The TypeScript files, tests, local build tools and dependencies stay here.

## Rebuild

Use Node.js 22 or later and the npm version in `package.json`. The dependency lock pins TypeScript and esbuild. Run the commands below in `sources/charlesnty612/miniapp-market`.

```sh
npm ci
npm run typecheck
npm test
npm run package
npm run check:package
```

The last command compares `dist/package` against the checked-in distribution. When changing the source, first review the staged tree, synchronize the entire directory to `plugins/charlesnty612/miniapp-market` (including hidden files and removals), then repeat the comparison. The check fails for unexpected, missing or different files and links. To compare another independently staged delivery as well, pass all three directories.

```sh
npm run check:package -- ./dist/package ../../../plugins/charlesnty612/miniapp-market "$OTHER_PACKAGE_DIR"
```

For release verification, repeat the build in a clean checkout of the same commit. Record the commit and digest outside the package. From the repository root, run `npm ci` and `npm run check` for the community contract checks. Include actual desktop tests, limitations and any validation warnings in the pull request.

## Code map

- `src/client/app.ts` wires together the market views. `local.ts` owns the two independent disk-backed resources. `catalog.ts` owns community data and pending remote work. `model.ts` derives badges, counts, filters and allowed actions. `actions.ts` coordinates previews and confirmations.
- `miniapp/node/server.mjs` serves the page and the `/api/v2/` routes. Unversioned requests return HTTP 409 with `CLIENT_UPGRADE_REQUIRED` before any data access. Local settings, cache and backup formats are independent of the HTTP protocol. `local-plugins.mjs` and `plugin-metadata.mjs` inspect installed items and backups. `catalog-service.mjs` reads the remote source. `version.mjs` provides the comparison rules to both Node and the bundled client.
- `miniapp/node/coordination.mjs` separates download preparation from local commits. `installer.mjs` binds each preview to the staged bytes, target state and source, and handles replacements, backups and recovery.
- `scripts/package.mjs` is the distribution file list. The client build emits one readable ESM at `miniapp/client/assets/app.js`. There is no production package installation step or runtime connection to the source directory.
- `tests/` uses synthetic inputs. The suite compiles the TS tests in a temporary directory, runs the production entry in a DOM fixture and exercises the real loopback server, local Git downloads and recovery. Desktop behavior still requires testing in MiniMax Code.

## Desktop acceptance

Use an isolated profile and a disposable MiniApp. Check search, settings, language, theme, docking and the manual navigation hint. Install v1, sync v2, update and inspect the projected local version. Stop the test source, clear its catalog cache and verify that Installed and Backups remain usable. Restore v1, uninstall it, then restore its uninstall backup. Also leave one remote operation pending while managing an unrelated local item. Record the displayed and on-disk versions. Do not assume updating files restarts an already running process.

![Offline backup history for the disposable test MiniApp](docs/offline-backups.png)
