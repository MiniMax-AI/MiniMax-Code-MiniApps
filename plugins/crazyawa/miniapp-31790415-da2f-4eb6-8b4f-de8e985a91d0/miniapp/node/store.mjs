import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const STATUSES = new Set(['unmarked', 'mastered', 'review']);

function emptyState() {
  return { version: 1, items: [], updatedAt: Date.now() };
}

function normalizeItem(raw) {
  const status = STATUSES.has(raw?.status) ? raw.status : 'unmarked';
  const explanation = raw?.explanation ?? null;
  return {
    id: String(raw?.id ?? ''),
    number: String(raw?.number ?? '·'),
    numeric: typeof raw?.numeric === 'number' ? raw.numeric : null,
    title: String(raw?.title ?? ''),
    body: String(raw?.body ?? ''),
    status,
    source: String(raw?.source ?? 'none'),
    explanation: explanation && typeof explanation === 'object'
      ? {
          summary: String(explanation.summary ?? ''),
          code: String(explanation.code ?? ''),
          pitfalls: Array.isArray(explanation.pitfalls) ? explanation.pitfalls.map((p) => String(p)) : [],
        }
      : null,
    createdAt: Number(raw?.createdAt ?? Date.now()),
    updatedAt: Number(raw?.updatedAt ?? Date.now()),
    reviewedAt: raw?.reviewedAt ? Number(raw.reviewedAt) : null,
    reviewCount: Number(raw?.reviewCount ?? 0),
  };
}

/**
 * Durable state for the review board, stored as one JSON document in the Host data dir.
 * Writes are atomic (temp file + rename) and serialised so a crash cannot truncate the file.
 */
export async function createStore(context) {
  const dir = context.dataDir;
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'state.json');

  let state = emptyState();
  let warning = '';

  try {
    const raw = await readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) throw new Error('bad_state_file');
    state = { version: 1, items: parsed.items.map(normalizeItem), updatedAt: Number(parsed.updatedAt ?? Date.now()) };
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      const backup = join(dir, `state.corrupt-${Date.now()}.json`);
      try {
        await rename(file, backup);
        warning = '本地学习记录文件损坏，已保留原文件副本，本次从空列表开始。';
      } catch {
        warning = '本地学习记录文件无法读取，本次从空列表开始。';
      }
    }
  }

  let queue = Promise.resolve();

  function snapshot() {
    const items = state.items;
    return {
      items,
      stats: {
        total: items.length,
        mastered: items.filter((item) => item.status === 'mastered').length,
        review: items.filter((item) => item.status === 'review').length,
        unmarked: items.filter((item) => item.status === 'unmarked').length,
        withExplanation: items.filter((item) => Boolean(item.explanation)).length,
      },
      warning,
      updatedAt: state.updatedAt,
    };
  }

  function persist() {
    queue = queue.then(async () => {
      state.updatedAt = Date.now();
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
      await rename(tmp, file);
    });
    return queue;
  }

  return {
    snapshot,
    persist,
    list: () => state.items,
    find: (id) => state.items.find((item) => item.id === id) ?? null,
    add(item) {
      state.items.push(item);
    },
    replaceAll(items) {
      state.items = items;
    },
    update(id, patch) {
      const item = state.items.find((entry) => entry.id === id);
      if (!item) return null;
      Object.assign(item, patch, { updatedAt: Date.now() });
      return item;
    },
    remove(id) {
      const before = state.items.length;
      state.items = state.items.filter((item) => item.id !== id);
      return state.items.length !== before;
    },
  };
}
