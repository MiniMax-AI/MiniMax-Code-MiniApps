import { join } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { readCase } from './cases.mjs';
import { findMaterial } from './materials.mjs';
import {
  checkBodyLength,
  checkCaptionFacts,
  checkCopyStyle,
  checkOffplatformRisk,
  checkSourceCoverage,
} from './quality.mjs';

async function writeCase(projectRoot, caseId, data) {
  const saved = { ...data };
  delete saved.article;
  await writeTextAtomic(join(projectRoot, caseId, 'case.json'), JSON.stringify(saved, null, 2) + '\n');
}

async function readLinkedMaterials(materialRoot, caseData) {
  if (!materialRoot || !Array.isArray(caseData?.ideas)) return [];
  const ids = [...new Set(caseData.ideas.flatMap((idea) => (Array.isArray(idea?.materialIds) ? idea.materialIds : [])))];
  const materials = [];
  for (const id of ids) {
    try {
      const material = await findMaterial(materialRoot, id);
      if (material) materials.push(material);
    } catch {
      // 关联素材已被移动或删除时不阻断其余本地检查。
    }
  }
  return materials;
}

export async function checkPublication(projectRoot, caseIdOrMaterialRoot, maybeCaseId) {
  // 兼容旧双参调用 (projectRoot, caseId) 与新三参调用 (projectRoot, materialRoot, caseId)
  const materialRoot = maybeCaseId === undefined ? '' : caseIdOrMaterialRoot;
  const caseId = maybeCaseId === undefined ? caseIdOrMaterialRoot : maybeCaseId;
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const preparation = current.publication?.preparation;
    if (!preparation) throw new Error('publication_not_prepared');

    const materials = await readLinkedMaterials(materialRoot, current);
    const sourceTexts = materials.map((material) => [material.title, material.content].filter(Boolean).join('\n'));
    const articleText = current.article || '';
    const bodyText = preparation.body || '';

    const checks = [
      { id: 'title', label: '标题', status: preparation.title?.trim() ? 'passed' : 'failed', detail: preparation.title?.trim() ? '标题已填写' : '请填写标题' },
      { id: 'body', label: '正文', status: preparation.body?.trim() ? 'passed' : 'failed', detail: preparation.body?.trim() ? '正文已填写' : '请填写正文' },
      { id: 'revision', label: '定稿修订', status: preparation.source_revision === current.revision ? 'passed' : 'failed', detail: preparation.source_revision === current.revision ? '发布材料对应当前定稿' : '定稿已变化，请重新生成或确认保留手改内容' },
      { id: 'tags', label: '标签', status: Array.isArray(preparation.tags) && preparation.tags.length ? 'passed' : 'failed', detail: Array.isArray(preparation.tags) && preparation.tags.length ? '已选择 ' + preparation.tags.length + ' 个标签' : '请至少选择一个标签' },
      checkBodyLength(bodyText),
      checkCopyStyle(articleText, bodyText),
      checkCaptionFacts(articleText, sourceTexts),
      checkSourceCoverage(articleText, materials),
      checkOffplatformRisk(preparation.title || '', bodyText, articleText),
    ];
    const next = { ...current, publication: { ...(current.publication || {}), preparation: { ...preparation, checks, checked_at: new Date().toISOString() } } };
    await writeCase(projectRoot, caseId, next);
    return { ...next, article: current.article || '' };
  });
}

export async function preparePublication(projectRoot, caseId, input) {
  if (!input || !Number.isInteger(input.finalRevision) || input.finalRevision < 1) throw new Error('invalid_publication');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    if (input.finalRevision !== current.revision) throw new Error('case_revision_conflict');
    const existing = current.publication?.preparation;
    const preparation = existing ? {
      ...existing,
      source_revision: current.revision,
      prepared_at: new Date().toISOString(),
    } : {
      title: current.title,
      body: current.article || '',
      cover: '',
      tags: [],
      checks: [],
      source_revision: current.revision,
      title_edited: false,
      body_edited: false,
      prepared_at: new Date().toISOString(),
    };
    const next = { ...current, publication: { ...(current.publication || {}), preparation } };
    await writeCase(projectRoot, caseId, next);
    return { ...next, article: current.article || '' };
  });
}

export async function updatePublication(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_publication');
  const allowed = new Set(['title', 'body', 'cover', 'tags', 'marked', 'url']);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error('invalid_publication');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const publication = { ...(current.publication || {}) };
    const preparation = { ...(publication.preparation || {}) };
    if (input.title !== undefined) {
      if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200) throw new Error('invalid_publication');
      preparation.title = input.title.trim();
      preparation.title_edited = true;
    }
    if (input.body !== undefined) {
      if (typeof input.body !== 'string' || input.body.length > 2_000_000) throw new Error('invalid_publication');
      preparation.body = input.body;
      preparation.body_edited = true;
    }
    if (input.cover !== undefined) {
      if (typeof input.cover !== 'string') throw new Error('invalid_publication');
      preparation.cover = input.cover;
    }
    if (input.tags !== undefined) {
      if (!Array.isArray(input.tags) || input.tags.some((tag) => typeof tag !== 'string' || tag.length > 100)) throw new Error('invalid_publication');
      preparation.tags = [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))];
    }
    if (input.marked !== undefined) {
      if (typeof input.marked !== 'boolean') throw new Error('invalid_publication');
      publication.marked = input.marked;
    }
    if (input.url !== undefined) {
      if (input.url !== null && (typeof input.url !== 'string' || input.url.length > 2000)) throw new Error('invalid_publication');
      publication.url = input.url;
    }
    publication.preparation = preparation;
    const next = { ...current, publication };
    await writeCase(projectRoot, caseId, next);
    return { ...next, article: current.article || '' };
  });
}
