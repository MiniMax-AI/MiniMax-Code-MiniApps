/**
 * server.mjs — Artex Mini App runtime.
 *
 * Serves the Client page and a narrow JSON API over the assigned Host port.
 * Every HelloMinds call runs here: the Client never holds a credential, an
 * internal port, or a raw provider payload.
 */

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createStore } from './store.mjs';
import { createMindsApi } from './minds-api.mjs';
import { analyzeSample, buildAnalysisPrompt } from './analyze.mjs';

const MIND_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload ?? null);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('request body too large');
      error.code = 'payload_too_large';
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const error = new Error('body must be valid JSON');
    error.code = 'invalid_body';
    throw error;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const error = new Error('body must be a JSON object');
    error.code = 'invalid_body';
    throw error;
  }
  return parsed;
}

function ok(response, payload) {
  sendJson(response, 200, { ok: true, ...payload });
}

function providerError(response, result) {
  const detail = result.json ?? result.text ?? '';
  sendJson(response, result.status >= 400 ? result.status : 502, {
    ok: false,
    error: 'provider_error',
    status: result.status,
    message: typeof detail === 'string' ? detail.slice(0, 2000) : detail,
  });
}

export async function start(context) {
  const store = createStore(context.dataDir);
  const api = createMindsApi({ getSettings: store.settings });
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const assets = {
    '/app.js': await readFile(join(clientDir, 'app.js'), 'utf8'),
    '/styles.css': await readFile(join(clientDir, 'styles.css'), 'utf8'),
  };
  const indexHtml = await readFile(join(clientDir, 'index.html'), 'utf8');

  async function health() {
    try {
      const transport = await api.resolve();
      if (!transport.base) return { reachable: false, detail: 'no credential configured' };
      const response = await fetch(`${transport.base}/health`, { signal: AbortSignal.timeout(4000) });
      const text = await response.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text.slice(0, 200) };
      }
      return { reachable: response.ok, base: transport.base, detail: parsed };
    } catch (error) {
      return { reachable: false, detail: error.message };
    }
  }

  async function listMinds(query) {
    const transport = await api.resolve();
    if (transport.mode === 'operator') {
      return api.request('GET', '/owner/minds', { query });
    }
    return api.request('GET', '/minds', { query: { limit: query.limit, offset: query.offset } });
  }

  async function mindDetail(id) {
    const transport = await api.resolve();
    const scoped = [
      ['profile', `/minds/${id}/profile`],
      ['balance', `/minds/${id}/cognition/balance`],
      ['usage', `/minds/${id}/cognition/usage`],
      ['usageByTool', `/minds/${id}/cognition/usage-by-tool`],
      ['skills', `/minds/${id}/skills`],
      ['apps', `/minds/${id}/apps`],
      ['tools', `/minds/${id}/tools`],
      ['edges', `/minds/${id}/edges`],
      ['privileges', `/minds/${id}/privileges`],
      ['payments', `/minds/${id}/payments`],
      ['circles', `/minds/${id}/circles`],
      ['conversations', `/minds/${id}/conversations`],
      ['runway', `/minds/${id}/runway`],
      ['connections', `/minds/${id}/connections`],
    ];
    const results = await Promise.allSettled(scoped.map(([, path]) => api.request('GET', path)));
    const detail = {};
    scoped.forEach(([key], index) => {
      const entry = results[index];
      detail[key] = entry.status === 'fulfilled' && entry.value.ok ? entry.value.json : null;
    });
    if (transport.mode === 'operator') {
      const owner = await api.request('GET', `/owner/minds/${id}`);
      detail.owner = owner.ok ? owner.json : null;
    }
    detail.id = id;
    return detail;
  }

  async function handleApi(request, response, url) {
    const path = url.pathname;
    const method = request.method ?? 'GET';
    const query = Object.fromEntries(url.searchParams.entries());

    if (path === '/api/status' && method === 'GET') {
      await api.resolve();
      ok(response, { transport: api.describe(), health: await health() });
      return;
    }

    if (path === '/api/overview' && method === 'GET') {
      const transport = await api.resolve();
      if (transport.mode !== 'operator') {
        sendJson(response, 501, { ok: false, error: 'unsupported_transport', message: 'Overview requires the operator transport.' });
        return;
      }
      const result = await api.request('GET', '/owner/overview');
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { overview: result.json });
      return;
    }

    if (path === '/api/minds' && method === 'GET') {
      const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
      const offset = Math.max(Number(query.offset ?? 0) || 0, 0);
      const result = await listMinds({
        q: query.q,
        species: query.species,
        status: query.status,
        enabled: query.enabled,
        named: query.named,
        sort: query.sort,
        order: query.order,
        limit,
        offset,
      });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      const payload = result.json ?? {};
      const rows = Array.isArray(payload) ? payload : payload.minds ?? [];
      ok(response, {
        total: payload.total ?? rows.length,
        limit: payload.limit ?? limit,
        offset: payload.offset ?? offset,
        minds: rows,
      });
      return;
    }

    const mindMatch = path.match(/^\/api\/minds\/([^/]+)(\/[a-zA-Z]+)?$/);
    if (mindMatch) {
      const id = decodeURIComponent(mindMatch[1]);
      const action = mindMatch[2] ?? '';
      if (!MIND_ID.test(id)) {
        sendJson(response, 400, { ok: false, error: 'invalid_mind_id', message: 'invalid Mind id' });
        return;
      }

      if (!action && method === 'GET') {
        ok(response, { mind: await mindDetail(id) });
        return;
      }
      if (action === '/credits' && method === 'POST') {
        const body = await readJsonBody(request);
        const mode = String(body.mode ?? 'add');
        const amount = Number(body.amount ?? 0);
        if (!Number.isFinite(amount) || amount <= 0) {
          sendJson(response, 400, { ok: false, error: 'invalid_amount', message: 'amount must be a positive number' });
          return;
        }
        const result = await api.request('POST', `/owner/minds/${id}/credits`, {
          body: { mode, amount, reason: body.reason ? String(body.reason).slice(0, 500) : 'Artex Mini App owner grant' },
        });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { grant: result.json });
        return;
      }
      if (!action && method === 'PATCH') {
        const body = await readJsonBody(request);
        const patch = {};
        for (const field of ['name', 'species', 'archetype', 'chain', 'walletAddress', 'email', 'model', 'telegramBotId', 'personality', 'status', 'isEnabled', 'isListed']) {
          if (body[field] !== undefined) patch[field] = body[field];
        }
        if (!Object.keys(patch).length) {
          sendJson(response, 400, { ok: false, error: 'no_fields', message: 'no editable fields supplied' });
          return;
        }
        const result = await api.request('PATCH', `/owner/minds/${id}`, { body: patch });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { update: result.json });
        return;
      }
      if (action === '/status' && method === 'POST') {
        const body = await readJsonBody(request);
        if (typeof body.isEnabled !== 'boolean') {
          sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'isEnabled boolean required' });
          return;
        }
        const result = await api.request('PATCH', `/minds/${id}/status`, { body: { isEnabled: body.isEnabled } });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { mind: result.json });
        return;
      }
      if ((action === '/skills' || action === '/apps') && (method === 'PUT' || method === 'DELETE')) {
        const body = await readJsonBody(request);
        const ids = Array.isArray(body.ids) ? body.ids.map((v) => String(v)).filter(Boolean).slice(0, 100) : [];
        if (!ids.length) {
          sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'ids body parameter required' });
          return;
        }
        const result = await api.request(method, `/minds/${id}${action}`, { body: { ids } });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { result: result.json });
        return;
      }
      if (action === '/audit' && method === 'GET') {
        const result = await api.request('GET', '/owner/audit', { query: { mindId: id, limit: query.limit ?? 25 } });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { audit: result.json });
        return;
      }
      if (action === '/circles' && method === 'POST') {
        const body = await readJsonBody(request);
        const name = String(body.name ?? '').trim();
        if (!name) {
          sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'name body parameter required' });
          return;
        }
        const result = await api.request('POST', `/minds/${id}/circles`, { body: { name } });
        if (!result.ok) {
          providerError(response, result);
          return;
        }
        ok(response, { circle: result.json });
        return;
      }
    }

    if (path === '/api/audit' && method === 'GET') {
      const result = await api.request('GET', '/owner/audit', { query: { limit: Math.min(Number(query.limit ?? 50) || 50, 200) } });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { audit: result.json });
      return;
    }

    if (path === '/api/export' && method === 'GET') {
      const result = await api.request('GET', '/minds/export', {
        query: { limit: Math.min(Number(query.limit ?? 50) || 50, 200), cursor: query.cursor },
      });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { export: result.json });
      return;
    }

    if (path === '/api/chat/conversation' && method === 'POST') {
      const body = await readJsonBody(request);
      const mindId = String(body.mindId ?? '').trim();
      if (!MIND_ID.test(mindId)) {
        sendJson(response, 400, { ok: false, error: 'invalid_mind_id', message: 'mindId body parameter required' });
        return;
      }
      const result = await api.request('POST', '/messaging/conversation', { body: { mindId } });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { conversation: result.json });
      return;
    }

    if (path === '/api/chat/send' && method === 'POST') {
      const body = await readJsonBody(request);
      const alias = String(body.alias ?? '').trim();
      const messageText = String(body.text ?? '').trim();
      if (!alias) {
        sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'alias body parameter required' });
        return;
      }
      if (!messageText) {
        sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'text body parameter required' });
        return;
      }
      const result = await api.request('POST', '/messaging/send', { body: { alias, messageText } });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { message: result.json });
      return;
    }

    if (path === '/api/chat/history' && method === 'GET') {
      const alias = String(query.alias ?? '').trim();
      if (!alias) {
        sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'alias query parameter required' });
        return;
      }
      const result = await api.request('GET', `/messaging/histories/${encodeURIComponent(alias)}`, {
        query: { limit: Math.min(Number(query.limit ?? 50) || 50, 200) },
      });
      if (!result.ok) {
        providerError(response, result);
        return;
      }
      ok(response, { history: result.json });
      return;
    }

    if (path === '/api/cases' && method === 'GET') {
      ok(response, { cases: await store.listCases() });
      return;
    }
    if (path === '/api/cases' && method === 'POST') {
      const body = await readJsonBody(request);
      const record = await store.createCase({ title: body.title, kind: body.kind, sample: body.sample, notes: body.notes });
      ok(response, { case: { ...record, sample: undefined, sampleLength: (record.sample || '').length } });
      return;
    }
    const caseMatch = path.match(/^\/api\/cases\/([^/]+)(\/exchanges)?$/);
    if (caseMatch) {
      const id = decodeURIComponent(caseMatch[1]);
      const isExchange = Boolean(caseMatch[2]);
      if (isExchange && method === 'POST') {
        const body = await readJsonBody(request);
        const record = await store.addExchange(id, {
          alias: body.alias ? String(body.alias).slice(0, 200) : '',
          role: 'mind',
          text: String(body.text ?? '').slice(0, 20000),
        });
        if (!record) {
          sendJson(response, 404, { ok: false, error: 'not_found', message: 'case not found' });
          return;
        }
        ok(response, { case: { id: record.id, exchanges: record.exchanges } });
        return;
      }
      if (method === 'GET') {
        const record = await store.getCase(id);
        if (!record) {
          sendJson(response, 404, { ok: false, error: 'not_found', message: 'case not found' });
          return;
        }
        ok(response, { case: record });
        return;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(request);
        const record = await store.updateCase(id, body);
        if (!record) {
          sendJson(response, 404, { ok: false, error: 'not_found', message: 'case not found' });
          return;
        }
        ok(response, { case: { ...record, sample: undefined, sampleLength: (record.sample || '').length } });
        return;
      }
      if (method === 'DELETE') {
        const removed = await store.deleteCase(id);
        if (!removed) {
          sendJson(response, 404, { ok: false, error: 'not_found', message: 'case not found' });
          return;
        }
        ok(response, { removed: true });
        return;
      }
    }

    if (path === '/api/analyze' && method === 'POST') {
      const body = await readJsonBody(request);
      const sample = String(body.sample ?? '');
      if (sample.length > 2000000) {
        sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'sample too large' });
        return;
      }
      ok(response, { analysis: analyzeSample(sample, String(body.kind ?? 'other')) });
      return;
    }

    if (path === '/api/raw' && method === 'POST') {
      const body = await readJsonBody(request);
      const rawMethod = String(body.method ?? 'GET').toUpperCase();
      if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(rawMethod)) {
        sendJson(response, 400, { ok: false, error: 'invalid_method', message: 'unsupported method' });
        return;
      }
      let payload;
      if (body.body !== undefined && body.body !== null && body.body !== '') {
        try {
          payload = JSON.parse(String(body.body));
        } catch {
          sendJson(response, 400, { ok: false, error: 'invalid_body', message: 'request body must be valid JSON' });
          return;
        }
      }
      const result = await api.raw(rawMethod, String(body.path ?? ''), payload);
      ok(response, { raw: { status: result.status, body: result.json ?? result.text } });
      return;
    }

    if (path === '/api/settings' && method === 'GET') {
      await api.resolve();
      const settings = await store.settings();
      const { builderKey, ...rest } = settings;
      ok(response, { settings: rest, builderKeyPresent: Boolean(builderKey), transport: api.describe() });
      return;
    }
    if (path === '/api/settings' && method === 'POST') {
      const body = await readJsonBody(request);
      const patch = {};
      for (const key of ['mode', 'baseUrl', 'operatorEnvPath', 'mindName', 'defaultMindId']) {
        if (body[key] !== undefined) patch[key] = String(body[key]).slice(0, 500);
      }
      if (typeof body.builderKey === 'string' && body.builderKey.trim()) {
        patch.builderKey = body.builderKey.trim();
      }
      await store.saveSettings(patch);
      api.invalidate();
      await api.resolve();
      const settings = await store.settings();
      const { builderKey, ...rest } = settings;
      ok(response, { settings: rest, builderKeyPresent: Boolean(builderKey), transport: api.describe() });
      return;
    }

    if (path === '/api/prompt' && method === 'POST') {
      const body = await readJsonBody(request);
      const record = await store.getCase(String(body.caseId ?? ''));
      if (!record) {
        sendJson(response, 404, { ok: false, error: 'not_found', message: 'case not found' });
        return;
      }
      const analysis = analyzeSample(record.sample, record.kind);
      ok(response, { prompt: buildAnalysisPrompt(record, analysis) });
      return;
    }

    sendJson(response, 404, { ok: false, error: 'not_found', message: `no route for ${method} ${path}` });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      handleApi(request, response, url).catch((error) => {
        const code = error && error.code ? error.code : 'internal_error';
        const status = code === 'payload_too_large' ? 413 : code === 'invalid_body' ? 400 : 500;
        sendJson(response, status, { ok: false, error: code, message: error.message });
      });
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }

    const asset = assets[path];
    if (asset) {
      const type = path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(asset);
      return;
    }

    // The Client is a single-page app: every non-asset route renders the shell.
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(indexHtml);
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await store.dispose();
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
