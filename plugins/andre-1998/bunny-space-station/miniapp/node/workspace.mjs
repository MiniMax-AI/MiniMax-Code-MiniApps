// @ts-check
// 工作空间选择器：只读体检 + 系统目录选择框。
// 面板不替用户建目录、不整理、不入驻 —— 它只负责「选一个目录、看清楚现状」，
// 真正的建结构 / 归纳 / 换绑一律由 Bunny 在对话里做。

import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { STATION_DATA_DIR } from './paths.mjs';

/** 目录选择框最多等 5 分钟：用户要翻盘符、找目录，不能几秒就判失败。 */
const PICK_TIMEOUT_MS = 5 * 60 * 1000;

function badRequest(message) {
  const error = new Error(message);
  error.code = 'INVALID_ARGUMENTS';
  error.status = 400;
  return error;
}

/**
 * 只读体检一个候选工作空间目录。
 * 只看「有没有、是不是目录、有没有记录区、一级有多少东西」，不读任何文件内容。
 */
export async function checkWorkspace(raw) {
  const wanted = String(raw || '').trim();
  if (!wanted) throw badRequest('先给一个工作空间目录');
  if (!path.isAbsolute(wanted)) throw badRequest('工作空间目录要写绝对路径');
  const root = path.resolve(wanted);
  const base = {
    path: root,
    exists: false,
    is_dir: false,
    record_root: path.join(root, STATION_DATA_DIR),
    record_root_exists: false,
    entries: 0,
    dirs: 0,
    files: 0,
    sample: [],
    verdict: 'missing',
    reason: '',
  };

  const stat = await fsp.stat(root).catch(() => null);
  if (!stat) return { ...base, reason: '这个目录还不存在' };
  if (!stat.isDirectory()) return { ...base, exists: true, verdict: 'not_a_dir', reason: '这个路径不是一个目录' };

  const recordStat = await fsp.stat(base.record_root).catch(() => null);
  const recordRootExists = Boolean(recordStat && recordStat.isDirectory());

  let listing = null;
  try {
    listing = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return { ...base, exists: true, is_dir: true, verdict: 'unreadable', reason: '这个目录读不了（可能没有权限）' };
  }

  const visible = listing.filter((entry) => entry.name !== STATION_DATA_DIR);
  const dirs = visible.filter((entry) => entry.isDirectory()).length;
  const files = visible.length - dirs;
  const sample = visible.slice(0, 8).map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));

  let verdict = 'messy';
  let reason = '目录里已经有内容，但没有空间站记录区';
  if (recordRootExists) {
    verdict = 'ready';
    reason = '这个目录已经是空间站工作空间';
  } else if (visible.length === 0) {
    verdict = 'empty';
    reason = '目录是空的';
  }

  return {
    ...base,
    exists: true,
    is_dir: true,
    record_root_exists: recordRootExists,
    entries: visible.length,
    dirs,
    files,
    sample,
    verdict,
    reason,
  };
}

const PICK_SCRIPT = [
  'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  $shell = New-Object -ComObject Shell.Application',
  "  $folder = $shell.BrowseForFolder(0, '选一个工作空间目录', 0x40, 0)",
  "  if ($null -eq $folder) { [Console]::Out.WriteLine('CANCEL'); exit 0 }",
  '  $p = $folder.Self.Path',
  "  if (-not $p) { [Console]::Out.WriteLine('CANCEL'); exit 0 }",
  "  if (-not (Test-Path -LiteralPath $p -PathType Container)) { [Console]::Out.WriteLine('ERR:选中的不是本地磁盘上的目录'); exit 1 }",
  "  [Console]::Out.WriteLine('PICK:' + $p)",
  '  exit 0',
  '} catch {',
  "  [Console]::Out.WriteLine('ERR:' + $_.Exception.Message)",
  '  exit 1',
  '}',
].join('\n');

/**
 * 解析目录选择框的输出：选中 / 取消 / 失败原因。
 * 抽成单独一个函数，是为了不开对话框也能把它测透。
 */
export function parsePickOutput(stdout, stderr, code) {
  const lines = String(stdout || '').replace(/\r/g, '').split('\n').map((line) => line.trim());
  const pick = lines.find((line) => line.startsWith('PICK:'));
  if (pick) return { ok: true, path: pick.slice(5).trim() };
  if (lines.includes('CANCEL')) return { ok: false, cancelled: true };
  const errLine = lines.find((line) => line.startsWith('ERR:'));
  const fallback = String(stderr || '').split('\n').map((line) => line.trim()).find((line) => line && !/^<|CLIXML/i.test(line));
  const reason = errLine ? errLine.slice(4).trim() : (fallback || `目录选择框没能正常结束（退出码 ${code}）`);
  const error = new Error(reason);
  error.code = 'PICK_FAILED';
  error.status = 502;
  throw error;
}

/** 系统目录选择框：选中给 { ok:true, path }，取消给 { ok:false, cancelled:true }；弹不出来就抛错。 */
export function pickFolder() {
  if (process.platform !== 'win32') {
    const error = new Error('只在 Windows 上支持弹目录选择框');
    error.code = 'UNSUPPORTED';
    error.status = 501;
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    let child = null;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PICK_SCRIPT, 'utf16le').toString('base64')],
        // 不能隐藏启动：选择框会跟着父窗口一起变成不可见，用户就永远等不到它。
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch {
      const error = new Error('没能启动目录选择框');
      error.code = 'SPAWN_FAILED';
      error.status = 500;
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(arg);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已经结束 */ }
      const error = new Error('目录选择框开了 5 分钟没选，先关掉它再试');
      error.code = 'PICK_TIMEOUT';
      error.status = 504;
      finish(reject, error);
    }, PICK_TIMEOUT_MS);
    if (child.stdout) child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    if (child.stderr) child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', () => {
      const error = new Error('没找到 powershell.exe，弹不出目录选择框');
      error.code = 'SPAWN_FAILED';
      error.status = 500;
      finish(reject, error);
    });
    child.once('close', (code) => {
      let result = null;
      try { result = parsePickOutput(stdout, stderr, code); }
      catch (error) { finish(reject, error); return; }
      finish(resolve, result);
    });
  });
}
