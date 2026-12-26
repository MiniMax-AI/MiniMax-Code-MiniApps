// 持久化：目标、变更记录、快照、设置。
// 所有写入都落到 context.dataDir（宿主为每个插件隔离的目录）。

import { mkdir, readFile, writeFile, rename, rm, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { nowIso, nextSeq, safeJsonParse, isSafePathSegment } from './util.mjs';

const MAX_CHANGES = 800;
const MAX_SNAPSHOTS_PER_TARGET = 40;

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.targetsFile = join(dataDir, 'targets.json');
    this.changesFile = join(dataDir, 'changes.json');
    this.settingsFile = join(dataDir, 'settings.json');
    this.snapshotsDir = join(dataDir, 'snapshots');
    this.targets = [];
    this.changes = [];
    this.settings = {
      autoSummarize: false,
      webhookUrl: '',
      desktopNotify: true,
      seeded: false,
    };
    this._writeChain = Promise.resolve();
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    await mkdir(this.snapshotsDir, { recursive: true });
    const targets = await this._readJson(this.targetsFile);
    if (targets && Array.isArray(targets.targets)) {
      this.targets = targets.targets;
      this.settings = { ...this.settings, ...(targets.settings ?? {}) };
    }
    const changes = await this._readJson(this.changesFile);
    if (changes && Array.isArray(changes.changes)) this.changes = changes.changes;
    const settings = await this._readJson(this.settingsFile);
    if (settings) this.settings = { ...this.settings, ...settings };
    return this;
  }

  async _readJson(file) {
    try {
      const raw = await readFile(file, 'utf8');
      return safeJsonParse(raw, null);
    } catch {
      return null;
    }
  }

  _enqueue(task) {
    this._writeChain = this._writeChain.then(task).catch(() => {});
    return this._writeChain;
  }

  async _writeJson(file, value) {
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
  }

  persistTargets() {
    return this._enqueue(() => this._writeJson(this.targetsFile, {
      version: 1,
      targets: this.targets,
      settings: this.settings,
      savedAt: nowIso(),
    }));
  }

  persistChanges() {
    return this._enqueue(() => this._writeJson(this.changesFile, {
      version: 1,
      changes: this.changes,
      savedAt: nowIso(),
    }));
  }

  persistSettings() {
    return this._enqueue(() => this._writeJson(this.settingsFile, this.settings));
  }

  // ---- 目标 ----

  listTargets() {
    return this.targets;
  }

  getTarget(id) {
    return this.targets.find((t) => t.id === id) ?? null;
  }

  addTarget(target) {
    this.targets.push(target);
    this.persistTargets();
    return target;
  }

  updateTarget(id, patch) {
    const target = this.getTarget(id);
    if (!target) return null;
    Object.assign(target, patch, { updatedAt: nowIso() });
    this.persistTargets();
    return target;
  }

  removeTarget(id) {
    const index = this.targets.findIndex((t) => t.id === id);
    if (index < 0) return false;
    this.targets.splice(index, 1);
    this.persistTargets();
    return true;
  }

  // ---- 变更 ----

  addChange(change) {
    this.changes.unshift(change);
    if (this.changes.length > MAX_CHANGES) this.changes.length = MAX_CHANGES;
    this.persistChanges();
    return change;
  }

  listChanges({ category, since, limit = 200 } = {}) {
    let result = this.changes;
    if (category && category !== 'all') {
      result = result.filter((c) => c.category === category);
    }
    if (since) {
      const from = Date.parse(since);
      if (Number.isFinite(from)) {
        result = result.filter((c) => Date.parse(c.detectedAt) >= from);
      }
    }
    return result.slice(0, limit);
  }

  getChange(id) {
    return this.changes.find((c) => c.id === id) ?? null;
  }

  // ---- 快照 ----

  snapshotDir(targetId) {
    if (!isSafePathSegment(targetId)) throw new Error('unsafe_target_id');
    return join(this.snapshotsDir, targetId);
  }

  async saveSnapshot(targetId, snapshot) {
    const dir = this.snapshotDir(targetId);
    await mkdir(dir, { recursive: true });
    const id = `${snapshot.fetchedAt.replace(/[:.]/g, '-')}-${nextSeq()}`;
    const payload = {
      id,
      targetId,
      url: snapshot.url,
      finalUrl: snapshot.finalUrl ?? snapshot.url,
      status: snapshot.status ?? 200,
      fetchedAt: snapshot.fetchedAt,
      hash: snapshot.hash,
      lineCount: snapshot.lines?.length ?? 0,
      bytes: snapshot.html?.length ?? 0,
    };
    await writeFile(join(dir, `${id}.json`), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await writeFile(join(dir, `${id}.txt`), snapshot.lines?.join('\n') ?? '', 'utf8');
    await writeFile(join(dir, `${id}.html`), snapshot.html ?? '', 'utf8');
    return payload;
  }

  async readSnapshot(targetId, snapshotId) {
    if (!isSafePathSegment(targetId) || !isSafePathSegment(snapshotId)) return null;
    const dir = this.snapshotDir(targetId);
    const meta = safeJsonParse(await readText(join(dir, `${snapshotId}.json`)), null);
    if (!meta) return null;
    const text = await readText(join(dir, `${snapshotId}.txt`));
    return { ...meta, text };
  }

  async readSnapshotHtml(targetId, snapshotId) {
    if (!isSafePathSegment(targetId) || !isSafePathSegment(snapshotId)) return null;
    return await readText(join(this.snapshotDir(targetId), `${snapshotId}.html`));
  }

  async pruneSnapshots(targetId, keep = MAX_SNAPSHOTS_PER_TARGET) {
    const dir = this.snapshotDir(targetId);
    let names;
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    const metas = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const full = join(dir, name);
      const info = await stat(full).catch(() => null);
      if (info) metas.push({ name, time: info.mtimeMs });
    }
    metas.sort((a, b) => b.time - a.time);
    for (const old of metas.slice(keep)) {
      const base = old.name.replace(/\.json$/, '');
      await rm(join(dir, `${base}.json`), { force: true });
      await rm(join(dir, `${base}.txt`), { force: true });
      await rm(join(dir, `${base}.html`), { force: true });
    }
  }

  async removeSnapshots(targetId) {
    await rm(this.snapshotDir(targetId), { recursive: true, force: true });
  }
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}
