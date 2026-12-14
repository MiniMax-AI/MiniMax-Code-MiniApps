import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

export async function loadState(path) {
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (saved && typeof saved === 'object') {
      return {
        scan: saved.scan ?? null,
        scanDir: typeof saved.scanDir === 'string' ? saved.scanDir : '',
        plans: saved.plans ?? {},
        regroup: saved.regroup ?? null,
        relocate: saved.relocate ?? null,
      };
    }
  } catch {
    // First run: nothing saved yet.
  }
  return { scan: null, scanDir: '', plans: {}, regroup: null, relocate: null };
}

export async function saveState(path, state) {
  const temporary = path + '.' + randomBytes(4).toString('hex') + '.tmp';
  await writeFile(temporary, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
  await rename(temporary, path);
}

/** What the page needs about one report entry; the full plan stays on disk. */
export function publicEntry(entry) {
  const plan = entry && typeof entry.plan === 'object' && entry.plan ? entry.plan : {};
  return {
    sourceId: entry.sourceId ?? plan.sourceId ?? null,
    sourcePath: entry.sourcePath ?? null,
    status: entry.status ?? null,
    error: entry.error ?? null,
    title: plan.title ?? null,
    targetId: plan.targetId ?? null,
    existingTargetId: plan.existingTargetId ?? null,
    messageCount: plan.messageCount ?? null,
    workspace: plan.workspace ?? null,
    warnings: Array.isArray(plan.warnings) ? plan.warnings : [],
  };
}
