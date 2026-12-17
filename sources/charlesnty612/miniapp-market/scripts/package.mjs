import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const SOURCE_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const STAGED_PACKAGE = path.join(SOURCE_ROOT, 'dist', 'package');

const PACKAGE_FILES = [
  '.minimax-plugin/plugin.json',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'catalog.json',
  'icon.png',
  'miniapp/miniapp.json',
  'miniapp/client/index.html',
  'miniapp/client/assets/styles.css',
  'miniapp/node/catalog-service.mjs',
  'miniapp/node/config.mjs',
  'miniapp/node/coordination.mjs',
  'miniapp/node/http-utils.mjs',
  'miniapp/node/installer.mjs',
  'miniapp/node/local-plugins.mjs',
  'miniapp/node/plugin-metadata.mjs',
  'miniapp/node/server.mjs',
  'miniapp/node/version.mjs',
];

async function writePackage(staging) {
  const sourcePackage = JSON.parse(await readFile(path.join(SOURCE_ROOT, 'package.json'), 'utf8'));
  const plugin = JSON.parse(await readFile(path.join(SOURCE_ROOT, '.minimax-plugin/plugin.json'), 'utf8'));
  if (plugin.version !== sourcePackage.version) {
    throw new Error('The source package and plugin manifest must use the same version');
  }

  const { name, version, private: isPrivate, type, engines, mcode } = sourcePackage;
  const runtimePackage = { name, version, private: isPrivate, type, engines, mcode };
  await writeFile(path.join(staging, 'package.json'), `${JSON.stringify(runtimePackage, null, 2)}\n`);

  for (const relativePath of PACKAGE_FILES) {
    const output = path.join(staging, relativePath);
    await mkdir(path.dirname(output), { recursive: true });
    await copyFile(path.join(SOURCE_ROOT, relativePath), output);
  }

  const bundlePath = 'miniapp/client/assets/app.js';
  const bundle = await build({
    absWorkingDir: SOURCE_ROOT,
    entryPoints: ['src/client/app.ts'],
    outfile: bundlePath,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    charset: 'utf8',
    splitting: false,
    sourcemap: false,
    minify: false,
    write: false,
    metafile: true,
  });
  const [output] = Object.values(bundle.metafile.outputs);
  if (bundle.outputFiles.length !== 1 || output.imports.length !== 0) {
    throw new Error('The browser entry must build to one self-contained module');
  }
  await writeFile(path.join(staging, bundlePath), bundle.outputFiles[0].contents);
}

export async function stagePackage(destination) {
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, '.package-'));
  try {
    await writePackage(staging);
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await stagePackage(STAGED_PACKAGE);
  console.log('Staged dist/package');
}
