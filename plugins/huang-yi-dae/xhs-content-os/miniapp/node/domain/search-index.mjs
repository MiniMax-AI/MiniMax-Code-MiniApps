import { existsSync } from 'node:fs';
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { writeTextAtomic } from '../lib/atomic-write.mjs';
import { readTextWithBaseline } from '../lib/file-baseline.mjs';
import { parseFrontmatter } from '../lib/frontmatter.mjs';
import { ITEM_FILE_RE, ITEM_ID_RE, MATERIAL_FILE_RE } from '../lib/ids.mjs';
import { WORKSPACE_FILES } from './items.mjs';

const INDEX_VERSION = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const FRAGMENT_TARGET_CHARS = 1200;
const FRAGMENT_MAX_CHARS = 2000;

function indexUnavailable() {
  return new Error('search_index_unavailable');
}

function normalizeRelPath(root, filePath) {
  return relative(root, filePath).split(sep).join('/');
}

function firstHeading(body) {
  const match = String(body || '').match(/^\s*#\s+(.+?)\s*#*\s*$/m);
  return match ? match[1].trim() : '';
}

function sourceText(data) {
  const refs = Array.isArray(data.source_refs) ? data.source_refs : [];
  return [...refs, data.source_ref, data.source_name, data.source]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ')
    .trim();
}

function summaryText(data, body) {
  if (typeof data.summary === 'string' && data.summary.trim()) return data.summary.trim();
  const paragraph = String(body || '').split(/\n\s*\n/).map((part) => part.trim()).find(Boolean) || '';
  return paragraph.replace(/^#{1,6}\s+/, '').slice(0, 300);
}

function chunkMarkdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const fragments = [];
  const headings = [];
  let current = [];
  let currentStartLine = 1;
  let headingPath = '';

  function flush(endLine) {
    const chunkText = current.join('\n').trim();
    if (chunkText) {
      fragments.push({
        ordinal: fragments.length,
        headingPath,
        startLine: currentStartLine,
        endLine: Math.max(currentStartLine, endLine),
        text: chunkText,
      });
    }
    current = [];
    currentStartLine = endLine + 1;
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flush(index);
      const level = heading[1].length;
      headings.splice(level - 1);
      headings.push(heading[2].trim());
      headingPath = headings.filter(Boolean).join(' / ');
      currentStartLine = index + 1;
    }
    current.push(line);
    if (current.join('\n').length >= FRAGMENT_MAX_CHARS) flush(index + 1);
  }
  flush(lines.length);
  return fragments;
}

function parseDocument(candidate, text) {
  const parsed = candidate.kind === 'workspace' ? { data: {}, body: text } : parseFrontmatter(text);
  const data = parsed.data || {};
  const rawBody = String(parsed.body || '');
  const body = candidate.kind === 'workspace' ? rawBody.replace(/\r\n?/g, '\n') : rawBody.trim();
  const title = (typeof data.title === 'string' && data.title.trim()) || firstHeading(body) || candidate.id;
  const summary = summaryText(data, body);
  const sources = sourceText(data);
  const fragments = chunkMarkdown(body);
  return {
    kind: candidate.kind,
    id: candidate.id,
    title,
    path: candidate.relPath,
    size: candidate.size,
    mtimeMs: candidate.mtimeMs,
    contentHash: candidate.contentHash,
    updatedAt: typeof data.updated === 'string' ? data.updated : (typeof data.body_updated === 'string' ? data.body_updated : ''),
    fields: { title, summary, sources, body },
    fragments,
    searchText: [title, summary, sources, body].join('\n').toLowerCase(),
  };
}

function scoreDocument(document, query) {
  const title = document.fields.title.toLowerCase();
  const summary = document.fields.summary.toLowerCase();
  const sources = document.fields.sources.toLowerCase();
  let score = 0;
  if (title === query) score += 30;
  else if (title.startsWith(query)) score += 22;
  else if (title.includes(query)) score += 14;
  if (summary.includes(query)) score += 8;
  if (sources.includes(query)) score += 5;
  const bodyHits = document.fragments.filter((fragment) => fragment.text.toLowerCase().includes(query)).length;
  score += Math.min(bodyHits, 3) * 2;
  return score;
}

function bestFragment(document, query) {
  return document.fragments.find((fragment) => fragment.text.toLowerCase().includes(query)) || null;
}

function makeSnippet(text, query) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return '';
  const lower = source.toLowerCase();
  const index = lower.indexOf(query);
  if (index < 0) return source.slice(0, 180) + (source.length > 180 ? '…' : '');
  const start = Math.max(0, index - 60);
  const end = Math.min(source.length, index + query.length + 100);
  return (start > 0 ? '…' : '') + source.slice(start, end) + (end < source.length ? '…' : '');
}

function resultUrl(document, fragment) {
  if (document.kind === 'item') return '/items/' + encodeURIComponent(document.id);
  if (document.kind === 'material') return '/materials/' + encodeURIComponent(document.id);
  const file = document.path.split('/').pop();
  const line = fragment ? fragment.startLine : 1;
  return '/items/' + encodeURIComponent(document.id) + '/workspace?file=' + encodeURIComponent(file) + '&line=' + line;
}

function isValidFragment(fragment) {
  return fragment && typeof fragment === 'object'
    && Number.isInteger(fragment.ordinal)
    && typeof fragment.headingPath === 'string'
    && Number.isInteger(fragment.startLine)
    && Number.isInteger(fragment.endLine)
    && typeof fragment.text === 'string';
}

function isValidDocument(document) {
  return document && typeof document === 'object'
    && ['item', 'workspace', 'material'].includes(document.kind)
    && typeof document.id === 'string'
    && typeof document.title === 'string'
    && typeof document.path === 'string'
    && Number.isFinite(document.size)
    && Number.isFinite(document.mtimeMs)
    && typeof document.contentHash === 'string'
    && typeof document.updatedAt === 'string'
    && document.fields && typeof document.fields === 'object'
    && ['title', 'summary', 'sources', 'body'].every((key) => typeof document.fields[key] === 'string')
    && Array.isArray(document.fragments)
    && document.fragments.every(isValidFragment)
    && typeof document.searchText === 'string';
}

function isValidIndex(index) {
  return index && index.version === INDEX_VERSION
    && Number.isInteger(index.generation)
    && typeof index.updatedAt === 'string'
    && index.documents && typeof index.documents === 'object'
    && !Array.isArray(index.documents)
    && Object.values(index.documents).every(isValidDocument);
}

function emptyIndexState() {
  return { generation: 0, ready: false, itemCount: 0, workspaceCount: 0, materialCount: 0, updatedAt: '' };
}

function publicIndex(index) {
  const documents = Object.values(index.documents || {});
  return {
    generation: index.generation,
    ready: true,
    itemCount: documents.filter((document) => document.kind === 'item').length,
    workspaceCount: documents.filter((document) => document.kind === 'workspace').length,
    materialCount: documents.filter((document) => document.kind === 'material').length,
    updatedAt: index.updatedAt,
  };
}

export class SearchIndexService {
  constructor(workspaceRoot, options = {}) {
    this.workspaceRoot = resolve(workspaceRoot);
    this.indexFile = options.indexFile || join(this.workspaceRoot, '.xhs-os', 'index', 'search-index.json');
    this.itemRoot = join(this.workspaceRoot, '10_Items');
    this.materialRoot = join(this.workspaceRoot, '15_Materials');
    this.projectRoot = join(this.workspaceRoot, '20_Projects');
    this.state = null;
    this.refreshPromise = null;
    this.abortController = null;
    this.watchers = [];
    this.dirty = false;
    this.requestVersion = 0;
    this.completedVersion = 0;
    this.disposed = false;
  }

  async loadIndex() {
    let text;
    try {
      text = await readFile(this.indexFile, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw indexUnavailable();
    }
    try {
      const parsed = JSON.parse(text);
      if (!isValidIndex(parsed)) throw new Error('invalid index');
      const sameRoot = typeof parsed.workspaceRoot === 'string' && resolve(parsed.workspaceRoot).toLowerCase() === this.workspaceRoot.toLowerCase();
      if (!sameRoot) return null;
      return parsed;
    } catch {
      const backup = this.indexFile + '.corrupt-' + Date.now();
      await rename(this.indexFile, backup).catch(() => undefined);
      return null;
    }
  }

  async listFiles(root, pattern) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
    return entries
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => join(root, entry.name))
      .sort();
  }

  async collectCandidates() {
    const candidates = [];
    for (const filePath of await this.listFiles(this.itemRoot, ITEM_FILE_RE)) {
      const file = filePath.split(/[\\/]/).pop();
      const id = file.split('_')[0];
      candidates.push({ kind: 'item', id, filePath, relPath: normalizeRelPath(this.workspaceRoot, filePath), key: 'item:' + normalizeRelPath(this.workspaceRoot, filePath) });
    }
    for (const filePath of await this.listFiles(this.materialRoot, MATERIAL_FILE_RE)) {
      const file = filePath.split(/[\\/]/).pop();
      const id = file.split('_')[0];
      candidates.push({ kind: 'material', id, filePath, relPath: normalizeRelPath(this.workspaceRoot, filePath), key: 'material:' + normalizeRelPath(this.workspaceRoot, filePath) });
    }
    let projectEntries;
    try {
      projectEntries = await readdir(this.projectRoot, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') projectEntries = [];
      else throw error;
    }
    for (const entry of projectEntries) {
      if (!entry.isDirectory() || !ITEM_ID_RE.test(entry.name)) continue;
      for (const file of WORKSPACE_FILES) {
        const filePath = join(this.projectRoot, entry.name, file);
        try {
          const info = await stat(filePath);
          if (!info.isFile()) continue;
        } catch (error) {
          if (error && error.code === 'ENOENT') continue;
          throw error;
        }
        const relPath = normalizeRelPath(this.workspaceRoot, filePath);
        candidates.push({ kind: 'workspace', id: entry.name, filePath, relPath, key: 'workspace:' + relPath });
      }
    }
    return candidates;
  }

  async ensureFresh() {
    if (this.disposed) throw indexUnavailable();
    this.requestVersion += 1;
    const requestVersion = this.requestVersion;
    this.dirty = true;
    if (this.refreshPromise) {
      const result = await this.refreshPromise;
      if (this.disposed) throw indexUnavailable();
      if (this.completedVersion >= requestVersion) return result;
      return this.ensureFresh();
    }
    this.abortController = new AbortController();
    const promise = this.refreshLoop(this.abortController.signal)
      .catch((error) => {
        if (error?.message === 'search_index_unavailable') throw error;
        // 文件系统错误可能带绝对路径；对外只返回稳定错误码，宿主日志不接收原始路径。
        throw indexUnavailable();
      })
      .finally(() => {
        this.refreshPromise = null;
        this.abortController = null;
        this.dirty = false;
      });
    this.refreshPromise = promise;
    return promise;
  }

  async refreshLoop(signal) {
    while (true) {
      if (signal.aborted) throw indexUnavailable();
      this.dirty = false;
      const result = await this.refreshInternal(signal);
      // 协调期间收到新搜索请求或监听脏标记时，必须再协调一轮，不能把旧快照交给新请求。
      if (!this.dirty) {
        this.completedVersion = this.requestVersion;
        return result;
      }
    }
  }

  async refreshInternal(signal) {
    const previous = await this.loadIndex();
    const candidates = await this.collectCandidates();
    const documents = {};
    let changed = !previous;
    for (const candidate of candidates) {
      if (signal.aborted) throw indexUnavailable();
      let info;
      try {
        info = await stat(candidate.filePath);
      } catch (error) {
        if (error && error.code === 'ENOENT') continue;
        throw error;
      }
      const existing = previous?.documents?.[candidate.key];
      const size = info.size;
      const mtimeMs = Math.round(info.mtimeMs);
      if (existing && existing.size === size && existing.mtimeMs === mtimeMs) {
        documents[candidate.key] = existing;
        continue;
      }
      const record = await readTextWithBaseline(candidate.filePath);
      if (record.content === null) continue;
      if (existing && existing.contentHash === record.baseline.hash) {
        documents[candidate.key] = { ...existing, size, mtimeMs };
        changed = true;
        continue;
      }
      documents[candidate.key] = parseDocument({ ...candidate, size, mtimeMs, contentHash: record.baseline.hash }, record.content);
      changed = true;
    }
    const previousKeys = Object.keys(previous?.documents || {});
    if (previousKeys.some((key) => !documents[key])) changed = true;
    if (!changed && previous) {
      this.state = previous;
      return publicIndex(previous);
    }
    if (signal.aborted) throw indexUnavailable();
    const next = {
      version: INDEX_VERSION,
      workspaceRoot: this.workspaceRoot,
      generation: (previous?.generation || 0) + 1,
      updatedAt: new Date().toISOString(),
      documents,
    };
    await mkdir(dirname(this.indexFile), { recursive: true });
    await writeTextAtomic(this.indexFile, JSON.stringify(next, null, 2) + '\n');
    this.state = next;
    return publicIndex(next);
  }

  async search(rawQuery, options = {}) {
    const query = String(rawQuery || '').trim().toLowerCase();
    const kind = options.kind || 'all';
    const requestedLimit = Number(options.limit);
    const limit = Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    if (!query) {
      return { query: String(rawQuery || '').trim(), results: [], count: 0, index: this.state ? publicIndex(this.state) : emptyIndexState() };
    }
    const indexState = await this.ensureFresh();
    if (!this.state) throw indexUnavailable();
    const matches = [];
    for (const document of Object.values(this.state.documents)) {
      if (kind !== 'all' && document.kind !== kind) continue;
      const score = scoreDocument(document, query);
      if (score <= 0) continue;
      const fragment = bestFragment(document, query);
      const snippetSource = fragment ? fragment.text : (document.fields.summary || document.fields.title);
      matches.push({
        kind: document.kind,
        id: document.id,
        title: document.title,
        path: document.path,
        snippet: makeSnippet(snippetSource, query),
        headingPath: fragment ? fragment.headingPath : '',
        startLine: fragment ? fragment.startLine : 0,
        endLine: fragment ? fragment.endLine : 0,
        score,
        updatedAt: document.updatedAt,
        url: resultUrl(document, fragment),
      });
    }
    matches.sort((a, b) => b.score - a.score || String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.title.localeCompare(b.title));
    return {
      query: String(rawQuery || '').trim(),
      results: matches.slice(0, limit),
      count: matches.length,
      index: indexState,
    };
  }

  markDirty() {
    if (this.disposed) return;
    // 监听只标记脏状态；搜索入口的 ensureFresh 负责最终协调，避免后台扫描干扰写入与渲染。
    this.dirty = true;
  }

  startWatching() {
    if (this.disposed || this.watchers.length) return this;
    for (const root of [this.itemRoot, this.materialRoot, this.projectRoot]) {
      if (!existsSync(root)) continue;
      try {
        const watcher = watch(root, { recursive: true }, (_eventType, filename) => {
          const name = filename ? String(filename).replace(/\\/g, '/') : '';
          if (!name || !/\.md$/i.test(name)) return;
          if (name.includes('/assets/') || name.includes('/conflicts/') || name.startsWith('assets/') || name.startsWith('conflicts/')) return;
          this.markDirty();
        });
        watcher.on('error', () => undefined);
        this.watchers.push(watcher);
      } catch {
        // 监听不可用时仍由搜索前的强制协调保证最终一致。
      }
    }
    return this;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const watcher of this.watchers) {
      try { watcher.close(); } catch { /* 已关闭 */ }
    }
    this.watchers = [];
    this.abortController?.abort();
    await this.refreshPromise?.catch(() => undefined);
  }
}
