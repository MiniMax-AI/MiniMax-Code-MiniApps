import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { mapConcurrent } from '../lib/concurrency.mjs';
import { assertFileBaseline, readFileBaseline, readTextWithBaseline, validateBaseHash } from '../lib/file-baseline.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { FRONTMATTER_RE, parseFrontmatter, serializeFrontmatter, updateFrontmatter } from '../lib/frontmatter.mjs';
import {
  ITEM_FILE_RE,
  ITEM_ID_RE,
  MATERIAL_CONTENT_LIMIT,
  beijingDate,
  nextSequentialId,
  sanitizeFileName,
} from '../lib/ids.mjs';

export const ITEM_STAGES = ['research', 'outline', 'draft', 'review', 'scheduled', 'published'];
export const WORKSPACE_FILES = ['research.md', 'draft.md', 'publish.md'];
export const VIDEO_FILES = ['video-plan.json', 'render.js'];
export const WRITABLE_WORKSPACE_FILES = [...WORKSPACE_FILES, ...VIDEO_FILES];

export function decorateItem(item) {
  const id = item.item_id;
  return {
    ...item,
    file_path: `10_Items/${item.file}`,
    detail_url: `/items/${id}`,
    workspace_path: `20_Projects/${id}/`,
    workspace_url: `/items/${id}/workspace`,
    routes: {
      detail: `/api/items/${id}`,
      workspace: `/api/items/${id}/workspace`,
      activate: `/api/items/${id}/activate`,
    },
  };
}

export async function readItemFile(itemRoot, file) {
  const text = await readFile(join(itemRoot, file), 'utf8');
  const { data, body } = parseFrontmatter(text);
  return decorateItem({
    ...data,
    file,
    content: body.trim(),
    citation_count: Array.isArray(data.source_refs) ? data.source_refs.length : Number(data.citation_count ?? 0),
  });
}

export async function findItem(itemRoot, itemId) {
  if (!ITEM_ID_RE.test(itemId)) throw new Error('invalid_item_id');
  const entries = await readdir(itemRoot, { withFileTypes: true });
  const matches = entries.filter((entry) => entry.isFile() && entry.name.startsWith(`${itemId}_`) && ITEM_FILE_RE.test(entry.name));
  if (matches.length !== 1) throw new Error(matches.length === 0 ? 'item_not_found' : 'item_ambiguous');
  return readItemFile(itemRoot, matches[0].name);
}

export async function readItems(itemRoot) {
  const entries = await readdir(itemRoot, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && ITEM_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return mapConcurrent(files, (file) => readItemFile(itemRoot, file));
}

export async function ensureWorkspace(projectRoot, itemId, item) {
  if (!ITEM_ID_RE.test(itemId)) throw new Error('invalid_item_id');
  const workspaceDir = join(projectRoot, itemId);
  await mkdir(join(workspaceDir, 'assets'), { recursive: true });
  const defaults = {
    'research.md': `# ${item.title} · 调研\n\n## 来源\n\n${(item.source_refs || []).map((ref) => `- ${ref}`).join('\n')}\n\n## 待核验\n\n- ${item.next_action || '补充证据'}\n`,
    'draft.md': `# ${item.title} · 文案\n\n## 标题候选\n\n1. \n\n## 正文\n\n`,
    'publish.md': `# ${item.title} · 发布与复盘\n\n## 发布前检查\n\n- [ ] 事实与来源\n- [ ] 合规与版权\n- [ ] 标题与封面\n\n## 发布记录\n\n- 链接：\n- 时间：\n`,
  };
  for (const file of WORKSPACE_FILES) {
    const path = join(workspaceDir, file);
    if (!existsSync(path)) await writeFile(path, defaults[file], { encoding: 'utf8', flag: 'wx' });
  }
  return workspaceDir;
}

export async function readWorkspace(projectRoot, itemId) {
  const workspaceDir = join(projectRoot, itemId);
  const files = {};
  const baselines = {};
  const records = await mapConcurrent(
    WRITABLE_WORKSPACE_FILES,
    async (file) => ({ file, record: await readTextWithBaseline(join(workspaceDir, file)) }),
  );
  for (const { file, record } of records) {
    baselines[file] = record.baseline;
    if (record.content !== null) files[file] = record.content;
  }
  return { item_id: itemId, workspace_path: `20_Projects/${itemId}/`, files, baselines };
}

export async function saveWorkspaceFile(projectRoot, itemId, item, file, content, baseHash, baseContent = '') {
  if (!WRITABLE_WORKSPACE_FILES.includes(file)) throw new Error('invalid_workspace_file');
  if (typeof content !== 'string') throw new Error('invalid_content');
  const expectedHash = validateBaseHash(baseHash);
  return withScopedLock(itemLockKey(projectRoot, `${itemId}/workspace/${file}`), async () => {
    const workspaceDir = join(projectRoot, itemId);
    const filePath = join(workspaceDir, file);
    await assertFileBaseline(filePath, expectedHash, {
      target: `20_Projects/${itemId}/${file}`,
      baselineContent: baseContent,
      localContent: content,
    });
    await ensureWorkspace(projectRoot, itemId, item);
    await writeTextAtomic(filePath, content, { sync: true });
    const next = await readFileBaseline(filePath);
    return { saved: file, item_id: itemId, baseHash: next.hash };
  });
}

export async function createConflictCopy(projectRoot, itemId, item, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_content');
  if (!['item-content', 'workspace-file'].includes(input.kind)) throw new Error('invalid_workspace_file');
  if (typeof input.content !== 'string' || input.content.length > 1_000_000) throw new Error('invalid_content');
  const sourceFile = input.kind === 'item-content' ? 'detail.md' : input.file;
  if (!WORKSPACE_FILES.includes(sourceFile)) throw new Error('invalid_workspace_file');
  if (input.sourceHash !== undefined && input.sourceHash !== null) validateBaseHash(input.sourceHash);
  const conflictDir = join(projectRoot, itemId, 'conflicts');
  // 另存为只允许创建冲突副本，不能顺带初始化或重建源工作区文件。
  await mkdir(conflictDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${stamp}-${randomUUID().slice(0, 8)}-${sanitizeFileName(sourceFile)}`;
  const filePath = join(conflictDir, filename);
  await writeTextAtomic(filePath, input.content, { sync: true });
  const next = await readFileBaseline(filePath);
  return {
    path: '20_Projects/' + relative(projectRoot, filePath).split(/[\\/]/).join('/'),
    hash: next.hash,
  };
}

export async function activateItem(itemRoot, projectRoot, itemId) {
  const item = await findItem(itemRoot, itemId);
  if (item.kind !== 'idea') throw new Error('invalid_transition');
  if (item.status === 'active' && item.stage === 'research') {
    await ensureWorkspace(projectRoot, itemId, item);
    return findItem(itemRoot, itemId);
  }
  if (!['inbox', 'someday'].includes(item.status)) throw new Error('invalid_transition');
  await ensureWorkspace(projectRoot, itemId, item);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updated = updateFrontmatter(text, {
    status: 'active',
    stage: 'research',
    workspace: `20_Projects/${itemId}/`,
    updated: new Date().toISOString().slice(0, 10),
  });
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

export async function updateItemStatus(itemRoot, projectRoot, itemId, status) {
  if (!['inbox', 'someday', 'active', 'done', 'dropped', 'archived'].includes(status)) throw new Error('invalid_status');
  const item = await findItem(itemRoot, itemId);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updates = { status, updated: new Date().toISOString().slice(0, 10) };
  if (status === 'active') {
    updates.stage = item.stage || 'research';
    updates.workspace = `20_Projects/${itemId}/`;
    await ensureWorkspace(projectRoot, itemId, item);
  }
  const updated = updateFrontmatter(text, updates);
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

// 手动采纳发现灵感：保留原 ID、收藏和出处，只把归属移到我的灵感。
export async function adoptItem(itemRoot, itemId) {
  const item = await findItem(itemRoot, itemId);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updated = updateFrontmatter(text, { origin: 'personal', adopted: true, updated: beijingDate() });
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

export async function updateItemFeatured(itemRoot, itemId, featured) {
  if (typeof featured !== 'boolean') throw new Error('invalid_featured');
  const item = await findItem(itemRoot, itemId);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updated = updateFrontmatter(text, { featured, updated: new Date().toISOString().slice(0, 10) });
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

export async function updateItemContent(itemRoot, itemId, content, baseHash, baseContent = '') {
  if (typeof content !== 'string' || content.length > 1_000_000) throw new Error('invalid_content');
  const expectedHash = validateBaseHash(baseHash);
  return withScopedLock(itemLockKey(itemRoot, itemId), async () => {
    const item = await findItem(itemRoot, itemId);
    const filePath = join(itemRoot, item.file);
    await assertFileBaseline(filePath, expectedHash, {
      target: `10_Items/${item.file}`,
      baselineContent: baseContent,
      localContent: content,
    });
    const text = await readFile(filePath, 'utf8');
    const withDate = updateFrontmatter(text, { updated: new Date().toISOString().slice(0, 10) });
    const match = withDate.match(FRONTMATTER_RE);
    if (!match) throw new Error('missing_frontmatter');
    const front = withDate.slice(0, match[0].length);
    const updated = `${front}${front.endsWith('\n') ? '' : '\n'}${content}`;
    await writeTextAtomic(filePath, updated, { sync: true });
    const next = await readFileBaseline(filePath);
    return { item: await findItem(itemRoot, itemId), baseHash: next.hash };
  });
}

export async function updateItemStage(itemRoot, projectRoot, itemId, stage) {
  if (!ITEM_STAGES.includes(stage)) throw new Error('invalid_stage');
  const item = await findItem(itemRoot, itemId);
  if (item.status === 'active') await ensureWorkspace(projectRoot, itemId, item);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updated = updateFrontmatter(text, { stage, updated: beijingDate() });
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

export async function updateItemFormat(itemRoot, projectRoot, itemId, contentFormat) {
  if (!['article', 'video'].includes(contentFormat)) throw new Error('invalid_content_format');
  const item = await findItem(itemRoot, itemId);
  if (item.status === 'active') await ensureWorkspace(projectRoot, itemId, item);
  const filePath = join(itemRoot, item.file);
  const text = await readFile(filePath, 'utf8');
  const updated = updateFrontmatter(text, { content_format: contentFormat, updated: beijingDate() });
  await writeTextAtomic(filePath, updated);
  return findItem(itemRoot, itemId);
}

function inspirationTitleFromContent(content, fallback) {
  const heading = String(content || '').match(/^\s*#\s+(.+?)\s*#*\s*$/m);
  if (heading && heading[1].trim()) return heading[1].trim().slice(0, 200);
  const firstLine = String(content || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return (firstLine || fallback || '未命名灵感').replace(/^[-*+]\s+/, '').slice(0, 200);
}

function inspirationSummaryFromContent(content) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n');
  const paragraph = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (paragraph.length) break;
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed) || /^```/.test(trimmed)) continue;
    paragraph.push(trimmed.replace(/^[-*+]\s+/, '').replace(/[*_`>]/g, ''));
  }
  return paragraph.join(' ').slice(0, 300);
}

export async function createInspiration(itemRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_inspiration');
  if (!['file', 'link', 'text'].includes(input.source_type)) throw new Error('invalid_inspiration');
  if (input.content !== undefined && (typeof input.content !== 'string' || input.content.length > MATERIAL_CONTENT_LIMIT)) throw new Error('invalid_inspiration');
  let sourceRef = '';
  let fallbackTitle = '未命名灵感';
  const content = String(input.content || '');
  if (input.source_type === 'file') {
    if (typeof input.source_name !== 'string' || !input.source_name.trim()) throw new Error('invalid_inspiration');
    sourceRef = input.source_name.trim();
    fallbackTitle = sourceRef.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || fallbackTitle;
  } else if (input.source_type === 'link') {
    if (typeof input.url !== 'string' || !input.url.trim()) throw new Error('invalid_url');
    let parsed;
    try { parsed = new URL(input.url.trim()); } catch { throw new Error('invalid_url'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid_url');
    sourceRef = input.url.trim();
    fallbackTitle = parsed.hostname || '链接灵感';
  } else {
    sourceRef = `text:${createHash('sha256').update(content).digest('hex')}`;
  }
  const requestedTitle = typeof input.title === 'string' ? input.title.trim() : '';
  const title = requestedTitle || inspirationTitleFromContent(content, fallbackTitle);
  if (!title) throw new Error('invalid_title');
  const sourceHash = createHash('sha256').update(`${input.source_type}:${sourceRef}:${content}`).digest('hex');
  await mkdir(itemRoot, { recursive: true });
  const existing = (await readItems(itemRoot)).find((item) => item.source_hash === sourceHash);
  if (existing) return { item: existing, duplicate: true };
  const today = beijingDate();
  const itemId = await nextSequentialId(itemRoot, 'XHS', today);
  const summary = inspirationSummaryFromContent(content) || '从拖入内容创建的灵感，点击编辑补充说明。';
  const body = content.trim() ? content : `# ${title}\n\n${summary}`;
  const data = {
    item_id: itemId,
    kind: 'idea',
    title,
    status: 'inbox',
    stage: '',
    featured: false,
    origin: 'personal',
    adopted: false,
    summary,
    source_type: input.source_type,
    source_ref: sourceRef,
    source_refs: [sourceRef],
    source_hash: sourceHash,
    next_action: '选择一个观点，开始写作',
    created: today,
    updated: today,
    workspace: '',
  };
  await writeTextAtomic(join(itemRoot, `${itemId}_${sanitizeFileName(title)}.md`), serializeFrontmatter(data, body));
  return { item: await findItem(itemRoot, itemId), duplicate: false };
}
