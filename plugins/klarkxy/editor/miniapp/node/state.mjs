import { hashBlock, sha256 } from './eol.mjs';
import { createPatcher } from './patch.mjs';
import { reconcileBlocks } from './reconcile.mjs';
import { buildLivePayload, composeMarkdown, createPersister, openDocument } from './storage.mjs';

const OPEN_TIMEOUT = 8000;
const HISTORY = 30;
let openSeq = 0;

export function createState({ dataDir, logger, page, workspaceKey }) {
  const s = {
    doc: null,
    blocks: [],
    previousShadow: null,
    nextShortNum: 1,
    rev: 0,
    revHistory: new Map(),
    lastAgentSeenRev: 0,
    activeBlockId: null,
    isComposing: false,
    selection: { blockId: null, text: '' },
    openPending: new Map(),
    mirrored: false,
  };

  const persister = createPersister({
    dataDir,
    logger,
    getDoc: () => s.doc,
    getBlocks: () => s.blocks,
    getNextShortNum: () => s.nextShortNum,
    workspaceKey,
  });
  function revision() {
    s.revHistory.set(s.rev, new Map(s.blocks.map((block) => [block.shortId, block.hash])));
    const keys = [...s.revHistory.keys()].sort((a, b) => a - b);
    while (keys.length > HISTORY) s.revHistory.delete(keys.shift());
  }
  function bump() {
    s.rev += 1;
    revision();
  }
  function findBlock(id) {
    return s.blocks.find((block) => block.shortId === id || block.bnId === id);
  }
  function toIncoming(list) {
    return (Array.isArray(list) ? list : []).map((block) => {
      const markdown = String(block.markdown ?? '');
      return {
        bnId: String(block.bnId ?? ''),
        type: String(block.type ?? 'paragraph'),
        level: Number(block.level ?? 0),
        markdown,
        hash: hashBlock(markdown),
      };
    });
  }
  function adopt(list) {
    const previous = s.blocks.length ? s.blocks : (s.previousShadow?.blocks ?? []);
    const result = reconcileBlocks(previous, toIncoming(list), s.nextShortNum);
    s.nextShortNum = result.nextShortNum;
    s.blocks = result.blocks;
    s.previousShadow = null;
    bump();
  }
  function seenHash(block, baseRev) {
    const rev = Number.isInteger(baseRev) ? baseRev : s.lastAgentSeenRev;
    const snapshot = s.revHistory.get(rev);
    return snapshot ? snapshot.get(block.shortId) : undefined;
  }

  const persistBlocks = () => s.doc && persister.schedule(composeMarkdown(s.blocks));
  const patcher = createPatcher({
    page, findBlock, seenHash, adopt, getBlocks: () => s.blocks, getRev: () => s.rev, getSeenRev: () => s.lastAgentSeenRev, onApplied: persistBlocks,
  });
  async function openDoc(payload) {
    await persister.flush().catch(() => {});
    const opened = await openDocument({
      dataDir,
      filePath: payload.path,
      createIfMissing: payload.createIfMissing === true,
      initialMarkdown: payload.initialMarkdown,
      title: payload.title,
      workspaceDir: payload.workspaceDir,
    });
    if (opened.status !== 'OPENED') return { status: opened.status, docPath: opened.docPath };
    patcher.reset();
    s.doc = {
      docId: opened.docId,
      docPath: opened.docPath,
      workspaceDir: opened.workspaceDir,
      eol: opened.eol,
      frontmatter: opened.frontmatter,
      body: opened.body,
    };
    s.blocks = [];
    s.previousShadow = opened.shadow;
    s.nextShortNum = opened.shadow?.nextShortNum ?? 1;
    s.rev = 1;
    s.revHistory.clear();
    revision();
    s.lastAgentSeenRev = 1;
    s.activeBlockId = null;
    s.mirrored = false;
    persister.reset(sha256(opened.raw));
    return {
      status: 'OPENED',
      docPath: opened.docPath,
      docId: opened.docId,
      workspaceDir: opened.workspaceDir,
      body: opened.body,
      frontmatter: opened.frontmatter,
      eol: opened.eol,
      shadow: opened.shadow,
    };
  }
  function mirror(payload) {
    if (!s.doc || payload.docId !== s.doc.docId) return { ok: false, error: 'DOC_MISMATCH' };
    const previous = s.blocks;
    const first = !s.mirrored;
    const previousHashes = new Map(previous.map((block) => [block.shortId, block.hash]));
    const result = reconcileBlocks(
      previous.length ? previous : (s.previousShadow?.blocks ?? []),
      toIncoming(payload.blocks),
      s.nextShortNum,
    );
    s.nextShortNum = result.nextShortNum;
    const changed = first || result.blocks.length !== previous.length ||
      result.blocks.some((block, index) =>
        !previous[index] || previous[index].shortId !== block.shortId || previous[index].hash !== block.hash);
    s.blocks = result.blocks;
    s.previousShadow = null;
    s.mirrored = true;
    if (first) {
      revision();
    } else if (changed) {
      bump();
    }
    const rawActive = typeof payload.activeBlockId === 'string' ? payload.activeBlockId : null;
    const activeBlock = rawActive ? findBlock(rawActive) : null;
    if (activeBlock) s.activeBlockId = activeBlock.shortId;
    s.isComposing = payload.isComposing === true;
    if (payload.selection) {
      const selection = payload.selection;
      const selectionBlock = selection.blockId ? findBlock(selection.blockId) : null;
      s.selection = {
        blockId: selectionBlock ? selectionBlock.shortId : (selection.blockId ?? null),
        text: String(selection.text ?? ''),
      };
    }
    if (Array.isArray(payload.foldedBnIds)) {
      const folded = new Set(payload.foldedBnIds.map(String));
      for (const block of s.blocks) block.folded = folded.has(block.bnId);
    }
    if (payload.edited === true) persister.schedule(payload.documentMarkdown);
    void persister.writeLive(livePayload());
    return {
      ok: true,
      rev: s.rev,
      blocks: s.blocks.map((block) => ({ shortId: block.shortId, bnId: block.bnId, folded: block.folded === true })),
    };
  }
  function current() {
    if (!s.doc) return { status: 'NO_DOCUMENT' };
    return {
      status: 'OPEN',
      docId: s.doc.docId,
      docPath: s.doc.docPath,
      workspaceDir: s.doc.workspaceDir,
      rev: s.rev,
      eol: s.doc.eol,
      frontmatter: s.doc.frontmatter,
      activeBlockId: s.activeBlockId,
      selection: s.selection,
      blocks: s.blocks.map((block) => ({
        shortId: block.shortId,
        bnId: block.bnId,
        type: block.type,
        level: block.level,
        hash: block.hash,
        folded: block.folded === true,
        markdown: block.markdown,
      })),
    };
  }
  function livePayload() {
    return buildLivePayload({
      doc: s.doc,
      blocks: s.blocks,
      rev: s.rev,
      activeBlockId: s.activeBlockId,
      isComposing: s.isComposing,
      selection: s.selection,
      connected: page.isConnected(),
    });
  }
  async function openViaPage(payload) {
    if (!page.isConnected()) return { status: 'EDITOR_CLOSED' };
    openSeq += 1;
    const requestId = 'o' + openSeq;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        s.openPending.delete(requestId);
        resolve({ status: 'LEASE_TIMEOUT' });
      }, OPEN_TIMEOUT);
      s.openPending.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
    });
    if (!page.send({ type: 'doc-open', request: { requestId, ...payload } })) {
      s.openPending.delete(requestId);
      return { status: 'EDITOR_CLOSED' };
    }
    return promise;
  }
  function ackOpen(requestId, result) {
    const entry = s.openPending.get(requestId);
    if (!entry) return false;
    s.openPending.delete(requestId);
    entry.resolve(result);
    return true;
  }
  function hasOpenRequest(requestId) {
    return s.openPending.has(requestId);
  }
  function seenRev() {
    s.lastAgentSeenRev = s.rev;
    return s.rev;
  }
  async function flush() {
    await persister.flush();
  }
  function dispose() {
    persister.dispose();
    patcher.dispose();
    for (const [, entry] of s.openPending) entry.resolve({ status: 'CANCELLED' });
    s.openPending.clear();
  }

  return {
    openDoc, mirror, current, livePayload, writeLive: (force = false) => persister.writeLive(livePayload(), force),
    openViaPage, ackOpen, hasOpenRequest, seenRev, flush, dispose,
    patchReplace: patcher.replace,
    patchInsert: (payload) => (!page.isConnected() ? { status: 'EDITOR_CLOSED' } : s.mirrored
      ? patcher.insert({ ...payload, docId: s.doc.docId, activeBlockId: s.activeBlockId })
      : { status: s.doc ? 'VERSION_STALE' : 'NO_DOCUMENT', currentRev: s.rev }),
    patchEditText: patcher.editText,
    undo: patcher.undo,
    ack: patcher.ack,
    hasPatch: patcher.hasPatch,
    hasUndo: patcher.hasUndo,
    get doc() { return s.doc; },
    get rev() { return s.rev; },
    get blocks() { return s.blocks; },
    get activeBlockId() { return s.activeBlockId; },
    isConnected: () => page.isConnected(),
  };
}
