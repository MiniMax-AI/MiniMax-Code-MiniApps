const ACK_TIMEOUT = 5000;

export function createPatcher({ page, findBlock, seenHash, adopt, getRev, onApplied }) {
  const pending = new Map();
  const log = new Map();
  let seq = 0;

  function nextId() {
    seq += 1;
    return 'p' + seq;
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

  async function send(patchBody) {
    if (!page.isConnected()) return { status: 'EDITOR_CLOSED' };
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
      log.set(patchId, {
        kind: patchBody.kind,
        blockId: patchBody.blockId ?? null,
        bnId: patchBody.bnId ?? null,
        before: patchBody.before ?? null,
        befores: patchBody.befores ?? null,
        newBlockIds: Array.isArray(ack.newBlockIds) ? ack.newBlockIds : [],
      });
      return { status: 'APPLIED', patchId, rev: getRev(), newBlockIds: ack.newBlockIds ?? [] };
    }
    if (ack.status === 'APPLIED_DEFERRED') {
      log.set(patchId, {
        kind: patchBody.kind,
        blockId: patchBody.blockId ?? null,
        bnId: patchBody.bnId ?? null,
        before: patchBody.before ?? null,
        befores: patchBody.befores ?? null,
        deferred: true,
      });
      return { status: 'APPLIED_DEFERRED', patchId };
    }
    return { status: ack.status ?? 'REJECTED', patchId, rev: getRev() };
  }

  async function replace(payload) {
    const block = findBlock(payload.blockId);
    if (!block) return { status: 'BLOCK_NOT_FOUND', blockId: payload.blockId };
    const seen = seenHash(block, payload.baseRev);
    if (seen && seen !== block.hash) {
      return { status: 'BLOCK_MODIFIED_BY_USER', currentRev: getRev(), currentMarkdown: block.markdown };
    }
    return send({
      kind: 'replace',
      blockId: block.shortId,
      bnId: block.bnId,
      markdown: String(payload.markdown ?? ''),
      before: block.markdown,
    });
  }

  async function insert(payload) {
    const anchor = payload.targetBlockId ? findBlock(payload.targetBlockId) : findBlock(payload.activeBlockId);
    if (payload.targetBlockId && !anchor) return { status: 'BLOCK_NOT_FOUND', blockId: payload.targetBlockId };
    return send({
      kind: 'insert',
      bnId: anchor?.bnId ?? null,
      position: payload.position === 'before' || payload.position === 'end' ? payload.position : 'after',
      markdown: String(payload.markdown ?? ''),
    });
  }

  async function editText(payload) {
    const edits = Array.isArray(payload.edits) ? payload.edits : [];
    const resolved = [];
    for (const edit of edits) {
      const block = findBlock(edit.blockId);
      if (!block) return { status: 'BLOCK_NOT_FOUND', blockId: edit.blockId };
      const oldText = String(edit.oldText ?? '');
      const count = oldText ? block.markdown.split(oldText).length - 1 : 0;
      if (count !== 1) return { status: 'BLOCK_MODIFIED_BY_USER', currentRev: getRev(), currentMarkdown: block.markdown };
      resolved.push({
        bnId: block.bnId,
        blockId: block.shortId,
        oldText,
        newText: String(edit.newText ?? ''),
        before: block.markdown,
      });
    }
    if (!resolved.length) return { status: 'INVALID_ARGUMENTS' };
    return send({
      kind: 'edit',
      blockId: resolved[0].blockId,
      bnId: resolved[0].bnId,
      before: resolved[0].before,
      befores: resolved.map((item) => ({ bnId: item.bnId, markdown: item.before })),
      edits: resolved,
    });
  }

  async function undo(payload = {}) {
    const entries = [...log.entries()];
    const target = payload.patchId ? log.get(payload.patchId) : entries.at(-1)?.[1];
    if (!target) return { status: 'PATCH_NOT_FOUND' };
    if (target.kind === 'insert') {
      if (!target.newBlockIds.length) return { status: 'PATCH_NOT_FOUND' };
      return send({ kind: 'remove', bnIds: target.newBlockIds });
    }
    if (Array.isArray(target.befores) && target.befores.length > 1) {
      return send({ kind: 'restore', befores: target.befores });
    }
    if (target.before === null) return { status: 'PATCH_NOT_FOUND' };
    return send({ kind: 'replace', bnId: target.bnId, markdown: target.before, before: target.before });
  }

  function ack(patchId, result) {
    const entry = pending.get(patchId);
    if (!entry) return false;
    pending.delete(patchId);
    entry.resolve(result);
    return true;
  }

  function reset() {
    for (const [, entry] of pending) entry.resolve({ status: 'CANCELLED' });
    pending.clear();
    log.clear();
  }

  function dispose() {
    reset();
  }

  return { replace, insert, editText, undo, ack, reset, dispose };
}
