import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

const VALID_TYPES = new Set([
  'cli', 'agent', 'proxy', 'sys', 'data', 'service',
  'embedded', 'wasm', 'library', 'mobile', 'gui', 'webui', 'ml', 'script',
]);
const VALID_FEATS = new Set([
  'perf', 'conc', 'single', 'long', 'ffi', 'safety', 'pythoneco', 'dynamic', 'legacy',
]);
const MAX_RECORDS = 50;
const MAX_BODY_BYTES = 64 * 1024;

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataDir = context.dataDir;
  const storeFile = join(dataDir, 'records.json');
  await mkdir(dataDir, { recursive: true });

  const readRecords = async () => {
    try {
      const raw = await readFile(storeFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.records)) return parsed.records.filter(isValidRecord);
      return [];
    } catch {
      return [];
    }
  };

  const writeRecords = async (records) => {
    const tempFile = `${storeFile}.tmp`;
    await writeFile(tempFile, JSON.stringify({ records }, null, 2), 'utf8');
    await rename(tempFile, storeFile);
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      const code = typeof error?.code === 'string' ? error.code : 'internal_error';
      const status = code === 'payload_too_large' ? 413
        : ['invalid_type', 'invalid_feats', 'invalid_range', 'invalid_json'].includes(code) ? 400
          : 500;
      if (status === 500) {
        context.logger.error('miniapp.request.failed', { message: String(error?.message ?? error) });
      }
      sendJson(response, status, { error: status === 500 ? 'internal_error' : code });
    });
  });

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    if (method === 'GET' && (url.pathname === '/judge' || url.pathname === '/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(clientEntry);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/records') {
      const records = await readRecords();
      sendJson(response, 200, { records });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/records') {
      const body = await readJsonBody(request);
      const payload = normalizePayload(body);
      const records = await readRecords();
      const record = {
        id: randomUUID(),
        type: payload.type,
        feats: payload.feats,
        team: payload.team,
        sched: payload.sched,
        createdAt: new Date().toISOString(),
      };
      const next = [record, ...records].slice(0, MAX_RECORDS);
      await writeRecords(next);
      context.logger.info('miniapp.record.created', { type: record.type });
      sendJson(response, 201, { record, records: next });
      return;
    }

    if (method === 'DELETE' && url.pathname.startsWith('/api/records/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/records/'.length)).trim();
      const records = await readRecords();
      const next = records.filter((item) => item.id !== id);
      if (next.length === records.length) {
        sendJson(response, 404, { error: 'record_not_found' });
        return;
      }
      await writeRecords(next);
      context.logger.info('miniapp.record.deleted', {});
      sendJson(response, 200, { records: next });
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

function isValidRecord(item) {
  return Boolean(
    item
    && typeof item.id === 'string'
    && VALID_TYPES.has(item.type)
    && Array.isArray(item.feats)
    && item.feats.every((feat) => VALID_FEATS.has(feat))
    && Number.isInteger(item.team) && item.team >= 0 && item.team <= 3
    && Number.isInteger(item.sched) && item.sched >= 0 && item.sched <= 3
    && typeof item.createdAt === 'string',
  );
}

function normalizePayload(body) {
  const type = typeof body?.type === 'string' ? body.type : '';
  if (!VALID_TYPES.has(type)) {
    const error = new Error('invalid_type');
    error.code = 'invalid_type';
    throw error;
  }
  if (!Array.isArray(body?.feats)) {
    const error = new Error('invalid_feats');
    error.code = 'invalid_feats';
    throw error;
  }
  const feats = [...new Set(body.feats)];
  if (!feats.every((feat) => typeof feat === 'string' && VALID_FEATS.has(feat))) {
    const error = new Error('invalid_feats');
    error.code = 'invalid_feats';
    throw error;
  }
  const team = body?.team;
  const sched = body?.sched;
  if (!Number.isInteger(team) || team < 0 || team > 3 || !Number.isInteger(sched) || sched < 0 || sched > 3) {
    const error = new Error('invalid_range');
    error.code = 'invalid_range';
    throw error;
  }
  return { type, feats, team, sched };
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('payload_too_large');
      error.code = 'payload_too_large';
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('invalid_json');
    error.code = 'invalid_json';
    throw error;
  }
}

function sendJson(response, status, payload) {
  if (response.headersSent) return;
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}
