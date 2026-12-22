// Stateless Streamable HTTP MCP endpoint for the Operations Hub ("opsdesk" server).
// JSON-RPC over POST: initialize, ping, tools/list and tools/call. GET returns 405
// (no server-initiated SSE stream), which MCP Streamable HTTP clients accept.

import { randomUUID } from 'node:crypto';

const MAX_BODY = 1_000_000;
const SERVER_INFO = { name: 'opsdesk', version: '1.0.0' };

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = new Error('too_large');
        error.status = 413;
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

export function createMcpHandler(tools) {
  async function processMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      // JSON-RPC responses sent by the client, and other non-requests, need no reply.
      if (message && typeof message === 'object' && !Array.isArray(message) && ('result' in message || 'error' in message)) return null;
      const id = message && typeof message === 'object' && Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : null;
      return { response: rpcError(id, -32600, 'Invalid Request.') };
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    if (!hasId) return null; // notifications (initialized, cancelled, ...) are accepted silently
    const method = message.method;
    const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};

    switch (method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.protocolVersion) ? params.protocolVersion : '2025-03-26';
        return {
          sessionId: randomUUID(),
          response: {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: requested,
              capabilities: { tools: { listChanged: false } },
              serverInfo: SERVER_INFO,
              instructions:
                'Operations Hub tools for the current Mini App. Call get_overview first for the current date, KPIs, attention items and recent activity, then use the list, search and save tools. Amounts are in South African rand (ZAR).',
            },
          },
        };
      }
      case 'ping':
        return { response: { jsonrpc: '2.0', id: message.id, result: {} } };
      case 'tools/list':
        return { response: { jsonrpc: '2.0', id: message.id, result: { tools: tools.list() } } };
      case 'resources/list':
        return { response: { jsonrpc: '2.0', id: message.id, result: { resources: [] } } };
      case 'prompts/list':
        return { response: { jsonrpc: '2.0', id: message.id, result: { prompts: [] } } };
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !tools.get(name)) {
          return { response: rpcError(message.id, -32602, 'Unknown tool: ' + String(name)) };
        }
        try {
          const result = await tools.call(name, params.arguments ?? {});
          const structured = result && typeof result === 'object' && !Array.isArray(result) ? result : { value: result };
          return {
            response: {
              jsonrpc: '2.0',
              id: message.id,
              result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: structured },
            },
          };
        } catch (error) {
          const text = error && error.name === 'DomainError' ? 'Error: ' + error.message : 'Error: the tool failed unexpectedly. Nothing was changed.';
          return {
            response: {
              jsonrpc: '2.0',
              id: message.id,
              result: { isError: true, content: [{ type: 'text', text }] },
            },
          };
        }
      }
      default:
        return { response: rpcError(message.id, -32601, 'Method not found: ' + method) };
    }
  }

  return async function handleMcp(req, res) {
    try {
      if (req.method === 'DELETE') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST, DELETE', 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'method_not_allowed', message: 'POST JSON-RPC messages to this endpoint.' }));
        return;
      }
      const raw = await readBody(req, MAX_BODY);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendJson(res, 400, rpcError(null, -32700, 'Parse error: body must be valid JSON.'));
        return;
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      if (messages.length === 0) {
        sendJson(res, 400, rpcError(null, -32600, 'Invalid Request: empty batch.'));
        return;
      }
      const responses = [];
      let sessionId = null;
      for (const message of messages) {
        const outcome = await processMessage(message);
        if (!outcome) continue;
        if (outcome.sessionId) sessionId = outcome.sessionId;
        if (outcome.response) responses.push(outcome.response);
      }
      if (responses.length === 0) {
        res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      const headers = { 'cache-control': 'no-store' };
      if (sessionId) headers['mcp-session-id'] = sessionId;
      sendJson(res, 200, Array.isArray(parsed) ? responses : responses[0], headers);
    } catch (error) {
      const status = error && error.status ? error.status : 500;
      if (!res.headersSent) {
        sendJson(res, status, rpcError(null, -32603, status === 413 ? 'Request body is too large.' : status === 400 ? 'Invalid request body.' : 'Internal error.'));
      } else {
        try {
          res.end();
        } catch {
          /* already closed */
        }
      }
    }
  };
}
