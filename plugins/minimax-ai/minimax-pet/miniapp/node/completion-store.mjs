import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { completionRecord } from '../client/completion-inbox.mjs';

export function createCompletionStore(dataDir) {
  const file = join(dataDir, 'completions.json');
  let queue = Promise.resolve();
  let records;
  async function load() {
    if (records) return records;
    let data;
    try { data = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (data && (data.version !== 1 || !Array.isArray(data.records))) throw new Error('completion_store_invalid');
    records = new Map((data?.records || []).map(completionRecord).filter(Boolean).map((row) => [row.sessionId, row]));
    return records;
  }
  return {
    async get() { await queue; return [...(await load()).values()]; },
    apply(change) {
      const result = queue.then(async () => {
        const values = await load();
        const row = change?.action === 'complete' ? completionRecord(change.row) : null;
        const current = values.get(row?.sessionId || change?.sessionId);
        const next = row && current?.turnId !== row.turnId && (!current || row.updatedAtMs >= current.updatedAtMs) ? row :
          change?.action === 'view' && current && !current.viewed && current.turnId === change.turnId ? { ...current, text: '', truncated: false, exactPrefix: false, viewed: true } : null;
        if (!next) return;
        const updated = new Map(values).set(next.sessionId, next);
        const temporary = join(dataDir, `.completions-${randomUUID()}.tmp`);
        await mkdir(dataDir, { recursive: true });
        try {
          await writeFile(temporary, JSON.stringify({ version: 1, records: [...updated.values()] }), { mode: 0o600, flag: 'wx' });
          await rename(temporary, file);
          records = updated;
        } finally { await rm(temporary, { force: true }).catch(() => {}); }
      });
      queue = result.catch(() => {});
      return result;
    },
    flush: () => queue,
  };
}
