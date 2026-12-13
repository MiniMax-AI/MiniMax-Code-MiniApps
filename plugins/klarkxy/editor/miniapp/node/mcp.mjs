import path from 'node:path';

import { findWorkspaceMarkdown, listWorkspaceMarkdown } from './fs-browser.mjs';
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

async function callTool(name, args, state) {
  switch (name) {
    case 'doc_status': {
      const result = statusOf(state);
      const workspaceDir = args.workspaceDir ? String(args.workspaceDir) : result.workspaceDir;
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
      const workspaceDir = args.workspaceDir ? String(args.workspaceDir) : (state.doc?.workspaceDir ?? null);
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
      const base = args.workspaceDir ? String(args.workspaceDir) : (state.doc?.workspaceDir ?? null);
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
      return state.openViaPage({
        path: target,
        workspaceDir: base,
        createIfMissing: args.createIfMissing === true,
        initialMarkdown: typeof args.initialMarkdown === 'string' ? args.initialMarkdown : undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
      });
    }
    case 'doc_read':
      return readOf(state, args);
    case 'doc_insert':
      return state.patchInsert(args);
    case 'doc_replace':
      return state.patchReplace(args);
    case 'doc_edit_text':
      return state.patchEditText(args);
    case 'doc_undo':
      return state.undo(args);
    default:
      return null;
  }
}

export async function handleRpc(body, state) {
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
      const result = await callTool(name, args, state);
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
