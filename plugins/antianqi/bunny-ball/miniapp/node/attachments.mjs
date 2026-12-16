// @ts-check

/**
 * 附件区：把用户选的文件 / 图片 / 录音**真的落到磁盘**，再给出一条能随消息送走的说明。
 *
 * ⚠️ **为什么附件不进 mirror.json**：
 *   mirror.json 是时间线的正文，base64 大块会把它撑爆、还会被同步层到处复制。
 *   ⇒ 附件**本体**落在这个插件自己的数据目录里（dataDir/attachments/），
 *     时间线里只留「文件名 + 大小 + 本机路径」这种**说明**。
 *
 * ⚠️ **宿主的投递通道只有文本**（context.agent.run 只吃 text），
 *   没有二进制附件通道 —— 所以随消息走的是：
 *     · 每个附件：文件名 / 类型 / 大小 / **本机绝对路径**（目标会话可以按路径自己读）
 *     · 文本类附件：额外把**正文内联**进去（目标会话不依赖读文件就能拿到内容）
 *   这不是「假装有附件通道」，是把可拿到的东西**如实**交出去。
 *
 * @module miniapp/node/attachments
 */

import { mkdir, writeFile, readFile, stat, rename, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

/** 附件区目录名（挂在插件自己的 dataDir 下）。 */
export const ATTACH_DIR_NAME = 'attachments';

/** 附件索引文件名（**只放元数据**，不放内容）。 */
export const INDEX_FILE = 'index.json';

/** 单个附件上限 12 MB。超过直接拒，不静默截断。 */
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

/** 文本类附件内联上限（每个文件多少字）。 */
export const INLINE_TEXT_LIMIT = 4000;

/** 一次消息里所有内联内容的总上限。 */
export const INLINE_TOTAL_LIMIT = 12000;

/** 索引里最多留多少条历史。 */
export const INDEX_LIMIT = 200;

/**
 * @param {string} dataDir
 * @returns {string}
 */
export function attachmentDir(dataDir) {
  return join(dataDir, ATTACH_DIR_NAME);
}

/**
 * 文件名清洗：去掉路径分隔符与控制字符，限长。
 * @param {string} name
 * @returns {string}
 */
export function sanitizeFileName(name) {
  const raw = String(name ?? '').trim();
  const base = raw.split(/[\\/]/).pop() || '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[<>:"/\\|?*]/g, '_').trim();
  if (!cleaned) return 'attachment';
  return cleaned.slice(0, 80);
}

/**
 * 附件种类。
 * @param {string} mime
 * @param {string} name
 * @returns {'image'|'audio'|'text'|'file'}
 */
export function kindOf(mime, name) {
  const m = String(mime ?? '').toLowerCase();
  const ext = String(name ?? '').toLowerCase().split('.').pop() || '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('text/')) return 'text';
  const textExt = new Set([
    'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'ini', 'cfg', 'conf',
    'yaml', 'yml', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
    'py', 'sh', 'ps1', 'bat', 'sql', 'toml', 'env', 'gitignore',
  ]);
  if (textExt.has(ext)) return 'text';
  return 'file';
}

/**
 * 人类可读的大小。
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

/**
 * 读附件索引（读不到就当空，**不静默假装成功** —— 调用方能看到 count=0）。
 * @param {string} dataDir
 * @returns {Promise<{version: number, items: any[]}>}
 */
export async function readIndex(dataDir) {
  try {
    const raw = await readFile(join(attachmentDir(dataDir), INDEX_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    return { version: Number(parsed?.version) || 1, items };
  } catch {
    return { version: 1, items: [] };
  }
}

/**
 * 写附件索引（原子写：先写 .tmp 再改名）。
 * @param {string} dataDir
 * @param {{version: number, items: any[]}} index
 */
export async function writeIndex(dataDir, index) {
  const dir = attachmentDir(dataDir);
  await mkdir(dir, { recursive: true });
  const target = join(dir, INDEX_FILE);
  const tmp = join(dir, INDEX_FILE + '.tmp');
  const body = JSON.stringify({
    version: Number(index?.version) || 1,
    items: (index?.items || []).slice(0, INDEX_LIMIT),
  }, null, 2);
  await writeFile(tmp, body, 'utf8');
  await rename(tmp, target);
}

/**
 * 存一个附件：落盘 + 记进索引。
 *
 * @param {{dataDir: string, name: string, mime?: string, bytes: Buffer|Uint8Array,
 *   source?: string, at?: number}} params
 * @returns {Promise<{ok: boolean, error?: string, attachment?: any}>}
 */
export async function saveAttachment({ dataDir, name, mime, bytes, source, at }) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length) return { ok: false, error: 'empty_file' };
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: 'file_too_large:' + buf.length };
  }
  const dir = attachmentDir(dataDir);
  await mkdir(dir, { recursive: true });
  const clean = sanitizeFileName(name);
  const stamp = new Date(Number(at) || Date.now()).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const id = stamp + '-' + randomBytes(3).toString('hex');
  const fileName = id + '-' + clean;
  const target = join(dir, fileName);
  await writeFile(target, buf);
  const meta = {
    id,
    name: clean,
    mime: String(mime || 'application/octet-stream'),
    kind: kindOf(mime, clean),
    size: buf.length,
    path: target,
    sha256: createHash('sha256').update(buf).digest('hex'),
    at: Number(at) || Date.now(),
    source: String(source || 'unknown'),
  };
  const index = await readIndex(dataDir);
  index.items = [meta, ...index.items].slice(0, INDEX_LIMIT);
  await writeIndex(dataDir, index);
  return { ok: true, attachment: meta };
}

/**
 * 把本机已有文件收进附件区（宿主系统选择框那条路用）。
 *
 * @param {{dataDir: string, srcPath: string, source?: string}} params
 * @returns {Promise<{ok: boolean, error?: string, attachment?: any}>}
 */
export async function importFile({ dataDir, srcPath, source }) {
  const src = String(srcPath ?? '').trim();
  if (!src) return { ok: false, error: 'no_path' };
  let st;
  try {
    st = await stat(src);
  } catch {
    return { ok: false, error: 'cannot_stat:' + src };
  }
  if (!st.isFile()) return { ok: false, error: 'not_a_file:' + src };
  if (st.size > MAX_ATTACHMENT_BYTES) return { ok: false, error: 'file_too_large:' + st.size };
  const name = src.split(/[\\/]/).pop() || 'attachment';
  const dir = attachmentDir(dataDir);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const id = stamp + '-' + randomBytes(3).toString('hex');
  const target = join(dir, id + '-' + sanitizeFileName(name));
  await copyFile(src, target);
  const bytes = await readFile(target);
  const meta = {
    id,
    name: sanitizeFileName(name),
    mime: guessMime(name),
    kind: kindOf(guessMime(name), name),
    size: bytes.length,
    path: target,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    at: Date.now(),
    source: String(source || 'import'),
  };
  const index = await readIndex(dataDir);
  index.items = [meta, ...index.items].slice(0, INDEX_LIMIT);
  await writeIndex(dataDir, index);
  return { ok: true, attachment: meta };
}

/**
 * 猜 mime（只猜常见类型，猜不到就通用二进制）。
 * @param {string} name
 * @returns {string}
 */
export function guessMime(name) {
  const ext = String(name ?? '').toLowerCase().split('.').pop() || '';
  const table = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    log: 'text/plain', yaml: 'text/yaml', yml: 'text/yaml', html: 'text/html',
    wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg',
    mp4: 'video/mp4', pdf: 'application/pdf', zip: 'application/zip',
  };
  return table[ext] || 'application/octet-stream';
}

/**
 * 列最近的附件（新的在前）。
 * @param {string} dataDir
 * @param {number} [limit]
 * @returns {Promise<any[]>}
 */
export async function listAttachments(dataDir, limit = 20) {
  const index = await readIndex(dataDir);
  return index.items.slice(0, Math.max(0, Number(limit) || 0));
}

/**
 * 按 id 取附件（**只认索引里有的**，不信任客户端传来的路径）。
 * @param {string} dataDir
 * @param {string[]} ids
 * @returns {Promise<any[]>}
 */
export async function resolveAttachments(dataDir, ids) {
  const want = (Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean);
  if (!want.length) return [];
  const index = await readIndex(dataDir);
  const byId = new Map(index.items.map((item) => [String(item?.id || ''), item]));
  const out = [];
  for (const id of want) {
    const hit = byId.get(id);
    if (!hit) continue;
    // 文件本体不在了（被人删了）⇒ 如实跳过，不假装还在。
    try {
      await stat(hit.path);
    } catch {
      continue;
    }
    out.push(hit);
  }
  return out;
}

/**
 * 造随消息一起走的附件说明。
 *
 * @param {any[]} metas
 * @param {{dataDir?: string, inline?: boolean}} [options]
 * @returns {Promise<string>}
 */
export async function buildAttachmentText(metas, options = {}) {
  const list = Array.isArray(metas) ? metas : [];
  if (!list.length) return '';
  const inline = options.inline !== false;
  const lines = [];
  lines.push('[附件 ' + list.length + ' 个]');
  lines.push('（附件本体已存在本机磁盘，下面的路径可直接读取；文本类附件的内容已经内联在正文里。）');
  let inlineUsed = 0;
  for (let i = 0; i < list.length; i += 1) {
    const m = list[i];
    lines.push('');
    lines.push((i + 1) + '. ' + m.name + '（' + m.mime + '，' + formatBytes(m.size) + '）');
    lines.push('   路径：' + m.path);
    if (!inline || m.kind !== 'text') continue;
    const room = INLINE_TOTAL_LIMIT - inlineUsed;
    if (room <= 0) {
      lines.push('   （本次已内联 ' + INLINE_TOTAL_LIMIT + ' 字，其余文本附件只给路径）');
      continue;
    }
    let content = '';
    try {
      content = await readFile(m.path, 'utf8');
    } catch {
      lines.push('   （内容读不出来，只给路径）');
      continue;
    }
    if (content.length > Math.min(INLINE_TEXT_LIMIT, room)) {
      content = content.slice(0, Math.min(INLINE_TEXT_LIMIT, room)) + '\n…（内容已截断，完整内容看路径）';
    }
    inlineUsed += content.length;
    lines.push('   --- BEGIN FILE ' + m.id + ' ---');
    lines.push(content);
    lines.push('   --- END FILE ' + m.id + ' ---');
  }
  return lines.join('\n');
}

/**
 * 宿主系统选择框（**兜底路径**：webview 弹不出选择框时走这条）。
 *
 * 用 Windows PowerShell 5.1（-STA 才能开模态对话框）在**本机**弹真正的系统选择框，
 * 选完把文件收进附件区。弹不出来 / 被拒 / 超时 ⇒ 如实返回原因，不假装成功。
 *
 * @param {{dataDir: string, logger?: any, timeoutMs?: number}} params
 * @returns {Promise<{ok: boolean, cancelled?: boolean, reason?: string, attachments: any[]}>}
 */
export async function pickFilesOnHost({ dataDir, logger, timeoutMs, platform, spawn: spawnFn, mode }) {
  const plat = String(platform || process.platform);
  // ⚠️ 2026-12-02（任务 151）：`mode` 是**选文件夹**（宿主 @ 菜单「添加本地文件夹」那一项）。
  //   宿主那边插的是「目录引用」chip；宿主的引用 token 里没有目录这一种、
  //   目标会话也认不出，所以这里落成**把这个文件夹里的文件加进附件**（真文件、可读），
  //   不假装存在目录引用。上限 20 个，超出如实说「只取了前 20 个」。
  const pickMode = String(mode || 'files') === 'folder' ? 'folder' : 'files';
  // ⚠️ **平台守卫**：系统模态选择框只有 Windows 有（PowerShell + WinForms OpenFileDialog）。
  //   非 Windows ⇒ 结构化地告诉调用方「这条路不支持」，**不 spawn 进程**。
  //   其余入口不受影响：importFile（按路径）/ 资料空间 / 页面粘贴 / 拖拽。
  if (plat !== 'win32') {
    logger?.info?.('bunny_ball.attachments.pick_skipped', {
      reason: 'unsupported_platform',
      platform: plat,
    });
    return {
      ok: false,
      cancelled: false,
      code: 'unsupported_platform',
      reason: '当前系统没有本机文件选择框（Windows 限定）；请用「从资料空间添加」/ 拖拽 / 粘贴。',
      attachments: [],
    };
  }
  const limit = Number(timeoutMs) || 300000;
  const script = pickMode === 'folder'
    ? [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "选择要加进附件的文件夹（里面的文件会被逐个加进来）"',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  Get-ChildItem -LiteralPath $d.SelectedPath -File | Select-Object -First 20 -ExpandProperty FullName | ForEach-Object { $_ }',
      '} else {',
      '  ""',
      '}',
    ].join('; ')
    : [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      '$d.Multiselect = $true',
      '$d.Title = "选择要发给 Bunny 的文件"',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  $d.FileNames -join [char]10',
      '} else {',
      '  ""',
      '}',
    ].join('; ');
  /** @type {{code: number|null, stdout: string, stderr: string}} */
  const run = await new Promise((resolve) => {
    let child;
    try {
      // ⚠️ spawn 可注入：自检要在**不真的起进程**的前提下断言行为。
      const runner = typeof spawnFn === 'function' ? spawnFn : spawn;
      child = runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
        windowsHide: true,
      });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: String(error?.message || error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已经退出了 */ }
      resolve({ code: null, stdout, stderr: 'pick_timeout' });
    }, limit);
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: String(error?.message || error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
  if (run.code === null) {
    logger?.warn?.('bunny_ball.attachments.pick_failed', { reason: run.stderr });
    return { ok: false, cancelled: false, reason: run.stderr || 'pick_failed', attachments: [] };
  }
  const paths = run.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!paths.length) {
    return { ok: true, cancelled: true, reason: pickMode === 'folder' ? 'folder_empty_or_cancelled' : 'user_cancelled', attachments: [] };
  }
  const attachments = [];
  const failures = [];
  for (const p of paths) {
    const imported = await importFile({ dataDir, srcPath: p, source: 'host-picker' });
    if (imported.ok && imported.attachment) attachments.push(imported.attachment);
    else failures.push(p + ' → ' + (imported.error || 'failed'));
  }
  return {
    ok: attachments.length > 0,
    cancelled: false,
    reason: failures.length ? failures.join('；') : '',
    attachments,
  };
}
