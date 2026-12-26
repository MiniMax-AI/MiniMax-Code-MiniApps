import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { detectEol, joinFrontmatter, restoreEol, sha256, splitFrontmatter, toLf } from './eol.mjs';
import { workspaceKeyFromPath } from './fs-browser.mjs';

const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const VERSION_KEEP = 50;
const SAVE_DEBOUNCE = 1500;
const LIVE_THROTTLE = 250;
const recentQueues = new Map();

export function composeMarkdown(blocks) {
  const body = (blocks ?? []).map((block) => block.markdown).join('\n\n');
  return body ? body + '\n' : '';
}

export function docIdFor(realPath) {
  const digest = createHash('sha256').update(String(realPath), 'utf8').digest('hex');
  return 'doc_' + digest.slice(0, 16);
}

export async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function writeAtomic(filePath, content, mode = 0o600) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let targetMode = mode;
  try {
    const stat = await fs.stat(filePath);
    targetMode = stat.mode & 0o777;
  } catch {
    targetMode = mode;
  }
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  await fs.writeFile(tmp, content, { encoding: 'utf8', mode: targetMode });
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(tmp, filePath);
      return;
    } catch (error) {
      if (!RETRY.has(error.code ?? '') || attempt >= 3) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export function shadowPath(dataDir, docId) {
  return path.join(dataDir, 'shadows', docId + '.json');
}

export async function readShadow(dataDir, docId) {
  try {
    return JSON.parse(await fs.readFile(shadowPath(dataDir, docId), 'utf8'));
  } catch {
    return null;
  }
}

export async function writeShadow(dataDir, docId, shadow) {
  await writeAtomic(shadowPath(dataDir, docId), JSON.stringify(shadow, null, 2) + '\n', 0o600);
}

export async function snapshotVersion(dataDir, docId, raw) {
  const dir = path.join(dataDir, 'versions', docId);
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await writeAtomic(path.join(dir, stamp + '.md'), raw, 0o600);
  const names = (await fs.readdir(dir)).filter((name) => name.endsWith('.md')).sort();
  for (const name of names.slice(0, Math.max(0, names.length - VERSION_KEEP))) {
    await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
}

export function liveSessionPath() {
  return path.join(os.homedir(), '.minimax-editor', 'live-session.json');
}

export function liveSessionsDir() {
  return path.join(os.homedir(), '.minimax-editor', 'live-sessions');
}

export function liveSessionPathFor(workspaceKey) {
  const key = workspaceKey || '__default__';
  const digest = createHash('sha256').update(String(key), 'utf8').digest('hex').slice(0, 16);
  return path.join(liveSessionsDir(), digest + '.json');
}

export async function writeLiveSession(data, workspaceKey) {
  const key = workspaceKey || (data?.workspaceDir ? workspaceKeyFromPath(data.workspaceDir) : '__default__');
  const serialized = JSON.stringify(data);
  const perWorkspace = liveSessionPathFor(key);
  await fs.mkdir(path.dirname(perWorkspace), { recursive: true, mode: 0o700 }).catch(() => {});
  await writeAtomic(perWorkspace, serialized, 0o600);
  const legacy = liveSessionPath();
  await fs.mkdir(path.dirname(legacy), { recursive: true, mode: 0o700 }).catch(() => {});
  await writeAtomic(legacy, serialized, 0o600);
}

export function workspaceRecentPath(dataDir) {
  return path.join(dataDir, 'workspace-recent.json');
}

export async function readWorkspaceRecent(dataDir) {
  try {
    const parsed = JSON.parse(await fs.readFile(workspaceRecentPath(dataDir), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeWorkspaceRecent(dataDir, workspaceKey, docPath) {
  const target = workspaceRecentPath(dataDir);
  const prev = recentQueues.get(target) ?? Promise.resolve();
  const next = prev.then(async () => {
    const all = await readWorkspaceRecent(dataDir);
    all[workspaceKey] = { docPath, updatedAt: Date.now() };
    await writeAtomic(target, JSON.stringify(all, null, 2) + '\n', 0o600);
  });
  recentQueues.set(target, next.catch(() => {}));
  return next;
}

export async function openDocument({ dataDir, filePath, createIfMissing, initialMarkdown, title, workspaceDir }) {
  const target = path.resolve(String(filePath));
  if (!/\.(md|markdown)$/i.test(target)) return { status: 'INVALID_PATH', docPath: target };
  let raw = await fs.readFile(target, 'utf8').catch(() => null);
  if (raw === null) {
    if (!createIfMissing) return { status: 'DOC_NOT_FOUND', docPath: target };
    const fallback = '# ' + (title || path.basename(target, path.extname(target)) || 'Untitled') + '\n';
    raw = typeof initialMarkdown === 'string' && initialMarkdown.length > 0 ? initialMarkdown : fallback;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeAtomic(target, raw, 0o644);
  }
  const eol = detectEol(raw);
  const { frontmatter, body } = splitFrontmatter(toLf(raw));
  const docId = docIdFor(target);
  const shadow = await readShadow(dataDir, docId);
  const wantedRoot = workspaceDir ? path.resolve(String(workspaceDir)) : path.dirname(target);
  const rootDir = await fs.realpath(wantedRoot).catch(() => wantedRoot);
  return {
    status: 'OPENED',
    docPath: target,
    docId,
    raw,
    eol,
    frontmatter,
    body,
    shadow,
    workspaceDir: rootDir,
  };
}

export function buildLivePayload({ doc, blocks, rev, activeBlockId, isComposing, selection, connected }) {
  return {
    schema: 'minimax-editor-live/v1',
    updatedAt: Date.now(),
    editorConnected: connected,
    docId: doc?.docId ?? null,
    docPath: doc?.docPath ?? null,
    workspaceDir: doc?.workspaceDir ?? null,
    rev,
    activeBlockId,
    isComposing,
    selection,
    blocks: blocks.map((block) => ({
      id: block.shortId,
      type: block.type,
      level: block.level,
      hash: block.hash,
      markdown: block.markdown,
    })),
  };
}

export function createPersister({ dataDir, logger, getDoc, getBlocks, getNextShortNum, workspaceKey }) {
  let timer = null;
  let body = null;
  let lastHash = null;
  let liveAt = 0;
  let queue = Promise.resolve();

  function reset(rawHash) {
    if (timer) clearTimeout(timer);
    timer = null;
    body = null;
    lastHash = rawHash;
  }

  function schedule(markdown) {
    if (typeof markdown !== 'string') return;
    body = markdown;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void saveNow();
    }, SAVE_DEBOUNCE);
  }

  function saveNow() {
    const next = queue.then(doSave, doSave);
    queue = next.catch(() => {});
    return next;
  }

  async function doSave() {
    const doc = getDoc();
    if (!doc || typeof body !== 'string') return;
    const content = restoreEol(joinFrontmatter(doc.frontmatter, body), doc.eol);
    const next = sha256(content);
    if (next !== lastHash) {
      const previous = await fs.readFile(doc.docPath, 'utf8').catch(() => null);
      if (previous !== null) await snapshotVersion(dataDir, doc.docId, previous).catch(() => {});
      await writeAtomic(doc.docPath, content, 0o644);
      lastHash = next;
    }
    await writeShadow(dataDir, doc.docId, {
      docId: doc.docId,
      docPath: doc.docPath,
      fileSha256: next,
      eol: doc.eol,
      frontmatter: doc.frontmatter,
      nextShortNum: getNextShortNum(),
      blocks: getBlocks().map((block) => ({
        shortId: block.shortId,
        bnId: block.bnId,
        type: block.type,
        level: block.level,
        hash: block.hash,
        folded: block.folded === true,
      })),
    }).catch(() => {});
  }

  async function writeLive(payload, force = false) {
    const now = Date.now();
    if (!force && now - liveAt < LIVE_THROTTLE) return;
    liveAt = now;
    await writeLiveSession(payload, workspaceKey).catch((error) =>
      logger.warn('editor.live.failed', { message: String(error) }),
    );
  }

  async function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await saveNow().catch((error) => logger.warn('editor.save.failed', { message: String(error) }));
  }

  function dispose() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return { reset, schedule, saveNow, writeLive, flush, dispose };
}
