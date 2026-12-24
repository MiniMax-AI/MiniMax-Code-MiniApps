import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { mapConcurrent } from '../lib/concurrency.mjs';
import { FRONTMATTER_RE, parseFrontmatter, serializeFrontmatter, updateFrontmatter } from '../lib/frontmatter.mjs';
import {
  MATERIAL_CONTENT_LIMIT,
  MATERIAL_FILE_RE,
  MATERIAL_ID_RE,
  beijingDate,
  nextSequentialId,
  sanitizeFileName,
} from '../lib/ids.mjs';
import { canonicalLinkKey } from '../lib/link-key.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { findItem, readItems } from './items.mjs';
import { writeIdeaVersionSnapshot } from './history.mjs';
import { IMAGE_MAX_BYTES, MEDIA_MAX_BYTES, assetExtFor, clipUrl, fetchBinary } from './clip.mjs';
import { resolveItemProvenance } from './provenance.mjs';

// 内容类型与来源分开保存：来源是可手改的文本，类型是固定枚举。
export const MATERIAL_CONTENT_TYPES = ['article', 'video', 'pdf', 'image', 'audio', 'text', 'link', 'other'];
export const MATERIAL_FLAG_FIELDS = ['favorite', 'archived'];
export const MATERIAL_META_FIELDS = ['source', 'content_type'];
export const MATERIAL_SOURCE_LIMIT = 200;
export const MATERIAL_BODY_STATUSES = ['pending', 'link_only', 'local', 'failed'];
export const MATERIAL_EXCERPT_LIMIT = 20_000;
// 出处解析只需要 frontmatter，默认只读文件开头这么多字节。
const MATERIAL_HEAD_BYTES = 16_384;

function defaultContentType(sourceType) {
  return sourceType === 'link' ? 'link' : 'text';
}

// 正文状态：待处理、仅有链接、本地可读、获取失败。旧素材没有该字段时按现有正文判断。
function defaultBodyStatus(data, content) {
  if (MATERIAL_BODY_STATUSES.includes(data.body_status)) return data.body_status;
  if (data.source_type !== 'link') return 'local';
  const rest = String(content || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,6}\s+/.test(line) && !/^https?:\/\/\S+$/.test(line))
    .join(' ')
    .trim();
  return rest ? 'local' : 'link_only';
}

// 旧素材没有来源、内容类型和收藏/归档字段。读取时补默认值，不改写原文件。
export function normalizeMaterial(data, file, content) {
  const sourceType = data.source_type === 'link' ? 'link' : 'file';
  const sourceName = typeof data.source_name === 'string' ? data.source_name.trim() : '';
  return {
    ...data,
    file,
    file_path: `15_Materials/${file}`,
    content,
    source: typeof data.source === 'string' && data.source.trim() ? data.source.trim() : sourceName,
    content_type: MATERIAL_CONTENT_TYPES.includes(data.content_type) ? data.content_type : defaultContentType(sourceType),
    favorite: data.favorite === true,
    archived: data.archived === true,
    // 旧素材没有规范链接键时按来源引用现算，保证旧链接也能被复用。
    link_key: sourceType === 'link' ? (typeof data.link_key === 'string' && data.link_key ? data.link_key : canonicalLinkKey(data.source_ref)) : '',
    body_status: defaultBodyStatus(data, content),
    body_source: typeof data.body_source === 'string' ? data.body_source : '',
    body_updated: typeof data.body_updated === 'string' ? data.body_updated : '',
    cover_asset: typeof data.cover_asset === 'string' ? data.cover_asset : '',
    cover_url: typeof data.cover_url === 'string' ? data.cover_url : '',
    media_kind: ['video', 'pdf'].includes(data.media_kind) ? data.media_kind : '',
    media_url: typeof data.media_url === 'string' ? data.media_url : '',
    media_asset: typeof data.media_asset === 'string' ? data.media_asset : '',
    media_status: typeof data.media_status === 'string' ? data.media_status : '',
    citation_count: Array.isArray(data.source_refs) ? data.source_refs.length : Number(data.citation_count ?? 0),
  };
}

export async function readMaterialFile(materialRoot, file) {
  const text = await readFile(join(materialRoot, file), 'utf8');
  const { data, body } = parseFrontmatter(text);
  return normalizeMaterial(data, file, body.trim());
}

async function listMaterialFiles(materialRoot) {
  let entries;
  try {
    entries = await readdir(materialRoot, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && MATERIAL_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export async function readMaterials(materialRoot) {
  const files = await listMaterialFiles(materialRoot);
  return mapConcurrent(files, (file) => readMaterialFile(materialRoot, file));
}

// 只取 frontmatter 的轻量索引，供出处解析和链接查重使用，不读正文。
export async function readMaterialIndex(materialRoot) {
  const files = await listMaterialFiles(materialRoot);
  return mapConcurrent(files, async (file) => {
    const filePath = join(materialRoot, file);
    const handle = await open(filePath, 'r');
    let head = '';
    try {
      const buffer = Buffer.alloc(MATERIAL_HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, MATERIAL_HEAD_BYTES, 0);
      head = buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
    // frontmatter 超出开头窗口或文件没有 frontmatter 时，退回读全文。
    const text = FRONTMATTER_RE.test(head) ? head : await readFile(filePath, 'utf8');
    return normalizeMaterial(parseFrontmatter(text).data, file, '');
  });
}

// 归档只改变列表可见性，素材文件仍按 ID 可读，所以详情和历史引用不受影响。
export async function resolveMaterialFile(materialRoot, materialId) {
  const matches = await listMaterialFilesById(materialRoot, materialId);
  if (matches.length !== 1) throw new Error(matches.length === 0 ? 'material_not_found' : 'material_ambiguous');
  return matches[0].name;
}

async function listMaterialFilesById(materialRoot, materialId) {
  if (!MATERIAL_ID_RE.test(materialId)) throw new Error('invalid_material_id');
  let entries;
  try {
    entries = await readdir(materialRoot, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error('material_not_found');
    throw error;
  }
  return entries.filter((entry) => entry.isFile() && entry.name.startsWith(`${materialId}_`) && MATERIAL_FILE_RE.test(entry.name));
}

export async function findMaterial(materialRoot, materialId) {
  return readMaterialFile(materialRoot, await resolveMaterialFile(materialRoot, materialId));
}

export async function findMaterialByLink(materialRoot, url) {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return null;
  const key = canonicalLinkKey(raw);
  // 先用轻量 frontmatter 索引定位，命中后再读取该条完整正文，避免大素材库全量读盘。
  const index = await readMaterialIndex(materialRoot);
  const matched = index.find((material) => material.source_type === 'link'
    && (material.source_ref === raw || (key && material.link_key === key)));
  if (!matched) return null;
  return readMaterialFile(materialRoot, matched.file);
}

const MATERIAL_ASSET_CONTENT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg',
};

function materialAssetDir(materialRoot, materialId) {
  return join(materialRoot, 'assets', materialId);
}

function materialAssetPath(materialId, filename) {
  return '/api/materials/' + materialId + '/assets/' + filename;
}

async function nextImageNumber(assetDir) {
  let names = [];
  try {
    names = await readdir(assetDir);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }
  let max = 0;
  for (const name of names) {
    const match = name.match(/^img-(\d+)\./);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

// 把正文里的远程图片逐张下载到本地并改写引用。失败的图片保持远程地址，不阻断其他图片。
async function localizeRemoteImages(materialRoot, materialId, markdown) {
  const pattern = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
  const urls = [];
  for (const match of String(markdown || '').matchAll(pattern)) {
    if (!urls.includes(match[2])) urls.push(match[2]);
  }
  if (!urls.length) return { markdown: String(markdown || ''), downloaded: 0, failed: 0 };
  const assetDir = materialAssetDir(materialRoot, materialId);
  await mkdir(assetDir, { recursive: true });
  let next = await nextImageNumber(assetDir);
  const replacements = new Map();
  let downloaded = 0;
  let failed = 0;
  for (const url of urls) {
    try {
      const { buffer, contentType } = await fetchBinary(url, { maxBytes: IMAGE_MAX_BYTES, contentTypes: ['image/'] });
      const filename = 'img-' + String(next).padStart(3, '0') + assetExtFor(url, contentType, '.img');
      next += 1;
      await writeTextAtomic(join(assetDir, filename), buffer);
      replacements.set(url, materialAssetPath(materialId, filename));
      downloaded += 1;
    } catch {
      failed += 1;
    }
  }
  let result = String(markdown || '');
  for (const [url, localPath] of replacements) result = result.split('](' + url + ')').join('](' + localPath + ')');
  return { markdown: result, downloaded, failed };
}

async function localizeCover(materialRoot, materialId, coverUrl) {
  if (!coverUrl) return '';
  try {
    const { buffer, contentType } = await fetchBinary(coverUrl, { maxBytes: IMAGE_MAX_BYTES, contentTypes: ['image/'] });
    const filename = 'cover' + assetExtFor(coverUrl, contentType, '.img');
    const assetDir = materialAssetDir(materialRoot, materialId);
    await mkdir(assetDir, { recursive: true });
    await writeTextAtomic(join(assetDir, filename), buffer);
    return materialAssetPath(materialId, filename);
  } catch {
    return '';
  }
}

// 媒体只在剪藏时识别（视频在页内、PDF 链接）；直接保存的 .pdf 链接也能识别。只存地址，不下载。
function mediaFieldsFromClip(sourceRef, clip) {
  const media = clip && clip.ok ? clip.media : null;
  if (media && media.videoUrl) return { media_kind: 'video', media_url: media.videoUrl };
  if (media && media.pdfUrl) return { media_kind: 'pdf', media_url: media.pdfUrl };
  if (/\.pdf($|[?#])/i.test(String(sourceRef || ''))) return { media_kind: 'pdf', media_url: String(sourceRef || '') };
  return { media_kind: '', media_url: '' };
}

export async function createMaterialResult(materialRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_material');
  if (!['file', 'link'].includes(input.source_type)) throw new Error('invalid_source_type');
  if (input.title !== undefined && typeof input.title !== 'string') throw new Error('invalid_title');
  const requestedTitle = typeof input.title === 'string' ? input.title.trim() : '';
  let sourceName;
  let sourceRef;
  let fallbackTitle;
  let body;

  if (input.source_type === 'file') {
    if (typeof input.source_name !== 'string' || !input.source_name.trim()) throw new Error('invalid_material');
    if (typeof input.content !== 'string' || input.content.length === 0 || input.content.length > MATERIAL_CONTENT_LIMIT) throw new Error('invalid_material');
    sourceName = input.source_name.trim();
    sourceRef = sourceName;
    fallbackTitle = sourceName.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未命名素材';
    body = input.content;
  } else {
    if (typeof input.url !== 'string' || !input.url.trim()) throw new Error('invalid_url');
    const url = input.url.trim();
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('invalid_url');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid_url');
    if (input.source_name !== undefined && typeof input.source_name !== 'string') throw new Error('invalid_material');
    if (input.content !== undefined && (typeof input.content !== 'string' || input.content.length > MATERIAL_CONTENT_LIMIT)) throw new Error('invalid_material');
    sourceName = typeof input.source_name === 'string' && input.source_name.trim() ? input.source_name.trim() : parsed.hostname;
    sourceRef = url;
    fallbackTitle = parsed.hostname || '未命名链接';
    body = `# ${requestedTitle || fallbackTitle}\n\n${url}\n\n${input.content ?? ''}`;
  }

  let title = requestedTitle || fallbackTitle;
  // 同一链接先按规范链接键复用：已有素材不重新保存，也不改写正文和附件，更不再次请求来源。
  if (input.source_type === 'link') {
    const byLink = await findMaterialByLink(materialRoot, input.url);
    if (byLink) return { item: byLink, duplicate: true, clip: null };
  }
  // 内容去重只看收集通道、来源引用和正文，新增的来源/类型字段不参与，避免旧素材被判为不同。
  const sourceHash = createHash('sha256').update(`${input.source_type}:${sourceRef}:${body}`).digest('hex');
  const existing = (await readMaterials(materialRoot)).find((item) => item.source_hash === sourceHash);
  if (existing) return { item: existing, duplicate: true, clip: null };

  // 新链接默认尝试剪藏正文到本地。clip: false 时不发请求，只保存链接和摘录。
  // 剪藏失败不回滚保存：保留链接条目，正文状态记为失败，阅读页可重试。
  let clip = null;
  let bodyStatus = '';
  let bodySource = '';
  let coverAsset = '';
  let coverUrl = '';
  let mediaKind = '';
  let mediaUrl = '';
  if (input.source_type === 'link') {
    const hasNote = typeof input.content === 'string' && input.content.trim().length > 0;
    bodyStatus = hasNote ? 'local' : 'link_only';
    bodySource = 'note';
    if (input.clip !== false) {
      clip = await clipUrl(input.url);
      if (clip.ok && clip.markdown.length <= MATERIAL_CONTENT_LIMIT) {
        body = clip.markdown;
        bodyStatus = 'local';
        bodySource = 'clip';
        if (!requestedTitle && clip.title) title = clip.title;
      } else if (!hasNote) {
        bodyStatus = 'failed';
        bodySource = 'clip';
      }
    }
  }
  const today = beijingDate();
  const itemId = await nextSequentialId(materialRoot, 'MAT', today);
  // 剪藏成功后把配图和封面下载到本地并改写引用；下载不到的保持远程地址，可在阅读页补齐。
  if (input.source_type === 'link' && clip?.ok) {
    const localized = await localizeRemoteImages(materialRoot, itemId, body);
    body = localized.markdown;
    coverUrl = clip.media?.coverUrl || '';
    if (coverUrl) coverAsset = await localizeCover(materialRoot, itemId, coverUrl);
  }
  if (input.source_type === 'link') {
    const detected = mediaFieldsFromClip(sourceRef, clip);
    mediaKind = detected.media_kind;
    mediaUrl = detected.media_url;
  }
  const file = `${itemId}_${sanitizeFileName(title)}.md`;
  const data = {
    item_id: itemId,
    kind: 'material',
    title,
    status: 'inbox',
    source_type: input.source_type,
    source_name: sourceName,
    source_ref: sourceRef,
    source_refs: [sourceRef],
    source: sourceName,
    content_type: defaultContentType(input.source_type),
    favorite: false,
    archived: false,
    source_hash: sourceHash,
    link_key: input.source_type === 'link' ? canonicalLinkKey(sourceRef) : '',
    body_status: bodyStatus || defaultBodyStatus({ source_type: input.source_type }, body),
    body_source: bodySource || (input.source_type === 'link' ? 'note' : 'file'),
    body_updated: today,
    cover_asset: coverAsset,
    cover_url: coverUrl,
    media_kind: mediaKind,
    media_url: mediaUrl,
    media_asset: '',
    media_status: mediaKind ? 'remote' : '',
    created: today,
    updated: today,
  };
  await mkdir(materialRoot, { recursive: true });
  await writeTextAtomic(join(materialRoot, file), serializeFrontmatter(data, body));
  return { item: await findMaterial(materialRoot, itemId), duplicate: false, clip };
}

export async function createMaterial(materialRoot, input) {
  return (await createMaterialResult(materialRoot, input)).item;
}

function ideaTitleFromText(text, fallback) {
  const firstLine = String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
  const title = firstLine.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '').slice(0, 200);
  return title || fallback;
}

// 新建一条关联到素材的个人灵感。素材引用和原文摘录都不写进这里。
async function createLinkedIdea(itemRoot, material, text, title, requestId) {
  const today = beijingDate();
  const itemId = await nextSequentialId(itemRoot, 'XHS', today);
  const finalTitle = title || ideaTitleFromText(text, '链接想法');
  const sourceRef = material.file_path;
  const data = {
    item_id: itemId,
    kind: 'idea',
    title: finalTitle,
    status: 'inbox',
    stage: '',
    featured: false,
    origin: 'personal',
    adopted: false,
    summary: text,
    version: 1,
    capture_request_id: requestId,
    source_type: 'material',
    source_ref: sourceRef,
    source_refs: [sourceRef],
    material_ids: [material.item_id],
    next_action: '把想法展开成写作提纲',
    created: today,
    updated: today,
    workspace: '',
  };
  await mkdir(itemRoot, { recursive: true });
  await writeTextAtomic(join(itemRoot, `${itemId}_${sanitizeFileName(finalTitle)}.md`), serializeFrontmatter(data, `# ${finalTitle}\n\n${text}`));
  return findItem(itemRoot, itemId);
}

// 为已有灵感保存新版本：先把当前版本写入历史快照，再更新原件。素材关联不变。
async function saveIdeaVersion(workspaceRoot, itemRoot, item, text, title, requestId) {
  const currentVersion = Number.isInteger(item.version) && item.version > 0 ? item.version : 1;
  await writeIdeaVersionSnapshot(workspaceRoot, {
    idea_id: item.item_id,
    version: currentVersion,
    saved_at: new Date().toISOString(),
    title: item.title,
    summary: typeof item.summary === 'string' ? item.summary : '',
    content: typeof item.content === 'string' ? item.content : '',
    capture_request_id: typeof item.capture_request_id === 'string' ? item.capture_request_id : '',
  });
  const finalTitle = title || item.title;
  const filePath = join(itemRoot, item.file);
  const raw = await readFile(filePath, 'utf8');
  const withFront = updateFrontmatter(raw, {
    title: finalTitle,
    summary: text,
    version: currentVersion + 1,
    capture_request_id: requestId,
    updated: beijingDate(),
  });
  const match = withFront.match(FRONTMATTER_RE);
  if (!match) throw new Error('missing_frontmatter');
  const front = withFront.slice(0, match[0].length);
  await writeTextAtomic(filePath, `${front}${front.endsWith('\n') ? '' : '\n'}# ${finalTitle}\n\n${text}`);
  return findItem(itemRoot, item.item_id);
}

// 收集入口。链接已有素材时复用，不重新保存；附带的想法按已关联个人灵感数分 0、1、多条三支。
// 同一 requestId 的重放直接返回第一次结果，不再新增版本或灵感。
export async function captureMaterial(materialRoot, itemRoot, workspaceRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_material');
  const requestId = input.requestId === undefined ? '' : input.requestId;
  if (typeof requestId !== 'string' || (requestId && !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))) throw new Error('invalid_request_id');
  let ideaText = '';
  let ideaTitle = '';
  if (input.idea !== undefined && input.idea !== null) {
    if (typeof input.idea !== 'object' || Array.isArray(input.idea)) throw new Error('invalid_inspiration');
    if (typeof input.idea.content !== 'string') throw new Error('invalid_inspiration');
    ideaText = input.idea.content.trim();
    if (!ideaText || ideaText.length > MATERIAL_CONTENT_LIMIT) throw new Error('invalid_inspiration');
    if (input.idea.title !== undefined && typeof input.idea.title !== 'string') throw new Error('invalid_title');
    ideaTitle = typeof input.idea.title === 'string' ? input.idea.title.trim().slice(0, 200) : '';
  }

  return withScopedLock(itemLockKey(materialRoot, '__capture__'), async () => {
    const items = await readItems(itemRoot);
    if (requestId) {
      const replay = items.find((item) => item.capture_request_id === requestId);
      if (replay) {
        const index = await readMaterialIndex(materialRoot);
        const linkedId = Array.isArray(replay.material_ids) ? replay.material_ids[0] : '';
        const material = linkedId ? await findMaterial(materialRoot, linkedId).catch(() => null) : null;
        return { item: material, duplicate: true, idea: replay, ideaAction: 'replayed', requestId, clip: null };
      }
    }
    const { item: material, duplicate, clip } = await createMaterialResult(materialRoot, input);
    if (!ideaText) return { item: material, duplicate, idea: null, ideaAction: 'none', requestId, clip };

    const index = await readMaterialIndex(materialRoot);
    const linked = items.filter((item) => item.kind === 'idea'
      && resolveItemProvenance(item, index).some((entry) => entry.status === 'resolved' && entry.material_id === material.item_id));
    if (linked.length === 1) {
      const idea = await saveIdeaVersion(workspaceRoot, itemRoot, linked[0], ideaText, ideaTitle, requestId);
      return { item: material, duplicate, idea, ideaAction: 'versioned', requestId, clip };
    }
    const idea = await createLinkedIdea(itemRoot, material, ideaText, ideaTitle, requestId);
    return { item: material, duplicate, idea, ideaAction: 'created', requestId, clip };
  });
}

// 只接受允许的字段。请求体必须是非空普通对象，未知字段和错误类型一律拒绝。
function readAllowedFields(input, allowedFields, errorCode) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(errorCode);
  const keys = Object.keys(input);
  if (!keys.length) throw new Error(errorCode);
  for (const key of keys) {
    if (!allowedFields.includes(key)) throw new Error(errorCode);
  }
  return keys;
}

// 同一素材的写入在项目作用域锁内串行执行：锁内重新读文件，再原子替换。
async function patchMaterial(materialRoot, materialId, updates) {
  return withScopedLock(itemLockKey(materialRoot, materialId), async () => {
    const file = await resolveMaterialFile(materialRoot, materialId);
    const filePath = join(materialRoot, file);
    const text = await readFile(filePath, 'utf8');
    const updated = updateFrontmatter(text, { ...updates, updated: beijingDate() });
    await writeTextAtomic(filePath, updated);
    return readMaterialFile(materialRoot, file);
  });
}

export async function updateMaterialFlags(materialRoot, materialId, input) {
  const keys = readAllowedFields(input, MATERIAL_FLAG_FIELDS, 'invalid_material_flags');
  const updates = {};
  for (const key of keys) {
    if (typeof input[key] !== 'boolean') throw new Error('invalid_material_flags');
    updates[key] = input[key];
  }
  return patchMaterial(materialRoot, materialId, updates);
}

export async function updateMaterialMeta(materialRoot, materialId, input) {
  const keys = readAllowedFields(input, MATERIAL_META_FIELDS, 'invalid_material_meta');
  const updates = {};
  for (const key of keys) {
    if (key === 'source') {
      const source = typeof input.source === 'string' ? input.source.trim() : '';
      if (!source || source.length > MATERIAL_SOURCE_LIMIT) throw new Error('invalid_material_meta');
      updates.source = source;
    } else {
      if (!MATERIAL_CONTENT_TYPES.includes(input.content_type)) throw new Error('invalid_material_meta');
      updates.content_type = input.content_type;
    }
  }
  return patchMaterial(materialRoot, materialId, updates);
}

// 导入本地剪藏的 Markdown 正文。已有正文时必须显式 replace，避免覆盖可用内容。
// 配图保持原文写法，不下载；本版不发起任何外部请求。
export async function importMaterialBody(materialRoot, materialId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_body');
  if (input.format !== undefined && input.format !== 'markdown') throw new Error('invalid_body');
  if (typeof input.content !== 'string') throw new Error('invalid_body');
  if (input.replace !== undefined && typeof input.replace !== 'boolean') throw new Error('invalid_body');
  const content = input.content.replace(/\r\n?/g, '\n').trim();
  if (!content || content.length > MATERIAL_CONTENT_LIMIT) throw new Error('invalid_body');
  return withScopedLock(itemLockKey(materialRoot, materialId), async () => {
    const file = await resolveMaterialFile(materialRoot, materialId);
    const filePath = join(materialRoot, file);
    const text = await readFile(filePath, 'utf8');
    const current = parseFrontmatter(text);
    if (defaultBodyStatus(current.data, current.body.trim()) === 'local' && input.replace !== true) throw new Error('body_already_local');
    const today = beijingDate();
    const withFront = updateFrontmatter(text, { body_status: 'local', body_source: 'import', body_updated: today, updated: today });
    const match = withFront.match(FRONTMATTER_RE);
    if (!match) throw new Error('missing_frontmatter');
    const front = withFront.slice(0, match[0].length);
    await writeTextAtomic(filePath, `${front}${front.endsWith('\n') ? '' : '\n'}${content}\n`);
    return readMaterialFile(materialRoot, file);
  });
}

// 对已有链接素材重试剪藏。已有正文时不重新请求，也不覆盖。
export async function clipMaterialBody(materialRoot, materialId) {
  return withScopedLock(itemLockKey(materialRoot, materialId), async () => {
    const file = await resolveMaterialFile(materialRoot, materialId);
    const filePath = join(materialRoot, file);
    const text = await readFile(filePath, 'utf8');
    const current = parseFrontmatter(text);
    if (current.data.source_type !== 'link') throw new Error('invalid_clip_target');
    const status = defaultBodyStatus(current.data, current.body.trim());
    if (status === 'local') {
      return {
        item: await readMaterialFile(materialRoot, file),
        clip: { ok: false, error: 'clip_already_local', message: '已有正文，未重新剪藏。' },
      };
    }
    const clip = await clipUrl(current.data.source_ref);
    const today = beijingDate();
    if (clip.ok && clip.markdown.length <= MATERIAL_CONTENT_LIMIT) {
      const localized = await localizeRemoteImages(materialRoot, materialId, clip.markdown);
      const frontUpdates = { body_status: 'local', body_source: 'clip', body_updated: today, updated: today };
      const media = clip.media || {};
      if (media.coverUrl) {
        frontUpdates.cover_url = media.coverUrl;
        const coverAsset = await localizeCover(materialRoot, materialId, media.coverUrl);
        if (coverAsset) frontUpdates.cover_asset = coverAsset;
      }
      const detected = mediaFieldsFromClip(current.data.source_ref, clip);
      if (detected.media_kind && !current.data.media_asset) {
        frontUpdates.media_kind = detected.media_kind;
        frontUpdates.media_url = detected.media_url;
        if (!current.data.media_status) frontUpdates.media_status = 'remote';
      }
      const withFront = updateFrontmatter(text, frontUpdates);
      const match = withFront.match(FRONTMATTER_RE);
      if (!match) throw new Error('missing_frontmatter');
      const front = withFront.slice(0, match[0].length);
      await writeTextAtomic(filePath, front + (front.endsWith('\n') ? '' : '\n') + localized.markdown + '\n');
    } else {
      const withFront = updateFrontmatter(text, { body_status: 'failed', body_source: 'clip', body_updated: today, updated: today });
      await writeTextAtomic(filePath, withFront);
    }
    return { item: await readMaterialFile(materialRoot, file), clip };
  });
}

// 补齐正文里的远程配图和封面。已在本地的图片不重复下载，没有远程图片时不改文件。
export async function downloadMaterialAssets(materialRoot, materialId) {
  return withScopedLock(itemLockKey(materialRoot, materialId), async () => {
    const file = await resolveMaterialFile(materialRoot, materialId);
    const filePath = join(materialRoot, file);
    const text = await readFile(filePath, 'utf8');
    const current = parseFrontmatter(text);
    const localized = await localizeRemoteImages(materialRoot, materialId, current.body.trim());
    const updates = { updated: beijingDate() };
    if (!current.data.cover_asset && current.data.cover_url) {
      const coverAsset = await localizeCover(materialRoot, materialId, current.data.cover_url);
      if (coverAsset) updates.cover_asset = coverAsset;
    }
    if (localized.downloaded || updates.cover_asset) {
      const withFront = updateFrontmatter(text, updates);
      const match = withFront.match(FRONTMATTER_RE);
      if (!match) throw new Error('missing_frontmatter');
      const front = withFront.slice(0, match[0].length);
      await writeTextAtomic(filePath, front + (front.endsWith('\n') ? '' : '\n') + localized.markdown + '\n');
    }
    return { item: await readMaterialFile(materialRoot, file), downloaded: localized.downloaded, failed: localized.failed };
  });
}

// 按需下载视频或 PDF 到本地。未下载前只保留远程地址，不算缺失。
export async function downloadMaterialMedia(materialRoot, materialId) {
  return withScopedLock(itemLockKey(materialRoot, materialId), async () => {
    const file = await resolveMaterialFile(materialRoot, materialId);
    const filePath = join(materialRoot, file);
    const text = await readFile(filePath, 'utf8');
    const current = parseFrontmatter(text);
    let mediaKind = current.data.media_kind;
    let mediaUrl = current.data.media_url;
    if (!mediaKind && /\.pdf($|[?#])/i.test(String(current.data.source_ref || ''))) {
      mediaKind = 'pdf';
      mediaUrl = current.data.source_ref;
    }
    if (!['video', 'pdf'].includes(mediaKind) || !mediaUrl) throw new Error('invalid_media_target');
    if (current.data.media_asset) {
      return {
        item: await readMaterialFile(materialRoot, file),
        media: { ok: false, error: 'media_already_local', message: '媒体已在本地。' },
      };
    }
    const today = beijingDate();
    try {
      const { buffer, contentType } = await fetchBinary(mediaUrl, {
        maxBytes: MEDIA_MAX_BYTES,
        contentTypes: mediaKind === 'pdf' ? ['application/pdf'] : ['video/'],
      });
      const filename = 'media' + assetExtFor(mediaUrl, contentType, mediaKind === 'pdf' ? '.pdf' : '.mp4');
      const assetDir = materialAssetDir(materialRoot, materialId);
      await mkdir(assetDir, { recursive: true });
      await writeTextAtomic(join(assetDir, filename), buffer);
      const assetPath = materialAssetPath(materialId, filename);
      const withFront = updateFrontmatter(text, {
        media_kind: mediaKind, media_url: mediaUrl, media_asset: assetPath, media_status: 'local', updated: today,
      });
      await writeTextAtomic(filePath, withFront);
      return { item: await readMaterialFile(materialRoot, file), media: { ok: true, asset: assetPath } };
    } catch (error) {
      const withFront = updateFrontmatter(text, {
        media_kind: mediaKind, media_url: mediaUrl, media_status: 'failed', updated: today,
      });
      await writeTextAtomic(filePath, withFront);
      return {
        item: await readMaterialFile(materialRoot, file),
        media: {
          ok: false,
          error: error && error.clipCode ? error.clipCode : 'clip_fetch_failed',
          message: error instanceof Error ? error.message : '媒体下载失败。',
        },
      };
    }
  });
}

// 读取已保存到本地的附件。文件名只允许单层文件名，素材必须存在。
export async function readMaterialAsset(materialRoot, materialId, filename) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename || '') || String(filename).includes('..')) {
    throw new Error('invalid_material_asset');
  }
  await resolveMaterialFile(materialRoot, materialId);
  const assetDir = materialAssetDir(materialRoot, materialId);
  const filePath = join(assetDir, filename);
  if (!filePath.startsWith(assetDir)) throw new Error('invalid_material_asset');
  let buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error('material_asset_not_found');
    throw error;
  }
  const dot = filename.lastIndexOf('.');
  const ext = dot >= 0 ? filename.slice(dot).toLowerCase() : '';
  return { buffer, contentType: MATERIAL_ASSET_CONTENT_TYPES[ext] || 'application/octet-stream', filename };
}

export async function createIdeaPoint(itemRoot, materialRoot, materialId, input) {
  const material = await findMaterial(materialRoot, materialId);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_material');
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (input.excerpt !== undefined && (typeof input.excerpt !== 'string' || input.excerpt.length > MATERIAL_EXCERPT_LIMIT)) throw new Error('invalid_excerpt');
  const excerpt = typeof input.excerpt === 'string' ? input.excerpt.trim() : '';
  if (input.excerpt_before !== undefined && (typeof input.excerpt_before !== 'string' || input.excerpt_before.length > 200)) throw new Error('invalid_excerpt');
  if (input.excerpt_after !== undefined && (typeof input.excerpt_after !== 'string' || input.excerpt_after.length > 200)) throw new Error('invalid_excerpt');
  const excerptOccurrence = input.excerpt_occurrence === undefined ? 0 : input.excerpt_occurrence;
  if (!Number.isInteger(excerptOccurrence) || excerptOccurrence < 0 || excerptOccurrence > 9999) throw new Error('invalid_excerpt');
  const excerptBefore = typeof input.excerpt_before === 'string' ? input.excerpt_before : '';
  const excerptAfter = typeof input.excerpt_after === 'string' ? input.excerpt_after : '';
  if (!title || title.length > 200) throw new Error('invalid_title');
  if (!description || description.length > 20_000) throw new Error('invalid_description');
  const today = beijingDate();
  const itemId = await nextSequentialId(itemRoot, 'XHS', today);
  const sourceRef = material.file_path;
  const data = {
    item_id: itemId,
    kind: 'idea',
    title,
    status: 'inbox',
    stage: '',
    featured: false,
    origin: 'personal',
    adopted: false,
    summary: description,
    source_type: 'material',
    source_ref: sourceRef,
    source_refs: [sourceRef],
    material_ids: [material.item_id],
    excerpt,
    excerpt_occurrence: excerptOccurrence,
    excerpt_before: excerptBefore,
    excerpt_after: excerptAfter,
    version: 1,
    next_action: '把灵感点展开成写作提纲',
    created: today,
    updated: today,
    workspace: '',
  };
  await mkdir(itemRoot, { recursive: true });
  await writeTextAtomic(join(itemRoot, `${itemId}_${sanitizeFileName(title)}.md`), serializeFrontmatter(data, `# ${title}\n\n${description}`));
  return findItem(itemRoot, itemId);
}
