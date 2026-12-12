#!/usr/bin/env node
/**
 * Vendor / bundle step.
 *
 * The Host never installs dependencies and never runs a build, so every runtime
 * dependency has to be materialised inside the package payload:
 *   - client/vendor/guacamole-common.min.js  (RDP renderer, Apache-2.0)
 *   - client/vendor/xterm.mjs + xterm.css     (SSH terminal, MIT)
 *   - client/vendor/addon-fit.mjs             (xterm fit addon, MIT)
 *   - node/vendor/ssh2.cjs                    (SSH transport bundle)
 *
 * Run from the package root:  node tools/vendor.mjs
 * It only reads from the repo-local dev copy in experiments/tmp/node_modules; it
 * never writes node_modules into the package.
 */

import { readFile, writeFile, mkdir, copyFile, stat } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const vendorClient = join(packageRoot, 'miniapp/client/vendor');
const vendorNode = join(packageRoot, 'miniapp/node/vendor');
// packageRoot is miniapps/<pluginId>; the repo-local dev dependencies live one level up.
const devModules = join(packageRoot, '../../experiments/tmp/node_modules');

const steps = [];

/**
 * Paths written into the manifest must stay package relative: the payload may
 * not contain absolute paths (the package is copied to the runtime as is).
 */
function rel(path) {
  return relative(packageRoot, path).replace(/\\/g, '/');
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copy(source, target) {
  if (!(await exists(source))) {
    steps.push({ target: rel(target), status: 'missing-source', source: rel(source) });
    return false;
  }
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  const info = await stat(target);
  steps.push({ target: rel(target), status: 'copied', bytes: info.size });
  return true;
}

await mkdir(vendorClient, { recursive: true });
await mkdir(vendorNode, { recursive: true });

// Guacamole renderer (already vendored, kept idempotent here so a fresh clone can rebuild).
// The ESM build is the one the page can import: the CommonJS build ends with
// "module.exports = ..." and has no default export for the browser.
await copy(join(devModules, 'guacamole-common-js/dist/esm/guacamole-common.min.js'), join(vendorClient, 'guacamole-common.min.js'));

// xterm.js + the fit addon: the ESM builds, because the page loads them with
// <script type="module"> and the CSP only allows same-origin scripts.
await copy(join(devModules, '@xterm/xterm/lib/xterm.mjs'), join(vendorClient, 'xterm.mjs'));
await copy(join(devModules, '@xterm/xterm/css/xterm.css'), join(vendorClient, 'xterm.css'));
await copy(join(devModules, '@xterm/addon-fit/lib/addon-fit.mjs'), join(vendorClient, 'addon-fit.mjs'));
await copy(join(devModules, '@xterm/xterm/LICENSE'), join(vendorClient, 'LICENSE-xterm.txt'));

// ---------------------------------------------------------------------------
// ssh2 bundle
//
// ssh2 is CommonJS, so it must be bundled into a single .cjs file: the Mini App
// payload may not contain node_modules and the Host does not install anything.
// The ESM side then loads it with a default import:
//     import ssh2pkg from '../vendor/ssh2.cjs';
//     const { Client } = ssh2pkg;
// ---------------------------------------------------------------------------
const ssh2Entry = join(devModules, 'ssh2/lib/index.js');
const ssh2Out = join(vendorNode, 'ssh2.cjs');

if (!(await exists(ssh2Entry))) {
  steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'missing-source', source: rel(ssh2Entry) });
} else {
  const esbuildMain = join(devModules, 'esbuild/lib/main.js');
  if (!(await exists(esbuildMain))) {
    steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'pending-bundler', reason: 'esbuild is not installed in experiments/tmp' });
  } else {
    const esbuild = (await import(pathToFileURL(esbuildMain).href)).default;
    await esbuild.build({
      entryPoints: [ssh2Entry],
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      outfile: ssh2Out,
      // The optional native acceleration module is not installed and ssh2
      // guards its require, so it stays external.
      external: ['cpu-features'],
      legalComments: 'none',
      banner: { js: '/* ssh2 1.17.0 - bundled for the Mini App payload (MIT) */' },
      logLevel: 'error',
    });
    const info = await stat(ssh2Out);
    steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'bundled', bytes: info.size });
  }
}

// A quick sanity check: the bundle must load and expose the ssh2 Client.
try {
  const { createRequire } = await import('node:module');
  const requireBundle = createRequire(import.meta.url);
  const ssh2Bundle = requireBundle(ssh2Out);
  if (typeof ssh2Bundle?.Client !== 'function') {
    steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'bundle-invalid', reason: 'the bundle does not export Client' });
  } else {
    steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'bundle-verified', reason: 'require(ssh2.cjs).Client is a function' });
  }
} catch (error) {
  steps.push({ target: 'miniapp/node/vendor/ssh2.cjs', status: 'bundle-invalid', reason: String(error?.message ?? error) });
}

await writeFile(join(vendorNode, '..', 'vendor-manifest.json'), JSON.stringify({ generatedAt: new Date().toISOString(), steps }, null, 2), 'utf8');

for (const step of steps) {
  console.log(step.status.padEnd(16), step.target, step.bytes ? step.bytes + ' B' : '');
}
const failed = steps.filter((step) => step.status === 'missing-source' || step.status === 'bundle-invalid');
if (failed.length) {
  console.error('\nvendor: ' + failed.length + ' dependency source(s) were not found');
  process.exitCode = 1;
}
