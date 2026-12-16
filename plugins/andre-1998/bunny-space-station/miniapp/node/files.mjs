// @ts-check
// 产物文件：只对「面板自己列出来过的产物」给元信息、预览字节、打开与定位。
// 不做任意路径代理：请求里的路径必须能在对应任务 / 事项 / 日期的产物清单里找到，
// 真正读写一律用清单里的那条路径，页面给的字符串只用来比对。

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_RAW_BYTES = 12 * 1024 * 1024;
/** 启动系统打开程序最多等 15 秒：到点就杀掉子进程并如实报错，不假装成功。 */
const LAUNCH_TIMEOUT_MS = 15000;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.svg']);
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.ndjson', '.csv', '.tsv', '.log',
  '.yml', '.yaml', '.ini', '.conf', '.cfg', '.toml', '.xml', '.css', '.js', '.mjs', '.cjs',
  '.ts', '.tsx', '.jsx', '.py', '.sql', '.sh', '.bat', '.ps1', '.diff', '.patch', '.env.example',
]);

const MIME = {
  markdown: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  pdf: 'application/pdf',
  binary: 'application/octet-stream',
};

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

export function fileError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function keyOf(file) {
  return path.normalize(String(file)).replace(/\\/g, '/').toLowerCase();
}

function kindOf(file) {
  const ext = path.extname(String(file)).toLowerCase();
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'binary';
}

export function mimeOf(kind, file) {
  if (kind === 'image') return IMAGE_MIME[path.extname(String(file)).toLowerCase()] || 'application/octet-stream';
  return MIME[kind] || MIME.binary;
}

function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** PowerShell 单引号字符串：路径里不会有单引号，但照样转义，不给注入留口子。 */
function psText(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 「这个扩展名本机到底有没有默认打开程序」的只读查询（注册表）。
 * 没有关联程序时 ShellExecute 只会弹「打开方式」或者干脆什么都不做 ——
 * 那不是「打开成功」，所以先查清楚，缺程序就如实报错。
 */
const PS_LOOKUP_HELPER = [
  'function Test-Openable([string]$ext) {',
  "  if (-not $ext) { return $false }",
  '  $ids = New-Object System.Collections.ArrayList',
  "  foreach ($base in @('Registry::HKEY_CLASSES_ROOT\\', 'HKCU:\\Software\\Classes\\')) {",
  '    $key = $base + $ext',
  '    if (Test-Path -LiteralPath $key) {',
  "      $value = (Get-Item -LiteralPath $key).GetValue('')",
  '      if ($value) { [void]$ids.Add([string]$value) }',
  '    }',
  '  }',
  "  $uc = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\' + $ext + '\\UserChoice'",
  '  if (Test-Path -LiteralPath $uc) {',
  '    $prog = (Get-ItemProperty -LiteralPath $uc -ErrorAction SilentlyContinue).ProgId',
  '    if ($prog) { [void]$ids.Add([string]$prog) }',
  '  }',
  '  foreach ($id in $ids) {',
  "    foreach ($base in @('Registry::HKEY_CLASSES_ROOT\\', 'HKCU:\\Software\\Classes\\')) {",
  "      if (Test-Path -LiteralPath ($base + $id + '\\shell\\open\\command')) { return $true }",
  "      $curver = $base + $id + '\\CurVer'",
  '      if (Test-Path -LiteralPath $curver) {',
  "        $next = (Get-Item -LiteralPath $curver).GetValue('')",
  "        if ($next -and (Test-Path -LiteralPath ($base + $next + '\\shell\\open\\command'))) { return $true }",
  '      }',
  '    }',
  '  }',
  '  return $false',
  '}',
].join('\n');

/** 脚本统一用 [Console]::Out.WriteLine 写纯文本：Write-Output 会被序列化成 CLIXML。 */
const PS_OK = "[Console]::Out.WriteLine('OK')";

/**
 * 管道里的中文按 UTF-8 出来。
 * 不设的话 PowerShell 走系统 OEM 代码页（中文机器上是 936），Node 按 UTF-8 解出来全是乱码。
 */
const PS_ENCODING = "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }";

/** 打开失败时把真实原因写进 stdout 的 ERR: 行，Node 侧原样带给用户。 */
function psFail() {
  return `[Console]::Out.WriteLine('ERR:' + $_.Exception.Message)`;
}

/** 打开：交给系统默认程序。 */
function openScript(target) {
  return [
    PS_LOOKUP_HELPER,
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $target = ${psText(target)}`,
    "  if (-not (Test-Path -LiteralPath $target)) { [Console]::Out.WriteLine('ERR:文件已经不在原位置'); exit 1 }",
    '  $ext = [System.IO.Path]::GetExtension($target)',
    "  if (-not (Test-Openable $ext)) { [Console]::Out.WriteLine('ERR:系统里没有 ' + $ext + ' 的默认打开程序，没法直接打开这个文件：' + $target); exit 1 }",
    '  $info = New-Object System.Diagnostics.ProcessStartInfo',
    '  $info.FileName = $target',
    '  $info.UseShellExecute = $true',
    '  # Shell 把活交给已经在跑的那个程序时不返回句柄：句柄为空不代表没打开，不能当失败。',
    '  $null = [System.Diagnostics.Process]::Start($info)',
    `  ${PS_OK}`,
    '  exit 0',
    '} catch {',
    `  ${psFail()}`,
    '  exit 1',
    '}',
  ].join('\n');
}

/** 定位：explorer /select。 */
function revealScript(target) {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $target = ${psText(target)}`,
    "  if (-not (Test-Path -LiteralPath $target)) { [Console]::Out.WriteLine('ERR:文件已经不在原位置'); exit 1 }",
    '  $info = New-Object System.Diagnostics.ProcessStartInfo',
    "  $info.FileName = 'explorer.exe'",
    '  $info.Arguments = \'/select,"\' + $target + \'"\'',
    '  $info.UseShellExecute = $true',
    '  $proc = [System.Diagnostics.Process]::Start($info)',
    "  if ($null -eq $proc) { [Console]::Out.WriteLine('ERR:系统没能打开资源管理器'); exit 1 }",
    `  ${PS_OK}`,
    '  exit 0',
    '} catch {',
    `  ${psFail()}`,
    '  exit 1',
    '}',
  ].join('\n');
}

/** PowerShell 的进度噪声（#< CLIXML 及其 XML 体）不是错误文案，过滤掉。 */
function cleanOutput(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => !/^\s*#<\s*CLIXML/i.test(line))
    .filter((line) => !/^\s*<\?xml/i.test(line))
    .filter((line) => !/^\s*<Objs\b/i.test(line))
    .filter((line) => !/^\s*<\/Objs>/i.test(line))
    .filter((line) => !/^\s*<S\b/i.test(line))
    .filter((line) => !/^\s*<\/S>/i.test(line))
    .join('\n')
    .trim();
}

/** 失败原因：优先用脚本自己写的 ERR: 行，其次是 stderr 的干净内容。 */
function failureReason(stdout, stderr, code) {
  const errLine = stdout.split('\n').map((line) => line.trim()).find((line) => line.startsWith('ERR:'));
  if (errLine) {
    const text = errLine.slice(4).trim();
    if (text) return text.length > 240 ? text.slice(0, 240) + '…' : text;
  }
  const cleanErr = stderr.split('\n').map((line) => line.trim()).find((line) => line && !/^<|CLIXML/i.test(line));
  if (cleanErr) return cleanErr.length > 240 ? cleanErr.slice(0, 240) + '…' : cleanErr;
  if (code === null) return '打开程序没有正常结束，被中途停掉了';
  return `系统没能打开这个文件（退出码 ${code}）`;
}

export function createFiles({ tasks, mirror, calendar }) {
  const running = new Set();

  /** 某个范围下面板自己列出来过的产物路径。 */
  function listed(scope, id) {
    if (scope === 'task') {
      const task = tasks.getTask(id);
      return task ? (task.deliverables || []).map((item) => item.path) : [];
    }
    if (scope === 'space') {
      const space = mirror ? mirror.readSpace(id) : null;
      return space && space.artifacts ? space.artifacts.map((item) => item.path) : [];
    }
    if (scope === 'day') {
      const day = calendar ? calendar.day(id) : null;
      return day ? (day.deliverables || []).map((item) => item.path) : [];
    }
    return [];
  }

  /** 页面给的路径必须命中清单；返回清单里的原路径，命中不了就是 null。 */
  function resolve(scope, id, wanted) {
    if (typeof wanted !== 'string' || !wanted) return null;
    const key = keyOf(wanted);
    for (const candidate of listed(scope, id)) {
      if (typeof candidate === 'string' && candidate && keyOf(candidate) === key) return candidate;
    }
    return null;
  }

  function inspect(file) {
    const kind = kindOf(file);
    const base = {
      path: file,
      name: path.basename(file),
      kind,
      exists: false,
      size: 0,
      mtime_ms: null,
      previewable: false,
      reason: null,
      text: null,
    };
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      return { ...base, reason: '文件已经不在原位置' };
    }
    if (!stat.isFile()) return { ...base, reason: '这不是一个普通文件' };
    const out = { ...base, exists: true, size: stat.size, mtime_ms: Math.round(stat.mtimeMs) };
    if (kind === 'binary') {
      out.reason = '这种格式面板不预览，可以直接用系统程序打开';
      return out;
    }
    if (kind === 'image' || kind === 'pdf') {
      if (stat.size > MAX_RAW_BYTES) {
        out.reason = `文件 ${humanSize(stat.size)}，超过面板预览上限 ${humanSize(MAX_RAW_BYTES)}`;
        return out;
      }
      out.previewable = true;
      return out;
    }
    if (stat.size > MAX_TEXT_BYTES) {
      out.reason = `文本 ${humanSize(stat.size)}，超过面板预览上限 ${humanSize(MAX_TEXT_BYTES)}`;
      return out;
    }
    out.text = fs.readFileSync(file).toString('utf8').replace(/^\uFEFF/, '');
    out.previewable = true;
    return out;
  }

  async function readRaw(file) {
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw fileError(404, 'NOT_FOUND', '文件已经不在原位置');
    if (!stat.isFile()) throw fileError(400, 'NOT_A_FILE', '这不是一个普通文件');
    if (stat.size > MAX_RAW_BYTES) throw fileError(413, 'TOO_LARGE', '文件超过面板预览上限');
    const buffer = await fsp.readFile(file);
    return { buffer, kind: kindOf(file), name: path.basename(file) };
  }

  /**
   * 交给系统打开：整段脚本走 -EncodedCommand，路径不经过 shell 解析。
   * 只起 powershell 这一个固定程序，页面选不了程序也传不了参数。
   * 关键：等子进程真的跑完，并且脚本自己说 OK，才算成功 ——
   * 「起进程成功」不等于「文件被打开了」，之前那种假成功会让面板一直骗人。
   */
  function launch(script) {
    if (process.platform !== 'win32') {
      return Promise.reject(fileError(501, 'UNSUPPORTED', '只在 Windows 上支持替你在系统里打开'));
    }
    const body = [PS_ENCODING, script].join('\n');
    // 输出走临时文件而不是管道：被打开的那个程序会继承我们的句柄，
    // 管道要等它退出才收得到「结束」，面板会白等十几秒；文件没有这个问题。
    const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const outFile = path.join(os.tmpdir(), `station-launch-${stamp}.out`);
    const errFile = path.join(os.tmpdir(), `station-launch-${stamp}.err`);
    const drop = () => {
      for (const file of [outFile, errFile]) {
        try { fs.rmSync(file, { force: true }); } catch { /* 还被占用就留给系统清 */ }
      }
    };
    return new Promise((resolve, reject) => {
      let child = null;
      let outFd = null;
      let errFd = null;
      try {
        outFd = fs.openSync(outFile, 'w');
        errFd = fs.openSync(errFile, 'w');
        child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(body, 'utf16le').toString('base64')],
          { windowsHide: true, stdio: ['ignore', outFd, errFd] },
        );
      } catch {
        if (outFd !== null) { try { fs.closeSync(outFd); } catch { /* 忽略 */ } }
        if (errFd !== null) { try { fs.closeSync(errFd); } catch { /* 忽略 */ } }
        drop();
        reject(fileError(500, 'SPAWN_FAILED', '没能启动系统打开程序'));
        return;
      }
      try { fs.closeSync(outFd); } catch { /* 忽略 */ }
      try { fs.closeSync(errFd); } catch { /* 忽略 */ }
      running.add(child);
      let settled = false;
      let timer = null;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        drop();
        fn(arg);
      };
      timer = setTimeout(() => {
        try { child.kill(); } catch { /* 已经结束 */ }
        finish(reject, fileError(504, 'LAUNCH_TIMEOUT', '打开这个文件超时了（15 秒没反应），确认文件没被占用后再试'));
      }, LAUNCH_TIMEOUT_MS);
      child.once('error', () => finish(reject, fileError(500, 'SPAWN_FAILED', '没找到 powershell.exe，没法替你在系统里打开')));
      child.once('close', (code) => {
        running.delete(child);
        let stdout = '';
        let stderr = '';
        try { stdout = fs.readFileSync(outFile, 'utf8'); } catch { /* 没写出来就是空 */ }
        try { stderr = fs.readFileSync(errFile, 'utf8'); } catch { /* 没写出来就是空 */ }
        const out = cleanOutput(stdout);
        const err = cleanOutput(stderr);
        const saidOk = out.split('\n').some((line) => line.trim() === 'OK');
        if (code === 0 && saidOk) {
          finish(resolve, { stdout: out, stderr: err });
          return;
        }
        finish(reject, fileError(502, 'LAUNCH_FAILED', failureReason(out, err, code)));
      });
    });
  }

  async function assertFile(file) {
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw fileError(404, 'NOT_FOUND', '文件已经不在原位置');
    if (!stat.isFile()) throw fileError(400, 'NOT_A_FILE', '这不是一个普通文件');
  }

  async function openWithDefaultApp(file) {
    await assertFile(file);
    // 清单里的路径常是 D:/Workspace/... 这种正斜杠写法，Windows 上要转成反斜杠再交给 ShellExecute。
    await launch(openScript(path.resolve(file)));
  }

  async function revealInFolder(file) {
    await assertFile(file);
    await launch(revealScript(path.resolve(file)));
  }

  /** 面板关闭时把还在跑的子进程收掉，别留一堆 powershell 在后台。 */
  function dispose() {
    for (const child of running) {
      try { child.kill(); } catch { /* 已经结束 */ }
    }
    running.clear();
  }

  return { resolve, inspect, readRaw, openWithDefaultApp, revealInFolder, launch, dispose };
}
