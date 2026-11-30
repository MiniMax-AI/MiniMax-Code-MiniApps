// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';

import { DEVICES, REFRESH_SOURCES } from './devices.mjs';
import { analyze, defaultRequirement, JUDGEMENT_TYPES, MODES } from './engine.mjs';
import { readState, writeState } from './store.mjs';
import { refreshDevice } from './refresh.mjs';
import { buildHtmlReport, buildMarkdownReport } from './export.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const SURFACE_PATH = '/dashboard';
const CLIENT_DIR = 'miniapp/client';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function sendText(response, status, body, contentType) {
  response.writeHead(status, {
    'content-type': contentType || 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readBody(request, limitBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limitBytes) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!total) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

/** Merge a stored requirement with a client payload; unknown keys are dropped. */
function sanitizeRequirement(input) {
  const base = defaultRequirement();
  if (!input || typeof input !== 'object') return base;
  const r = { ...base };
  const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const num = (v, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.min(hi, Math.max(lo, n));
  };

  const s = str(input.projectName, 80);
  if (s) r.projectName = s;
  const g = str(input.gearClass, 80);
  if (g) r.gearClass = g;
  if (typeof input.judgementType === 'string' && JUDGEMENT_TYPES[input.judgementType]) {
    r.judgementType = input.judgementType;
  }
  const m = num(input.moduleMm, 0.05, 100); if (m !== null) r.moduleMm = m;
  const d = num(input.diameterMm, 1, 3000); if (d !== null) r.diameterMm = d;
  const f = num(input.faceWidthMm, 1, 1000); if (f !== null) r.faceWidthMm = f;
  const t = num(input.toleranceUm, 0.1, 500); if (t !== null) r.toleranceUm = t;
  const v = num(input.annualVolume, 0, 10000000); if (v !== null) r.annualVolume = v;
  if (typeof input.needsFinalAcceptance === 'boolean') r.needsFinalAcceptance = input.needsFinalAcceptance;
  if (Array.isArray(input.methods)) {
    const methods = input.methods.filter((x) => ['contact', 'non-contact', 'hybrid'].includes(x));
    if (methods.length) r.methods = methods;
  }

  const sp = input.space || {};
  r.space = {
    lengthM: num(sp.lengthM, 1, 100) ?? r.space.lengthM,
    widthM: num(sp.widthM, 1, 100) ?? r.space.widthM,
    heightM: num(sp.heightM, 1.5, 30) ?? r.space.heightM,
    loadKg: num(sp.loadKg, 100, 100000) ?? r.space.loadKg,
    powerKw: num(sp.powerKw, 0.5, 500) ?? r.space.powerKw,
    doorWidthMm: num(sp.doorWidthMm, 300, 5000) ?? r.space.doorWidthMm,
  };

  const en = input.environment || {};
  r.environment = {
    tempC: num(en.tempC, -10, 60) ?? r.environment.tempC,
    tempStabilityK: num(en.tempStabilityK, 0.1, 10) ?? r.environment.tempStabilityK,
    humidityPct: num(en.humidityPct, 5, 95) ?? r.environment.humidityPct,
    vibration: ['低', '中', '高'].includes(en.vibration) ? en.vibration : r.environment.vibration,
    cleanliness: str(en.cleanliness, 30) || r.environment.cleanliness,
  };

  const bu = input.budget || {};
  r.budget = {
    amount: num(bu.amount, 0, 1000000000) ?? r.budget.amount,
    currency: str(bu.currency, 8) || r.budget.currency,
    includesInstallation: typeof bu.includesInstallation === 'boolean' ? bu.includesInstallation : r.budget.includesInstallation,
  };

  const ac = input.acceptance || {};
  r.acceptance = {
    mpeRequired: typeof ac.mpeRequired === 'boolean' ? ac.mpeRequired : r.acceptance.mpeRequired,
    uncertaintyRatio: num(ac.uncertaintyRatio, 0.01, 1) ?? r.acceptance.uncertaintyRatio,
    requireTraceability: typeof ac.requireTraceability === 'boolean' ? ac.requireTraceability : r.acceptance.requireTraceability,
    requireGrR: typeof ac.requireGrR === 'boolean' ? ac.requireGrR : r.acceptance.requireGrR,
    requireThirdPartyCalibration: typeof ac.requireThirdPartyCalibration === 'boolean' ? ac.requireThirdPartyCalibration : r.acceptance.requireThirdPartyCalibration,
    notes: str(ac.notes, 400) || r.acceptance.notes,
  };
  return r;
}

/** Apply the method filter before ranking. */
function filterByMethod(evaluations, methods) {
  if (!Array.isArray(methods) || !methods.length) return evaluations;
  return evaluations.filter((e) => methods.includes(e.method));
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientRoot = join(context.pluginRoot, CLIENT_DIR);

  const server = createServer((request, response) => {
    handle(context, clientRoot, request, response).catch((error) => {
      context.logger.error('miniapp.request.failed', { message: String(error && error.message) });
      if (!response.headersSent) {
        sendJson(response, 500, { error: 'internal_error', message: '服务内部错误' });
      } else {
        response.end();
      }
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');
  if (typeof context.onListening === 'function') {
    const address = server.address();
    if (address && typeof address === 'object') context.onListening(address.port);
  }

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function handle(context, clientRoot, request, response) {
  const url = new URL(request.url ?? '/', 'http://miniapp.local');
  const path = url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'GET' && (path === SURFACE_PATH || path === '/' || path === '/index.html')) {
    const html = await readFile(join(clientRoot, 'index.html'), 'utf8');
    sendText(response, 200, html, MIME['.html']);
    return;
  }

  if (method === 'GET' && (path === '/app.css' || path === '/app.js')) {
    const file = path === '/app.css' ? 'app.css' : 'app.js';
    const body = await readFile(join(clientRoot, file), 'utf8');
    sendText(response, 200, body, MIME[extname(file)]);
    return;
  }

  if (method === 'GET' && path === '/api/bootstrap') {
    const state = await readState(context.dataDir);
    sendJson(response, 200, {
      devices: DEVICES,
      modes: MODES,
      judgementTypes: JUDGEMENT_TYPES,
      defaultRequirement: defaultRequirement(),
      storedRequirements: state.state.requirements,
      overrides: state.state.overrides,
      refreshedAt: state.state.refreshedAt,
      stateError: state.error,
      evidenceRetrievedAt: '2026-11-30',
    });
    return;
  }

  if (method === 'POST' && path === '/api/analyze') {
    let body;
    try {
      body = await readBody(request, 512 * 1024);
    } catch (error) {
      sendJson(response, 400, { error: 'bad_request', message: String(error.message) });
      return;
    }
    const requirement = sanitizeRequirement(body.requirement);
    const mode = typeof body.mode === 'string' && MODES[body.mode] ? body.mode : 'accuracy';
    const result = analyze(requirement, mode);
    result.ranked = filterByMethod(result.ranked, requirement.methods);
    sendJson(response, 200, { requirement, mode, result, generatedAt: new Date().toISOString() });
    return;
  }

  if (method === 'POST' && path === '/api/requirements') {
    let body;
    try {
      body = await readBody(request, 512 * 1024);
    } catch (error) {
      sendJson(response, 400, { error: 'bad_request', message: String(error.message) });
      return;
    }
    const requirement = sanitizeRequirement(body.requirement);
    const mode = typeof body.mode === 'string' && MODES[body.mode] ? body.mode : 'accuracy';
    const state = await readState(context.dataDir);
    if (state.error) {
      sendJson(response, 500, { error: 'state_corrupt', message: state.error });
      return;
    }
    const id = typeof body.id === 'string' && body.id ? body.id : 'req-' + Date.now().toString(36);
    const record = { id, requirement, mode, savedAt: new Date().toISOString() };
    const list = state.state.requirements.filter((r) => r.id !== id);
    list.push(record);
    state.state.requirements = list;
    await writeState(context.dataDir, state.state);
    sendJson(response, 200, { ok: true, record, count: list.length });
    return;
  }

  if (method === 'GET' && path === '/api/requirements') {
    const state = await readState(context.dataDir);
    sendJson(response, 200, { requirements: state.state.requirements, error: state.error });
    return;
  }

  if (method === 'DELETE' && path.startsWith('/api/requirements/')) {
    const id = decodeURIComponent(path.slice('/api/requirements/'.length));
    const state = await readState(context.dataDir);
    state.state.requirements = state.state.requirements.filter((r) => r.id !== id);
    await writeState(context.dataDir, state.state);
    sendJson(response, 200, { ok: true, count: state.state.requirements.length });
    return;
  }

  if (method === 'POST' && path === '/api/refresh') {
    let body;
    try {
      body = await readBody(request, 64 * 1024);
    } catch (error) {
      sendJson(response, 400, { error: 'bad_request', message: String(error.message) });
      return;
    }
    const ids = Array.isArray(body.deviceIds)
      ? body.deviceIds.filter((x) => typeof x === 'string' && REFRESH_SOURCES[x]).slice(0, 4)
      : [];
    if (!ids.length) {
      sendJson(response, 400, { error: 'bad_request', message: '未指定可刷新的设备' });
      return;
    }
    const results = [];
    for (const id of ids) results.push(await refreshDevice(id));
    const state = await readState(context.dataDir);
    state.state.refreshedAt = new Date().toISOString();
    await writeState(context.dataDir, state.state);
    sendJson(response, 200, { ok: true, results, refreshedAt: state.state.refreshedAt });
    return;
  }

  if (method === 'POST' && path === '/api/export') {
    let body;
    try {
      body = await readBody(request, 512 * 1024);
    } catch (error) {
      sendJson(response, 400, { error: 'bad_request', message: String(error.message) });
      return;
    }
    const requirement = sanitizeRequirement(body.requirement);
    const mode = typeof body.mode === 'string' && MODES[body.mode] ? body.mode : 'accuracy';
    const result = analyze(requirement, mode);
    result.ranked = filterByMethod(result.ranked, requirement.methods);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const title = (requirement.projectName || 'gear-selection').replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]/g, '_');
    const format = body.format === 'markdown' ? 'markdown' : 'html';
    const content = format === 'markdown'
      ? buildMarkdownReport(result, requirement, new Date().toLocaleString('zh-CN'))
      : buildHtmlReport(result, requirement, new Date().toLocaleString('zh-CN'));
    sendJson(response, 200, {
      ok: true,
      format,
      filename: title + '-' + mode + '-' + stamp + (format === 'markdown' ? '.md' : '.html'),
      mime: format === 'markdown' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8',
      content,
    });
    return;
  }

  if (method === 'GET' && path === '/api/device') {
    const id = url.searchParams.get('id') || '';
    const device = DEVICES.find((d) => d.id === id);
    if (!device) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }
    sendJson(response, 200, { device });
    return;
  }

  sendJson(response, 404, { error: 'not_found', path });
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
