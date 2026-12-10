import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Mail } from 'lucide-react';

const source = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const packages = resolve(source, 'packages');
const destination = join(packages, 'mail');
assert.equal(dirname(packages), source);
assert.equal(dirname(destination), packages);
const icon = renderToStaticMarkup(
  createElement(Mail, {
    size: 512,
    style: { color: '#ffffff' },
    viewBox: '-3 -3 30 30',
  }),
);
const iconPng = new Resvg(icon, { background: '#2675a9', font: { loadSystemFonts: false } })
  .render()
  .asPng();
await writeFile(join(source, 'icon.png'), iconPng);
const iconName = `icon-${createHash('sha256').update(iconPng).digest('hex').slice(0, 12)}.png`;
await mkdir(packages, { recursive: true });
assert.equal(await realpath(packages), packages);
const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
if (existing) {
  assert.ok(existing.isDirectory() && !existing.isSymbolicLink());
  assert.equal(await realpath(destination), destination);
  assert.equal(
    await readFile(join(destination, '.mail-package'), 'utf8'),
    'generated-by-mail-package\n',
  );
  await rm(destination, { recursive: true, force: true });
}
await mkdir(destination);
await writeFile(join(destination, '.mail-package'), 'generated-by-mail-package\n');
for (const name of [
  '.gitattributes',
  '.minimax-plugin',
  'miniapp',
  'servers.mcp.json',
  'skills',
  'README.md',
  'README.zh-CN.md',
  'catalog.json',
  'LICENSE',
  'LICENSES',
  'NOTICE',
  'docs',
]) {
  await cp(join(source, name), join(destination, name), { recursive: true });
}
await writeFile(join(destination, iconName), iconPng);
const pluginManifest = JSON.parse(
  await readFile(join(source, '.minimax-plugin/plugin.json'), 'utf8'),
) as Record<string, unknown>;
await writeFile(
  join(destination, '.minimax-plugin/plugin.json'),
  `${JSON.stringify({ ...pluginManifest, icon: iconName }, null, 2)}\n`,
);
const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')) as {
  version: string;
  license: string;
  repository: unknown;
  mcode: unknown;
};
assert.equal(pluginManifest.version, manifest.version);
await writeFile(
  join(destination, 'package.json'),
  `${JSON.stringify({ name: pluginManifest.name, version: manifest.version, license: manifest.license, repository: manifest.repository, mcode: manifest.mcode }, null, 2)}\n`,
);
const lock = JSON.parse(await readFile(join(source, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { dev?: boolean; name?: string; version?: string }>;
};
const notices: string[] = ['Third-party software notices for Mail Mini App\n'];
for (const [location, entry] of Object.entries(lock.packages)) {
  if (!location || (entry.dev && location !== 'node_modules/tailwindcss')) continue;
  const dependency = JSON.parse(await readFile(join(source, location, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
  };
  let license: string | undefined;
  for (const name of [
    'LICENSE',
    'LICENSE.md',
    'LICENSE.txt',
    'license',
    'license.md',
    'LICENSE.MIT',
    'LICENSE-MIT',
    'LICENSE-MIT.txt',
  ]) {
    try {
      license = await readFile(join(source, location, name), 'utf8');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (!license) throw new Error(`Missing license text: ${dependency.name}`);
  notices.push(`\n--- ${dependency.name} ${dependency.version} ---\n\n${license}`);
}
// Normalize only document whitespace, preserving the complete license text.
await writeFile(
  join(destination, 'THIRD_PARTY_NOTICES.txt'),
  notices
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+$/gm, ''),
);
console.log(`可安装的独立成品包：${destination}`);
