import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

const MAX_CHANGELOG_BYTES = 1024 * 1024;
const MAX_ITEMS = 800;

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function stripInlineMarkdown(text) {
  return String(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function makeTitle(clean) {
  let head = clean.split(/[。；;\n]/)[0].trim();
  if (head.length < 8) head = clean;
  if (head.length > 64) head = head.slice(0, 63).trimEnd() + '…';
  return head || '未命名更新';
}

function isNoChangeText(clean) {
  const compact = clean.replace(/\s+/g, '');
  if (/^(无|暂无|没有|none|n\/a|na|—|-)[。.]?$/i.test(compact)) return true;
  if (/^无[（(].*[）)][。.]?$/.test(compact)) return true;
  return false;
}

function mapSection(name) {
  const text = String(name).trim();
  if (/修复|修正|缺陷|问题|fixed|fixes|bug|hotfix/i.test(text)) return 'fix';
  if (/新增|新功能|新特性|添加|added|feature|feat|new/i.test(text)) return 'feature';
  return 'improve';
}

function parseReleaseHeader(raw) {
  const text = String(raw).trim();
  let match = text.match(/^\[?v?([0-9]+(?:\.[0-9A-Za-z]+)+(?:[-+][0-9A-Za-z.-]+)?)\]?\s*[-–—|·:]\s*(\d{4}-\d{2}-\d{2})$/);
  if (match && isValidDate(match[2])) return { version: match[1], date: match[2] };
  match = text.match(/^\[?v?([0-9]+(?:\.[0-9A-Za-z]+)+(?:[-+][0-9A-Za-z.-]+)?)\]?\s*[（(]\s*(\d{4}-\d{2}-\d{2})\s*[）)]$/);
  if (match && isValidDate(match[2])) return { version: match[1], date: match[2] };
  match = text.match(/^\[v?([0-9]+(?:\.[0-9A-Za-z]+)+)\]\s+(\d{4}-\d{2}-\d{2})$/);
  if (match && isValidDate(match[2])) return { version: match[1], date: match[2] };
  match = text.match(/^(\d{4}-\d{2}-\d{2})(?:\s*[·\-–—|:]\s*.+)?$/);
  if (match && isValidDate(match[1])) return { version: '', date: match[1] };
  return null;
}

export function stableHash(parts) {
  return createHash('sha1').update(parts.map((part) => String(part ?? '')).join('\n'), 'utf8').digest('hex');
}

export function parseChangelog(text) {
  if (typeof text !== 'string') return [];
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const items = [];
  let release = null;
  let sectionType = null;
  let current = null;

  const flush = () => {
    if (!current) return;
    const item = current;
    current = null;
    const rawDetail = item.lines.join('\n').trim();
    if (!rawDetail) return;
    const detail = rawDetail
      .split('\n')
      .map((line) => stripInlineMarkdown(line))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!detail || isNoChangeText(detail)) return;
    const title = makeTitle(detail);
    const sourceKey = 'cl_' + stableHash([release.version, release.date, item.type, title, detail]).slice(0, 24);
    items.push({
      date: release.date,
      version: release.version,
      type: item.type,
      title,
      detail,
      sourceKey,
    });
  };

  for (const rawLine of lines) {
    if (items.length >= MAX_ITEMS) break;
    const line = rawLine.replace(/\s+$/, '');
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      flush();
      const header = parseReleaseHeader(h2[1]);
      if (header) {
        release = header;
        sectionType = null;
      } else {
        release = null;
        sectionType = null;
      }
      continue;
    }
    if (!release) continue;
    const heading = line.match(/^#{3,6}\s+(.+?)\s*$/);
    if (heading) {
      flush();
      sectionType = mapSection(heading[1]);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      flush();
      const value = bullet[1].trim();
      if (value) current = { type: sectionType ?? 'improve', lines: [value] };
      continue;
    }
    if (/^\s*(?:>|\|)/.test(line)) {
      continue;
    }
    const trimmed = line.trim();
    if (current && trimmed) {
      current.lines.push(trimmed);
    }
  }
  flush();
  return items;
}

export async function scanProjectChangelog(project) {
  const folder = typeof project?.folder === 'string' ? project.folder.trim() : '';
  const requestedFile =
    typeof project?.changelogFile === 'string' && project.changelogFile.trim()
      ? project.changelogFile.trim()
      : 'CHANGELOG.md';
  if (!folder) {
    return { status: 'unconfigured', file: requestedFile, message: '未配置项目目录' };
  }
  if (!isAbsolute(folder)) {
    return { status: 'error', file: requestedFile, message: '项目目录不是绝对路径' };
  }
  const root = resolve(folder);
  const target = resolve(root, requestedFile);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return { status: 'error', file: requestedFile, message: '变更日志必须位于项目目录内' };
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) {
      return { status: 'error', file: requestedFile, message: '变更日志路径不是文件' };
    }
    if (info.size > MAX_CHANGELOG_BYTES) {
      return { status: 'error', file: requestedFile, message: '变更日志超过 1 MB，已跳过' };
    }
    const text = await readFile(target, 'utf8');
    const items = parseChangelog(text);
    return { status: 'ok', file: requestedFile, count: items.length, items };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      let folderExists = true;
      try {
        const info = await stat(root);
        folderExists = info.isDirectory();
      } catch {
        folderExists = false;
      }
      if (!folderExists) {
        return { status: 'missing_folder', file: requestedFile, message: '项目目录不存在' };
      }
      return { status: 'missing', file: requestedFile, message: '未找到变更日志文件' };
    }
    if (error && (error.code === 'EACCES' || error.code === 'EPERM')) {
      return { status: 'error', file: requestedFile, message: '没有读取变更日志的权限' };
    }
    return { status: 'error', file: requestedFile, message: '读取变更日志失败' };
  }
}

export { isValidDate, MAX_ITEMS };
