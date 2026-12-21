import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { itemLockKey, withScopedLock } from '../lib/locks.mjs';
import { CASE_ID_RE, readCase, saveCaseDraftUnlocked } from './cases.mjs';

const INTERVIEW_VERSION = 1;
const INTERVIEW_STATUSES = ['disabled', 'interview', 'outline', 'rephrase', 'draft', 'done'];
const TURN_ROLES = ['author', 'assistant'];
const TURN_KINDS = ['answer', 'question', 'reference', 'correction', 'note'];

function interviewPath(projectRoot, caseId) {
  return join(projectRoot, caseId, 'interview.json');
}

function disabledInterview() {
  const now = new Date().toISOString();
  return {
    version: INTERVIEW_VERSION,
    revision: 0,
    enabled: false,
    status: 'disabled',
    topic: '',
    audience: '',
    goal: '',
    thesis: '',
    outline: '',
    omissions: [],
    referencePoints: [],
    turns: [],
    draft: '',
    draftCaseRevision: null,
    createdAt: now,
    updatedAt: now,
  };
}

function cleanText(value, limit) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > limit) throw new Error('invalid_interview');
  return value;
}

function cleanList(value, limit = 100) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > limit) throw new Error('invalid_interview');
  return value.map((entry) => {
    if (typeof entry !== 'string' || entry.length > 2000) throw new Error('invalid_interview');
    return entry;
  });
}

function normalizeInterview(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('interview_state_invalid');
  if (raw.version !== INTERVIEW_VERSION || !Number.isInteger(raw.revision) || raw.revision < 0) throw new Error('interview_state_invalid');
  if (typeof raw.enabled !== 'boolean' || !INTERVIEW_STATUSES.includes(raw.status)) throw new Error('interview_state_invalid');
  if (!Array.isArray(raw.turns) || raw.turns.length > 500) throw new Error('interview_state_invalid');
  const turns = raw.turns.map((turn) => {
    if (!turn || typeof turn !== 'object' || !TURN_ROLES.includes(turn.role) || !TURN_KINDS.includes(turn.kind)) throw new Error('interview_state_invalid');
    if (typeof turn.id !== 'string' || typeof turn.content !== 'string' || turn.content.length > 100_000) throw new Error('interview_state_invalid');
    return {
      id: turn.id,
      role: turn.role,
      kind: turn.kind,
      content: turn.content,
      createdAt: typeof turn.createdAt === 'string' ? turn.createdAt : new Date().toISOString(),
    };
  });
  return {
    version: INTERVIEW_VERSION,
    revision: raw.revision,
    enabled: raw.enabled,
    status: raw.status,
    topic: cleanText(raw.topic, 2000),
    audience: cleanText(raw.audience, 2000),
    goal: cleanText(raw.goal, 4000),
    thesis: cleanText(raw.thesis, 4000),
    outline: cleanText(raw.outline, 100_000),
    omissions: cleanList(raw.omissions),
    referencePoints: cleanList(raw.referencePoints),
    turns,
    draft: cleanText(raw.draft, 2_000_000),
    draftCaseRevision: Number.isInteger(raw.draftCaseRevision) && raw.draftCaseRevision > 0 ? raw.draftCaseRevision : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export async function readInterview(projectRoot, caseId) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  let text;
  try {
    text = await readFile(interviewPath(projectRoot, caseId), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return disabledInterview();
    throw error;
  }
  try {
    return normalizeInterview(JSON.parse(text));
  } catch {
    throw new Error('interview_state_invalid');
  }
}

async function requireArticleCase(projectRoot, caseId) {
  if (!CASE_ID_RE.test(caseId)) throw new Error('invalid_case_id');
  const current = await readCase(projectRoot, caseId);
  if (current.format !== 'article') throw new Error('interview_video_not_allowed');
  return current;
}

function assertRevision(current, baseRevision) {
  if (!Number.isInteger(baseRevision) || baseRevision < 0) throw new Error('invalid_interview');
  if (current.revision !== baseRevision) throw new Error('interview_revision_conflict');
}

export async function saveInterview(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_interview');
  await requireArticleCase(projectRoot, caseId);
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readInterview(projectRoot, caseId);
    assertRevision(current, input.baseRevision);
    const now = new Date().toISOString();
    const next = normalizeInterview({
      version: INTERVIEW_VERSION,
      revision: current.revision + 1,
      enabled: input.enabled !== false,
      status: input.enabled === false ? 'disabled' : (INTERVIEW_STATUSES.includes(input.status) ? input.status : 'interview'),
      topic: cleanText(input.topic, 2000),
      audience: cleanText(input.audience, 2000),
      goal: cleanText(input.goal, 4000),
      thesis: cleanText(input.thesis, 4000),
      outline: cleanText(input.outline, 100_000),
      omissions: cleanList(input.omissions),
      referencePoints: cleanList(input.referencePoints),
      turns: current.turns,
      draft: cleanText(input.draft, 2_000_000),
      draftCaseRevision: current.draftCaseRevision,
      createdAt: current.createdAt,
      updatedAt: now,
    });
    await writeTextAtomic(interviewPath(projectRoot, caseId), JSON.stringify(next, null, 2) + '\n');
    return next;
  });
}

export async function appendInterviewTurn(projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_interview');
  if (!TURN_ROLES.includes(input.role) || !TURN_KINDS.includes(input.kind)) throw new Error('invalid_interview');
  if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 100_000) throw new Error('invalid_interview');
  await requireArticleCase(projectRoot, caseId);
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const current = await readInterview(projectRoot, caseId);
    if (!current.enabled) throw new Error('interview_not_enabled');
    assertRevision(current, input.baseRevision);
    const turn = {
      id: 'turn-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 8),
      role: input.role,
      kind: input.kind,
      content: input.content,
      createdAt: new Date().toISOString(),
    };
    const next = {
      ...current,
      revision: current.revision + 1,
      turns: [...current.turns, turn],
      updatedAt: turn.createdAt,
    };
    await writeTextAtomic(interviewPath(projectRoot, caseId), JSON.stringify(next, null, 2) + '\n');
    return { interview: next, turn };
  });
}

export async function applyInterviewDraft(workspaceRoot, projectRoot, caseId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_interview');
  if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 2_000_000) throw new Error('invalid_interview_draft');
  if (!Number.isInteger(input.baseCaseRevision) || input.baseCaseRevision < 1) throw new Error('invalid_interview');
  await requireArticleCase(projectRoot, caseId);
  return withScopedLock(itemLockKey(projectRoot, caseId), async () => {
    const currentCase = await readCase(projectRoot, caseId);
    if (currentCase.revision !== input.baseCaseRevision) throw new Error('case_revision_conflict');
    const currentInterview = await readInterview(projectRoot, caseId);
    if (!currentInterview.enabled) throw new Error('interview_not_enabled');
    assertRevision(currentInterview, input.baseInterviewRevision);
    if (input.content !== currentInterview.draft) throw new Error('interview_draft_conflict');
    const savedCase = await saveCaseDraftUnlocked(workspaceRoot, projectRoot, caseId, {
      content: input.content,
      baseRevision: currentCase.revision,
    });
    const nextInterview = {
      ...currentInterview,
      revision: currentInterview.revision + 1,
      status: 'done',
      draftCaseRevision: savedCase.revision,
      updatedAt: new Date().toISOString(),
    };
    await writeTextAtomic(interviewPath(projectRoot, caseId), JSON.stringify(nextInterview, null, 2) + '\n');
    return { case: savedCase, interview: nextInterview };
  });
}
