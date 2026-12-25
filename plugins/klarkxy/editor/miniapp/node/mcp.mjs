import path from 'node:path';

import { findWorkspaceMarkdown, listWorkspaceMarkdown, resolveWorkspace, sameTree } from './fs-browser.mjs';
import { TOOLS } from './tools.mjs';

function statusOf(state) {
  state.seenRev();
  const doc = state.doc;
  return {
    status: doc ? 'OPEN' : 'NO_DOCUMENT',
    docPath: doc?.docPath ?? null,
    docId: doc?.docId ?? null,
    workspaceDir: doc?.workspaceDir ?? null,
    rev: state.rev,
    activeBlockId: state.activeBlockId,
    editorConnected: state.isConnected(),
    outline: state.blocks.map((block) => ({
      blockId: block.shortId,
      type: block.type,
      level: block.level,
      preview: String(block.markdown).replace(/\s+/g, ' ').slice(0, 50),
    })),
  };
}

function emptyStatus(workspaceDir) {
  return {
    status: 'NO_DOCUMENT',
    docPath: null,
    docId: null,
    workspaceDir: workspaceDir ?? null,
    rev: 0,
    activeBlockId: null,
    editorConnected: false,
    outline: [],
  };
}

function readOf(state, args) {
  state.seenRev();
  if (!state.doc) return { status: 'NO_DOCUMENT' };
  const blocks = state.blocks;
  const ids = Array.isArray(args.blockIds) ? args.blockIds : null;
  let picked;
  if (ids) {
    picked = ids
      .map((id) => blocks.find((block) => block.shortId === id || block.bnId === id))
      .filter(Boolean);
  } else {
    const anchor = args.aroundBlockId
      ? blocks.find((block) => block.shortId === args.aroundBlockId || block.bnId === args.aroundBlockId)
      : blocks.find((block) => block.shortId === state.activeBlockId);
    const radius = Number.isInteger(args.radius) ? args.radius : 3;
    const index = anchor ? blocks.indexOf(anchor) : 0;
    picked = blocks.slice(Math.max(0, index - radius), index + radius + 1);
    if (!picked.length) picked = blocks.slice(0, Math.min(6, blocks.length));
  }
  return {
    status: 'OK',
    docId: state.doc.docId,
    rev: state.rev,
    baseVersion: state.rev,
    blocks: picked.map((block) => ({
      blockId: block.shortId,
      type: block.type,
      markdown: block.markdown,
      hash: block.hash,
    })),
  };
}

function asRouter(target) {
  if (target && typeof target.entries === 'function') return target;
  const entry = {
    key: '__default__',
    workspaceDir: target?.doc?.workspaceDir ?? null,
    state: target,
    lastActiveAt: 0,
  };
  return {
    entries: () => (target ? [entry] : []),
    touch: () => {},
  };
}

function entryWorkspace(entry) {
  return entry.workspaceDir ?? entry.state.doc?.workspaceDir ?? null;
}

async function matchByWorkspace(entries, workspaceDir, { connectedOnly = false } = {}) {
  const { key: targetKey, root: targetRoot } = await resolveWorkspace(workspaceDir);
  if (!targetRoot) return [];
  const matches = [];
  for (const entry of entries) {
    if (connectedOnly && !entry.state.isConnected()) continue;
    const ws = entryWorkspace(entry);
    if (!ws) continue;
    if (!(await sameTree(targetRoot, ws))) continue;
    const { key: entryKey } = await resolveWorkspace(ws);
    const prefix = entryKey === path.sep ? '' : entryKey;
    const targetInside = entryKey === targetKey || targetKey.startsWith(prefix + path.sep);
    matches.push({
      entry,
      exact: entryKey === targetKey ? 1 : 0,
      connected: entry.state.isConnected() ? 1 : 0,
      hasDoc: entry.state.doc ? 1 : 0,
      targetInside: targetInside ? 1 : 0,
      specificity: entryKey.length,
      lastActiveAt: entry.lastActiveAt ?? 0,
    });
  }
  matches.sort((a, b) =>
    (b.exact - a.exact) ||
    (b.connected - a.connected) ||
    (b.hasDoc - a.hasDoc) ||
    (b.targetInside - a.targetInside) ||
    (b.specificity - a.specificity) ||
    (b.lastActiveAt - a.lastActiveAt),
  );
  return matches.map((item) => item.entry);
}

function pickMostRecent(entries, { connectedOnly = false, preferDoc = true } = {}) {
  const pool = connectedOnly ? entries.filter((entry) => entry.state.isConnected()) : [...entries];
  if (!pool.length) return null;
  pool.sort((a, b) => {
    const connDiff = (b.state.isConnected() ? 1 : 0) - (a.state.isConnected() ? 1 : 0);
    if (connDiff !== 0) return connDiff;
    if (preferDoc) {
      const docDiff = (b.state.doc ? 1 : 0) - (a.state.doc ? 1 : 0);
      if (docDiff !== 0) return docDiff;
    }
    return (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0);
  });
  return pool[0];
}

async function resolveDocEntry(entries, args, { allowUndoPatchLookup = false } = {}) {
  const docId = typeof args.docId === 'string' ? args.docId.trim() : '';
  const workspaceDir = typeof args.workspaceDir === 'string' ? args.workspaceDir.trim() : '';

  if (docId) {
    const byDoc = entries.filter((entry) => entry.state.doc?.docId === docId);
    if (!byDoc.length) return { entry: null, explicitDocId: true, explicitWorkspace: Boolean(workspaceDir) };
    if (workspaceDir && byDoc.length > 1) {
      const narrowed = await matchByWorkspace(byDoc, workspaceDir);
      if (narrowed.length) return { entry: narrowed[0], explicitDocId: true, explicitWorkspace: true };
    }
    return { entry: pickMostRecent(byDoc, { preferDoc: true }), explicitDocId: true, explicitWorkspace: Boolean(workspaceDir) };
  }

  if (allowUndoPatchLookup && typeof args.patchId === 'string' && args.patchId.trim()) {
    const patchId = args.patchId.trim();
    const owner = entries.find((entry) => entry.state.hasUndo?.(patchId));
    if (owner) return { entry: owner, explicitDocId: false, explicitWorkspace: Boolean(workspaceDir) };
  }

  if (workspaceDir) {
    const matched = await matchByWorkspace(entries, workspaceDir);
    return { entry: matched[0] ?? null, explicitDocId: false, explicitWorkspace: true };
  }

  return { entry: pickMostRecent(entries, { preferDoc: true }), explicitDocId: false, explicitWorkspace: false };
}

async function callTool(name, args, router) {
  const entries = router.entries();

  switch (name) {
    case 'doc_status': {
      const wantedWs = typeof args.workspaceDir === 'string' && args.workspaceDir.trim() ? args.workspaceDir.trim() : null;
      let entry = null;
      if (wantedWs) {
        entry = (await matchByWorkspace(entries, wantedWs))[0] ?? null;
      } else {
        entry = pickMostRecent(entries, { preferDoc: true });
      }
      const result = entry ? statusOf(entry.state) : emptyStatus(wantedWs);
      const workspaceDir = wantedWs ?? result.workspaceDir ?? entry?.workspaceDir ?? null;
      let files = [];
      if (workspaceDir) {
        try {
          files = (await listWorkspaceMarkdown(workspaceDir)).files.map((file) => file.rel);
        } catch {
          files = [];
        }
      }
      return { ...result, workspaceDir, workspaceFiles: files };
    }
    case 'doc_find': {
      const wantedWs = typeof args.workspaceDir === 'string' && args.workspaceDir.trim() ? args.workspaceDir.trim() : null;
      const fallbackEntry = wantedWs ? null : pickMostRecent(entries, { preferDoc: true });
      const workspaceDir = wantedWs ?? (fallbackEntry ? entryWorkspace(fallbackEntry) : null);
      if (!workspaceDir) return { status: 'NO_WORKSPACE' };
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 50) : 20;
      try {
        const found = await findWorkspaceMarkdown(workspaceDir, String(args.query ?? ''), limit);
        return { status: 'OK', ...found };
      } catch (error) {
        return { status: 'ERROR', message: error instanceof Error ? error.message : String(error) };
      }
    }
    case 'doc_open': {
      if (typeof args.path !== 'string' || !args.path.trim()) return { status: 'INVALID_ARGUMENTS' };
      const raw = String(args.path);
      const wantedWs = typeof args.workspaceDir === 'string' && args.workspaceDir.trim() ? args.workspaceDir.trim() : null;
      let entry = null;
      if (wantedWs) {
        entry = (await matchByWorkspace(entries, wantedWs, { connectedOnly: true }))[0] ?? null;
        if (!entry) {
          const def = entries.find((item) => item.key === '__default__' && item.state.isConnected() && !item.state.doc);
          if (def) entry = def;
        }
      } else {
        entry = pickMostRecent(entries, { connectedOnly: true, preferDoc: false });
      }
      if (!entry) return { status: 'EDITOR_CLOSED' };
      const base = wantedWs ?? entryWorkspace(entry);
      let target = base && !path.isAbsolute(raw) ? path.join(base, raw) : raw;
      if (base && !raw.includes('/') && !raw.includes('\\')) {
        try {
          const found = await findWorkspaceMarkdown(base, raw, 10);
          const matches = found.matches.filter((item) => item.rel === raw || item.rel.endsWith('/' + raw));
          if (matches.length === 1) target = matches[0].path;
          else if (matches.length > 1) return { status: 'AMBIGUOUS', matches: matches.map((item) => item.rel) };
        } catch {
          // keep the direct target
        }
      }
      router.touch(entry);
      return entry.state.openViaPage({
        path: target,
        workspaceDir: entry.key === '__default__' ? undefined : (entry.workspaceDir ?? base),
        createIfMissing: args.createIfMissing === true,
        initialMarkdown: typeof args.initialMarkdown === 'string' ? args.initialMarkdown : undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
      });
    }
    case 'doc_read': {
      const { entry } = await resolveDocEntry(entries, args);
      if (!entry) return { status: 'NO_DOCUMENT' };
      return readOf(entry.state, args);
    }
    case 'doc_insert': {
      const { entry, explicitDocId } = await resolveDocEntry(entries, args);
      if (!entry) return { status: explicitDocId ? 'NO_DOCUMENT' : 'EDITOR_CLOSED' };
      if (!entry.state.isConnected()) return { status: 'EDITOR_CLOSED' };
      if (!entry.state.doc) return { status: 'NO_DOCUMENT' };
      router.touch(entry);
      return entry.state.patchInsert(args);
    }
    case 'doc_replace': {
      const { entry } = await resolveDocEntry(entries, args);
      if (!entry || !entry.state.doc) return { status: 'NO_DOCUMENT' };
      router.touch(entry);
      return entry.state.patchReplace(args);
    }
    case 'doc_edit_text': {
      const { entry } = await resolveDocEntry(entries, args);
      if (!entry || !entry.state.doc) return { status: 'NO_DOCUMENT' };
      router.touch(entry);
      return entry.state.patchEditText(args);
    }
    case 'doc_undo': {
      const { entry } = await resolveDocEntry(entries, args, { allowUndoPatchLookup: true });
      if (!entry) return { status: 'PATCH_NOT_FOUND' };
      router.touch(entry);
      return entry.state.undo(args);
    }
    default:
      return null;
  }
}

export async function handleRpc(body, target) {
  if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id = null, method, params } = body;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'editor', version: '0.1.0' },
      },
    };
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!TOOLS.some((tool) => tool.name === name)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool: ' + String(name) } };
    }
    try {
      const result = await callTool(name, args, asRouter(target));
      if (result === null) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool: ' + String(name) } };
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ status: 'ERROR', message }) }], isError: true },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + String(method) } };
}

export function toolList() {
  return TOOLS;
}
