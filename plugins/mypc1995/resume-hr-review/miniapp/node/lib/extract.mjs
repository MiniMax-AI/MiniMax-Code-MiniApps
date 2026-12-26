// Zero-dependency text extraction for PDF / DOCX / text-like uploads.
// Node built-ins only: the runtime payload must stay dependency-free.

import { inflateSync, inflateRawSync } from 'node:zlib';

const PDF_EXT = /\.(pdf)$/i;
const DOCX_EXT = /\.(docx)$/i;
const HTML_EXT = /\.(html?|htm)$/i;
const TEXT_EXT = /\.(txt|md|markdown|csv|json|log)$/i;

export function detectKind(name, buffer) {
  const ext = (name.match(/\.[a-z0-9]+$/i) ?? [''])[0];
  if (PDF_EXT.test(ext) || buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (DOCX_EXT.test(ext) || buffer.subarray(0, 2).toString('latin1') === 'PK') return 'docx';
  if (HTML_EXT.test(ext)) return 'html';
  if (TEXT_EXT.test(ext)) return 'text';
  return 'unknown';
}

export function isSupported(name) {
  return PDF_EXT.test(name) || DOCX_EXT.test(name) || HTML_EXT.test(name) || TEXT_EXT.test(name);
}

/**
 * @param {{name: string, buffer: Buffer}} file
 * @returns {{text: string, kind: string, pages: number|null, warnings: string[], status: string}}
 */
export function extractText(file) {
  const { name, buffer } = file;
  const kind = detectKind(name, buffer);
  try {
    if (kind === 'pdf') return extractPdf(buffer);
    if (kind === 'docx') return extractDocx(buffer);
    if (kind === 'html') {
      const text = htmlToText(buffer.toString('utf8'));
      return { text, kind, pages: null, warnings: [], status: text.trim() ? 'parsed' : 'empty' };
    }
    if (kind === 'text') {
      const text = decodeText(buffer);
      return { text, kind, pages: null, warnings: [], status: text.trim() ? 'parsed' : 'empty' };
    }
  } catch (error) {
    return {
      text: '',
      kind,
      pages: null,
      warnings: [`解析失败：${error instanceof Error ? error.message : String(error)}`],
      status: 'failed',
    };
  }
  return {
    text: '',
    kind,
    pages: null,
    warnings: ['不支持的文件类型，请改为 PDF / DOCX / TXT / MD / HTML'],
    status: 'unsupported',
  };
}

function decodeText(buffer) {
  if (buffer.subarray(0, 3).toString('latin1') === '﻿') {
    return buffer.subarray(3).toString('utf8');
  }
  return buffer.toString('utf8');
}

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n'),
  );
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/* ------------------------------------------------------------------ PDF */

/** Minimal PDF object lexer/parser (dicts, arrays, names, strings, refs). */
class PdfLexer {
  constructor(text) {
    this.text = text;
    this.i = 0;
  }

  skip() {
    while (this.i < this.text.length) {
      const c = this.text[this.i];
      if (c === '%') {
        while (this.i < this.text.length && this.text[this.i] !== '\n') this.i += 1;
      } else if (/\s/.test(c)) {
        this.i += 1;
      } else break;
    }
  }

  parseValue() {
    this.skip();
    const c = this.text[this.i];
    if (c === undefined) return undefined;
    if (c === '<') return this.text[this.i + 1] === '<' ? this.parseDict() : this.parseHexString();
    if (c === '(') return this.parseLiteralString();
    if (c === '[') return this.parseArray();
    if (c === '/') return this.parseName();
    if (this.text.startsWith('true', this.i)) {
      this.i += 4;
      return true;
    }
    if (this.text.startsWith('false', this.i)) {
      this.i += 5;
      return false;
    }
    if (this.text.startsWith('null', this.i)) {
      this.i += 4;
      return null;
    }
    const match = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(this.text.slice(this.i));
    if (!match) {
      this.i += 1;
      return undefined;
    }
    const num = Number.parseFloat(match[0]);
    this.i += match[0].length;
    const save = this.i;
    this.skip();
    const refMatch = /^(\d+)\s+R\b/.exec(this.text.slice(this.i));
    if (refMatch) {
      this.i += refMatch[0].length;
      return { ref: num };
    }
    this.i = save;
    return num;
  }

  parseDict() {
    this.i += 2;
    const dict = {};
    for (;;) {
      this.skip();
      if (this.i >= this.text.length) break;
      if (this.text.startsWith('>>', this.i)) {
        this.i += 2;
        break;
      }
      if (this.text[this.i] !== '/') {
        this.i += 1;
        continue;
      }
      const key = this.parseName();
      const value = this.parseValue();
      dict[key] = value;
    }
    return dict;
  }

  parseArray() {
    this.i += 1;
    const list = [];
    for (;;) {
      this.skip();
      if (this.i >= this.text.length) break;
      if (this.text[this.i] === ']') {
        this.i += 1;
        break;
      }
      list.push(this.parseValue());
    }
    return list;
  }

  parseName() {
    this.i += 1;
    let name = '';
    while (this.i < this.text.length) {
      const c = this.text[this.i];
      if (/\s/.test(c) || '/<>[](){}'.includes(c)) break;
      if (c === '#') {
        name += this.text.slice(this.i + 1, this.i + 3);
        this.i += 3;
        continue;
      }
      name += c;
      this.i += 1;
    }
    return name;
  }

  parseHexString() {
    this.i += 1;
    let hex = '';
    while (this.i < this.text.length && this.text[this.i] !== '>') {
      const c = this.text[this.i];
      if (/[0-9a-fA-F]/.test(c)) hex += c;
      this.i += 1;
    }
    this.i += 1;
    if (hex.length % 2) hex += '0';
    return Buffer.from(hex, 'hex');
  }

  parseLiteralString() {
    this.i += 1;
    let depth = 1;
    const bytes = [];
    while (this.i < this.text.length) {
      const c = this.text[this.i];
      if (c === '\\') {
        const next = this.text[this.i + 1];
        const simple = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
        if (next in simple) {
          bytes.push(simple[next]);
          this.i += 2;
          continue;
        }
        if (next >= '0' && next <= '7') {
          const oct = this.text.slice(this.i + 1, this.i + 4).match(/^[0-7]{1,3}/)[0];
          bytes.push(Number.parseInt(oct, 8));
          this.i += 1 + oct.length;
          continue;
        }
        if (next === '\n') this.i += 2;
        else if (next === '\r') {
          this.i += 2;
          if (this.text[this.i] === '\n') this.i += 1;
        } else {
          bytes.push(next.charCodeAt(0));
          this.i += 2;
        }
        continue;
      }
      if (c === '(') depth += 1;
      if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          this.i += 1;
          break;
        }
      }
      bytes.push(c.charCodeAt(0) & 0xff);
      this.i += 1;
    }
    return Buffer.from(bytes);
  }
}

function scanPdfObjects(buffer) {
  const text = buffer.toString('latin1');
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const num = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObj = text.indexOf('endobj', bodyStart);
    const body = text.slice(bodyStart, endObj === -1 ? text.length : endObj);
    const streamKeyword = findStreamKeyword(body);
    const dictText = streamKeyword >= 0 ? body.slice(0, streamKeyword) : body;
    let streamRaw = null;
    if (streamKeyword >= 0) {
      let dataStart = streamKeyword + 6;
      if (body[dataStart] === '\r') dataStart += 1;
      if (body[dataStart] === '\n') dataStart += 1;
      const lengthMatch = /\/Length\s+(\d+)/.exec(dictText);
      if (lengthMatch) {
        const size = Number(lengthMatch[1]);
        streamRaw = Buffer.from(body.slice(dataStart, dataStart + size), 'latin1');
      } else {
        const endStream = body.indexOf('endstream', dataStart);
        streamRaw = Buffer.from(
          body.slice(dataStart, endStream === -1 ? body.length : endStream),
          'latin1',
        );
      }
    }
    objects.set(num, { num, dictText, streamRaw });
  }
  return objects;
}

function findStreamKeyword(body) {
  const idx = body.search(/\bstream\b/);
  return idx;
}

function decodePdfStream(object) {
  if (!object.streamRaw) return null;
  const filters = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(object.dictText);
  let data = object.streamRaw;
  if (filters) {
    const names = [...filters[1].matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]);
    for (const name of names) {
      if (name === 'FlateDecode' || name === 'Fl') {
        try {
          data = inflateSync(data);
        } catch {
          try {
            data = inflateRawSync(data);
          } catch {
            return null;
          }
        }
      } else if (name === 'ASCIIHexDecode') {
        const hex = data.toString('latin1').replace(/[^0-9a-fA-F]/g, '');
        data = Buffer.from(hex.slice(0, hex.length - (hex.length % 2)), 'hex');
      } else {
        return null;
      }
    }
  }
  return data;
}

function parseDictOf(dictText) {
  const lexer = new PdfLexer(dictText);
  try {
    const value = lexer.parseValue();
    return value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value)
      ? value
      : {};
  } catch {
    return {};
  }
}

function expandObjectStreams(objects) {
  const extra = new Map();
  for (const object of [...objects.values()]) {
    const dict = parseDictOf(object.dictText);
    if (dict.Type !== 'ObjStm') continue;
    const data = decodePdfStream(object);
    if (!data) continue;
    const text = data.toString('latin1');
    const header = /^\s*(\d+)\s+(\d+)/.exec(text);
    if (!header) continue;
    const count = Number(header[1]);
    const firstOffset = Number(header[2]);
    const headerText = text.slice(0, firstOffset).trim();
    const numbers = headerText.split(/\s+/).map(Number);
    for (let index = 0; index < count; index += 1) {
      const num = numbers[index * 2];
      const offset = numbers[index * 2 + 1];
      const nextOffset =
        index + 1 < count ? firstOffset + numbers[index * 2 + 3] : text.length;
      if (!Number.isFinite(num) || !Number.isFinite(offset)) continue;
      const body = text.slice(firstOffset + offset, nextOffset);
      extra.set(num, { num, dictText: body, streamRaw: null });
    }
  }
  for (const [num, object] of extra) {
    if (!objects.has(num)) objects.set(num, object);
  }
}

function resolve(objects, value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value)) {
    if (typeof value.ref === 'number') {
      const target = objects.get(value.ref);
      return target ? parseDictOf(target.dictText) : undefined;
    }
  }
  return value;
}

function collectPages(objects) {
  const pages = [];
  const visit = (dictRef, depth) => {
    if (depth > 32) return;
    const dict = resolve(objects, dictRef);
    if (!dict || typeof dict !== 'object') return;
    const kids = dict.Kids;
    if (Array.isArray(kids)) {
      for (const kid of kids) visit(kid, depth + 1);
      return;
    }
    if (dict.Type === 'Page') pages.push(dict);
  };

  const rootRef = [...objects.values()].find((object) => {
    const dict = parseDictOf(object.dictText);
    return dict.Type === 'Catalog' && dict.Pages;
  });
  if (rootRef) {
    const catalog = parseDictOf(rootRef.dictText);
    visit(catalog.Pages, 0);
  }
  if (!pages.length) {
    for (const object of objects.values()) {
      const dict = parseDictOf(object.dictText);
      if (dict.Type === 'Page') pages.push(dict);
    }
    pages.sort((a, b) => (a.MediaBox?.[0] ?? 0) - (b.MediaBox?.[0] ?? 0));
  }
  return pages;
}

function parseToUnicode(data) {
  const map = new Map();
  const text = data.toString('latin1');
  const charBlocks = text.match(/beginbfchar([\s\S]*?)endbfchar/g) ?? [];
  for (const block of charBlocks) {
    const body = block.replace(/beginbfchar|endbfchar/g, '');
    const entries = body.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g) ?? [];
    for (const entry of entries) {
      const parts = entry.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/);
      if (!parts) continue;
      map.set(Number.parseInt(parts[1], 16), hexToUtf16(parts[2]));
    }
  }
  const rangeBlocks = text.match(/beginbfrange([\s\S]*?)endbfrange/g) ?? [];
  for (const block of rangeBlocks) {
    const body = block.replace(/beginbfrange|endbfrange/g, '');
    const lines = body.split(/\r?\n/).filter((line) => line.trim());
    for (const line of lines) {
      const simple = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/.exec(line);
      if (simple) {
        const lo = Number.parseInt(simple[1], 16);
        const hi = Number.parseInt(simple[2], 16);
        const base = hexToUtf16(simple[3]);
        if (base.length === 0) continue;
        const baseCode = base.codePointAt(0);
        for (let code = lo; code <= hi && code - lo < 65535; code += 1) {
          map.set(code, String.fromCodePoint(baseCode + (code - lo)));
        }
        continue;
      }
      const array = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/.exec(line);
      if (array) {
        const lo = Number.parseInt(array[1], 16);
        const hi = Number.parseInt(array[2], 16);
        const items = [...array[3].matchAll(/<([0-9a-fA-F]*)>/g)];
        items.forEach((item, index) => {
          if (lo + index > hi) return;
          map.set(lo + index, hexToUtf16(item[1]));
        });
      }
    }
  }
  return map;
}

function hexToUtf16(hex) {
  if (!hex) return '';
  const padded = hex.length % 4 === 0 ? hex : hex.padEnd(hex.length + (4 - (hex.length % 4)), '0');
  const bytes = Buffer.from(padded, 'hex');
  const swapped = Buffer.from(bytes);
  swapped.swap16();
  return swapped.toString('utf16le');
}

function buildFontMap(objects, resources) {
  const fonts = new Map();
  const fontDict = resolve(objects, resources?.Font);
  if (!fontDict || typeof fontDict !== 'object') return fonts;
  for (const [name, ref] of Object.entries(fontDict)) {
    const font = resolve(objects, ref);
    if (!font || typeof font !== 'object') continue;
    let cmap = new Map();
    if (font.ToUnicode) {
      const target = objects.get(font.ToUnicode.ref);
      if (target) {
        const data = decodePdfStream(target);
        if (data) cmap = parseToUnicode(data);
      }
    }
    const subtype = font.Subtype ?? '';
    const isCid = subtype === 'Type0';
    fonts.set(name, { cmap, bytes: isCid ? 2 : 1, isCid });
  }
  return fonts;
}

function decodeFontString(font, buffer) {
  if (!font) {
    return buffer.toString('latin1');
  }
  let out = '';
  if (font.bytes === 2) {
    for (let i = 0; i + 1 < buffer.length; i += 2) {
      const code = (buffer[i] << 8) | buffer[i + 1];
      out += font.cmap.get(code) ?? '';
    }
  } else {
    for (const byte of buffer) {
      const mapped = font.cmap.get(byte);
      if (mapped !== undefined) out += mapped;
      else if (byte >= 32) out += String.fromCharCode(byte);
    }
  }
  return out;
}

function extractPageText(objects, page) {
  const fonts = buildFontMap(objects, resolve(objects, page.Resources));
  const contentRefs = page.Contents;
  const streams = [];
  const push = (ref) => {
    const target = objects.get(ref?.ref);
    if (!target) return;
    const data = decodePdfStream(target);
    if (data) streams.push(data.toString('latin1'));
  };
  if (Array.isArray(contentRefs)) contentRefs.forEach(push);
  else if (contentRefs) push(contentRefs);
  if (!streams.length) return '';

  const lexer = new PdfLexer(streams.join('\n'));
  let currentFont = null;
  let lastX = null;
  let lastY = null;
  let out = '';

  const newline = () => {
    if (out && !out.endsWith('\n')) {
      out += '\n';
    }
  };

  const operands = [];
  let lastOp = null;
  const popValue = () => {
    const item = operands.pop();
    return item && typeof item.v === 'number' ? item.v : undefined;
  };

  for (;;) {
    lexer.skip();
    if (lexer.i >= lexer.text.length) break;
    const c = lexer.text[lexer.i];
    if (c === '/') {
      operands.push({ t: 'name', v: lexer.parseName() });
      continue;
    }
    if (c === '(' || c === '<') {
      operands.push({ t: 'str', v: lexer.parseValue() });
      continue;
    }
    if (c === '[') {
      operands.push({ t: 'arr', v: lexer.parseArray() });
      continue;
    }
    if (c === ']' || c === '>' || c === '{' || c === '}') {
      lexer.i += 1;
      continue;
    }
    const numberMatch = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(lexer.text.slice(lexer.i));
    if (numberMatch) {
      lexer.i += numberMatch[0].length;
      operands.push({ t: 'num', v: Number.parseFloat(numberMatch[0]) });
      continue;
    }
    const wordMatch = /^([A-Za-z'"*]+)/.exec(lexer.text.slice(lexer.i));
    if (wordMatch) {
      const op = wordMatch[1];
      lastOp = op;
      lexer.i += op.length;
      if (op === 'Tj') {
        const item = operands.pop();
        if (item && item.t === 'str' && Buffer.isBuffer(item.v)) {
          out += decodeFontString(currentFont, item.v);
        }
      } else if (op === 'TJ') {
        const item = operands.pop();
        if (item && item.t === 'arr') {
          for (const part of item.v) {
            if (Buffer.isBuffer(part)) out += decodeFontString(currentFont, part);
            else if (typeof part === 'number' && part <= -140) out += ' ';
          }
        }
      } else if (op === "'") {
        const item = operands.pop();
        if (item && item.t === 'str' && Buffer.isBuffer(item.v)) {
          out += decodeFontString(currentFont, item.v);
        }
        newline();
      } else if (op === '"') {
        const item = operands.pop();
        operands.pop();
        operands.pop();
        if (item && item.t === 'str' && Buffer.isBuffer(item.v)) {
          out += decodeFontString(currentFont, item.v);
        }
        newline();
      } else if (op === 'Tf') {
        operands.pop();
        const nameItem = operands.pop();
        currentFont = nameItem && nameItem.t === 'name' ? fonts.get(nameItem.v) ?? null : null;
      } else if (op === 'Td' || op === 'TD') {
        const dy = popValue();
        const dx = popValue();
        if (typeof dx === 'number' && typeof dy === 'number') {
          if (Math.abs(dy) > 0.5) newline();
          lastX = (lastX ?? 0) + dx;
          lastY = (lastY ?? 0) + dy;
        }
      } else if (op === 'Tm') {
        const y = popValue();
        const x = popValue();
        popValue();
        popValue();
        popValue();
        popValue();
        if (typeof x === 'number' && typeof y === 'number') {
          if (lastY === null || Math.abs(y - lastY) > 0.5) newline();
          lastX = x;
          lastY = y;
        }
      } else if (op === 'T*') {
        newline();
      } else if (op === 'BT') {
        /* keep the current text position: Word wraps every run in BT/ET */
      }
      operands.length = 0;
      continue;
    }
    lexer.i += 1;
  }
  return out;
}

function extractPdf(buffer) {
  const objects = scanPdfObjects(buffer);
  expandObjectStreams(objects);
  const pages = collectPages(objects);
  const warnings = [];
  let text = '';
  if (pages.length) {
    for (const page of pages) {
      text += `${extractPageText(objects, page)}\n`;
    }
  } else {
    for (const object of objects.values()) {
      const data = decodePdfStream(object);
      if (data) text += `${data.toString('latin1')}\n`;
    }
    if (text.trim()) warnings.push('未找到页面结构，已按原始流提取，文本顺序可能错乱');
  }
  const cleaned = cleanupText(text);
  if (!cleaned.trim()) {
    return {
      text: '',
      kind: 'pdf',
      pages: pages.length,
      warnings: [
        ...warnings,
        '未提取到文本层，可能是扫描件或加密 PDF，请改用 DOCX / TXT，或人工确认内容后再评估',
      ],
      status: 'no_text_layer',
    };
  }
  return { text: cleaned, kind: 'pdf', pages: pages.length, warnings, status: 'parsed' };
}

function cleanupText(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .trim();
}

/* ----------------------------------------------------------------- DOCX */

function extractDocx(buffer) {
  const entries = readZip(buffer);
  const document = entries.get('word/document.xml');
  if (!document) {
    return {
      text: '',
      kind: 'docx',
      pages: null,
      warnings: ['DOCX 中没有找到 word/document.xml，文件可能已损坏'],
      status: 'failed',
    };
  }
  const xml = document.toString('utf8');
  const text = docxXmlToText(xml);
  const headers = [...entries.keys()].filter((name) => /^word\/(header|footer)\d*\.xml$/.test(name));
  let extra = '';
  for (const name of headers) {
    extra += `${docxXmlToText(entries.get(name).toString('utf8'))}\n`;
  }
  const combined = `${text}\n${extra}`.trim();
  return {
    text: cleanupText(combined),
    kind: 'docx',
    pages: null,
    warnings: [],
    status: combined ? 'parsed' : 'empty',
  };
}

function docxXmlToText(xml) {
  return decodeEntities(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g, '$1')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function readZip(buffer) {
  const entries = new Map();
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('不是有效的 ZIP/DOCX 文件');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    try {
      if (method === 0) entries.set(name, Buffer.from(data));
      else if (method === 8) entries.set(name, inflateRawSync(data));
    } catch {
      /* skip unreadable entry */
    }
  }
  return entries;
}
