// Durable state for the Mini App: parsed documents and generated evaluations.
// Everything lives under the Host-owned dataDir and is written atomically.

import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function createStore(dataDir) {
  const documentsDir = join(dataDir, 'documents');
  const evaluationsDir = join(dataDir, 'evaluations');

  async function ensure() {
    await mkdir(documentsDir, { recursive: true });
    await mkdir(evaluationsDir, { recursive: true });
  }

  async function writeJson(dir, id, payload) {
    const target = join(dir, `${id}.json`);
    const temp = join(dir, `${id}.json.tmp`);
    await writeFile(temp, JSON.stringify(payload, null, 2), 'utf8');
    await rename(temp, target);
  }

  async function readJson(dir, id) {
    try {
      const raw = await readFile(join(dir, `${id}.json`), 'utf8');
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
      try {
        await unlink(join(documentsDir, `${id}.json`));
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
      try {
        await unlink(join(evaluationsDir, `${id}.json`));
      } catch {
        /* already gone */
      }
    },
  };
}
