import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { CASE_ID_RE, readCase } from './cases.mjs';

export const CARD_THEMES = ['warm', 'minimal', 'dark'];
export const CARD_IMAGE_MAX_BYTES = 10_000_000;
export const CARD_FILE_RE = /^\d{2}-[a-z0-9-]{1,40}\.png$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function cardsConfigPath(projectRoot, caseId) {
  return join(projectRoot, caseId, 'cards.json');
}

function cardsAssetDir(projectRoot, caseId) {
  return join(projectRoot, caseId, 'assets', 'cards');
}

function defaultCardsState(current) {
  return {
    version: 1,
    caseId: current.caseId,
    theme: 'warm',
    showOcclusionGuide: true,
    cover: {
      title: String(current.title || '').replace(/\s*·\s*文章$/, '').trim() || current.title || '',
      subtitle: current.intent || '',
      topic: '',
      points: [],
    },
    breakHints: {},
    lastReport: null,
    exported: null,
    updatedAt: '',
  };
}

function cleanString(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeBreakHints(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  const entries = Object.entries(input);
  if (entries.length > 200) throw new Error('invalid_case_cards');
  for (const [key, value] of entries) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(key)) throw new Error('invalid_case_cards');
    if (value === 'break' || value === 'join') out[key] = value;
    else if (value !== null && value !== '') throw new Error('invalid_case_cards');
  }
  return out;
}

function normalizeCover(input, fallback) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fallback;
  const points = Array.isArray(input.points)
    ? input.points.map((item) => cleanString(item, 80)).filter(Boolean).slice(0, 8)
    : fallback.points;
  return {
    title: input.title !== undefined ? cleanString(input.title, 120) : fallback.title,
    subtitle: input.subtitle !== undefined ? cleanString(input.subtitle, 240) : fallback.subtitle,
    topic: input.topic !== undefined ? cleanString(input.topic, 60) : fallback.topic,
    points,
  };
}

function normalizeReport(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_case_cards');
  const totalCards = Number(input.totalCards);
  const contentPages = Number(input.contentPages);
  if (!Number.isInteger(totalCards) || totalCards < 1 || totalCards > 100) throw new Error('invalid_case_cards');
  if (!Number.isInteger(contentPages) || contentPages < 0 || contentPages > 100) throw new Error('invalid_case_cards');
  return {
    totalCards,
    contentPages,
    overflowPages: Array.isArray(input.overflowPages) ? input.overflowPages.map(Number).filter(Number.isInteger) : [],
    thinPages: Array.isArray(input.thinPages) ? input.thinPages.map(Number).filter(Number.isInteger) : [],
    avgFill: Number.isFinite(Number(input.avgFill)) ? Math.round(Number(input.avgFill) * 1000) / 1000 : 0,
    score: Number.isFinite(Number(input.score)) ? Math.round(Number(input.score) * 100) / 100 : 0,
    exceedsPlatformLimit: Boolean(input.exceedsPlatformLimit),
    healthy: Boolean(input.healthy),
    clippingIssues: Array.isArray(input.clippingIssues) ? input.clippingIssues.map((s) => cleanString(s, 200)).filter(Boolean).slice(0, 30) : [],
  };
}

async function ensureArticleCase(projectRoot, caseId) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  const current = await readCase(projectRoot, caseId);
  if (current.format !== 'article') throw new Error('invalid_case_cards');
  return current;
}

export async function readCaseCards(projectRoot, caseId) {
  const current = await ensureArticleCase(projectRoot, caseId);
  const base = defaultCardsState(current);
  const stored = await readJsonFile(cardsConfigPath(projectRoot, caseId), null);
  if (!stored || typeof stored !== 'object') return base;
  return {
    ...base,
    theme: CARD_THEMES.includes(stored.theme) ? stored.theme : base.theme,
    showOcclusionGuide: stored.showOcclusionGuide !== false,
    cover: normalizeCover(stored.cover, base.cover),
    breakHints: stored.breakHints && typeof stored.breakHints === 'object' ? stored.breakHints : {},
    lastReport: stored.lastReport || null,
    exported: stored.exported || null,
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : '',
  };
}

export async function saveCaseCards(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_case_cards');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await ensureArticleCase(projectRoot, caseId);
    const existing = await readCaseCards(projectRoot, caseId);
    const theme = input.theme === undefined ? existing.theme : input.theme;
    if (!CARD_THEMES.includes(theme)) throw new Error('invalid_case_cards');
    const next = {
      ...existing,
      theme,
      showOcclusionGuide: input.showOcclusionGuide === undefined ? existing.showOcclusionGuide : Boolean(input.showOcclusionGuide),
      cover: input.cover === undefined ? existing.cover : normalizeCover(input.cover, existing.cover),
      breakHints: input.breakHints === undefined ? existing.breakHints : normalizeBreakHints(input.breakHints),
      lastReport: input.lastReport === undefined ? existing.lastReport : normalizeReport(input.lastReport),
      updatedAt: new Date().toISOString(),
    };
    await writeTextAtomic(cardsConfigPath(projectRoot, caseId), JSON.stringify(next, null, 2) + '\n');
    return { cards: next, revision: current.revision };
  });
}

export async function saveCaseCardImage(projectRoot, caseId, fileName, buffer) {
  if (!CARD_FILE_RE.test(fileName || '')) throw new Error('invalid_case_card_image');
  if (!Buffer.isBuffer(buffer) || buffer.length < PNG_MAGIC.length || buffer.length > CARD_IMAGE_MAX_BYTES) {
    throw new Error('invalid_case_card_image');
  }
  if (!buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new Error('invalid_case_card_image');
  }
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    await ensureArticleCase(projectRoot, caseId);
    const dir = cardsAssetDir(projectRoot, caseId);
    await mkdir(dir, { recursive: true });
    await writeTextAtomic(join(dir, fileName), buffer);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    return {
      file: fileName,
      bytes: buffer.length,
      sha256,
      path: `assets/cards/${fileName}`,
      url: `/api/cases/${encodeURIComponent(caseId)}/cards/images/${encodeURIComponent(fileName)}`,
    };
  });
}

export async function finalizeCaseCardExport(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_case_cards');
  const files = Array.isArray(input.files) ? input.files : [];
  if (!files.length || files.length > 30) throw new Error('invalid_case_cards');
  const uniqueFiles = [...new Set(files)];
  if (uniqueFiles.length !== files.length || uniqueFiles.some((name) => !CARD_FILE_RE.test(name))) {
    throw new Error('invalid_case_card_image');
  }
  const width = Number(input.width) || 2160;
  const height = Number(input.height) || 2880;
  if (!Number.isInteger(width) || width < 360 || width > 4320 || !Number.isInteger(height) || height < 480 || height > 5760) {
    throw new Error('invalid_case_cards');
  }

  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await ensureArticleCase(projectRoot, caseId);
    const existing = await readCaseCards(projectRoot, caseId);
    const dir = cardsAssetDir(projectRoot, caseId);
    const items = [];
    let totalBytes = 0;

    for (const fileName of uniqueFiles) {
      let data;
      try {
        data = await readFile(join(dir, fileName));
      } catch {
        throw new Error('case_card_image_not_found');
      }
      if (!data.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) throw new Error('invalid_case_card_image');
      totalBytes += data.length;
      items.push({
        file: fileName,
        path: `assets/cards/${fileName}`,
        url: `/api/cases/${encodeURIComponent(caseId)}/cards/images/${encodeURIComponent(fileName)}`,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      });
    }

    // 清理上一次导出遗留在 assets/cards/ 中的旧页图片，避免目录里新旧页码混在一起。
    const keepSet = new Set(uniqueFiles);
    const present = await readdir(dir).catch(() => []);
    for (const name of present) {
      if (CARD_FILE_RE.test(name) && !keepSet.has(name)) {
        await unlink(join(dir, name)).catch(() => undefined);
      }
    }

    const report = input.report === undefined ? existing.lastReport : normalizeReport(input.report);
    const exported = {
      exportedAt: new Date().toISOString(),
      sourceRevision: current.revision,
      theme: CARD_THEMES.includes(input.theme) ? input.theme : existing.theme,
      width,
      height,
      count: items.length,
      totalBytes,
      directory: `20_Projects/${caseId}/assets/cards`,
      files: items,
    };

    const nextCards = {
      ...existing,
      theme: exported.theme,
      lastReport: report,
      exported,
      updatedAt: exported.exportedAt,
    };
    await writeTextAtomic(cardsConfigPath(projectRoot, caseId), JSON.stringify(nextCards, null, 2) + '\n');

    // 若发布准备材料已存在，同步更新封面与卡片导出清单路径（不覆盖用户手改的标题/正文）。
    if (current.publication?.preparation) {
      const nextCase = {
        ...current,
        publication: {
          ...current.publication,
          preparation: {
            ...current.publication.preparation,
            cover: items[0].path,
            cards: items.map((entry) => entry.path),
          },
        },
      };
      delete nextCase.article;
      await writeTextAtomic(join(projectRoot, caseId, 'case.json'), JSON.stringify(nextCase, null, 2) + '\n');
    }

    return { cards: nextCards, exported };
  });
}

export async function readCaseCardImage(projectRoot, caseId, fileName) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!CARD_FILE_RE.test(fileName || '')) throw new Error('invalid_case_card_image');
  await readCase(projectRoot, caseId);
  try {
    const buffer = await readFile(join(cardsAssetDir(projectRoot, caseId), fileName));
    return { contentType: 'image/png', buffer };
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error('case_card_image_not_found');
    throw error;
  }
}
