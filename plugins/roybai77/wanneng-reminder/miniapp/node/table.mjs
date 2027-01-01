// table.mjs — 万能提醒：数据表格解析（xlsx / csv / json，纯函数，无文件系统 IO）
import { inflateRawSync } from 'node:zlib';

export const TABLE_MAX_BYTES = 5 * 1024 * 1024; // 5MB

const TABLE_EXTS = ['xlsx', 'csv', 'json'];

// 按文件名取小写扩展名；仅识别 xlsx / csv / json，其余返回 ''
export function extOf(name) {
  const base = String(name ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const idx = base.lastIndexOf('.');
  if (idx < 0) return '';
  const ext = base.slice(idx + 1).trim().toLowerCase();
  return TABLE_EXTS.includes(ext) ? ext : '';
}

// ---------- 通用小工具 ----------

function normalizeHeaderName(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function trimTrailingEmptyRows(rows) {
  while (rows.length && rows[rows.length - 1].every((v) => v === '')) rows.pop();
  return rows;
}

function cellString(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

// ---------- xlsx：最小 ZIP 读取 ----------

function readZipEntries(buffer) {
  if (!buffer || buffer.length < 22) throw new Error('无法解析 xlsx 文件');
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 0xffff - 22);
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) throw new Error('无法解析 xlsx 文件');
  const total = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error('无法解析 xlsx 文件');
  if (cdOffset + cdSize > buffer.length) throw new Error('无法解析 xlsx 文件');
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) throw new Error('无法解析 xlsx 文件');
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    if (compSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('无法解析 xlsx 文件');
    if (p + 46 + nameLen > buffer.length) throw new Error('无法解析 xlsx 文件');
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
    entries.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  const lo = entry.localOffset;
  if (lo + 30 > buffer.length || buffer.readUInt32LE(lo) !== 0x04034b50) throw new Error('无法解析 xlsx 文件');
  const nameLen = buffer.readUInt16LE(lo + 26);
  const extraLen = buffer.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const end = start + entry.compSize;
  if (start > buffer.length || end > buffer.length) throw new Error('无法解析 xlsx 文件');
  const raw = buffer.subarray(start, end);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) {
    try {
      return inflateRawSync(raw);
    } catch {
      throw new Error('无法解析 xlsx 文件');
    }
  }
  throw new Error('无法解析 xlsx 文件');
}

function zipText(buffer, entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  const text = readZipEntry(buffer, entry).toString('utf8');
  return text.replace(/^\uFEFF/, '');
}

// ---------- xlsx：最小 XML 读取 ----------

function decodeXml(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => {
      const cp = parseInt(h, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, d) => {
      const cp = Number(d);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// 遍历同名元素（支持自闭合标签）；返回 { attrs, inner }
function* iterElements(xml, tag) {
  const re = new RegExp(`<${tag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`, 'g');
  let m;
  while ((m = re.exec(xml))) {
    yield { attrs: m[1] || '', inner: m[2] === undefined ? '' : m[2] };
  }
}

function attrOf(attrs, name) {
  if (!attrs) return undefined;
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\s)${esc}="([^"]*)"`).exec(attrs);
  return m ? m[1] : undefined;
}

function resolveZipPath(baseDir, target) {
  const raw = String(target ?? '').replace(/\\/g, '/');
  const parts = raw.startsWith('/') ? [] : String(baseDir || '').split('/').filter(Boolean);
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function colIndexFromRef(ref) {
  const m = /^([A-Za-z]+)/.exec(String(ref || ''));
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function firstTagInner(xml, tag) {
  for (const el of iterElements(xml, tag)) return el.inner;
  return null;
}

function cellValue(t, inner, shared) {
  if (!inner) return '';
  if (t === 's') {
    const v = firstTagInner(inner, 'v');
    if (v === null) return '';
    const idx = Number(String(v).trim());
    const s = Number.isInteger(idx) && idx >= 0 ? shared[idx] : undefined;
    return s === undefined ? '' : s;
  }
  if (t === 'inlineStr') {
    let s = '';
    for (const el of iterElements(inner, 't')) s += decodeXml(el.inner);
    return s;
  }
  const v = firstTagInner(inner, 'v');
  if (v === null) return '';
  if (t === 'b') return String(v).trim() === '1' ? 'TRUE' : 'FALSE';
  return decodeXml(v);
}

function parseXlsxGrid(rowsMap) {
  const rowNums = Array.from(rowsMap.keys()).sort((a, b) => a - b);
  let headerRowNum = null;
  let headerCells = null;
  for (const rn of rowNums) {
    const cells = rowsMap.get(rn);
    let nonEmpty = 0;
    for (const v of cells.values()) {
      if (String(v).trim() !== '') nonEmpty++;
    }
    if (nonEmpty >= 2) {
      headerRowNum = rn;
      headerCells = cells;
      break;
    }
  }
  if (headerRowNum === null) throw new Error('未找到可用的列名行（需要一行至少 2 个非空单元格）');
  const colIdxs = [];
  const columns = [];
  for (const ci of Array.from(headerCells.keys()).sort((a, b) => a - b)) {
    const name = normalizeHeaderName(headerCells.get(ci));
    if (!name) continue;
    colIdxs.push(ci);
    columns.push(name);
  }
  if (!columns.length) throw new Error('未找到可用的列名行（需要一行至少 2 个非空单元格）');
  const rows = [];
  for (const rn of rowNums) {
    if (rn <= headerRowNum) continue;
    const cells = rowsMap.get(rn) || new Map();
    rows.push(colIdxs.map((ci) => cellString(cells.get(ci))));
  }
  trimTrailingEmptyRows(rows);
  if (!rows.length) throw new Error('表格没有任何数据行');
  return { headerRow: headerRowNum, columns, rows };
}

function parseXlsx(buffer, sheet) {
  const entries = readZipEntries(buffer);
  const wbXml = zipText(buffer, entries, 'xl/workbook.xml');
  if (!wbXml) throw new Error('无法解析 xlsx 文件');
  const relsXml = zipText(buffer, entries, 'xl/_rels/workbook.xml.rels') || '';
  const rels = new Map();
  let sharedPath = '';
  for (const el of iterElements(relsXml, 'Relationship')) {
    const id = attrOf(el.attrs, 'Id');
    const target = attrOf(el.attrs, 'Target');
    const type = attrOf(el.attrs, 'Type') || '';
    if (!id || target === undefined) continue;
    const resolved = resolveZipPath('xl', decodeXml(target));
    const relId = decodeXml(id);
    rels.set(relId, resolved);
    if (/sharedStrings$/i.test(type)) sharedPath = resolved;
  }
  const sheets = [];
  for (const el of iterElements(wbXml, 'sheet')) {
    const name = attrOf(el.attrs, 'name');
    if (name === undefined) continue;
    let rid = attrOf(el.attrs, 'r:id');
    if (rid === undefined) {
      const m = /(?:^|\s)[A-Za-z_][\w.-]*:id="([^"]*)"/.exec(el.attrs);
      if (m) rid = m[1];
    }
    sheets.push({ name: decodeXml(name), rid: rid === undefined ? '' : decodeXml(rid) });
  }
  if (!sheets.length) throw new Error('无法解析 xlsx 文件');
  const sheetNames = sheets.map((s) => s.name);
  let selected = sheets[0];
  if (sheet !== undefined && sheet !== null && String(sheet) !== '') {
    const wanted = String(sheet);
    selected = sheets.find((s) => s.name === wanted);
    if (!selected) throw new Error('工作表不存在');
  }
  let sheetPath = rels.get(selected.rid) || '';
  if (!sheetPath || !entries.has(sheetPath)) {
    const fallback = `xl/worksheets/sheet${sheets.indexOf(selected) + 1}.xml`;
    if (entries.has(fallback)) sheetPath = fallback;
  }
  const sheetXml = sheetPath ? zipText(buffer, entries, sheetPath) : null;
  if (!sheetXml) throw new Error('无法解析 xlsx 文件');

  let ssXml = null;
  if (sharedPath && entries.has(sharedPath)) ssXml = zipText(buffer, entries, sharedPath);
  if (ssXml === null) ssXml = zipText(buffer, entries, 'xl/sharedStrings.xml');
  const shared = [];
  if (ssXml) {
    for (const si of iterElements(ssXml, 'si')) {
      let s = '';
      for (const t of iterElements(si.inner, 't')) s += decodeXml(t.inner);
      shared.push(s);
    }
  }

  const rowsMap = new Map();
  let prevRowNum = 0;
  for (const rowEl of iterElements(sheetXml, 'row')) {
    const rAttr = attrOf(rowEl.attrs, 'r');
    let rowNum = rAttr !== undefined && /^\d+$/.test(rAttr.trim()) ? Number(rAttr.trim()) : prevRowNum + 1;
    if (rowNum < 1) rowNum = prevRowNum + 1;
    prevRowNum = rowNum;
    let cells = rowsMap.get(rowNum);
    if (!cells) {
      cells = new Map();
      rowsMap.set(rowNum, cells);
    }
    let prevCol = -1;
    for (const cEl of iterElements(rowEl.inner, 'c')) {
      const ref = attrOf(cEl.attrs, 'r');
      let col = ref !== undefined ? colIndexFromRef(ref) : -1;
      if (col < 0) col = prevCol + 1;
      prevCol = col;
      cells.set(col, cellValue(attrOf(cEl.attrs, 't'), cEl.inner, shared));
    }
  }

  const grid = parseXlsxGrid(rowsMap);
  return {
    ext: 'xlsx',
    sheetNames,
    sheet: selected.name,
    headerRow: grid.headerRow,
    columns: grid.columns,
    rows: grid.rows,
  };
}

// ---------- csv ----------

function parseCsvRecords(text) {
  const records = [];
  let field = '';
  let record = [];
  let inQuotes = false;
  let fieldStarted = false;
  const n = text.length;
  let i = 0;
  const endField = () => {
    record.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      i++;
      continue;
    }
    if (ch === ',') {
      endField();
      i++;
      continue;
    }
    if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      endRecord();
      i++;
      continue;
    }
    if (ch === '\n') {
      endRecord();
      i++;
      continue;
    }
    field += ch;
    fieldStarted = true;
    i++;
  }
  if (field !== '' || record.length > 0 || fieldStarted) endRecord();
  return records;
}

function parseCsv(buffer) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = parseCsvRecords(text);
  let headerIdx = -1;
  for (let i = 0; i < records.length; i++) {
    if (records[i].some((v) => String(v).trim() !== '')) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx < 0) throw new Error('未找到可用的列名行（需要一行至少 2 个非空单元格）');
  const headerRec = records[headerIdx];
  const colIdxs = [];
  const columns = [];
  for (let i = 0; i < headerRec.length; i++) {
    const name = normalizeHeaderName(headerRec[i]);
    if (!name) continue;
    colIdxs.push(i);
    columns.push(name);
  }
  if (!columns.length) throw new Error('未找到可用的列名行（需要一行至少 2 个非空单元格）');
  const rows = [];
  for (let i = headerIdx + 1; i < records.length; i++) {
    const rec = records[i];
    rows.push(colIdxs.map((ci) => (ci < rec.length ? String(rec[ci]).trim() : '')));
  }
  trimTrailingEmptyRows(rows);
  if (!rows.length) throw new Error('表格没有任何数据行');
  return { ext: 'csv', sheetNames: [], sheet: null, headerRow: 1, columns, rows };
}

// ---------- json ----------

const JSON_SHAPE_ERROR = 'JSON 必须是 [{列名: 值}, …] 格式且至少一行';

// 记录 #13：按点号分隔路径在 JSON 里逐段取值（支持数组下标段，如 data.0.items）
function readJsonPath(data, jsonPath) {
  const segs = String(jsonPath)
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!segs.length) return undefined;
  let cur = data;
  for (const seg of segs) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return undefined;
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
      continue;
    }
    if (typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function parseJson(buffer, { jsonPath } = {}) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('无法解析 JSON 文件');
  }
  const path = typeof jsonPath === 'string' ? jsonPath.trim() : '';
  if (path) {
    const picked = readJsonPath(data, path);
    const shapeErr = `JSON 路径「${path}」处不是 [{列名: 值}, …] 格式的对象数组`;
    if (!Array.isArray(picked) || picked.length === 0) throw new Error(shapeErr);
    for (const item of picked) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(shapeErr);
    }
    data = picked;
  }
  if (!Array.isArray(data) || data.length === 0) throw new Error(JSON_SHAPE_ERROR);
  for (const item of data) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(JSON_SHAPE_ERROR);
  }
  const columns = [];
  const seen = new Set();
  for (const item of data) {
    for (const k of Object.keys(item)) {
      const t = String(k).trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      columns.push(t);
    }
  }
  if (!columns.length) throw new Error(JSON_SHAPE_ERROR);
  const rows = data.map((item) => {
    const map = new Map();
    for (const k of Object.keys(item)) {
      const t = String(k).trim();
      if (!t || map.has(t)) continue;
      map.set(t, item[k]);
    }
    return columns.map((c) => {
      const v = map.get(c);
      if (v === null || v === undefined) return '';
      if (typeof v === 'object') {
        try {
          return JSON.stringify(v);
        } catch {
          return '';
        }
      }
      return String(v);
    });
  });
  return { ext: 'json', sheetNames: [], sheet: null, headerRow: 1, columns, rows };
}

// ---------- 入口 ----------

export function parseTableBuffer(buffer, { ext, sheet, jsonPath } = {}) {
  let buf;
  if (Buffer.isBuffer(buffer)) buf = buffer;
  else if (buffer instanceof Uint8Array) buf = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  else if (buffer instanceof ArrayBuffer) buf = Buffer.from(buffer);
  else throw new Error('数据文件内容为空或格式不支持');
  if (buf.length > TABLE_MAX_BYTES) throw new Error('数据文件不能超过 5MB');
  const e = typeof ext === 'string' ? ext.trim().toLowerCase().replace(/^\./, '') : '';
  if (!TABLE_EXTS.includes(e)) throw new Error('不支持的数据文件格式（仅支持 xlsx / csv / json）');
  if (e === 'xlsx') {
    if (!buf.length) throw new Error('无法解析 xlsx 文件');
    return parseXlsx(buf, sheet);
  }
  if (e === 'csv') return parseCsv(buf);
  return parseJson(buf, { jsonPath });
}
