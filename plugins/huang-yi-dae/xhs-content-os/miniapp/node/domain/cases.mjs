import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJsonFile, writeTextAtomic } from '../lib/atomic-write.mjs';
import { mapConcurrent } from '../lib/concurrency.mjs';
import { beijingDate } from '../lib/ids.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { readSopCurrentRevision, xhsOsPaths } from '../lib/xhs-os-store.mjs';
import { readComposition, saveComposition } from './composition.mjs';
import { adoptItem, findItem } from './items.mjs';
import { readMaterialIndex } from './materials.mjs';
import { resolveItemProvenance } from './provenance.mjs';

export const CASE_ID_RE = /^CASE-\d{8}-\d{3}$/;

function caseDir(projectRoot, caseId) {
  return join(projectRoot, caseId);
}

function journalPath(workspaceRoot, requestId) {
  return join(xhsOsPaths(workspaceRoot).historyDir, 'case-creates', requestId + '.json');
}

function inputHash(input) {
  return createHash('sha256').update(JSON.stringify({
    compositionRevision: input.compositionRevision,
    ideaIds: input.ideaIds,
    format: input.format,
    intent: input.intent || '',
  })).digest('hex');
}

async function nextCaseId(projectRoot) {
  const today = beijingDate();
  const stamp = today.replaceAll('-', '');
  let entries = [];
  try { entries = await readdir(projectRoot, { withFileTypes: true }); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  let max = 0;
  for (const entry of entries) {
    const match = entry.name.match(new RegExp('^CASE-' + stamp + '-(\\d{3})$'));
    if (match) max = Math.max(max, Number(match[1]));
  }
  if (max >= 999) throw new Error('id_sequence_exhausted');
  return 'CASE-' + stamp + '-' + String(max + 1).padStart(3, '0');
}

export async function readCase(projectRoot, caseId) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  const data = await readJsonFile(join(caseDir(projectRoot, caseId), 'case.json'), null);
  if (!data) throw new Error('case_not_found');
  const article = await readFile(join(caseDir(projectRoot, caseId), 'article.md'), 'utf8').catch(() => '');
  return { ...data, article };
}

export async function listCases(projectRoot) {
  let entries;
  try { entries = await readdir(projectRoot, { withFileTypes: true }); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
  const dirs = entries.filter((entry) => entry.isDirectory() && CASE_ID_RE.test(entry.name));
  const records = await mapConcurrent(dirs, (entry) => readJsonFile(join(projectRoot, entry.name, 'case.json'), null));
  const cases = records.filter(Boolean);
  return cases.sort((left, right) => right.created_at.localeCompare(left.created_at));
}

async function writeCaseFiles(projectRoot, caseData) {
  const directory = caseDir(projectRoot, caseData.caseId);
  await mkdir(join(directory, 'assets'), { recursive: true });
  const title = caseData.title;
  const article = '# ' + title + '\n\n' + (caseData.intent ? '> 创作意图：' + caseData.intent + '\n\n' : '');
  const brief = ['# ' + title, '', '## 创作意图', '', caseData.intent || '（留空）', '', '## 选用灵感', '',
    ...caseData.ideas.map((idea) => '- ' + idea.title + '（' + idea.ideaId + '，版本 ' + idea.revision + '）'), ''].join('\n');
  await writeTextAtomic(join(directory, 'article.md'), article);
  await writeTextAtomic(join(directory, 'brief.md'), brief);
  await writeTextAtomic(join(directory, 'case.json'), JSON.stringify(caseData, null, 2) + '\n');
}


function caseHistoryDir(workspaceRoot, caseId) {
  return join(xhsOsPaths(workspaceRoot).historyDir, 'cases', caseId);
}

export async function updateCaseOpening(projectRoot, caseId, status) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!['pending', 'running', 'completed', 'failed', 'unknown'].includes(status)) throw new Error('invalid_case_opening');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const next = { ...current, opening: { status, updated_at: new Date().toISOString() } };
    delete next.article;
    await writeTextAtomic(join(caseDir(projectRoot, caseId), 'case.json'), JSON.stringify(next, null, 2) + '\n');
    return { ...next, article: current.article || '' };
  });
}

export async function readCaseHistory(workspaceRoot, projectRoot, caseId) {
  const item = await readCase(projectRoot, caseId);
  const directory = caseHistoryDir(workspaceRoot, caseId);
  let names = [];
  try { names = await readdir(directory); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const versionNames = names.filter((entry) => /^v\d+\.json$/.test(entry)).sort();
  const snapshots = await mapConcurrent(versionNames, (name) => readJsonFile(join(directory, name), null));
  const versions = snapshots.filter(Boolean);
  return { item, versions: versions.sort((left, right) => right.revision - left.revision) };
}

export async function saveCaseDraftUnlocked(workspaceRoot, projectRoot, caseId, input) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!input || typeof input !== 'object' || typeof input.content !== 'string' || input.content.length > 2_000_000) throw new Error('invalid_case_draft');
  if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) throw new Error('invalid_case_draft');
  const current = await readCase(projectRoot, caseId);
  if (current.revision !== input.baseRevision) throw new Error('case_revision_conflict');
  const directory = caseDir(projectRoot, caseId);
  const historyDir = caseHistoryDir(workspaceRoot, caseId);
  await mkdir(historyDir, { recursive: true });
  await writeTextAtomic(join(historyDir, 'v' + current.revision + '.json'), JSON.stringify({
    case_id: caseId, revision: current.revision, saved_at: new Date().toISOString(), content: current.article || '',
  }, null, 2) + '\n');
  await writeTextAtomic(join(directory, 'article.md'), input.content);
  const next = { ...current, revision: current.revision + 1, updated_at: new Date().toISOString() };
  delete next.article;
  await writeTextAtomic(join(directory, 'case.json'), JSON.stringify(next, null, 2) + '\n');
  return { ...next, article: input.content };
}

export async function saveCaseDraft(workspaceRoot, projectRoot, caseId, input) {
  return withScopedLock(itemLockKey(projectRoot, caseId), () => saveCaseDraftUnlocked(workspaceRoot, projectRoot, caseId, input));
}

export async function restoreCaseDraft(workspaceRoot, projectRoot, caseId, version) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!Number.isInteger(version) || version < 1) throw new Error('invalid_case_draft');
  const history = await readCaseHistory(workspaceRoot, projectRoot, caseId);
  const snapshot = history.versions.find((entry) => entry.revision === version);
  if (!snapshot) throw new Error('case_history_not_found');
  return saveCaseDraft(workspaceRoot, projectRoot, caseId, { content: snapshot.content, baseRevision: history.item.revision });
}

export async function updateCaseProduction(projectRoot, caseId, production) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!['active', 'done'].includes(production)) throw new Error('invalid_case_production');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const next = { ...current, production, updated_at: new Date().toISOString() };
    delete next.article;
    await writeTextAtomic(join(caseDir(projectRoot, caseId), 'case.json'), JSON.stringify(next, null, 2) + '\n');
    return { ...next, article: current.article || '' };
  });
}

export async function applyDiscussionMessage(workspaceRoot, projectRoot, caseId, input) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  if (!input || typeof input.messageId !== 'string' || !input.messageId || typeof input.content !== 'string' || !input.content.trim()) throw new Error('invalid_discussion_apply');
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readCase(projectRoot, caseId);
    const applied = Array.isArray(current.applied_message_ids) ? current.applied_message_ids : [];
    if (applied.includes(input.messageId)) return current;
    const article = String(current.article || '').replace(/\s+$/, '') + '\n\n' + input.content.trim() + '\n';
    const saved = await saveCaseDraftUnlocked(workspaceRoot, projectRoot, caseId, { content: article, baseRevision: current.revision });
    const next = { ...saved, applied_message_ids: [...applied, input.messageId] };
    delete next.article;
    await writeTextAtomic(join(caseDir(projectRoot, caseId), 'case.json'), JSON.stringify(next, null, 2) + '\n');
    return { ...next, article };
  });
}

export async function createCase(workspaceRoot, itemRoot, materialRoot, projectRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_case');
  const requestId = input.requestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) throw new Error('invalid_case');
  if (!Array.isArray(input.ideaIds) || !input.ideaIds.length) throw new Error('invalid_case');
  if (!['article', 'video'].includes(input.format)) throw new Error('invalid_case');
  if (!Number.isInteger(input.compositionRevision) || input.compositionRevision < 0) throw new Error('invalid_case');
  const intent = typeof input.intent === 'string' ? input.intent.slice(0, 2000) : '';
  const hash = inputHash(input);

  return withScopedLock(itemLockKey(workspaceRoot, '__cases__'), async () => {
    const journalFile = journalPath(workspaceRoot, requestId);
    const journal = await readJsonFile(journalFile, null);
    if (journal) {
      if (journal.input_hash !== hash) throw new Error('case_request_conflict');
      if (journal.case_id) {
        const existing = await readCase(projectRoot, journal.case_id).catch(() => null);
        if (existing) return { case: existing, duplicate: true, compositionRevision: journal.composition_revision };
      }
    }

    const composition = await readComposition(workspaceRoot);
    const resuming = Boolean(journal && journal.status === 'prepared');
    if (!resuming) {
      if (composition.revision !== input.compositionRevision) throw new Error('composition_conflict');
      if (JSON.stringify(composition.ideaIds) !== JSON.stringify(input.ideaIds)) throw new Error('composition_conflict');
    }
    const materialIndex = await readMaterialIndex(materialRoot);
    const ideas = [];
    for (const ideaId of input.ideaIds) {
      const item = await findItem(itemRoot, ideaId);
      if (item.kind !== 'idea') throw new Error('invalid_case');
      const materialIds = resolveItemProvenance(item, materialIndex)
        .filter((entry) => entry.status === 'resolved').map((entry) => entry.material_id);
      ideas.push({ ideaId, revision: Number.isInteger(item.version) ? item.version : 1, title: item.title, summary: item.summary || '', materialIds });
    }

    const caseId = journal?.case_id || await nextCaseId(projectRoot);
    const now = new Date().toISOString();
    const caseData = {
      caseId,
      format: input.format,
      revision: 1,
      title: ideas[0].title + (input.format === 'video' ? ' · 视频' : ' · 文章'),
      intent,
      ideas,
      production: 'active',
      publication: { marked: false, url: null },
      sopRevision: await readSopCurrentRevision(workspaceRoot),
      created_at: journal?.created_at || now,
      updated_at: now,
    };
    await writeCaseFiles(projectRoot, caseData);

    for (const idea of ideas) {
      const item = await findItem(itemRoot, idea.ideaId);
      if (item.origin === 'discovery') await adoptItem(itemRoot, idea.ideaId);
    }
    const consumed = await saveComposition(workspaceRoot, itemRoot, {
      ideaIds: [], intent: '', format: composition.format, expectedRevision: composition.revision,
    });
    await mkdir(join(xhsOsPaths(workspaceRoot).historyDir, 'case-creates'), { recursive: true });
    await writeTextAtomic(journalFile, JSON.stringify({
      requestId, input_hash: hash, status: 'committed', case_id: caseId,
      composition_revision: consumed.revision, created_at: caseData.created_at,
    }, null, 2) + '\n');
    return { case: caseData, duplicate: Boolean(journal), compositionRevision: consumed.revision };
  });
}
