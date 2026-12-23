import { existsSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { xhsOsPaths } from '../lib/xhs-os-store.mjs';
import { SKILL_ID_RE } from '../lib/ids.mjs';
import { readSkills } from './skills.mjs';
import { listCases } from './cases.mjs';

export const LIBRARY_SOURCE_TYPES = ['repository', 'skill'];
const SOURCE_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function libraryPath(workspaceRoot) {
  return join(xhsOsPaths(workspaceRoot).root, 'library', 'sources.json');
}

async function readStore(workspaceRoot) {
  const path = libraryPath(workspaceRoot);
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    return { version: 1, sources: Array.isArray(parsed?.sources) ? parsed.sources : [] };
  } catch (error) {
    if (error?.code === 'ENOENT') return { version: 1, sources: [] };
    throw error;
  }
}

async function writeStore(workspaceRoot, store) {
  await mkdir(join(xhsOsPaths(workspaceRoot).root, 'library'), { recursive: true });
  await writeTextAtomic(libraryPath(workspaceRoot), JSON.stringify(store, null, 2) + '\n');
}

async function inspectSource(source) {
  const target = resolve(source.path);
  try {
    const info = await stat(target);
    if (!info.isDirectory()) return { ...source, status: 'unavailable', readable: false, checkedAt: new Date().toISOString() };
    let version = source.version || '';
    if (source.type === 'skill') {
      const expected = join(target, 'SKILL.md');
      version = existsSync(expected) ? 'SKILL.md' : '';
    }
    return { ...source, path: target, version, status: 'readable', readable: true, checkedAt: new Date().toISOString() };
  } catch {
    return { ...source, status: 'unavailable', readable: false, checkedAt: new Date().toISOString() };
  }
}

export async function registerLibrarySource(workspaceRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_library_source');
  const type = input.type;
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 200) : '';
  if (!LIBRARY_SOURCE_TYPES.includes(type) || !path || path.length > 2000) throw new Error('invalid_library_source');
  const requestedId = typeof input.id === 'string' ? input.id.trim() : '';
  if (requestedId && !SOURCE_ID_RE.test(requestedId)) throw new Error('invalid_library_source');
  return withScopedLock(itemLockKey(workspaceRoot, '__library__'), async () => {
    const store = await readStore(workspaceRoot);
    const id = requestedId || (type + '-' + Date.now().toString(36));
    const existingIndex = store.sources.findIndex((entry) => entry.id === id);
    const source = {
      id,
      type,
      label: label || path.split(/[\\/]/).pop() || path,
      path: resolve(path),
      version: typeof input.version === 'string' ? input.version.trim().slice(0, 200) : '',
      enabled: input.enabled !== false,
      status: 'unavailable', readable: false, checkedAt: new Date().toISOString(),
    };
    const checked = await inspectSource(source);
    if (existingIndex >= 0) store.sources[existingIndex] = checked; else store.sources.push(checked);
    await writeStore(workspaceRoot, store);
    return checked;
  });
}

export async function listLibrarySources(workspaceRoot) {
  const store = await readStore(workspaceRoot);
  const checked = [];
  for (const source of store.sources) checked.push(await inspectSource(source));
  return checked;
}

export async function updateLibrarySource(workspaceRoot, sourceId, input) {
  if (!SOURCE_ID_RE.test(sourceId || '')) throw new Error('invalid_library_source');
  if (!input || typeof input.enabled !== 'boolean') throw new Error('invalid_library_source');
  return withScopedLock(itemLockKey(workspaceRoot, '__library__'), async () => {
    const store = await readStore(workspaceRoot);
    const index = store.sources.findIndex((entry) => entry.id === sourceId);
    if (index < 0) throw new Error('library_source_not_found');
    store.sources[index] = { ...store.sources[index], enabled: input.enabled };
    await writeStore(workspaceRoot, store);
    return store.sources[index];
  });
}

export async function findStyleExamples(workspaceRoot, projectRoot, skillRoot, query) {
  const topic = typeof query?.topic === 'string' ? query.topic.trim() : '';
  const sources = (await listLibrarySources(workspaceRoot)).filter((source) => source.enabled && source.readable);
  const examples = [];
  for (const source of sources) {
    examples.push({
      sourceId: source.id, sourceLabel: source.label, sourceType: source.type, sourcePath: source.path,
      version: source.version || '', title: source.label, styleId: source.id, origin: source.type === 'skill' ? 'Skill' : '仓库',
      reason: topic ? '与主题「' + topic + '」相关，来自已登记且可读来源。' : '来自已登记且可读来源。',
    });
  }
  const friendlySkills = (await readSkills(skillRoot)).map((skill) => ({
    sourceId: 'skill-' + skill.id, sourceLabel: skill.title, sourceType: 'skill', sourcePath: skill.path,
    version: 'SKILL.md', title: skill.title, styleId: 'skill-' + skill.id, origin: 'Skill',
    reason: topic ? '本地 Skill 与主题「' + topic + '」相关。' : '本地 Skill，可直接读取。',
  }));
  for (const skill of friendlySkills) {
    if (!examples.some((entry) => entry.sourcePath === skill.sourcePath)) examples.push(skill);
  }
  const cases = typeof projectRoot === 'string' ? await listCases(projectRoot).catch(() => []) : [];
  for (const item of cases) {
    if (item.format !== 'video' || !item.style) continue;
    examples.push({
      sourceId: 'case-' + item.caseId, sourceLabel: item.title, sourceType: 'case', sourcePath: '20_Projects/' + item.caseId,
      version: item.videoPlanRevision || '', title: item.style, styleId: item.style, origin: '既有案例',
      reason: topic ? '既有视频案例，与主题「' + topic + '」可对照。' : '既有视频案例的已保存风格。',
    });
  }
  return examples;
}
export const AUDIO_EXPERIENCE_ACTIONS = ['kept', 'replaced', 'enabled', 'disabled'];

function audioExperiencesPath(workspaceRoot) {
  return join(xhsOsPaths(workspaceRoot).root, 'library', 'audio-experiences.json');
}

async function readAudioExperiences(workspaceRoot) {
  try {
    const parsed = JSON.parse(await readFile(audioExperiencesPath(workspaceRoot), 'utf8'));
    return Array.isArray(parsed?.experiences) ? parsed.experiences : [];
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

// 只保存用户明确写下的原因与反馈。原因为空就存空，任何地方都不补写推测理由（AC14）。
export async function recordAudioExperience(workspaceRoot, record) {
  if (!record || typeof record !== 'object') throw new Error('invalid_audio_experience');
  const scope = record.scope === 'effect' ? 'effect' : 'music';
  const action = AUDIO_EXPERIENCE_ACTIONS.includes(record.action) ? record.action : (record.enabled === false ? 'disabled' : 'enabled');
  const experience = {
    id: 'audio-exp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    scope,
    trackId: typeof record.trackId === 'string' ? record.trackId.trim().slice(0, 80) : '',
    effectKind: typeof record.effectKind === 'string' ? record.effectKind.trim().slice(0, 30) : '',
    context: typeof record.context === 'string' ? record.context.trim().slice(0, 40) : '',
    action,
    reason: typeof record.reason === 'string' ? record.reason.trim().slice(0, 500) : '',
    feedback: typeof record.feedback === 'string' ? record.feedback.trim().slice(0, 500) : '',
    enabled: record.enabled !== false,
    caseId: typeof record.caseId === 'string' ? record.caseId : '',
    sceneId: typeof record.sceneId === 'string' ? record.sceneId : '',
    chapterId: typeof record.chapterId === 'string' ? record.chapterId : '',
    createdAt: new Date().toISOString(),
  };
  return withScopedLock(itemLockKey(workspaceRoot, '__audio_experiences__'), async () => {
    const experiences = await readAudioExperiences(workspaceRoot);
    experiences.push(experience);
    const trimmed = experiences.slice(-300);
    await mkdir(join(xhsOsPaths(workspaceRoot).root, 'library'), { recursive: true });
    await writeTextAtomic(audioExperiencesPath(workspaceRoot), JSON.stringify({ version: 1, experiences: trimmed }, null, 2) + '\n');
    return experience;
  });
}

export async function listAudioExperiences(workspaceRoot, query = {}) {
  const trackId = typeof query.trackId === 'string' ? query.trackId.trim() : '';
  const kind = typeof query.kind === 'string' ? query.kind.trim() : '';
  const context = typeof query.context === 'string' ? query.context.trim() : '';
  const experiences = await readAudioExperiences(workspaceRoot);
  return experiences
    .filter((entry) => !trackId || entry.trackId === trackId)
    .filter((entry) => !kind || entry.effectKind === kind)
    .filter((entry) => !context || entry.context === context)
    .slice()
    .reverse();
}

export const SOP_DEFAULT_SECTIONS = [
  { id: 'storyboard', title: '分镜' },
  { id: 'audio', title: '声音' },
  { id: 'render', title: '渲染' },
];
const SOP_SECTION_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function sopPath(workspaceRoot) {
  return join(xhsOsPaths(workspaceRoot).root, 'library', 'sop.json');
}

function cleanSopText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeSopSection(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanSopText(raw.id, 40);
  if (!SOP_SECTION_RE.test(id)) return null;
  return {
    id,
    title: cleanSopText(raw.title, 200) || id,
    body: typeof raw.body === 'string' ? raw.body.slice(0, 20000) : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

function defaultSopSections() {
  return SOP_DEFAULT_SECTIONS.map((section) => ({ ...section, body: '', updatedAt: '' }));
}

function normalizeSopSections(raw) {
  const byId = new Map(defaultSopSections().map((section) => [section.id, section]));
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const section = normalizeSopSection(entry);
      if (section) byId.set(section.id, section);
    }
  }
  return [...byId.values()];
}

function normalizeSopRevision(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const revision = Number(raw.revision);
  if (!Number.isInteger(revision) || revision < 1) return null;
  const basedOnRevision = Number(raw.basedOnRevision);
  return {
    revision,
    sections: normalizeSopSections(raw.sections),
    note: cleanSopText(raw.note, 500),
    basedOnRevision: Number.isInteger(basedOnRevision) && basedOnRevision >= 0 ? basedOnRevision : 0,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

function normalizeSopLesson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sectionId = cleanSopText(raw.sectionId, 40);
  if (!SOP_SECTION_RE.test(sectionId)) return null;
  return {
    id: cleanSopText(raw.id, 100) || ('lesson-' + sectionId),
    sectionId,
    title: cleanSopText(raw.title, 200) || sectionId,
    body: typeof raw.body === 'string' ? raw.body.slice(0, 20000) : '',
    scope: raw.scope === 'case-only' ? 'case-only' : 'default',
    outcome: raw.outcome === 'rejected' ? 'rejected' : 'adopted',
    supersedesLessonId: cleanSopText(raw.supersedesLessonId, 100),
    reason: cleanSopText(raw.reason, 500),
    caseId: cleanSopText(raw.caseId, 100),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

function normalizeSopDraft(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sections = {};
  if (raw.sections && typeof raw.sections === 'object') {
    for (const [sectionId, entry] of Object.entries(raw.sections)) {
      if (!SOP_SECTION_RE.test(sectionId) || !entry || typeof entry !== 'object') continue;
      sections[sectionId] = {
        title: cleanSopText(entry.title, 200) || sectionId,
        body: typeof entry.body === 'string' ? entry.body.slice(0, 20000) : '',
        sourceLessonId: cleanSopText(entry.sourceLessonId, 100),
      };
    }
  }
  const lessons = (Array.isArray(raw.lessons) ? raw.lessons : []).map(normalizeSopLesson).filter(Boolean);
  const counterexamples = (Array.isArray(raw.counterexamples) ? raw.counterexamples : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      lessonId: cleanSopText(entry.lessonId, 100),
      sectionId: cleanSopText(entry.sectionId, 40),
      title: cleanSopText(entry.title, 200),
      body: typeof entry.body === 'string' ? entry.body.slice(0, 20000) : '',
      reason: cleanSopText(entry.reason, 500),
      recordedAt: typeof entry.recordedAt === 'string' ? entry.recordedAt : '',
    }));
  return { id: 'sop-draft', updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '', sections, lessons, counterexamples };
}

function normalizeSopStore(raw) {
  const revisions = (Array.isArray(raw?.revisions) ? raw.revisions : [])
    .map(normalizeSopRevision)
    .filter(Boolean)
    .sort((a, b) => a.revision - b.revision);
  const maxRevision = revisions.length ? revisions[revisions.length - 1].revision : 0;
  const requested = Number(raw?.currentRevision);
  const currentRevision = Number.isInteger(requested) && revisions.some((entry) => entry.revision === requested) ? requested : maxRevision;
  return { currentRevision, revisions, draft: normalizeSopDraft(raw?.draft) };
}

async function readSopStore(workspaceRoot) {
  try {
    return normalizeSopStore(JSON.parse(await readFile(sopPath(workspaceRoot), 'utf8')));
  } catch (error) {
    if (error?.code === 'ENOENT') return normalizeSopStore(null);
    throw error;
  }
}

async function writeSopStore(workspaceRoot, store) {
  await mkdir(join(xhsOsPaths(workspaceRoot).root, 'library'), { recursive: true });
  await writeTextAtomic(sopPath(workspaceRoot), JSON.stringify({ version: 1, ...store }, null, 2) + '\n');
}

function currentSopSections(store) {
  const revision = store.revisions.find((entry) => entry.revision === store.currentRevision);
  return revision ? revision.sections : defaultSopSections();
}

export async function readSop(workspaceRoot) {
  const store = await readSopStore(workspaceRoot);
  return {
    currentRevision: store.currentRevision,
    sections: currentSopSections(store),
    draft: store.draft,
    revisions: store.revisions.map((entry) => ({
      revision: entry.revision, note: entry.note, basedOnRevision: entry.basedOnRevision,
      createdAt: entry.createdAt, sectionIds: entry.sections.map((section) => section.id),
    })),
  };
}

export async function readSopRevision(workspaceRoot, revisionInput) {
  const revision = Number(revisionInput);
  const store = await readSopStore(workspaceRoot);
  const found = store.revisions.find((entry) => entry.revision === revision);
  if (!found) throw new Error('sop_revision_not_found');
  return found;
}

// 经验先进草稿：默认做法的建议改草稿对应节，本次例外只记案例不进草稿节，
// 被否定的做法记为反例并撤回其草稿提案。未被采纳的草稿永远不改正式版。
export async function submitSopLesson(workspaceRoot, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_sop_lesson');
  const sectionId = cleanSopText(input.sectionId, 40);
  const body = typeof input.body === 'string' ? input.body.trim().slice(0, 20000) : '';
  if (!SOP_SECTION_RE.test(sectionId) || !body) throw new Error('invalid_sop_lesson');
  return withScopedLock(itemLockKey(workspaceRoot, '__sop__'), async () => {
    const store = await readSopStore(workspaceRoot);
    const draft = store.draft || { id: 'sop-draft', updatedAt: '', sections: {}, lessons: [], counterexamples: [] };
    const lesson = {
      id: 'lesson-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      sectionId,
      title: cleanSopText(input.title, 200) || sectionId,
      body,
      scope: input.scope === 'case-only' ? 'case-only' : 'default',
      outcome: input.outcome === 'rejected' ? 'rejected' : 'adopted',
      supersedesLessonId: cleanSopText(input.supersedesLessonId, 100),
      reason: cleanSopText(input.reason, 500),
      caseId: cleanSopText(input.caseId, 100),
      createdAt: new Date().toISOString(),
    };
    if (lesson.outcome === 'rejected') {
      if (!lesson.supersedesLessonId) throw new Error('invalid_sop_lesson');
      const target = draft.lessons.find((entry) => entry.id === lesson.supersedesLessonId);
      if (!target) throw new Error('sop_lesson_not_found');
      if (draft.sections[sectionId]?.sourceLessonId === target.id) delete draft.sections[sectionId];
      draft.counterexamples.push({
        lessonId: target.id, sectionId: target.sectionId, title: target.title, body: target.body,
        reason: lesson.reason, recordedAt: lesson.createdAt,
      });
    } else if (lesson.scope === 'default') {
      draft.sections[sectionId] = { title: lesson.title, body: lesson.body, sourceLessonId: lesson.id };
    }
    draft.lessons.push(lesson);
    draft.updatedAt = lesson.createdAt;
    store.draft = draft;
    await writeSopStore(workspaceRoot, store);
    return { draft, lesson };
  });
}

// 只采纳一节：草稿里其他节与正式版其他节都不动，生成新修订。
export async function adoptSopSection(workspaceRoot, sectionIdInput) {
  const sectionId = cleanSopText(sectionIdInput, 40);
  if (!SOP_SECTION_RE.test(sectionId)) throw new Error('invalid_sop_lesson');
  return withScopedLock(itemLockKey(workspaceRoot, '__sop__'), async () => {
    const store = await readSopStore(workspaceRoot);
    const proposal = store.draft?.sections?.[sectionId];
    if (!proposal || !proposal.body) throw new Error('sop_section_not_proposed');
    const now = new Date().toISOString();
    const sections = currentSopSections(store).map((section) => section.id === sectionId
      ? { id: sectionId, title: proposal.title || section.title, body: proposal.body, updatedAt: now }
      : section);
    if (!sections.some((section) => section.id === sectionId)) {
      sections.push({ id: sectionId, title: proposal.title || sectionId, body: proposal.body, updatedAt: now });
    }
    const revision = {
      revision: store.currentRevision + 1, sections,
      note: '采纳「' + sectionId + '」一节', basedOnRevision: store.currentRevision, createdAt: now,
    };
    store.revisions.push(revision);
    store.currentRevision = revision.revision;
    delete store.draft.sections[sectionId];
    store.draft.updatedAt = now;
    await writeSopStore(workspaceRoot, store);
    return { currentRevision: store.currentRevision, revision, sections, draft: store.draft };
  });
}

// 回退不是删除：以目标版内容生成一个新修订，历史仍可查。
export async function rollbackSop(workspaceRoot, revisionInput) {
  const targetRevision = Number(revisionInput);
  if (!Number.isInteger(targetRevision) || targetRevision < 1) throw new Error('sop_revision_not_found');
  return withScopedLock(itemLockKey(workspaceRoot, '__sop__'), async () => {
    const store = await readSopStore(workspaceRoot);
    const target = store.revisions.find((entry) => entry.revision === targetRevision);
    if (!target) throw new Error('sop_revision_not_found');
    const now = new Date().toISOString();
    const revision = {
      revision: store.currentRevision + 1,
      sections: target.sections.map((section) => ({ ...section, updatedAt: now })),
      note: '回退到 v' + targetRevision, basedOnRevision: targetRevision, createdAt: now,
    };
    store.revisions.push(revision);
    store.currentRevision = revision.revision;
    await writeSopStore(workspaceRoot, store);
    return { currentRevision: store.currentRevision, revision, sections: revision.sections, draft: store.draft };
  });
}
