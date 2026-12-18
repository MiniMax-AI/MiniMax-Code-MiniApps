// @ts-check
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { createStore, addCompanies, updateCompany, StateError, cleanName } from './store.mjs';
import {
  evaluateCompany, RUBRIC_VERSION, RUBRIC_EFFECTIVE_DATE, SCENARIOS, SCENARIO_TIPS,
  SECTION_DEFS, STATUS_LABELS, RISK_LEVELS, RED_LINE_FACTORS, MANUAL_SEVERITY_POINTS, MANUAL_DIMENSIONS,
} from './scoring.mjs';
import { fetchCompanyFromQichacha, probeConnector } from './qichacha.mjs';
import { buildMarkdown, buildCsv, buildJson, fileBaseName } from './report.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const FACTOR_RULE_TEXT = [
  { group: '红线指标（任一命中即触发红线，风险等级不低于“中高”）', items: [
    ['失信信息', '+25'], ['被执行人', '+20'], ['严重违法', '+20'], ['破产重整', '+25'], ['限制高消费', '+15'], ['终本案件', '+15'],
    ['经营异常', '+12'], ['注销备案 / 简易注销 / 清算信息', '+15'],
  ] },
  { group: '其他风险因子（有记录即计分）', items: [
    ['税收违法 / 税务非正常户 / 限制出境', '各 +10'], ['欠税公告 / 惩戒名单 / 股权冻结 / 违约事项', '各 +8'], ['司法拍卖', '+5'],
    ['行政处罚', '每条 +6，上限 +12'], ['环保处罚', '每条 +4，上限 +8'],
  ] },
  { group: '司法与经营活动（按条数计分，封顶）', items: [
    ['裁判文书 / 立案信息', '每条 +1，各上限 +5'], ['开庭公告', '每 2 条 +1，上限 +4'], ['法院公告', '每 2 条 +1，上限 +3'],
    ['送达公告 / 诉前调解 / 股权出质 / 动产抵押 / 土地抵押 / 劳动仲裁', '每 2 条 +1，各上限 +2'], ['担保信息', '每 2 条 +1，上限 +4'],
  ] },
  { group: '主体与存续', items: [
    ['登记状态异常（非存续/在营/开业）', '+30'], ['成立年限不足 2 年 / 5 年', '+6 / +3'],
    ['实缴率不足 30% / 60%', '+8 / +4'], ['参保人数不足 20 / 50 / 100 人', '+6 / +4 / +2'],
  ] },
  { group: '关联风险与舆情', items: [
    ['有风险关联方 ≥1 / ≥10 / ≥50 个', '+1 / +3 / +5'], ['消极舆情（返回样本）1-2 / 3-5 / 6 条及以上', '+3 / +6 / +8'],
  ] },
  { group: '附加核查项（人工录入，合计上限 +20）', items: [
    ['关注', '+2'], ['重要', '+5'], ['严重', '+10'],
  ] },
];

function json(status, body, extraHeaders) {
  const data = JSON.stringify(body);
  return { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(extraHeaders || {}) }, body: data };
}

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 400_000) { reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (size === 0) { resolve({}); return; }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { reject(new HttpError(400, 'INVALID_BODY', '请求内容格式无效')); return; }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'INVALID_BODY', '请求内容不是有效的 JSON'));
      }
    });
    req.on('error', () => reject(new HttpError(400, 'REQUEST_ERROR', '读取请求失败')));
  });
}

/**
 * @param {import('./miniapp-api.js').MiniAppContext} context
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const clientFiles = new Map();
  for (const name of ['index.html', 'app.js', 'styles.css']) {
    const buf = await readFile(join(clientDir, name));
    clientFiles.set(name, buf);
  }
  const store = createStore(context.dataDir);

  let queue = Promise.resolve();
  function withLock(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  let connectorCache = null;
  async function getConnectorInfo() {
    const now = Date.now();
    if (connectorCache && now - connectorCache.at < 30_000) return connectorCache.value;
    const value = await probeConnector(context);
    connectorCache = { at: now, value };
    return value;
  }

  function rubricInfo() {
    return {
      version: RUBRIC_VERSION,
      effectiveDate: RUBRIC_EFFECTIVE_DATE,
      scenarios: SCENARIOS,
      scenarioTips: SCENARIO_TIPS,
      levels: RISK_LEVELS.map((l) => ({ level: l.level, tone: l.tone, min: l.min, max: l.max === Infinity ? null : l.max, recommendation: l.recommendation, desc: l.desc })),
      sections: SECTION_DEFS.map((s) => ({ key: s.key, label: s.label, core: s.core })),
      statusLabels: STATUS_LABELS,
      redLineFactors: RED_LINE_FACTORS,
      manualSeverityPoints: MANUAL_SEVERITY_POINTS,
      manualDimensions: MANUAL_DIMENSIONS,
      factorRules: FACTOR_RULE_TEXT,
      redlineFloor: 35,
      exportFormats: [
        { format: 'md', label: 'Markdown 报告', ext: '.md', desc: '可直接阅读/归档的完整独立风险报告' },
        { format: 'json', label: 'JSON 数据', ext: '.json', desc: '含事实、来源状态与评分明细的结构化数据' },
        { format: 'csv', label: 'CSV 表格', ext: '.csv', desc: 'UTF-8 带 BOM，可用 Excel 打开的指标清单' },
      ],
    };
  }

  async function snapshotFromState(state) {
    return {
      rubric: rubricInfo(),
      companies: state.companies.map((c) => ({ ...c, evaluation: evaluateCompany(c) })),
      connector: await getConnectorInfo(),
      updatedAt: state.updatedAt,
    };
  }

  function findCompany(state, id) {
    const c = state.companies.find((x) => x.id === id);
    if (!c) throw new HttpError(404, 'NOT_FOUND', '未找到该公司记录');
    return c;
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const path = url.pathname;

    if (method === 'GET' && path === '/api/state') {
      const state = await withLock(async () => store.load());
      return json(200, await snapshotFromState(state));
    }

    if (method === 'POST' && path === '/api/companies') {
      const body = await readJson(req);
      return await withLock(async () => {
        const state = await store.load();
        const { added, skipped } = addCompanies(state, body);
        await store.save(state);
        const snap = await snapshotFromState(state);
        return json(200, { state: snap, added: added.map((c) => ({ id: c.id, name: c.name })), skipped });
      });
    }

    let m = path.match(/^\/api\/companies\/([a-z0-9_]+)$/);
    if (m && method === 'PATCH') {
      const id = m[1];
      const body = await readJson(req);
      return await withLock(async () => {
        const state = await store.load();
        const company = findCompany(state, id);
        updateCompany(company, body);
        await store.save(state);
        const snap = await snapshotFromState(state);
        return json(200, { state: snap });
      });
    }
    if (m && method === 'DELETE') {
      const id = m[1];
      return await withLock(async () => {
        const state = await store.load();
        const company = findCompany(state, id);
        state.companies = state.companies.filter((c) => c.id !== id);
        await store.save(state);
        const snap = await snapshotFromState(state);
        return json(200, { state: snap, removed: { id: company.id, name: company.name } });
      });
    }

    m = path.match(/^\/api\/companies\/([a-z0-9_]+)\/fetch$/);
    if (m && method === 'POST') {
      const id = m[1];
      const body = await readJson(req);
      const optionalKeys = Array.isArray(body.optional) ? body.optional.filter((k) => SECTION_DEFS.some((d) => !d.core && d.key === k)) : [];
      const stateBefore = await withLock(async () => store.load());
      const companyBefore = findCompany(stateBefore, id);
      const ac = new AbortController();
      const onClose = () => { if (!res.writableFinished) ac.abort(); };
      res.on('close', onClose);
      let outcome;
      try {
        const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any([context.signal, ac.signal]) : ac.signal;
        outcome = await fetchCompanyFromQichacha(context, companyBefore, optionalKeys, signal);
      } finally {
        res.off('close', onClose);
      }

      return await withLock(async () => {
        const state = await store.load();
        const company = findCompany(state, id);
        const now = new Date().toISOString();
        if (outcome.anchorOk) {
          company.facts = { ...(company.facts || {}), ...outcome.updates.factsPatch };
          if (outcome.updates.riskScan) company.riskScan = outcome.updates.riskScan;
          if (outcome.updates.relatedRisk) company.relatedRisk = outcome.updates.relatedRisk;
          if (outcome.updates.news) company.news = outcome.updates.news;
          if (outcome.updates.creditCode) company.creditCode = outcome.updates.creditCode;
          if (outcome.updates.matchedName) company.name = outcome.updates.matchedName;
          for (const r of outcome.sectionResults) {
            const prev = company.sources[r.key] || {};
            if (r.ok) {
              company.sources[r.key] = { status: 'ok', fetchedAt: outcome.lastFetch.at, lastSuccessAt: outcome.lastFetch.at, message: '' };
            } else if (prev.status === 'ok') {
              company.sources[r.key] = { ...prev, lastError: { status: r.status, message: r.message, at: now } };
            } else {
              company.sources[r.key] = { status: r.status, fetchedAt: now, message: r.message };
            }
          }
        }
        company.lastFetch = outcome.lastFetch;
        company.updatedAt = now;
        await store.save(state);
        const snap = await snapshotFromState(state);
        return json(200, {
          state: snap,
          fetch: {
            anchorOk: outcome.anchorOk,
            ok: outcome.lastFetch.ok,
            status: outcome.lastFetch.status,
            message: outcome.message,
            sections: outcome.sectionResults,
          },
        });
      });
    }

    m = path.match(/^\/api\/companies\/([a-z0-9_]+)\/export$/);
    if (m && method === 'GET') {
      const id = m[1];
      const format = (url.searchParams.get('format') || 'md').toLowerCase();
      if (!['md', 'json', 'csv'].includes(format)) throw new HttpError(400, 'INVALID_FORMAT', '不支持的导出格式');
      const state = await withLock(async () => store.load());
      const company = findCompany(state, id);
      const evaluation = evaluateCompany(company);
      const generatedAt = new Date();
      let content; let contentType; let ext;
      if (format === 'md') { content = buildMarkdown(company, evaluation, generatedAt); contentType = 'text/markdown; charset=utf-8'; ext = '.md'; }
      else if (format === 'csv') { content = buildCsv(company, evaluation, generatedAt); contentType = 'text/csv; charset=utf-8'; ext = '.csv'; }
      else { content = buildJson(company, evaluation, generatedAt); contentType = 'application/json; charset=utf-8'; ext = '.json'; }
      const filename = fileBaseName(company) + ext;
      const ascii = 'risk-report-' + company.id + ext;
      return {
        status: 200,
        headers: {
          'content-type': contentType,
          'content-disposition': 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(filename),
          'cache-control': 'no-store',
        },
        body: content,
      };
    }

    m = path.match(/^\/api\/companies\/([a-z0-9_]+)\/report$/);
    if (m && method === 'GET') {
      const id = m[1];
      const state = await withLock(async () => store.load());
      const company = findCompany(state, id);
      const evaluation = evaluateCompany(company);
      return json(200, { format: 'md', filename: fileBaseName(company) + '.md', content: buildMarkdown(company, evaluation) });
    }

    throw new HttpError(404, 'NOT_FOUND', '接口不存在');
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://miniapp.local');
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'BAD_URL', message: '请求地址无效' } }));
      return;
    }
    const method = req.method || 'GET';
    const path = url.pathname;

    try {
      // 静态页面与资源
      if (method === 'GET' && (path === '/' || path === '/dashboard' || path === '/index.html')) {
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
        res.end(clientFiles.get('index.html'));
        return;
      }
      if (method === 'GET' && (path === '/app.js' || path === '/styles.css')) {
        const name = path.slice(1);
        res.writeHead(200, { 'content-type': MIME[extname(name)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(clientFiles.get(name));
        return;
      }
      if (path.startsWith('/api/')) {
        const out = await handleApi(req, res, url);
        if (out && typeof out === 'object' && 'status' in out) {
          res.writeHead(out.status, out.headers);
          res.end(out.body);
        }
        if (!res.writableEnded) res.end();
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: '页面不存在' } }));
    } catch (error) {
      let status = 500; let code = 'INTERNAL_ERROR'; let message = '服务端出现异常，请稍后重试。';
      if (error instanceof HttpError) { status = error.status; code = error.code; message = error.message; }
      else if (error instanceof StateError) { status = error.code === 'STATE_CORRUPT' || error.code === 'STATE_READ_FAILED' ? 500 : 400; code = error.code; message = error.message; }
      else if (error && typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) && typeof error.message === 'string') {
        // 例如 store 抛出的 INVALID_NAME / INVALID_RISK
        status = 400; code = error.code; message = error.message;
      }
      if (status === 500) context.logger.warn('miniapp.request.failed', { path, code, errorName: error?.name ?? 'Error' });
      if (!res.headersSent) {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: { code, message } }));
      } else {
        res.end();
      }
    }
  }

  const server = createServer((req, res) => { void handle(req, res); });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      server.close(() => resolve(undefined));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
