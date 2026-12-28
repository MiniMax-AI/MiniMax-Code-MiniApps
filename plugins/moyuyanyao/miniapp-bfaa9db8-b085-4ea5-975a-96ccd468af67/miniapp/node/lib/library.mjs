// Material library: configured root folders, a recursive video scan, and a
// metadata cache filled by background ffprobe runs.

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { probeVideo } from './util.mjs';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.flv', '.m4v', '.ts', '.wmv', '.mpg', '.mpeg']);
const SKIP_DIR = new Set(['node_modules', '.git', '.svn', 'AppData', '$RECYCLE.BIN', 'System Volume Information', '.cache', '.venv', '__pycache__']);
const MAX_DEPTH = 7;
const MAX_FILES_PER_ROOT = 6000;
const PROBE_CONCURRENCY = 6;

export function fileId(path) {
  return createHash('sha1').update(path).digest('hex').slice(0, 16);
}

export class Library extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.roots = [];
    this.files = new Map();
    this.meta = new Map();
    this.scanning = false;
    this.progress = { done: 0, total: 0 };
  }

  async init(defaultRoots) {
    const saved = await this.store.readJson('roots.json', null);
    const roots = saved?.roots?.length ? saved.roots : defaultRoots;
    this.roots = roots.map((root) => ({ ...root, id: fileId(root.path) }));
    await this.store.writeJson('roots.json', { roots: this.roots });

    const cached = await this.store.readJson('files.json', null);
    if (cached?.files?.length) {
      for (const file of cached.files) this.files.set(file.id, file);
      for (const [id, meta] of Object.entries(cached.meta || {})) this.meta.set(id, meta);
    }
  }

  listRoots() {
    return this.roots;
  }

  listFiles() {
    return Array.from(this.files.values());
  }

  getMeta(id) {
    return this.meta.get(id) || null;
  }

  getFile(id) {
    return this.files.get(id) || null;
  }

  async addRoot(path) {
    const info = await stat(path).catch(() => null);
    if (!info || !info.isDirectory()) throw new Error('目录不存在或不可读');
    const root = { path, label: path.split(sep).filter(Boolean).pop() || path, addedAt: Date.now() };
    root.id = fileId(path);
    if (this.roots.some((r) => r.id === root.id)) return root;
    this.roots.push(root);
    await this.store.writeJson('roots.json', { roots: this.roots });
    return root;
  }

  async removeRoot(id) {
    this.roots = this.roots.filter((r) => r.id !== id);
    const keep = new Set();
    for (const root of this.roots) {
      for (const file of this.files.values()) {
        if (file.rootId === root.id) keep.add(file.id);
      }
    }
    for (const id2 of Array.from(this.files.keys())) {
      if (!keep.has(id2)) {
        this.files.delete(id2);
        this.meta.delete(id2);
      }
    }
    await this.store.writeJson('roots.json', { roots: this.roots });
  }

  async scan() {
    if (this.scanning) return { scanned: 0 };
    this.scanning = true;
    this.progress = { done: 0, total: 0 };
    let found = 0;
    try {
      for (const root of this.roots) {
        const collected = [];
        await this.walk(root.path, root.path, 0, collected);
        for (const item of collected) {
          const id = fileId(item.path);
          this.files.set(id, {
            id,
            rootId: root.id,
            path: item.path,
            name: item.name,
            dir: item.dir,
            relPath: relative(root.path, item.path),
            size: item.size,
            mtimeMs: item.mtimeMs,
            meta: this.meta.get(id) || null,
          });
          found += 1;
        }
        this.emit('change', { type: 'scan', rootId: root.id, total: this.files.size });
      }
      await this.store.writeJson('files.json', {
        files: Array.from(this.files.values()),
        meta: Object.fromEntries(this.meta),
      });
      this.probeAll();
    } finally {
      this.scanning = false;
    }
    return { scanned: found };
  }

  async walk(current, rootPath, depth, out) {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES_PER_ROOT) return;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (out.length >= MAX_FILES_PER_ROOT) return;
      if (entry.name.startsWith('.') && entry.name !== '.') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIR.has(entry.name)) continue;
        await this.walk(full, rootPath, depth + 1, out);
      } else if (entry.isFile()) {
        const ext = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase();
        if (!VIDEO_EXT.has(ext)) continue;
        const info = await stat(full).catch(() => null);
        if (!info) continue;
        out.push({
          path: full,
          name: entry.name,
          dir: current,
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      }
    }
  }

  async probeAll(tools) {
    const pending = Array.from(this.files.values()).filter((f) => !this.meta.has(f.id));
    this.progress = { done: 0, total: pending.length };
    if (!pending.length) return;
    let cursor = 0;
    let done = 0;
    const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, pending.length) }, async () => {
      while (cursor < pending.length) {
        const item = pending[cursor];
        cursor += 1;
        const meta = await probeVideo(item.path, tools).catch((error) => ({
          error: error.message || '探测失败',
        }));
        this.meta.set(item.id, meta);
        const file = this.files.get(item.id);
        if (file) file.meta = meta;
        done += 1;
        this.progress = { done, total: pending.length };
        this.emit('change', { type: 'probe', id: item.id, meta });
      }
    });
    await Promise.all(workers);
    await this.store.writeJson('files.json', {
      files: Array.from(this.files.values()),
      meta: Object.fromEntries(this.meta),
    });
    this.emit('change', { type: 'probe-done' });
  }

  async refreshMeta(id, tools) {
    const file = this.files.get(id);
    if (!file) throw new Error('文件不存在');
    const meta = await probeVideo(file.path, tools);
    this.meta.set(id, meta);
    file.meta = meta;
    return meta;
  }
}
