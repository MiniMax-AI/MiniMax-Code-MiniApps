// 文档预览解析：DOCX（OOXML）只读提取段落与表格，输出转成 HTML 片段。
import { inflateRawSync } from 'node:zlib';

/* 修改备注：2026-12-24，Mavis，
   限制单个 ZIP 条目解压后的最大字节数，防止高压缩比 ZIP 造成内存放大 */
const MAX_ENTRY_OUTPUT_BYTES = 32 * 1024 * 1024;

/**
 * 把 DOCX 字节里的 word/document.xml 解析为转义后的 HTML 片段。
 * 仅提取 w:p / w:t / w:tbl / w:tr / w:tc / w:br / w:tab，忽略版式与图片。
 * @param {Buffer} buffer DOCX 文件字节
 * @returns {string} HTML 片段
 */
export function parseDocx(buffer) {
  const xml = extractZipEntry(buffer, 'word/document.xml');
  if (!xml) throw Object.assign(new Error('missing document.xml'), { code: 'invalid_docx' });
  return documentXmlToHtml(xml);
}

/**
 * 从 ZIP 中按路径取出一个条目（支持 store 与 deflate）。
 * @param {Buffer} buffer ZIP 字节
 * @param {string} wanted 目标条目名
 * @returns {string|null} UTF-8 文本
 */
function extractZipEntry(buffer, wanted) {
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd === null) return null;
  const view = buffer;
  const total = view.readUInt16LE(eocd + 10);
  let offset = view.readUInt32LE(eocd + 16);
  for (let i = 0; i < total; i += 1) {
    if (offset + 46 > view.length || view.readUInt32LE(offset) !== 0x02014b50) return null;
    const method = view.readUInt16LE(offset + 10);
    const compressedSize = view.readUInt32LE(offset + 20);
    const nameLength = view.readUInt16LE(offset + 28);
    const extraLength = view.readUInt16LE(offset + 30);
    const commentLength = view.readUInt16LE(offset + 32);
    const localOffset = view.readUInt32LE(offset + 42);
    const name = view.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (name === wanted) {
      if (localOffset + 30 > view.length || view.readUInt32LE(localOffset) !== 0x04034b50) return null;
      const localNameLength = view.readUInt16LE(localOffset + 26);
      const localExtraLength = view.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = view.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return compressed.toString('utf8');
      /* 修改备注：2026-12-24，Mavis，解压时传入 maxOutputLength，超限时按无效 DOCX 处理 */
      if (method === 8) {
        try {
          return inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_OUTPUT_BYTES }).toString('utf8');
        } catch (error) {
          if (error && error.code === 'ERR_BUFFER_TOO_LARGE') {
            throw Object.assign(new Error('zip entry too large'), { code: 'invalid_docx' });
          }
          throw error;
        }
      }
      throw Object.assign(new Error(`unsupported zip method ${method}`), { code: 'invalid_docx' });
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

/**
 * 从尾部向前找 ZIP 结束记录（EOCD）。
 * EOCD 固定 22 字节且注释最长 65535 字节，因此只需在文件最后 64KB + 22 字节范围内从后向前扫描。
 * @param {Buffer} view ZIP 字节
 * @returns {number|null} EOCD 偏移
 */
function findEndOfCentralDirectory(view) {
  /* 修改备注：2026-12-24，Mavis，
     修复大文件 DOCX 解析：原先从 Math.min(view.length - 22, 65535) 起向前扫只覆盖文件前 64KB，
     超过约 64KB 的合法 .docx 会找不到 EOCD 而报 invalid_docx；改为从尾部向前扫最后 64KB */
  if (view.length < 22) return null;
  const last = view.length - 22;
  const first = Math.max(0, last - 65535);
  for (let i = last; i >= first; i -= 1) {
    if (view.readUInt32LE(i) === 0x06054b50) return i;
  }
  return null;
}

/**
 * 把 document.xml 转成安全的 HTML 片段。
 * @param {string} xml OOXML 主文档 XML
 * @returns {string} HTML 片段
 */
function documentXmlToHtml(xml) {
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const parts = [];
  const blockRe = /<w:(p|tbl)\b[^>]*(?:\/>|>([\s\S]*?)<\/w:\1>)/g;
  let match;
  while ((match = blockRe.exec(body)) !== null) {
    const kind = match[1];
    const inner = match[2] || '';
    parts.push(kind === 'tbl' ? tableToHtml(inner) : paragraphToHtml(inner));
  }
  return parts.join('');
}

/**
 * @param {string} inner 段落内部 XML
 * @returns {string} HTML
 */
function paragraphToHtml(inner) {
  const text = inlineToText(inner);
  return text ? `<p>${text}</p>` : '<p><br/></p>';
}

/**
 * @param {string} inner 表格内部 XML
 * @returns {string} HTML
 */
function tableToHtml(inner) {
  const rows = [];
  const rowRe = /<w:tr\b[^>]*(?:\/>|>([\s\S]*?)<\/w:tr>)/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(inner)) !== null) {
    const cells = [];
    const cellRe = /<w:tc\b[^>]*(?:\/>|>([\s\S]*?)<\/w:tc>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[1] || '')) !== null) {
      cells.push(`<td>${inlineToText(cellMatch[1] || '')}</td>`);
    }
    rows.push(`<tr>${cells.join('')}</tr>`);
  }
  return `<table>${rows.join('')}</table>`;
}

/**
 * 把段落里的文本节点、换行、制表符转成转义后的纯文本。
 * @param {string} inner 段落内部 XML
 * @returns {string} 转义后的文本
 */
function inlineToText(inner) {
  let out = '';
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:br\b[^>]*\/>|<w:tab\b[^>]*\/>/g;
  let match;
  while ((match = tokenRe.exec(inner)) !== null) {
    if (match[1] !== undefined) out += escapeHtml(decodeXmlEntities(match[1]));
    else if (/<w:br/.test(match[0])) out += '<br/>';
    else out += '&nbsp;&nbsp;&nbsp;&nbsp;';
  }
  return out;
}

/**
 * 还原 XML 文本节点里的预定义实体与数字字符引用。
 * @param {string} text XML 文本
 * @returns {string} 解码后的文本
 */
function decodeXmlEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * @param {string} text 原文
 * @returns {string} HTML 转义文本
 */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
