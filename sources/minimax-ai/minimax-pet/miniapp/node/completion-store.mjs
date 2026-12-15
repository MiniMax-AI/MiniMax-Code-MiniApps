import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { completionRecord } from '../client/completion-inbox.mjs';

export function createCompletionStore(dataDir, { readFile: read = readFile } = {}) {
  const file = join(dataDir, 'completions.json');
  let queue = Promise.resolve();
  let records, loading;
  function load() {
    if (records) return Promise.resolve(records);
    return loading ??= (async () => {
      let data;
      try { data = JSON.parse(await read(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (data && (data.version !== 1 || !Array.isArray(data.records))) throw new Error('completion_store_invalid');
      records ??= new Map((data?.records || []).map(completionRecord).filter(Boolean).map((row) => [row.sessionId, row]));
      return records;
    })().finally(() => { loading = null; });
  }
  return {
    get() {
      const result = queue.then(async () => [...(await load()).values()]);
      queue = result.catch(() => {});
      return result;
    },
    apply(change) {
      const result = queue.then(async () => {
        const values = await load();
        const row = change?.action === 'complete' ? completionRecord(change.row) : null;
        const current = values.get(row?.sessionId || change?.sessionId);
        const sameTurnUpgrade = Boolean(row && current && current.turnId === row.turnId && !current.viewed && !row.viewed &&
          (row.text.length > current.text.length || (current.truncated && !row.truncated && row.text.length >= current.text.length)));
        const next = row && (current?.turnId !== row.turnId || sameTurnUpgrade) && (!current || row.updatedAtMs >= current.updatedAtMs) ? row :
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
