import { inflateRawSync } from 'node:zlib';

export function decodeText(bytes) {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (utf8.indexOf('\uFFFD') === -1) return utf8.replace(/^\uFEFF/, '');
  try {
    const gbk = new TextDecoder('gbk', { fatal: false }).decode(bytes);
    return gbk.replace(/^\uFEFF/, '');
  } catch (error) {
    return utf8;
  }
}

function countOutsideQuotes(line, char) {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === char) count += 1;
  }
  return count;
}

export function detectDelimiter(text) {
  const line = text.split(/\r?\n/).find((row) => row.trim() !== '') || '';
  const candidates = ['\t', ',', ';', '|'];
  let best = ',';
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = countOutsideQuotes(line, candidate);
    if (count > bestCount) {
      bestCount = count;
      best = candidate;
    }
  }
  return best;
}

export function parseDelimited(text, delimiter) {
  const sep = delimiter || detectDelimiter(text);
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\r') {
      continue;
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const cleaned = rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
  if (cleaned.length === 0) return { columns: [], rows: [], delimiter: sep };
  const columns = cleaned[0].map((cell, index) => String(cell).trim() || ('列' + (index + 1)));
  const body = cleaned.slice(1).map((cells) => {
    const copy = cells.slice();
    while (copy.length < columns.length) copy.push('');
    return copy.slice(0, columns.length);
  });
  return { columns, rows: body, delimiter: sep };
}

function readZipEntries(buffer) {
  let eocd = -1;
  const floor = Math.max(0, buffer.length - 66000);
  for (let i = buffer.length - 22; i >= floor; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx 文件（未找到 zip 结构）');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.length) break;
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(buffer, entry) {
  const local = entry.localOffset;
  const nameLength = buffer.readUInt16LE(local + 26);
  const extraLength = buffer.readUInt16LE(local + 28);
  const start = local + 30 + nameLength + extraLength;
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error('xlsx 使用了不支持的压缩方式：' + entry.method);
}

function decodeXmlEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&');
}

function collectTexts(xml) {
  const out = [];
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let match = re.exec(xml);
  while (match) {
    out.push(match[1] === undefined ? '' : decodeXmlEntities(match[1]));
    match = re.exec(xml);
  }
  return out;
}

function columnIndexFromRef(ref) {
  const letters = String(ref || '').match(/^[A-Za-z]+/);
  if (!letters) return -1;
  const text = letters[0].toUpperCase();
  let index = 0;
  for (let i = 0; i < text.length; i += 1) index = index * 26 + (text.charCodeAt(i) - 64);
  return index - 1;
}

function parseSheetXml(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  let rowMatch = rowRe.exec(xml);
  while (rowMatch) {
    const body = rowMatch[1];
    const cells = [];
    const cellRe = /<c(?:\s([^>]*))?>([\s\S]*?)<\/c>|<c(?:\s([^>]*))?\/>/g;
    let cellMatch = cellRe.exec(body);
    while (cellMatch) {
      const attrs = cellMatch[1] || cellMatch[3] || '';
      const inner = cellMatch[2] || '';
      const refMatch = attrs.match(/r="([^"]+)"/);
      const typeMatch = attrs.match(/t="([^"]+)"/);
      const type = typeMatch ? typeMatch[1] : 'n';
      let value = '';
      if (type === 'inlineStr') {
        const inline = inner.match(/<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/);
        value = inline ? collectTexts(inline[1]).join('') : '';
      } else {
        const vMatch = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (type === 's') {
          const index = Number(raw);
          value = Number.isFinite(index) && sharedStrings[index] !== undefined ? sharedStrings[index] : '';
        } else {
          value = raw;
        }
      }
      const columnIndex = refMatch ? columnIndexFromRef(refMatch[1]) : cells.length;
      while (cells.length < columnIndex) cells.push('');
      cells[columnIndex] = value;
      cellMatch = cellRe.exec(body);
    }
    rows.push(cells);
    rowMatch = rowRe.exec(xml);
  }
  return rows;
}

export function parseXlsx(buffer) {
  const entries = readZipEntries(buffer);
  const readText = (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    return readZipEntry(buffer, entry).toString('utf8');
  };
  const sharedXml = readText('xl/sharedStrings.xml');
  const sharedStrings = sharedXml ? collectTexts(sharedXml) : [];
  const workbookXml = readText('xl/workbook.xml') || '';
  const relsXml = readText('xl/_rels/workbook.xml.rels') || '';
  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let relMatch = relRe.exec(relsXml);
  while (relMatch) {
    const attrs = relMatch[1];
    const idMatch = attrs.match(/Id="([^"]+)"/);
    const targetMatch = attrs.match(/Target="([^"]+)"/);
    if (idMatch && targetMatch) {
      let target = targetMatch[1].replace(/^\//, '');
      if (!target.startsWith('xl/')) target = 'xl/' + target;
      relMap.set(idMatch[1], target);
    }
    relMatch = relRe.exec(relsXml);
  }
  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/>/g;
  let sheetMatch = sheetRe.exec(workbookXml);
  let index = 0;
  while (sheetMatch) {
    const attrs = sheetMatch[1];
    const nameMatch = attrs.match(/name="([^"]*)"/);
    const ridMatch = attrs.match(/r:id="([^"]+)"/);
    const target = ridMatch ? relMap.get(ridMatch[1]) : null;
    const path = target || ('xl/worksheets/sheet' + (index + 1) + '.xml');
    const xml = readText(path);
    if (xml) {
      const rows = parseSheetXml(xml, sharedStrings);
      const cleaned = rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
      if (cleaned.length > 0) {
        const columns = cleaned[0].map((cell, i) => String(cell).trim() || ('列' + (i + 1)));
        const body = cleaned.slice(1).map((cells) => {
          const copy = cells.slice();
          while (copy.length < columns.length) copy.push('');
          return copy.slice(0, columns.length);
        });
        sheets.push({ name: nameMatch ? decodeXmlEntities(nameMatch[1]) : ('Sheet' + (index + 1)), columns, rows: body });
      }
    }
    index += 1;
    sheetMatch = sheetRe.exec(workbookXml);
  }
  if (sheets.length === 0) throw new Error('xlsx 中没有找到可读取的工作表');
  return sheets;
}

export function parseUpload(filename, bytes) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
    const sheets = parseXlsx(Buffer.from(bytes));
    return { format: 'xlsx', sheets, columns: sheets[0].columns, rows: sheets[0].rows, sheetName: sheets[0].name };
  }
  const text = decodeText(new Uint8Array(bytes));
  const parsed = parseDelimited(text);
  return { format: lower.endsWith('.tsv') ? 'tsv' : 'csv', sheets: [{ name: 'Sheet1', columns: parsed.columns, rows: parsed.rows }], columns: parsed.columns, rows: parsed.rows, sheetName: 'Sheet1' };
}
