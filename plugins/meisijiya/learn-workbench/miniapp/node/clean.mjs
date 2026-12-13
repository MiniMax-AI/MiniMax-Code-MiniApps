import { existsSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveInside } from './fsx.mjs';
import { artifactPaths, STATE_RELS, WORKBENCH_DIR } from './policy.mjs';
import { ensureScaffold } from './scaffold.mjs';
import {
  dropLessonSessions,
  forgetWorkspace,
  markClean,
  mutateAnnotations,
  readMeta,
  reconcileWorkspaceFiles,
  workspaceId,
  writeMeta,
} from './store.mjs';

/**
 * What 「清理产物」 offers, and what each key deletes.
 *
 * Paths come from the artifact table — the clean view owns only the clean
 * semantics: which artifacts form one key, which keys start selected, and which
 * side effects follow a deletion. Callers (the route, the client, the tests)
 * ask this module instead of keeping their own copy of the list.
 */
const dirLabel = (id) => artifactPaths(id)[0] + '/';

const ROWS = [
  { key: 'lessons', ids: ['lesson'], label: dirLabel('lesson'), hint: '课程 HTML', default: true },
  { key: 'reference', ids: ['reference'], label: dirLabel('reference'), hint: '速查文档', default: true },
  { key: 'records', ids: ['records'], label: dirLabel('records'), hint: '学习记录', default: true },
  { key: 'notes', ids: ['notes'], label: dirLabel('notes'), hint: '提炼出的笔记', default: true },
  { key: 'assets', ids: ['assets'], label: dirLabel('assets'), hint: '共享样式 course.css', default: true },
  {
    key: 'docs',
    ids: ['mission', 'resources', 'glossary', 'preferences', 'curriculumDoc'],
    label: 'MISSION / RESOURCES / GLOSSARY / NOTES / CURRICULUM',
    hint: '前置文档',
    default: false,
  },
  {
    key: 'state',
    ids: null,
    label: WORKBENCH_DIR + '/',
    hint: '会话、批注、课纲状态（清理后会从列表移除）',
    default: false,
  },
];

/** The list the client renders and the route validates against. */
export function cleanTargets() {
  return ROWS.map((row) => ({
    key: row.key,
    label: row.label,
    hint: row.hint,
    default: row.default,
    paths: row.ids ? row.ids.flatMap((id) => artifactPaths(id)) : [WORKBENCH_DIR],
  }));
}

/** Unknown keys are dropped, so a stale client cannot delete something else. */
export function cleanKeys(value) {
  const known = new Set(ROWS.map((row) => row.key));
  return Array.isArray(value) ? value.filter((key) => known.has(key)) : [];
}

/**
 * Delete the selected keys and repair what pointed at them.
 * Removing the state directory also removes the workspace from the registry; the
 * caller stops and awaits its running turns first.
 */
export async function cleanWorkspace(root, keys) {
  const wanted = cleanKeys(keys);
  const rows = cleanTargets().filter((item) => wanted.includes(item.key));
  // Claim the paths before the first rm: a turn that is still winding down must
  // not restore them or write the state directory back.
  markClean(root, { keys: wanted, paths: rows.flatMap((row) => row.paths) });
  const removed = [];
  for (const row of rows) {
    for (const rel of row.paths) {
      const absolute = resolveInside(root, rel);
      if (!existsSync(absolute)) continue;
      await rm(absolute, { recursive: true, force: true });
      removed.push(rel);
    }
  }

  const workspaceGone = wanted.includes('state');
  const effects = { notesPruned: 0, lessonsReset: 0 };

  if (workspaceGone) {
    await forgetWorkspace(workspaceId(root));
    // Sweep once more: a turn that outlived the abort may have written the state
    // directory back between the delete and the forget.
    await rm(resolveInside(root, WORKBENCH_DIR), { recursive: true, force: true });
    return { removed, workspaceGone, effects };
  }

  const reconciled = await reconcileWorkspaceFiles(root, {
    lessons: wanted.includes('lessons'),
    notes: wanted.includes('notes'),
  });
  effects.notesPruned = reconciled.notesPruned;
  effects.lessonsReset = reconciled.lessonsReset;

  return { removed, workspaceGone, effects };
}

/**
 * A rewritten syllabus starts over: the imported curriculum carries no lesson
 * state, so the old course files, learning records, annotations and branch
 * sessions go with it. Used both by the app's 「重写课纲」 and by a main-session
 * rewrite that wrote "restart": true.
 */
export async function resetCourses(root) {
  const paths = [artifactPaths('lesson')[0], artifactPaths('records')[0]];
  markClean(root, { keys: ['lessons', 'records'], paths });
  const removed = [];
  for (const rel of paths) {
    const absolute = resolveInside(root, rel);
    if (!existsSync(absolute)) continue;
    await rm(absolute, { recursive: true, force: true });
    removed.push(rel);
  }
  await mutateAnnotations(root, () => ({ schemaVersion: 1, items: [] }));
  const sessions = await dropLessonSessions(root);
  const meta = (await readMeta(root)) ?? {};
  // The reading state a page keeps (scroll, practice, folded blocks) lives in
  // the browser; this marker tells the app to throw that away too.
  await writeMeta(root, { ...meta, resetAt: Date.now() });
  await ensureScaffold(root, { topic: meta.topic || path.basename(root) });
  return { removed, sessions };
}

/**
 * The whole course environment, not the workspace itself: mission, sources,
 * curriculum documents, lessons, records, reference pages and the machine state
 * that pointed at them. The directory stays registered, reads as unconfigured,
 * and the app leads the user into the setup session again. Notes are kept.
 */
const RESET_PATHS = [
  artifactPaths('lesson')[0],
  artifactPaths('records')[0],
  artifactPaths('reference')[0],
  'MISSION.md',
  'RESOURCES.md',
  'GLOSSARY.md',
  'NOTES.md',
  'CURRICULUM.md',
  STATE_RELS.curriculum,
  STATE_RELS.curriculumBackup,
  STATE_RELS.annotations,
  STATE_RELS.sessions,
  STATE_RELS.context,
];

/** What one reset path holds right now, for the dry run. */
async function measurePath(absolute) {
  const info = await stat(absolute).catch(() => null);
  if (!info) return null;
  if (info.isFile()) return { kind: 'file', files: 1, bytes: info.size };
  if (!info.isDirectory()) return { kind: 'other', files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(absolute, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath || absolute, entry.name);
    const size = await stat(full).then((item) => item.size, () => 0);
    files += 1;
    bytes += size;
  }
  return { kind: 'dir', files, bytes };
}

/**
 * `dryRun` answers the only question that matters before a destructive reset:
 * exactly which paths, and how many files, go away — and touches nothing.
 */
export async function resetWorkspace(root, { dryRun = false } = {}) {
  const found = [];
  for (const rel of RESET_PATHS) {
    const info = await measurePath(resolveInside(root, rel));
    if (info) found.push({ rel, ...info });
  }
  if (dryRun) return { dryRun: true, paths: found };
  markClean(root, { keys: ['reset'], paths: RESET_PATHS });
  const removed = [];
  for (const { rel } of found) {
    await rm(resolveInside(root, rel), { recursive: true, force: true });
    removed.push(rel);
  }
  const meta = (await readMeta(root)) ?? {};
  await writeMeta(root, {
    ...meta,
    setupSessionId: '',
    mainSessionId: '',
    mainSeededAt: 0,
    resetAt: Date.now(),
  });
  await ensureScaffold(root, { topic: meta.topic || path.basename(root) });
  return { removed };
}
