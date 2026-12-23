import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { xhsOsPaths } from './xhs-os-store.mjs';

export const DIAGNOSTIC_LEVELS = ['debug', 'info', 'warn', 'error'];
export const DIAGNOSTIC_EVENT_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
export const DIAGNOSTIC_MAX_ENTRIES = 20;
const MAX_LOG_BYTES = 256 * 1024;
const MAX_TAIL = 100;

// 诊断日志只用于定位问题：永远不写凭据、Cookie 或完整响应体，长文本一律截断。
// 所以这里先把常见秘密写法替换掉，再限制每个字段长度；失败原因本身（状态码、错误码、字段路径）保留。
const SECRET_PATTERNS = [
  [/[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]'],
  [/([?&](?:token|access_token|api_key|apikey|key|sig|signature|password)=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/\b(api[_-]?key|access[_-]?token|token|secret|password|authorization|cookie)\b\s*[:=]\s*["']?[^\s"',;]{4,}/gi, '$1=[REDACTED]'],
  // 脱敏堆栈和错误详情里的本机绝对路径（Windows 盘符路径、file:///、POSIX 用户目录），避免暴露宿主机用户名和目录结构。
  [/file:\/\/\/[A-Za-z]:\/[^\s"')]+/gi, '[PATH]'],
  [/\b[A-Za-z]:[\\/][^\s"'():,]+/g, '[PATH]'],
  [/\/(?:Users|home)\/[^\s"'():,/]+(?:\/[^\s"'():,]+)*/g, '[PATH]'],
];

export function redactText(value, limit) {
  let text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text.slice(0, limit);
}

function cleanField(value, limit) {
  return redactText(value, limit).trim();
}

function cleanStatus(value) {
  if (value === undefined || value === null || value === '') return null;
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function cleanDuration(value) {
  if (value === undefined || value === null || value === '') return null;
  const duration = Number(value);
  return Number.isFinite(duration) && duration >= 0 && duration <= 86_400_000 ? Math.round(duration) : null;
}

// 客户端和宿主上报的条目必须先过这里。字段不对直接 400，不落盘，避免日志被塞进无结构内容。
export function normalizeDiagnosticEntry(raw, source = 'server') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_diagnostic');
  const level = typeof raw.level === 'string' ? raw.level : '';
  if (!DIAGNOSTIC_LEVELS.includes(level)) throw new Error('invalid_diagnostic');
  const event = typeof raw.event === 'string' ? raw.event.trim() : '';
  if (!event || event.length > 80 || !DIAGNOSTIC_EVENT_RE.test(event)) throw new Error('invalid_diagnostic');
  const issuesRaw = Array.isArray(raw.issues) ? raw.issues : [];
  if (issuesRaw.length > 12) throw new Error('invalid_diagnostic');
  const issues = issuesRaw.map((issue) => cleanField(issue, 300)).filter(Boolean);
  const entry = {
    ts: typeof raw.ts === 'string' && raw.ts ? raw.ts.slice(0, 40) : new Date().toISOString(),
    source: source === 'client' ? 'client' : 'server',
    level,
    event,
    code: cleanField(raw.code, 100),
    message: cleanField(raw.message, 1000),
    detail: cleanField(raw.detail, 2000),
    stage: cleanField(raw.stage, 80),
    status: cleanStatus(raw.status),
    durationMs: cleanDuration(raw.durationMs),
    provider: cleanField(raw.provider, 100),
    model: cleanField(raw.model, 100),
    requestId: cleanField(raw.requestId, 100),
    caseId: cleanField(raw.caseId, 100),
    issues,
    sample: cleanField(raw.sample, 500),
  };
  if (JSON.stringify(entry).length > 16_000) throw new Error('invalid_diagnostic');
  return entry;
}

export function diagnosticPaths(workspaceRoot) {
  const dir = join(xhsOsPaths(workspaceRoot).root, 'logs');
  return { dir, file: join(dir, 'diagnostics.jsonl'), rotatedFile: join(dir, 'diagnostics.1.jsonl') };
}

function logFileLabel(workspaceRoot) {
  return relative(workspaceRoot, diagnosticPaths(workspaceRoot).file).split('\\').join('/');
}

// 日志按大小轮转一份，避免长期使用后无限增长；轮转失败不影响主流程。
async function rotateIfNeeded(paths) {
  try {
    const info = await stat(paths.file);
    if (info.size >= MAX_LOG_BYTES) await rename(paths.file, paths.rotatedFile);
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error;
  }
}

export async function recordDiagnostic(workspaceRoot, raw, source = 'server') {
  const entry = normalizeDiagnosticEntry(raw, source);
  const paths = diagnosticPaths(workspaceRoot);
  await mkdir(paths.dir, { recursive: true });
  await rotateIfNeeded(paths);
  await appendFile(paths.file, JSON.stringify(entry) + '\n', 'utf8');
  return entry;
}

export async function recordDiagnostics(workspaceRoot, entries, source = 'client') {
  if (!Array.isArray(entries) || !entries.length) throw new Error('invalid_diagnostic');
  if (entries.length > DIAGNOSTIC_MAX_ENTRIES) throw new Error('invalid_diagnostic');
  const normalized = entries.map((entry) => normalizeDiagnosticEntry(entry, source));
  const paths = diagnosticPaths(workspaceRoot);
  await mkdir(paths.dir, { recursive: true });
  await rotateIfNeeded(paths);
  await appendFile(paths.file, normalized.map((entry) => JSON.stringify(entry) + '\n').join(''), 'utf8');
  return normalized;
}

// 读取最近条目：按 level / event 前缀 / code 过滤。日志缺失按空列表处理，不报错。
export async function listDiagnostics(workspaceRoot, query = {}) {
  const tail = Math.min(Math.max(Number(query.tail) || 20, 1), MAX_TAIL);
  const level = typeof query.level === 'string' ? query.level.trim() : '';
  const event = typeof query.event === 'string' ? query.event.trim() : '';
  const code = typeof query.code === 'string' ? query.code.trim() : '';
  const paths = diagnosticPaths(workspaceRoot);
  let text = '';
  try {
    text = await readFile(paths.file, 'utf8');
  } catch (error) {
    if (error && error.code !== 'ENOENT') throw error;
  }
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (level && parsed.level !== level) continue;
    if (event && !String(parsed.event || '').startsWith(event)) continue;
    if (code && parsed.code !== code) continue;
    entries.push(parsed);
  }
  return {
    entries: entries.slice(-tail).reverse(),
    total: entries.length,
    logFile: logFileLabel(workspaceRoot),
    rotatedFile: relative(workspaceRoot, paths.rotatedFile).split('\\').join('/'),
  };
}
