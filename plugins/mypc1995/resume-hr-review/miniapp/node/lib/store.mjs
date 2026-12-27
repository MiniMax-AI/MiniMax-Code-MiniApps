// Durable state for the Mini App: parsed documents and generated evaluations.
// Everything lives under the Host-owned dataDir and is written atomically.

import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve a stored item path. Ids arrive from request bodies, so they are
 * validated against the UUID shape and the resolved path is kept inside `dir`:
 * a value such as `../../outside` must never reach the filesystem.
 */
function itemPath(dir, id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
  const base = resolve(dir);
  const target = resolve(join(base, `${id}.json`));
  if (!target.startsWith(base + sep)) return null;
  return target;
}

export function createStore(dataDir) {
  const documentsDir = join(dataDir, 'documents');
  const evaluationsDir = join(dataDir, 'evaluations');

  async function ensure() {
    await mkdir(documentsDir, { recursive: true });
    await mkdir(evaluationsDir, { recursive: true });
  }

  async function writeJson(dir, id, payload) {
    const target = itemPath(dir, id);
    if (!target) throw new Error('invalid_id');
    const temp = `${target}.tmp`;
    await writeFile(temp, JSON.stringify(payload, null, 2), 'utf8');
    await rename(temp, target);
  }

  async function readJson(dir, id) {
    const target = itemPath(dir, id);
    if (!target) return null;
    try {
      const raw = await readFile(target, 'utf8');
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async function listJson(dir) {
    try {
      const names = await readdir(dir);
      const items = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const payload = await readJson(dir, name.replace(/\.json$/, ''));
        if (payload) items.push(payload);
      }
      return items;
    } catch {
      return [];
    }
  }

  return {
    async saveDocument(document) {
      await ensure();
      await writeJson(documentsDir, document.id, document);
      return document;
    },
    async getDocument(id) {
      return readJson(documentsDir, id);
    },
    async listDocuments() {
      await ensure();
      return listJson(documentsDir);
    },
    async deleteDocument(id) {
      await ensure();
      const target = itemPath(documentsDir, id);
      if (!target) return;
      try {
        await unlink(target);
      } catch {
        /* already gone */
      }
    },
    async saveEvaluation(evaluation) {
      await ensure();
      await writeJson(evaluationsDir, evaluation.id, evaluation);
      return evaluation;
    },
    async getEvaluation(id) {
      return readJson(evaluationsDir, id);
    },
    async listEvaluations() {
      await ensure();
      const items = await listJson(evaluationsDir);
      return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },
    async deleteEvaluation(id) {
      await ensure();
      const target = itemPath(evaluationsDir, id);
      if (!target) return;
      try {
        await unlink(target);
      } catch {
        /* already gone */
      }
    },
  };
}
