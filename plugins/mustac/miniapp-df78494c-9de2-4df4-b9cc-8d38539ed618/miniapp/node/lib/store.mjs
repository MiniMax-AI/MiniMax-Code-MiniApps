import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function emptyState() {
  return {
    settings: { wowRoot: '', flavor: '', theme: 'system' },
    sessions: {},
    requests: [],
    updatedAt: 0,
  };
}

export class Store {
  constructor(file) {
    this.file = file;
    this.state = emptyState();
    this.queue = Promise.resolve();
  }

  async load() {
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const base = emptyState();
        this.state = Object.assign(base, parsed);
        this.state.settings = Object.assign(base.settings, parsed.settings || {});
        this.state.sessions = parsed.sessions || {};
        this.state.requests = Array.isArray(parsed.requests) ? parsed.requests : [];
      }
    } catch (error) {
      this.state = emptyState();
    }
    return this.state;
  }

  async save() {
    this.state.updatedAt = Date.now();
    const snapshot = JSON.stringify(this.state, null, 2);
    this.queue = this.queue.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const temp = this.file + '.tmp';
      await writeFile(temp, snapshot, 'utf8');
      await rename(temp, this.file);
    }).catch(function (error) {
      return error;
    });
    return this.queue;
  }
}
