// 托管 MCP：Mini App 的 Node 服务直接对外提供 Streamable HTTP MCP。
// 宿主会把 servers.mcp.json 里的占位地址改写到这里的真实端口与路径。
// 不依赖任何三方 MCP SDK：JSON-RPC 2.0 over HTTP，无会话（stateless）。

import { categoryLabel } from './categories.mjs';
import { summarizeChanges, buildDigest } from './agent.mjs';
import { hoursAgoIso, isSafePathSegment } from './util.mjs';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-06-18';
const MAX_BODY = 1024 * 1024;

const TOOLS = [
  {
    name: 'list_targets',
    description: '列出网页变更监控台正在盯的所有目标：名称、分类、URL、启停状态、上次检查时间与已发现的变更数。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '可选分类过滤：price / stock / notice / competitor / jobs' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_changes',
    description: '按时间倒序列出检测到的网页变更，包含目标、分类、检测时间、新增/删除行数与快照 ID。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '可选分类过滤' },
        hours: { type: 'number', description: '只看最近多少小时，默认 24' },
        limit: { type: 'number', description: '最多返回多少条，默认 50' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_change_detail',
    description: '取一条变更的完整细节：变更前后的快照正文、逐行差异（新增/删除/上下文）与关注点摘要。',
    inputSchema: {
      type: 'object',
      properties: { changeId: { type: 'string', description: '变更记录 ID' } },
      required: ['changeId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_snapshot_text',
    description: '取某个目标的某个快照的正文文本，用于核对页面当时的具体内容。',
    inputSchema: {
      type: 'object',
      properties: {
        targetId: { type: 'string', description: '目标 ID' },
        snapshotId: { type: 'string', description: '快照 ID' },
      },
      required: ['targetId', 'snapshotId'],
      additionalProperties: false,
    },
  },
  {
    name: 'summarize_changes',
    description: '总结最近这些页面变了什么：先由监控台整理结构化变更记录，再交给 Agent 写成一段中文摘要，回答「今天哪些变了」。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '可选分类过滤' },
        hours: { type: 'number', description: '总结最近多少小时，默认 24' },
      },
      additionalProperties: false,
    },
  },
];

function textResult(text, isError = false) {
  return {
    content: [{ type: 'text', text: String(text ?? '') }],
    ...(isError ? { isError: true } : {}),
  };
}

function jsonResult(value) {
  return textResult(JSON.stringify(value, null, 2));
}

export function createMcpHandler({ store, context, logger, version }) {
  async function callTool(name, args = {}) {
    switch (name) {
      case 'list_targets': {
        const category = args.category;
        const targets = store.listTargets()
          .filter((t) => (category && category !== 'all' ? t.category === category : true))
          .map((t) => ({
            id: t.id,
            name: t.name,
            category: t.category,
            categoryLabel: categoryLabel(t.category),
            url: t.url,
            enabled: Boolean(t.enabled),
            intervalSec: t.intervalSec,
            lastCheckedAt: t.lastCheckedAt ?? null,
            lastStatus: t.lastStatus ?? 'pending',
            lastError: t.lastError ?? null,
            changeCount: t.changeCount ?? 0,
            lastChangeAt: t.lastChangeAt ?? null,
          }));
        return jsonResult({ count: targets.length, targets });
      }

      case 'list_changes': {
        const hours = Number(args.hours) > 0 ? Number(args.hours) : 24;
        const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 200);
        const since = hoursAgoIso(hours);
        const changes = store.listChanges({ category: args.category, since, limit })
          .map((c) => ({
            id: c.id,
            targetId: c.targetId,
            targetName: c.targetName,
            category: c.category,
            categoryLabel: categoryLabel(c.category),
            detectedAt: c.detectedAt,
            added: c.added,
            removed: c.removed,
            diffSummary: c.diffSummary,
            headline: c.headline,
            prevSnapshotId: c.prevSnapshotId,
            newSnapshotId: c.newSnapshotId,
            url: c.url,
          }));
        return jsonResult({ count: changes.length, since, changes });
      }

      case 'get_change_detail': {
        const changeId = String(args.changeId ?? '');
        const change = store.getChange(changeId);
        if (!change) return textResult(`找不到变更记录：${changeId}`, true);
        const prev = await store.readSnapshot(change.targetId, change.prevSnapshotId);
        const next = await store.readSnapshot(change.targetId, change.newSnapshotId);
        return jsonResult({
          id: change.id,
          targetId: change.targetId,
          targetName: change.targetName,
          category: change.category,
          categoryLabel: categoryLabel(change.category),
          detectedAt: change.detectedAt,
          url: change.url,
          diffSummary: change.diffSummary,
          headline: change.headline,
          added: change.added,
          removed: change.removed,
          diff: change.diff,
          before: {
            snapshotId: change.prevSnapshotId,
            fetchedAt: prev?.fetchedAt ?? null,
            text: prev?.text ?? '',
          },
          after: {
            snapshotId: change.newSnapshotId,
            fetchedAt: next?.fetchedAt ?? null,
            text: next?.text ?? '',
          },
        });
      }

      case 'get_snapshot_text': {
        const targetId = String(args.targetId ?? '');
        const snapshotId = String(args.snapshotId ?? '');
        if (!isSafePathSegment(targetId) || !isSafePathSegment(snapshotId)) {
          return textResult('targetId 或 snapshotId 不合法', true);
        }
        const snapshot = await store.readSnapshot(targetId, snapshotId);
        if (!snapshot) return textResult(`找不到快照：${targetId}/${snapshotId}`, true);
        return jsonResult({
          targetId,
          snapshotId,
          fetchedAt: snapshot.fetchedAt,
          url: snapshot.finalUrl ?? snapshot.url,
          lineCount: snapshot.lineCount,
          text: snapshot.text,
        });
      }

      case 'summarize_changes': {
        const hours = Number(args.hours) > 0 ? Number(args.hours) : 24;
        const result = await summarizeChanges(context, {
          changes: store.listChanges({ category: args.category, limit: 200 }),
          category: args.category,
          hours,
          logger,
        });
        const header = result.ok
          ? `已总结最近 ${hours} 小时的 ${result.digest.count} 条变更：`
          : `（Agent 摘要不可用：${result.error ?? 'unknown'}）以下是结构化变更记录：`;
        return textResult(`${header}\n\n${result.text}`);
      }

      default:
        return textResult(`未知工具：${name}`, true);
    }
  }

  async function handleRpc(message) {
    const { id, method, params } = message ?? {};
    const isNotification = id === undefined || id === null;

    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'web-watch', version: version || '0.0.0' },
          },
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'notifications/progress':
        return null;
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      case 'tools/call': {
        const name = params?.name;
        const args = params?.arguments ?? {};
        if (!TOOLS.some((tool) => tool.name === name)) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown_tool:${name}` } };
        }
        try {
          const result = await callTool(name, args);
          return { jsonrpc: '2.0', id, result };
        } catch (error) {
          logger?.warn?.('web-watch.mcp.tool.failed', { tool: name });
          return {
            jsonrpc: '2.0',
            id,
            result: textResult(`工具执行失败：${String(error?.message ?? error)}`, true),
          };
        }
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: [] } };
      case 'resources/templates/list':
        return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: [] } };
      default:
        if (isNotification) return null;
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method_not_found:${method}` } };
    }
  }

  return async function handleMcp(req, res, url) {
    const accept = String(req.headers.accept ?? '');
    if (req.method === 'GET') {
      // 不支持服务端主动推送，返回 405 让客户端回落到 POST。
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST, DELETE' });
      res.end(JSON.stringify({ error: 'method_not_allowed', hint: 'use_post' }));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST, DELETE' });
      res.end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }
    if (accept && !accept.includes('application/json') && !accept.includes('text/event-stream') && !accept.includes('*/*')) {
      res.writeHead(406, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_acceptable' }));
      return;
    }

    let raw;
    try {
      raw = await readBody(req, MAX_BODY);
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(error?.message ?? error) } }));
      return;
    }

    let payload;
    try {
      payload = JSON.parse(raw || '{}');
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse_error' } }));
      return;
    }

    try {
      if (Array.isArray(payload)) {
        const responses = [];
        for (const message of payload) {
          const result = await handleRpc(message);
          if (result) responses.push(result);
        }
        res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(responses));
        return;
      }
      const result = await handleRpc(payload);
      if (!result) {
        // 通知：不回内容。
        res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
        res.end('');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (error) {
      logger?.error?.('web-watch.mcp.handler.failed', { error: String(error?.message ?? error) });
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: payload?.id ?? null, error: { code: -32603, message: 'internal_error' } }));
    }
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export { buildDigest };
