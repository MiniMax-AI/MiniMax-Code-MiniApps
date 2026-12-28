#!/usr/bin/env node
// Installs the realistic (write-accurate) Real-ESRGAN models that cannot be
// shipped inside the Mini App payload: the x4plus weight is 31.9 MB, larger
// than the 16 MiB per-file ceiling the package format enforces.
//
// Usage:
//   node scripts/install-realesrgan-models.mjs [--dest <dir>] [--keep-zip]
//   node scripts/install-realesrgan-models.mjs --zip <downloaded.zip> [--dest <dir>]
//
// It downloads the official ncnn-vulkan release, extracts the executable and
// the model folder, and prints the directory to paste into the app's
// "外部引擎目录" field.

import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';

const RELEASE = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0';
const ASSETS = {
  win32: 'realesrgan-ncnn-vulkan-20220424-windows.zip',
  darwin: 'realesrgan-ncnn-vulkan-20220424-macos.zip',
  linux: 'realesrgan-ncnn-vulkan-20220424-ubuntu.zip',
};
// Files worth extracting: the executable, its runtime DLLs and the models.
const WANTED = /^(realesrgan-ncnn-vulkan\.exe|vcomp140\.dll|vcomp140d\.dll)$/i;

const args = process.argv.slice(2);
const destArg = args.indexOf('--dest');
const dest = resolve(destArg >= 0 ? args[destArg + 1] : join(homedir(), 'Real-ESRGAN'));
const keepZip = args.includes('--keep-zip');
const zipArg = args.indexOf('--zip');
const localZip = zipArg >= 0 ? resolve(args[zipArg + 1]) : null;
const asset = ASSETS[process.platform] || ASSETS.linux;

const log = (message) => process.stdout.write(message + '\n');

// --------------------------------------------------------------- zip reader
function findEndOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 0xffff - 22);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('不是有效的 ZIP 文件（找不到中央目录结束记录）');
}

function listZipEntries(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < total; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  if (buffer.readUInt32LE(entry.localOffset) !== 0x04034b50) throw new Error('ZIP 局部头损坏: ' + entry.name);
  const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
  const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const raw = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRawSync(raw);
  throw new Error('不支持的 ZIP 压缩方式: ' + entry.method);
}

// ----------------------------------------------------------------- download
async function download(url, target) {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  // curl honours the proxy environment variables on every supported platform.
  const curl = spawnSync('curl', ['-L', '--fail', '--silent', '--show-error', '-o', target, url], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (curl.status === 0) return;
  log('curl 下载失败，改用内置 fetch…');
  const res = await fetch(url);
  if (!res.ok) throw new Error('下载失败: HTTP ' + res.status);
  await writeFile(target, Buffer.from(await res.arrayBuffer()));
  if (proxy) log('提示: 本机配置了代理，请确认上面下载走的是代理。');
}

// --------------------------------------------------------------------- main
async function main() {
  const modelsDir = join(dest, 'models');
  const exe = join(dest, process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan');
  const already = await stat(exe).catch(() => null);
  if (already) {
    log('目标目录已包含引擎可执行文件：' + dest);
  } else {
    await mkdir(dest, { recursive: true });
    let zipPath = localZip;
    if (zipPath) {
      log('使用本地压缩包：' + zipPath);
    } else {
      zipPath = join(dest, asset);
      log('下载 ' + asset + ' …');
      await download(RELEASE + '/' + asset, zipPath);
      const size = (await stat(zipPath)).size;
      log('下载完成：' + size + ' 字节，开始解包…');
    }
    const buffer = await readFile(zipPath);
    const entries = listZipEntries(buffer);
    await mkdir(modelsDir, { recursive: true });
    let written = 0;
    for (const entry of entries) {
      const base = entry.name.split('/').pop();
      if (!base || base.endsWith('/')) continue;
      const inModels = /(^|[\/])models[\/]/i.test(entry.name);
      if (!WANTED.test(base) && !inModels) continue;
      const target = inModels ? join(modelsDir, base) : join(dest, base);
      await writeFile(target, readZipEntry(buffer, entry));
      written += 1;
    }
    log('已解包 ' + written + ' 个文件到 ' + dest);
    if (!keepZip && !localZip) await rm(zipPath, { force: true });
  }
  const models = (await readdir(modelsDir).catch(() => [])).filter((n) => n.endsWith('.param')).sort();
  log('可用模型：' + (models.length ? models.join('、') : '无'));
  log('');
  log('下一步：打开「短剧视频超分工作台」→ 处理方案 → AI 引擎 → 外部引擎目录，填入：');
  log('  ' + dest);
  log('然后点「应用该目录」，模型下拉框里就会出现 x4plus 等写实模型。');
}

main().catch((error) => {
  process.stderr.write('安装失败：' + (error && error.message ? error.message : String(error)) + '\n');
  process.exitCode = 1;
});
