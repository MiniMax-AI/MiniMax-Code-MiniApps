// @ts-check

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { parseUpload } from './lib/parse.mjs';
import { detectMapping, TABLE_FIELDS } from './lib/mapping.mjs';
import { diagnose, CATEGORIES, SEVERITIES } from './lib/rules.mjs';
import { createStore } from './lib/store.mjs';

const TABLES = ['stores', 'members', 'identities', 'publications'];
const MAX_BODY = 24 * 1024 * 1024;

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('上传内容过大（上限 24MB）'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function toCsv(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function buildCsvReport(session, findings) {
  const header = ['问题编号', '类别', '严重度', '问题标题', '判定依据', '涉及证据', '修正建议', '人工确认结论', '确认备注'];
  const rows = [header];
  findings.forEach((finding) => {
    const decision = session.decisions[finding.id] || {};
    const status = decision.status === 'accepted' ? '已确认需修正' : decision.status === 'ignored' ? '已确认无需处理' : '待人工确认';
    rows.push([
      finding.id,
      finding.categoryLabel,
      finding.severityLabel,
      finding.title,
      finding.detail,
      finding.evidence.map((item) => item.table + '：' + item.text).join(' ； '),
      finding.suggestion,
      status,
      decision.note || ''
    ]);
  });
  return toCsv(rows);
}

function buildMarkdownReport(session, findings, summary) {
  const lines = [];
  lines.push('# 门店数据一致性诊断报告');
  lines.push('');
  lines.push('- 生成时间：' + new Date().toLocaleString('zh-CN'));
  lines.push('- 数据量：门店 ' + summary.stores + ' 家、成员关系 ' + summary.members + ' 条、经营身份 ' + summary.identities + ' 条、发布记录 ' + summary.publications + ' 条');
  lines.push('- 共发现 ' + summary.findings + ' 个问题：高 ' + summary.bySeverity.high + ' / 中 ' + summary.bySeverity.medium + ' / 低 ' + summary.bySeverity.low);
  lines.push('- 说明：本报告为离线诊断结果，仅作人工确认依据，未对原系统做任何改动。');
  lines.push('');
  Object.keys(CATEGORIES).forEach((category) => {
    const items = findings.filter((item) => item.category === category);
    lines.push('## ' + CATEGORIES[category].label + '（' + items.length + '）');
    lines.push('');
    if (items.length === 0) {
      lines.push('无。');
      lines.push('');
      return;
    }
    items.forEach((item) => {
      const decision = session.decisions[item.id] || {};
      const status = decision.status === 'accepted' ? '已确认需修正' : decision.status === 'ignored' ? '已确认无需处理' : '待人工确认';
      lines.push('### [' + item.severityLabel + '] ' + item.id + ' ' + item.title);
      lines.push('');
      lines.push('- 判定依据：' + item.detail);
      lines.push('- 涉及证据：');
      item.evidence.forEach((evidence) => lines.push('  - ' + evidence.table + '：' + evidence.text));
      lines.push('- 修正建议：' + item.suggestion);
      lines.push('- 人工确认：' + status + (decision.note ? '（' + decision.note + '）' : ''));
      lines.push('');
    });
  });
  return lines.join('\n');
}

const SAMPLE = {
  stores: {
    columns: ['门店ID', '门店名称', '归属老板', '合伙人', '成员数', '归属状态'],
    rows: [
      ['S001', '城西店', 'zhang_owner', 'li_partner', '2', '已归属'],
      ['S002', '中心广场店', 'zhang_owner', '', '1', '已归属'],
      ['S003', '滨江店', '', '', '0', '未归属'],
      ['S004', '滨江店', '', '', '0', '未归属'],
      ['S005', '高新园店', 'zhang_owner', '', '0', '已归属'],
      ['S006', '新城店', '', '', '0', '未归属']
    ]
  },
  members: {
    columns: ['门店名称', '账号', '姓名', '关系', '是否归属'],
    rows: [
      ['城西店', 'chen_mgr', '陈店长', '店长', '是'],
      ['城西店', 'zhang_owner', '张老板', '老板', '否'],
      ['城西店', 'li_partner', '李合伙人', '合伙人', '否'],
      ['中心广场店', 'zhang_owner', '张老板', '老板', '否'],
      ['滨江店', 'wu_mgr', '吴店长', '店长', '是'],
      ['中心广场店', 'li_partner', '李合伙人', '店长', '是']
    ]
  },
  identities: {
    columns: ['账号', '姓名', '经营身份', '名下门店', '参与门店', '归属门店'],
    rows: [
      ['chen_mgr', '陈店长', '管理员', '', '', '城西店'],
      ['zhang_owner', '张老板', '老板', '城西店,中心广场店', '', ''],
      ['li_partner', '李合伙人', '合伙人', '', '城西店', '中心广场店'],
      ['wu_mgr', '吴店长', '店长', '', '', '中心广场店']
    ]
  },
  publications: {
    columns: ['发布时间', '操作人', '发布范围', '发布目标', '商品条数', '已同步账号数', '草稿条数', '已发布条数', '状态'],
    rows: [
      ['2026-01-05 10:20', 'chen_mgr', '按门店下发', '城西店', '83', '2', '83', '83', '成功'],
      ['2026-01-05 10:22', 'chen_mgr', '按门店下发', '中心广场店', '83', '1', '83', '83', '成功'],
      ['2026-01-05 10:25', 'chen_mgr', '全部账号', '', '83', '3', '85', '83', '成功'],
      ['2026-01-05 10:31', 'chen_mgr', '按账号下发', 'li_partner', '83', '1', '83', '83', '成功']
    ]
  }
};

function sampleTables() {
  const tables = {};
  TABLES.forEach((table) => {
    const source = SAMPLE[table];
    tables[table] = {
      columns: source.columns.slice(),
      rows: source.rows.map((row) => row.slice()),
      mapping: detectMapping(table, source.columns)
    };
  });
  return tables;
}

export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp/client');
  const clientEntry = await readFile(join(clientDir, 'index.html'));
  const store = createStore(context.dataDir);
  await store.load();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const route = url.pathname;

    const serveFile = async (name, type) => {
      try {
        const content = await readFile(join(clientDir, name));
        response.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
        response.end(content);
      } catch (error) {
        sendJson(response, 404, { error: 'not_found' });
      }
    };

    if (request.method === 'GET' && (route === '/dashboard' || route === '/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      response.end(clientEntry);
      return;
    }
    if (request.method === 'GET' && route === '/app.js') {
      serveFile('app.js', 'text/javascript; charset=utf-8');
      return;
    }
    if (request.method === 'GET' && route === '/styles.css') {
      serveFile('styles.css', 'text/css; charset=utf-8');
      return;
    }
    if (request.method === 'GET' && route === '/api/bootstrap') {
      try {
        const session = await store.load();
        sendJson(response, 200, {
          tables: session.tables || {},
          decisions: session.decisions || {},
          findings: session.findings || [],
          summary: session.summary || null,
          tableFields: TABLE_FIELDS,
          categories: CATEGORIES,
          severities: SEVERITIES,
          updatedAt: session.updatedAt || null
        });
      } catch (error) {
        sendJson(response, 500, { error: 'bootstrap_failed', message: error && error.message ? error.message : '读取会话失败' });
      }
      return;
    }
    if (request.method === 'GET' && route === '/api/sample') {
      sendJson(response, 200, { tables: sampleTables() });
      return;
    }
    if (request.method === 'GET' && route === '/api/template') {
      const table = url.searchParams.get('table') || '';
      const spec = TABLE_FIELDS[table];
      if (!spec) {
        sendJson(response, 400, { error: 'unknown_table' });
        return;
      }
      const columns = Object.keys(spec.fields).map((field) => spec.fields[field].label);
      sendJson(response, 200, { table, columns, required: spec.required.map((field) => spec.fields[field].label), csv: toCsv([columns]) });
      return;
    }
    if (request.method === 'POST' && route === '/api/parse') {
      try {
        const buffer = await readBody(request);
        let payload;
        try {
          payload = JSON.parse(buffer.toString('utf8'));
        } catch (error) {
          sendJson(response, 400, { error: 'invalid_json', message: '请求体不是合法 JSON' });
          return;
        }
        const table = payload.table;
        if (!TABLES.includes(table)) {
          sendJson(response, 400, { error: 'unknown_table', message: '未知的表格类型：' + table });
          return;
        }
        let parsed;
        try {
          const bytes = Buffer.from(String(payload.contentBase64 || ''), 'base64');
          if (bytes.length === 0) {
            sendJson(response, 400, { error: 'empty_file', message: '文件内容为空' });
            return;
          }
          parsed = parseUpload(payload.filename || 'upload.csv', bytes);
        } catch (error) {
          sendJson(response, 400, { error: 'parse_failed', message: error && error.message ? error.message : '解析失败' });
          return;
        }
        const sheetName = payload.sheetName && parsed.sheets.some((sheet) => sheet.name === payload.sheetName)
          ? payload.sheetName
          : parsed.sheetName;
        const sheet = parsed.sheets.find((item) => item.name === sheetName) || parsed.sheets[0];
        sendJson(response, 200, {
          table,
          format: parsed.format,
          sheets: parsed.sheets.map((item) => ({ name: item.name, rows: item.rows.length, columns: item.columns })),
          sheetName: sheet.name,
          columns: sheet.columns,
          rows: sheet.rows,
          mapping: detectMapping(table, sheet.columns)
        });
      } catch (error) {
        sendJson(response, 400, { error: 'read_failed', message: error && error.message ? error.message : '读取失败' });
      }
      return;
    }
    if (request.method === 'POST' && route === '/api/diagnose') {
      try {
        const buffer = await readBody(request);
        let payload;
        try {
          payload = JSON.parse(buffer.toString('utf8'));
        } catch (error) {
          sendJson(response, 400, { error: 'invalid_json', message: '请求体不是合法 JSON' });
          return;
        }
        const tables = payload.tables || {};
        const result = diagnose(tables);
        const session = await store.load();
        session.tables = tables;
        session.findings = result.findings;
        session.summary = result.summary;
        session.decisions = session.decisions || {};
        session.updatedAt = new Date().toISOString();
        await store.save(session);
        sendJson(response, 200, { findings: result.findings, summary: result.summary });
      } catch (error) {
        sendJson(response, 500, { error: 'diagnose_failed', message: error && error.message ? error.message : '诊断失败' });
      }
      return;
    }
    if (request.method === 'POST' && route === '/api/decision') {
      try {
        const buffer = await readBody(request);
        let payload;
        try {
          payload = JSON.parse(buffer.toString('utf8'));
        } catch (error) {
          sendJson(response, 400, { error: 'invalid_json', message: '请求体不是合法 JSON' });
          return;
        }
        const session = await store.load();
        session.decisions = session.decisions || {};
        if (payload.clear) {
          delete session.decisions[payload.id];
        } else {
          session.decisions[payload.id] = {
            status: payload.status === 'accepted' || payload.status === 'ignored' ? payload.status : 'pending',
            note: String(payload.note || '').slice(0, 500),
            at: new Date().toISOString()
          };
        }
        session.updatedAt = new Date().toISOString();
        await store.save(session);
        sendJson(response, 200, { decisions: session.decisions });
      } catch (error) {
        sendJson(response, 500, { error: 'save_failed', message: error && error.message ? error.message : '保存失败' });
      }
      return;
    }
    if (request.method === 'GET' && route === '/api/report') {
      const format = url.searchParams.get('format') === 'markdown' ? 'markdown' : 'csv';
      const session = await store.load();
      const findings = session.findings || [];
      const summary = session.summary || { findings: 0, stores: 0, members: 0, identities: 0, publications: 0, accounts: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byCategory: {} };
      const body = format === 'markdown'
        ? buildMarkdownReport(session, findings, summary)
        : buildCsvReport(session, findings);
      const type = format === 'markdown' ? 'text/markdown; charset=utf-8' : 'text/csv; charset=utf-8';
      const filename = format === 'markdown' ? '门店数据一致性诊断报告.md' : '门店数据一致性诊断报告.csv';
      response.writeHead(200, { 'content-type': type, 'content-disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(filename) });
      response.end('\uFEFF' + body);
      return;
    }
    if (request.method === 'POST' && route === '/api/reset') {
      const session = await store.reset();
      sendJson(response, 200, { tables: session.tables, decisions: session.decisions, findings: [], summary: null });
      return;
    }
    sendJson(response, 404, { error: 'not_found' });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
