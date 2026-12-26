const ACK_TIMEOUT = 5000;
const LOG_LIMIT = 20;
let patchSeq = 0;

export function createPatcher({ page, findBlock, seenHash, adopt, getBlocks, getRev, getSeenRev, onApplied }) {
  const pending = new Map();
  const deferred = new Map();
  const log = new Map();

  function nextId() {
    patchSeq += 1;
    return 'p' + patchSeq;
  }

  function wait(patchId) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(patchId);
        resolve({ status: 'LEASE_TIMEOUT' });
      }, ACK_TIMEOUT);
      pending.set(patchId, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
    });
  }

  function snapshot() {
    return getBlocks().map((block) => block.markdown);
  }

  // The blocks a patch touched, as one contiguous window shared by both snapshots.
  function windowOf(before, after) {
    let lo = 0;
    while (lo < before.length && lo < after.length && before[lo] === after[lo]) lo += 1;
    let hiBefore = before.length - 1;
    let hiAfter = after.length - 1;
    while (hiBefore >= lo && hiAfter >= lo && before[hiBefore] === after[hiAfter]) {
      hiBefore -= 1;
      hiAfter -= 1;
    }
    return {
      start: lo,
      beforeWindow: before.slice(lo, hiBefore + 1),
      afterWindow: after.slice(lo, hiAfter + 1),
    };
  }

  function changed(block) {
    return { status: 'BLOCK_MODIFIED_BY_USER', currentRev: getRev(), currentMarkdown: block.markdown };
  }

  // A base revision outside the retained history cannot be checked, so it is refused.
  function stale(payload) {
    if (payload.baseRev === undefined || payload.baseRev === null) return null;
    const rev = getRev();
    const base = Number(payload.baseRev);
    if (!Number.isInteger(base) || base < 1 || base > rev) return { status: 'VERSION_STALE', currentRev: rev };
    return null;
  }

  function trim() {
    while (log.size > LOG_LIMIT) log.delete(log.keys().next().value);
  }

  async function send(patchBody) {
    if (!page.isConnected()) return { status: 'EDITOR_CLOSED' };
    const before = snapshot();
    const patchId = nextId();
    const promise = wait(patchId);
    if (!page.send({ type: 'patch', patch: { ...patchBody, patchId } })) {
      pending.delete(patchId);
      return { status: 'EDITOR_CLOSED' };
    }
    const ack = await promise;
    if (ack.status === 'APPLIED') {
      if (Array.isArray(ack.blocks)) adopt(ack.blocks);
      onApplied?.();
      if (!patchBody.silent) {
        const prior = Array.isArray(ack.beforeBlocks)
          ? ack.beforeBlocks.map((block) => String(block?.markdown ?? ''))
          : before;
        log.set(patchId, windowOf(prior, snapshot()));
        trim();
      }
      return { status: 'APPLIED', patchId, rev: getRev(), newBlockIds: ack.newBlockIds ?? [] };
    }
    if (ack.status === 'APPLIED_DEFERRED') {
      deferred.set(patchId, true);
      return { status: 'APPLIED_DEFERRED', patchId };
    }
    return { status: ack.status ?? 'REJECTED', patchId, rev: getRev() };
  }

  async function replace(payload) {
    const block = findBlock(payload.blockId);
    if (!block) return { status: 'BLOCK_NOT_FOUND', blockId: payload.blockId };
    const outOfRange = stale(payload);
    if (outOfRange) return outOfRange;
    const seen = seenHash(block, payload.baseRev);
    if (seen === undefined) return { status: 'VERSION_STALE', currentRev: getRev() };
    if (seen !== block.hash) return changed(block);
    return send({
      kind: 'replace',
      blockId: block.shortId,
      bnId: block.bnId,
      markdown: String(payload.markdown ?? ''),
      before: block.markdown,
    });
  }

  async function insert(payload) {
    const outOfRange = stale(payload);
    if (outOfRange) return outOfRange;
    if (payload.baseRev != null && !Number.isInteger(payload.baseRev)) {
      return { status: 'VERSION_STALE', currentRev: getRev() };
    }
    const position = payload.position === 'before' || payload.position === 'end' ? payload.position : 'after';
    const anchor = position === 'end' ? null : findBlock(payload.targetBlockId ?? payload.activeBlockId);
    if (position !== 'end' && payload.targetBlockId && !anchor) {
      return { status: 'BLOCK_NOT_FOUND', blockId: payload.targetBlockId };
    }
    if (anchor) {
      const seen = seenHash(anchor, payload.baseRev);
      if (seen === undefined) return { status: 'VERSION_STALE', currentRev: getRev() };
      if (seen !== anchor.hash) return changed(anchor);
    } else if ((payload.baseRev ?? getSeenRev()) !== getRev()) {
      return { status: 'VERSION_STALE', currentRev: getRev() };
    }
    // Recheck the live editor at apply time, including after a deferred patch.
    const guardBlocks = anchor ? [anchor] : getBlocks();
    return send({
      kind: 'insert',
      docId: payload.docId,
      bnId: anchor?.bnId ?? null,
      position,
      expectInsert: guardBlocks.map(({ bnId, markdown }) => ({ bnId, markdown })),
      markdown: String(payload.markdown ?? ''),
    });
  }

  async function editText(payload) {
    const edits = Array.isArray(payload.edits) ? payload.edits : [];
    const outOfRange = stale(payload);
    if (outOfRange) return outOfRange;
    const resolved = [];
    for (const edit of edits) {
      const block = findBlock(edit.blockId);
      if (!block) return { status: 'BLOCK_NOT_FOUND', blockId: edit.blockId };
      const seen = seenHash(block, payload.baseRev);
      if (seen === undefined) return { status: 'VERSION_STALE', currentRev: getRev() };
      if (seen !== block.hash) return changed(block);
      const oldText = String(edit.oldText ?? '');
      const count = oldText ? block.markdown.split(oldText).length - 1 : 0;
      if (count !== 1) return changed(block);
      resolved.push({
        bnId: block.bnId,
        blockId: block.shortId,
        markdown: block.markdown,
        oldText,
        newText: String(edit.newText ?? ''),
      });
    }
    if (!resolved.length) return { status: 'INVALID_ARGUMENTS' };
    return send({
      kind: 'edit',
      blockId: resolved[0].blockId,
      bnId: resolved[0].bnId,
      bnIds: resolved.map((item) => item.bnId),
      before: resolved[0].markdown,
      befores: resolved.map((item) => ({ bnId: item.bnId, markdown: item.markdown })),
      edits: resolved,
    });
  }

  async function undo(payload = {}) {
    const entries = [...log.entries()];
    const picked = payload.patchId ? (log.has(payload.patchId) ? [payload.patchId, log.get(payload.patchId)] : null) : entries.at(-1);
    if (!picked) return { status: 'PATCH_NOT_FOUND' };
    const [patchId, entry] = picked;
    const current = snapshot();
    const live = current.slice(entry.start, entry.start + entry.afterWindow.length);
    const touched = live.length !== entry.afterWindow.length ||
      live.some((markdown, index) => markdown !== entry.afterWindow[index]);
    if (touched) {
      return { status: 'BLOCK_MODIFIED_BY_USER', currentRev: getRev(), currentMarkdown: live[0] ?? '' };
    }
    const windowBlocks = getBlocks().slice(entry.start, entry.start + entry.afterWindow.length);
    const result = await send({
      kind: 'restore-window',
      start: entry.start,
      count: entry.afterWindow.length,
      blocks: entry.beforeWindow,
      expect: entry.afterWindow,
      bnIds: windowBlocks.map((block) => block.bnId),
      silent: true,
    });
    if (result.status === 'APPLIED') log.delete(patchId);
    return result;
  }

  function ack(patchId, result) {
    const entry = pending.get(patchId);
    if (entry) {
      pending.delete(patchId);
      entry.resolve(result);
      return true;
    }
    const waiting = deferred.get(patchId);
    if (!waiting) return false;
    if (result.status !== 'APPLIED') {
      deferred.delete(patchId);
      return true;
    }
    const prior = Array.isArray(result.beforeBlocks)
      ? result.beforeBlocks.map((block) => String(block?.markdown ?? ''))
      : snapshot();
    if (Array.isArray(result.blocks)) adopt(result.blocks);
    onApplied?.();
    log.set(patchId, windowOf(prior, snapshot()));
    trim();
    deferred.delete(patchId);
    return true;
  }

  function hasPatch(patchId) {
    return pending.has(patchId) || deferred.has(patchId);
  }

  function hasUndo(patchId) {
    return patchId ? log.has(patchId) : log.size > 0;
  }

  function reset() {
    for (const [, entry] of pending) entry.resolve({ status: 'CANCELLED' });
    pending.clear();
    deferred.clear();
    log.clear();
  }

  function dispose() {
    reset();
  }

  return { replace, insert, editText, undo, ack, hasPatch, hasUndo, reset, dispose };
}
