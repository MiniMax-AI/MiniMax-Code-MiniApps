import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJSON } from './files.mjs';

const fail = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
const damaged = () => fail('The folder file is damaged. The analyses themselves are not affected.', 'FOLDERS_DAMAGED', 503);
const same = (a, b) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** Folders for the list of analyses. Takes the same operations as BLACKICE's, kept in one small file. */
export class Folders {
  constructor({ dataDir }) { this.file = path.join(dataDir, 'analysis-folders.json'); this.queue = Promise.resolve(); }
  async read() {
    let value;
    try { value = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (cause) {
      if (cause.code === 'ENOENT') return { revision: 0, folders: [], assignments: {} };
      throw cause instanceof SyntaxError ? damaged() : cause;
    }
    if (!Array.isArray(value?.folders) || !value.assignments || typeof value.assignments !== 'object') throw damaged();
    return value;
  }
  /** What the page shows. A damaged file hides the folders, never the analyses. */
  async view() {
    try { return await this.read(); }
    catch (cause) { if (cause.code !== 'FOLDERS_DAMAGED') throw cause; return { revision: 0, folders: [], assignments: {} }; }
  }
  change(work) {
    const next = this.queue.then(async () => {
      const state = await this.read();
      if (work(state) === false) return;
      state.revision += 1;
      await atomicJSON(this.file, state);
    });
    this.queue = next.catch(() => {});
    return next;
  }
  forget(id) { return this.change(state => Object.hasOwn(state.assignments, id) && delete state.assignments[id]); }
  edit(input, exists) {
    const operations = input?.operations;
    if (!Array.isArray(operations) || !operations.length || operations.length > 30) throw fail('Give 1 to 30 folder operations.', 'FOLDER_EDIT');
    return this.change(state => {
      if (input.expectedRevision !== state.revision) throw fail('The folders changed. Try again.', 'FOLDER_REVISION', 409);
      const find = id => {
        const folder = state.folders.find(item => item.id === id);
        if (!folder) throw fail('That folder was not found.', 'FOLDER_NOT_FOUND', 404);
        return folder;
      };
      const named = (value, parentId, self) => {
        const name = typeof value === 'string' ? value.trim() : '';
        if (!name || name.length > 60) throw fail('Use a folder name of 1 to 60 characters.', 'FOLDER_NAME');
        if (state.folders.some(folder => folder !== self && folder.parentId === parentId && same(folder.name, name))) throw fail('That folder already exists.', 'FOLDER_EXISTS', 409);
        return name;
      };
      for (const op of operations) {
        if (op?.type === 'create_folder') {
          const parentId = op.parentId ?? null;
          if (parentId) find(parentId);
          if (state.folders.length >= 250) throw fail('There are too many folders.', 'FOLDER_LIMIT', 413);
          state.folders.push({ id: 'fld_' + randomUUID().replaceAll('-', ''), name: named(op.name, parentId), parentId });
        } else if (op?.type === 'rename_folder') {
          const folder = find(op.folderId);
          folder.name = named(op.name, folder.parentId, folder);
        } else if (op?.type === 'delete_folder') {
          const folder = find(op.folderId);
          if (state.folders.some(item => item.parentId === folder.id) || Object.values(state.assignments).includes(folder.id)) throw fail('Move the folder contents before deleting it.', 'FOLDER_NOT_EMPTY', 409);
          state.folders.splice(state.folders.indexOf(folder), 1);
        } else if (op?.type === 'assign') {
          if (typeof op.rootId !== 'string' || !exists(op.rootId)) throw fail('That analysis was not found.', 'ANALYSIS_NOT_FOUND', 404);
          if (op.folderId) state.assignments[op.rootId] = find(op.folderId).id;
          else delete state.assignments[op.rootId];
        } else throw fail('Unsupported folder operation.', 'FOLDER_EDIT');
      }
      return true;
    });
  }
}
