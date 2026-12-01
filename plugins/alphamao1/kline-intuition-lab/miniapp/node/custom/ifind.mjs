/**
 * 任意新 A 股代码接入：
 *   1) 通过宿主 Host Connector 调用同花顺 iFinD，按 90 自然日分片拉取前复权日 K；
 *   2) 每个分片过闸门（日期全覆盖 + 前复权口径 + OHLC 合法 + 涨跌幅自洽）才落盘；
 *   3) 交给随包的 Python 助手跑形态扫描 + 三重障碍标签 + LightGBM 推理与 TreeSHAP 解释；
 *   4) 生成的新关卡并入本地关卡池，随包持久化在 dataDir。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeHostConnectorValue } from './host-connector-value.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NODE_DIR = join(HERE, '..');
const PY_DIR = join(NODE_DIR, 'py');
const DATA_DIR = join(NODE_DIR, 'data');

const START = '2021-11-01';
const END = '2026-11-26';
const CHUNK_DAYS = 90;
const MAX_ATTEMPT = 3;

const WORDINGS = [
  '{name}({code}) 前复权日K线与复权因子，{s}至{e}，指标：开盘价、最高价、最低价、收盘价、成交量、涨跌幅、成交额、复权因子',
  '{name}({code}) 前复权的日K线，指标：开盘价、最高价、最低价、收盘价、成交量、涨跌幅、成交额、复权因子，{s}至{e}',
  '{code} 日K线（前复权），{s}至{e}，指标：开盘价、最高价、最低价、收盘价、成交量、涨跌幅、成交额、复权因子',
];

const CANON = {
  日期: 'date', 开盘价: 'open', 最高价: 'high', 最低价: 'low', 收盘价: 'close',
  成交量: 'volume', 涨跌幅: 'pct', 成交额: 'amount', 成交金额: 'amount',
  复权因子: 'factor', 证券代码: 'code', 证券简称: 'name',
};

// ------------------------------------------------------------------ 工具
function normalizeCode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) throw new Error('请填写股票代码');
  if (/^\d{6}\.(SH|SZ|BJ)$/.test(s)) return s;
  if (/^\d{6}$/.test(s)) {
    const head = s[0];
    if (head === '6') return `${s}.SH`;
    if (head === '0' || head === '3') return `${s}.SZ`;
    if (head === '8' || head === '4' || head === '9') return `${s}.BJ`;
    throw new Error(`无法识别交易所前缀：${s}`);
  }
  if (/^(SH|SZ|BJ)\d{6}$/.test(s)) {
    const ex = s.slice(0, 2);
    return `${s.slice(2)}.${ex}`;
  }
  throw new Error(`股票代码格式无法识别：${raw}（请使用如 002415.SZ 或 600519 的写法）`);
}

function splitHeader(h) {
  const name = String(h).split('（')[0].split('(')[0].trim();
  const m = /单位[:：]\s*([^）)]*)/.exec(String(h));
  return { name, unit: m ? m[1].trim() : null };
}

function normCell(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\t/g, '').replace(/\u00a0/g, '');
  return s === '' || ['-', '--', 'None', 'null', 'N/A'].includes(s) ? null : s;
}

function parseAnswer(answer) {
  const blocks = [];
  let cur = [];
  for (const ln of String(answer || '').split('\n')) {
    if (ln.startsWith('|')) cur.push(ln);
    else if (cur.length) { blocks.push(cur); cur = []; }
  }
  if (cur.length) blocks.push(cur);
  let kb = null;
  for (const b of blocks) {
    if (b[0] && b[0].includes('日期') && b[0].includes('收盘价')) { kb = b; break; }
  }
  if (!kb) return { rows: [], units: {} };
  const hdr = kb[0].replace(/^\||\|$/g, '').split('|').map(normCell);
  const fields = [];
  const units = {};
  for (const h of hdr) {
    const { name, unit } = splitHeader(h || '');
    const f = CANON[name];
    fields.push(f);
    if (f && unit) units[f] = unit;
  }
  const rows = [];
  for (const ln of kb.slice(2)) {
    const cells = ln.replace(/^\||\|$/g, '').split('|').map(normCell);
    if (cells.length !== hdr.length) continue;
    const r = {};
    for (let i = 0; i < cells.length; i++) {
      const f = fields[i];
      if (f) r[f] = cells[i];
    }
    if (r.date && /^\d{8}$/.test(r.date)) {
      r.date = `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}`;
      rows.push(r);
    }
  }
  return { rows, units };
}

function fnum(x) {
  if (x === null || x === undefined || x === '') return null;
  const v = Number(String(x).replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
}

/** 分片闸门：日期全覆盖 + 前复权口径 + OHLC 合法 + 涨跌幅自洽。 */
function gate(inner, expectDates, wantCode) {
  const data = (inner && inner.data) || {};
  const { rows, units } = parseAnswer(data.answer || '');
  if (!rows.length) return { ok: false, reason: '未返回行情表' };
  if (wantCode) {
    const codes = new Set(rows.map((r) => r.code).filter(Boolean));
    if (codes.size && (codes.size !== 1 || !codes.has(wantCode))) {
      return { ok: false, reason: `证券代码不匹配：${[...codes].join('/')}` };
    }
  }
  const got = new Set(rows.map((r) => r.date));
  const missing = [...expectDates].filter((d) => !got.has(d));
  if (missing.length) return { ok: false, reason: `日期覆盖不全，缺 ${missing.length} 天` };

  const params = data.indicators_params || {};
  for (const k of ['开盘价', '最高价', '最低价', '收盘价', '涨跌幅']) {
    const adj = params[k] && params[k]['复权方式'];
    if (!adj || !String(adj).startsWith('前复权')) {
      return { ok: false, reason: `${k} 口径为 ${adj || '未知'}，不是前复权` };
    }
  }
  const need = ['date', 'open', 'high', 'low', 'close', 'volume', 'pct'];
  const have = Object.keys(rows[0]);
  for (const k of need) if (!have.includes(k)) return { ok: false, reason: `缺少字段 ${k}` };

  let prevClose = null;
  for (const r of rows.slice().sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const o = fnum(r.open); const h = fnum(r.high); const l = fnum(r.low);
    const c = fnum(r.close); const pc = fnum(r.pct); const v = fnum(r.volume);
    if ([o, h, l, c].some((x) => x === null)) continue;
    if (Math.min(o, h, l, c) <= 0 || h < Math.max(o, c) || l > Math.min(o, c) || h < l) {
      return { ok: false, reason: `OHLC 非法 @${r.date}` };
    }
    if (prevClose !== null && pc !== null) {
      const dev = Math.abs(pc - (c / prevClose - 1) * 100);
      if (dev > 0.8) return { ok: false, reason: `涨跌幅不自洽 @${r.date}` };
    }
    prevClose = c;
    r._v = v;
    r._o = o; r._h = h; r._l = l; r._c = c; r._pc = pc;
  }
  const volUnit = units.volume || '';
  return { ok: true, rows, units: { volume: volUnit } };
}

/** 从宿主返回的原始值里取出 provider 的内层 JSON。 */
function extractInner(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  if (v.data && v.data.answer) return v;
  const containers = [v.content, v.blocks, v.result, v.output];
  for (const c of containers) {
    if (typeof c === 'string') {
      try { const j = JSON.parse(c); if (j && j.data && j.data.answer) return j; } catch { /* ignore */ }
      continue;
    }
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b && typeof b.text === 'string') {
        try { const j = JSON.parse(b.text); if (j && j.data && j.data.answer) return j; } catch { /* ignore */ }
      }
    }
  }
  return null;
}

function dateRange(start, end) {
  const out = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function shiftDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function buildCsv(rows) {
  const head = '日期,开盘价,最高价,最低价,收盘价,成交量(股),涨跌幅(%),成交额(元),复权因子';
  const lines = [head];
  for (const r of rows) {
    lines.push([
      r.date, r._o, r._h, r._l, r._c,
      r._v === null || r._v === undefined ? '' : Math.round(r._v),
      r._pc === null || r._pc === undefined ? '' : Number(r._pc.toFixed(4)),
      '', '',
    ].join(','));
  }
  return lines.join('\n') + '\n';
}

function runPython(args, cwd) {
  return new Promise((resolve, reject) => {
    const py = process.env.MINIAPP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const child = spawn(py, args, { cwd, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => reject(new Error(`无法启动 Python 助手：${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error((err || out || `Python 助手退出码 ${code}`).trim().slice(-500)));
    });
  });
}

/**
 * 拉取任意新 A 股并生成关卡。
 * @param {object} context Mini App 运行时上下文
 * @param {import('../store.mjs').Store} store
 * @param {{code:string,name?:string}} body
 */
export async function fetchCustomLevels(context, store, body) {
  const code = normalizeCode(body.code);
  const name = String(body.name || '').trim() || code;

  if (!context.hostConnector) {
    throw new Error('当前宿主未启用 iFinD 连接器（hostConnectorAccess 未授权或宿主版本不支持），无法拉取新标的。');
  }
  const inv = await context.hostConnector.list();
  const tool = (inv.tools || []).find(
    (t) => t.provider === 'thsifind' && t.name === 'get_security_indicators',
  ) || (inv.tools || []).find((t) => t.provider === 'thsifind');
  if (!tool) {
    const names = (inv.tools || []).map((t) => `${t.provider}/${t.name}`).join(', ') || '（空）';
    throw new Error(`未找到同花顺 iFinD 的行情工具，可用工具：${names}`);
  }

  const allDates = dateRange(START, END);
  const shards = [];
  for (let i = 0; i < allDates.length; i += CHUNK_DAYS) {
    shards.push(allDates.slice(i, i + CHUNK_DAYS));
  }

  const rows = [];
  const failures = [];
  for (let si = 0; si < shards.length; si++) {
    const shard = shards[si];
    const s = shard[0];
    const e = shard[shard.length - 1];
    const expect = new Set(shard);
    let done = false;
    let lastReason = '';
    for (let attempt = 0; attempt < MAX_ATTEMPT && !done; attempt++) {
      const wording = WORDINGS[attempt % WORDINGS.length];
      const query = wording.replace(/\{name\}/g, name).replace(/\{code\}/g, code)
        .replace(/\{s\}/g, s).replace(/\{e\}/g, e);
      let inner = null;
      try {
        const res = await context.hostConnector.call(tool.toolRef, { market: 'A股', query }, { signal: context.signal });
        inner = extractInner(decodeHostConnectorValue(res.value));
      } catch (e) {
        lastReason = `调用失败：${(e && e.code) || e && e.message || '未知错误'}`;
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (!inner) { lastReason = '返回结果无法解析为行情表'; await new Promise((r) => setTimeout(r, 800)); continue; }
      if (inner.code !== undefined && Number(inner.code) !== 1) {
        lastReason = `接口返回 code=${inner.code}：${String(inner.msg || '').slice(0, 120)}`;
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      const g = gate(inner, expect, code);
      if (!g.ok) {
        lastReason = g.reason;
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      rows.push(...g.rows);
      done = true;
    }
    if (!done) failures.push(`${s}~${e}: ${lastReason}`);
    if (context.signal && context.signal.aborted) throw new Error('已取消');
  }

  if (failures.length) {
    const preview = failures.slice(0, 3).join('；');
    throw new Error(`行情分片未通过校验（${failures.length}/${shards.length} 片）：${preview}${failures.length > 3 ? ' …' : ''}`);
  }

  // 合并去重 + 排序
  const byDate = new Map();
  for (const r of rows) byDate.set(r.date, r);
  const merged = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (merged.length < 200) throw new Error(`有效交易日只有 ${merged.length} 天，不足以计算指标`);

  const workDir = join(context.dataDir, 'custom');
  if (!existsSync(workDir)) mkdirSync(workDir, { recursive: true });
  const csvPath = join(workDir, `${code}.csv`);
  const outPath = join(workDir, `${code}.levels.json`);
  writeFileSync(csvPath, buildCsv(merged), 'utf8');

  await runPython([
    join(HERE, 'levels_helper.py'),
    '--csv', csvPath,
    '--index-csv', join(DATA_DIR, 'hs300.csv'),
    '--code', code,
    '--name', name,
    '--out', outPath,
    '--py-dir', PY_DIR,
    '--library', join(DATA_DIR, 'curated_levels.json'),
  ], PY_DIR);

  if (!existsSync(outPath)) throw new Error('Python 助手未产出关卡文件');
  const newLevels = JSON.parse(readFileSync(outPath, 'utf8'));
  if (!Array.isArray(newLevels) || !newLevels.length) throw new Error('该标的没有生成任何关卡');

  // 并入本地自定义关卡池（同代码则整体替换）
  const custom = store.readCustomLevels().filter((l) => l.code !== code);
  const merged2 = custom.concat(newLevels);
  store.writeCustomLevels(merged2);

  const byPattern = {};
  for (const l of newLevels) byPattern[l.pattern] = (byPattern[l.pattern] || 0) + 1;
  return {
    code,
    name,
    levels: newLevels.length,
    byPattern,
    rows: merged.length,
    range: [merged[0].date, merged[merged.length - 1].date],
  };
}
