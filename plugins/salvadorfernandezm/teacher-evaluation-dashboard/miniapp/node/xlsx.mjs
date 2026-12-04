/**
 * Minimal, dependency-free reader for SpreadsheetML (.xlsx) workbooks.
 *
 * Scope: the OOXML subset Excel writes for a plain grid workbook — a ZIP container
 * holding `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/sharedStrings.xml`
 * and one `xl/worksheets/sheetN.xml` per sheet. Inline strings, shared strings,
 * formula results and plain numbers are supported; styles, dates and drawings are
 * not interpreted.
 */

import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/**
 * XML patterns, declared once at module scope. Keeping every pattern out of the
 * function bodies avoids the parser ambiguity that a `/…\/…/` literal can create
 * inside a nested block. Only the single-match pattern is shared directly; the
 * looping ones are copied per use so their `lastIndex` never leaks between calls.
 */
const SHARED_STRING_ITEM = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
const TEXT_NODE = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const VALUE_CELL = /<v\b[^>]*>([\s\S]*?)<\/v>/;

/**
 * @param {RegExp} pattern
 * @returns {RegExp}
 */
function globalCopy(pattern) {
  return new RegExp(pattern.source, 'g');
}

export class WorkbookError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'WorkbookError';
    this.code = code;
  }
}

/**
 * Read every member of a ZIP archive into memory.
 * @param {Buffer} buffer
 * @returns {Map<string, Buffer>}
 */
export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new WorkbookError('NOT_A_ZIP', 'El archivo está vacío o no es un libro de Excel válido.');
  }
  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  /** @type {Map<string, Buffer>} */
  const entries = new Map();

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break;
    const method = buffer.readUInt16LE(offset + 10);
    let compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new WorkbookError('CORRUPT_ZIP', `El archivo comprimido está dañado (entrada "${name}").`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (compressedSize === 0) compressedSize = buffer.readUInt32LE(localOffset + 18);
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);

    let content;
    if (method === 0) {
      content = Buffer.from(raw);
    } else if (method === 8) {
      try {
        content = inflateRawSync(raw);
      } catch {
        throw new WorkbookError('CORRUPT_ZIP', `No se pudo descomprimir la entrada "${name}".`);
      }
    } else {
      throw new WorkbookError('UNSUPPORTED_ZIP', `El archivo usa un método de compresión no soportado (${method}).`);
    }
    entries.set(name, content);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * @param {Buffer} buffer
 * @returns {number}
 */
function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 65557);
  for (let index = buffer.length - 22; index >= minimum; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) return index;
  }
  throw new WorkbookError('NOT_A_ZIP', 'El archivo no es un libro de Excel válido (no es un contenedor ZIP).');
}

/**
 * @param {string} xml
 * @returns {string}
 */
function decodeXmlText(xml) {
  if (!xml.includes('&')) return xml;
  return xml
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, digits) => String.fromCodePoint(Number.parseInt(digits, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string | null}
 */
function readAttribute(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match ? decodeXmlText(match[1]) : null;
}

/**
 * @param {string} xml
 * @returns {string[]}
 */
function parseSharedStrings(xml) {
  /** @type {string[]} */
  const strings = [];
  const pattern = globalCopy(SHARED_STRING_ITEM);
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const inner = match[1] ?? '';
    let text = '';
    const textPattern = globalCopy(TEXT_NODE);
    let textMatch;
    while ((textMatch = textPattern.exec(inner)) !== null) {
      text += decodeXmlText(textMatch[1]);
    }
    strings.push(text);
  }
  return strings;
}

/**
 * @param {string} reference e.g. "AB12"
 * @returns {{ row: number, column: number }}
 */
function parseCellReference(reference) {
  const match = /^([A-Z]+)(\d+)$/.exec(reference.toUpperCase());
  if (!match) return { row: 0, column: 0 };
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  return { row: Number.parseInt(match[2], 10), column: column - 1 };
}

/**
 * Parse one worksheet into a dense array of rows.
 * @param {string} xml
 * @param {string[]} sharedStrings
 * @returns {(string | number | null)[][]}
 */
function parseSheet(xml, sharedStrings) {
  /** @type {Map<number, Map<number, string | number | null>>} */
  const cells = new Map();
  const pattern = globalCopy(CELL);
  let match;

  while ((match = pattern.exec(xml)) !== null) {
    const attributes = match[1] ?? '';
    const inner = match[2] ?? '';
    const reference = readAttribute(attributes, 'r');
    const type = readAttribute(attributes, 't');
    const position = reference ? parseCellReference(reference) : null;
    const row = position ? position.row : 0;
    const column = position ? position.column : 0;

    let value = null;
    if (type === 'inlineStr') {
      value = extractText(inner);
    } else {
      const valueMatch = VALUE_CELL.exec(inner);
      const raw = valueMatch ? decodeXmlText(valueMatch[1]) : '';
      if (type === 's') {
        const index = Number.parseInt(raw, 10);
        value = Number.isFinite(index) ? (sharedStrings[index] ?? '') : '';
      } else if (type === 'b') {
        value = raw === '1' ? 'TRUE' : 'FALSE';
      } else if (type === 'str' || type === 'e') {
        value = raw;
      } else if (raw === '') {
        value = null;
      } else {
        const numeric = Number(raw);
        value = Number.isFinite(numeric) ? numeric : raw;
      }
    }

    if (!cells.has(row)) cells.set(row, new Map());
    cells.get(row).set(column, value);
  }

  const maxRow = cells.size ? Math.max(...cells.keys()) : 0;
  /** @type {(string | number | null)[][]} */
  const rows = [];
  for (let row = 1; row <= maxRow; row += 1) {
    const rowCells = cells.get(row);
    if (!rowCells) {
      rows.push([]);
      continue;
    }
    const maxColumn = Math.max(...rowCells.keys());
    const line = [];
    for (let column = 0; column <= maxColumn; column += 1) {
      line.push(rowCells.has(column) ? rowCells.get(column) : null);
    }
    rows.push(line);
  }
  return rows;
}

/**
 * @param {string} inner
 * @returns {string}
 */
function extractText(inner) {
  let text = '';
  const pattern = globalCopy(TEXT_NODE);
  let match;
  while ((match = pattern.exec(inner)) !== null) text += decodeXmlText(match[1]);
  return text;
}

/**
 * Read a workbook and return each sheet as a dense array of rows.
 * @param {Buffer} buffer
 * @returns {{ sheets: Array<{ name: string, rows: (string | number | null)[][] }> }}
 */
export function readWorkbook(buffer) {
  const entries = readZipEntries(buffer);
  const workbookPath = 'xl/workbook.xml';
  const workbookXml = entries.get(workbookPath);
  if (!workbookXml) {
    throw new WorkbookError('NOT_A_WORKBOOK', 'El archivo no contiene un libro de Excel válido.');
  }
  const workbookText = workbookXml.toString('utf8');

  const relsPath = 'xl/_rels/workbook.xml.rels';
  const relsXml = entries.get(relsPath);
  /** @type {Map<string, string>} */
  const relationships = new Map();
  if (relsXml) {
    const relsText = relsXml.toString('utf8');
    const relPattern = /<Relationship\b([^>]*?)\/>/g;
    let relMatch;
    while ((relMatch = relPattern.exec(relsText)) !== null) {
      const id = readAttribute(relMatch[1] ?? '', 'Id');
      const target = readAttribute(relMatch[1] ?? '', 'Target');
      if (id && target) relationships.set(id, target);
    }
  }

  const sharedStringsXml = entries.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml.toString('utf8')) : [];

  /** @type {Array<{ name: string, rows: (string | number | null)[][] }>} */
  const sheets = [];
  const sheetPattern = /<sheet\b([^>]*?)\/>/g;
  let sheetMatch;
  let fallbackIndex = 0;
  while ((sheetMatch = sheetPattern.exec(workbookText)) !== null) {
    const attributes = sheetMatch[1] ?? '';
    const name = readAttribute(attributes, 'name') ?? `Hoja${fallbackIndex + 1}`;
    const relationId = readAttribute(attributes, 'r:id') ?? readAttribute(attributes, 'id');
    fallbackIndex += 1;

    const target = relationId ? relationships.get(relationId) : undefined;
    const resolved = resolveWorkbookPath(target ?? `worksheets/sheet${fallbackIndex}.xml`);
    const sheetXml = entries.get(resolved);
    if (!sheetXml) continue;
    sheets.push({ name, rows: parseSheet(sheetXml.toString('utf8'), sharedStrings) });
  }

  if (sheets.length === 0) {
    throw new WorkbookError('NO_SHEETS', 'El libro no contiene hojas de cálculo legibles.');
  }
  return { sheets };
}

/**
 * @param {string} target
 * @returns {string}
 */
function resolveWorkbookPath(target) {
  let path = target.replace(/^\//, '');
  if (!path.startsWith('xl/')) path = `xl/${path.replace(/^\.\//, '')}`;
  return path;
}
