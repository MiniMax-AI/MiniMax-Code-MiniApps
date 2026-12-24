// 账本：审计状态的唯一真源。每个审计任务一个目录，状态随时落盘（原子写），
// 进程被回收后重新打开时从这里恢复。
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { reportable } from './report.mjs';
import { atomicWrite } from './atomic-write.mjs';
import { MAX_SOURCE_BYTES } from './source-read.mjs';

const LANG_BY_EXT = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  py: 'python',
  go: 'go',
  java: 'java',
  rb: 'ruby', rake: 'ruby',
  clj: 'clojure', cljc: 'clojure', cljs: 'clojure',
  php: 'php',
};

// 不进审计的目录：依赖、构建产物、版本控制、静态资源、生成代码。
const SKIP_DIRS = new Set([
  'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'bin', 'obj',
  '.git', '.svn', '.hg', '.idea', '.vscode', '.next', '.nuxt', '.turbo', '.cache',
  'coverage', '__snapshots__', '.pytest_cache', '.mypy_cache', '.tox', '.venv', 'venv',
  'images', 'img', 'fonts', 'icons', 'media', 'uploads',
  'docs', 'documentation', 'examples', 'samples', 'fixtures', 'mocks', 'test', 'tests', '__tests__', 'e2e', 'spec',
  'acceptance', 'dev-resources',
]);
const SKIP_FILE_RE = /(^|[._-])(test|spec|mock|fixture|stub)[._-]|\.pb\.go$|_gen\.go$|\.generated\.|^.*\.d\.ts$|\.min\.(js|css)$/i;


export function isSourceFile(rel) {
  const base = rel.split('/').pop();
  if (SKIP_FILE_RE.test(base)) return false;
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return LANG_BY_EXT[ext] ?? null;
}

export function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || name.startsWith('.');
}

/** 列出仓库里参与审计的源文件（相对路径，排序）。 */
export async function listSourceFiles(root) {
  const out = [];
  async function walk(dir, rel) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (shouldSkipDir(e.name)) continue;
        await walk(join(dir, e.name), r);
      } else if (e.isFile()) {
        const lang = isSourceFile(r);
        if (!lang) continue;
        try { const s = await stat(join(dir, e.name)); if (s.size > MAX_SOURCE_BYTES) continue; } catch { continue; }
        out.push({ rel: r, lang });
      }
    }
  }
  await walk(root, '');
  return out.sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
}

export function repoId(root) {
  return createHash('sha1').update(root).digest('hex').slice(0, 12);
}

const pendingWrites = new Map();

export class Ledger {
  constructor(dataDir, id) {
    if (!/^(?:[a-f0-9]{12}(?:-[a-z0-9]{4,8})?|x)$/.test(id)) throw new Error('invalid_audit_id');
    this.id = id;
    this.dir = join(dataDir, 'audits', id);
    this.file = join(this.dir, 'state.json');
    this.state = null;
  }

  async load() {
    this.state = null;
    let text;
    try { text = await readFile(this.file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('audit_unreadable', { cause: error });
    }
    let state;
    try { state = JSON.parse(text); }
    catch (error) { throw new Error('audit_corrupt', { cause: error }); }
    if (state?.version !== 1 || state.id !== this.id || typeof state.root !== 'string' ||
      typeof state.stage !== 'string' || !Array.isArray(state.files) || !Array.isArray(state.candidates) ||
      !Array.isArray(state.findings) || !state.stats || typeof state.stats !== 'object' || Array.isArray(state.stats)) {
      throw new Error('audit_corrupt');
    }
    this.state = state;
    return state;
  }

  async waitForWrites() {
    await pendingWrites.get(this.file)?.catch(() => {});
  }

  async save({ exclusive = false } = {}) {
    this.state.updatedAt = new Date().toISOString();
    const snapshot = JSON.stringify(this.state);
    const previous = pendingWrites.get(this.file) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(async () => {
      await mkdir(this.dir, { recursive: true });
      try { await atomicWrite(this.file, snapshot, { exclusive }); }
      catch (error) {
        if (exclusive && error.code === 'EEXIST') throw new Error('audit_already_exists', { cause: error });
        throw error;
      }
    });
    pendingWrites.set(this.file, write);
    try {
      await write;
    } finally {
      if (pendingWrites.get(this.file) === write) pendingWrites.delete(this.file);
    }
  }

  static async create(dataDir, { id, root, files, fileHashes, configFingerprint, incremental, models, model }) {
    const l = new Ledger(dataDir, id);
    l.state = {
      version: 1,
      recordUuid: randomUUID(),
      id,
      root,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stage: 'scanned', // 兼容旧状态名；scanCompletedAt 区分待扫描和扫描结束。
      scanCompletedAt: null,
      fileHashes,
      configFingerprint,
      incremental,
      models,
      model,
      files: files.map((f) => ({ rel: f.rel, lang: f.lang, status: 'pending' })),
      candidates: [],
      findings: [],
      refusals: [],
      profile: null,
      batches: [],
      stats: { batchesTotal: 0, batchesDone: 0, agentRuns: 0, startedAt: null, finishedAt: null },
    };
    await l.save({ exclusive: true });
    return l;
  }

  async listAudits() { return (await this.listAuditInventory()).audits; }

  async listAuditInventory() {
    let entries;
    try { entries = await readdir(join(this.dir, '..'), { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT') return { audits: [], skippedRecords: 0 };
      throw new Error('audit_unreadable', { cause: error });
    }
    const out = [];
    const changeCount = (value) => value == null ? 0 : Array.isArray(value) ? value.length : null;
    let skippedRecords = 0;
    for (const entry of entries) {
      const id = entry.name;
      if (!entry.isDirectory() || !/^[a-f0-9]{12}(?:-[a-z0-9]{4,8})?$/.test(id)) continue;
      try {
        const s = await new Ledger(join(this.dir, '..', '..'), id).load();
        if (!s) continue;
        out.push({ id: s.id, root: s.root, stage: s.stage, createdAt: s.createdAt, updatedAt: s.updatedAt,
          cancelled: s.cancelled === true, interrupted: Boolean(s.blocker || s.runtimeFailure),
          files: s.files.length, candidates: s.candidates.length, findings: (s.findings ?? []).filter(reportable).length,
          model: s.model ?? null, models: s.models ?? null,
          ...(s.modelConfigurationChangedAfterCalls === true ? { modelConfigurationChangedAfterCalls: true } : {}),
          incremental: s.incremental ? { from: s.incremental.from, changed: changeCount(s.incremental.changed), added: changeCount(s.incremental.added), removed: changeCount(s.incremental.removed) } : null,
          startedAt: s.stats?.startedAt ?? null, finishedAt: s.stats?.finishedAt ?? null })
      } catch { skippedRecords++; }
    }
    out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return { audits: out, skippedRecords };
  }
}
