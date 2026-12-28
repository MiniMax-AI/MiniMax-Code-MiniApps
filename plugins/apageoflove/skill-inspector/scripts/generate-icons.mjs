#!/usr/bin/env node
// Deterministically rasterise the two SVG masters with the system ImageMagick. No npm dependencies.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sizes = [16, 32, 48, 128, 256];
const variants = [
  { suffix: '', source: 'icon.svg' },
  { suffix: '-dark', source: 'icon-dark.svg' },
];

for (const variant of variants) {
  const source = path.join(packageRoot, variant.source);
  if (!fs.existsSync(source)) throw new Error(`缺少 SVG 母版：${source}`);
  for (const size of sizes) {
    const output = path.join(packageRoot, `icon${variant.suffix}-${size}.png`);
    render(source, output, size);
  }
  render(path.join(packageRoot, variant.source), path.join(packageRoot, `icon${variant.suffix}.png`), 128);
}

function render(source, output, size) {
  const result = spawnSync(
    'convert',
    ['-background', 'none', source, '-resize', `${size}x${size}`, '-strip', `PNG32:${output}`],
    { cwd: packageRoot, encoding: 'utf8' },
  );
  if (result.error?.code === 'ENOENT') {
    throw new Error('找不到系统 ImageMagick convert。请安装 ImageMagick 后重跑 node scripts/generate-icons.mjs。');
  }
  if (result.status !== 0) {
    throw new Error(`生成 ${path.basename(output)} 失败：${(result.stderr || result.stdout || result.error?.message || '未知错误').trim()}`);
  }
}
