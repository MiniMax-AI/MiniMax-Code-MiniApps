// @ts-check
// The picture as PNG, for the Agent. BLACKICE draws the SVG in its own browser; a Mini App has none, so the few
// shapes analysis-picture.mjs uses are written as a PDF and drawn by the PDFium that already reads sources here.
import { renderPdfPage } from './pdf-documents.mjs';

const PAGE = 1200, MAX_PAGES = 3;
// PDF's built-in fonts hold Latin letters only. Common signs outside them are written out.
const CP1252 = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ';
const SIGNS = { '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≠': '!=', '≈': '~', '−': '-', '‐': '-', '‑': '-', '\u2009': ' ', '\u202f': ' ', '✓': 'x' };

/** One byte per letter; a letter the font lacks becomes a dot. */
function encode(value) {
  let bytes = '', hidden = 0;
  for (const letter of value.normalize('NFC')) {
    const code = letter.codePointAt(0) ?? 0, special = CP1252.indexOf(letter);
    if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff)) bytes += letter;
    else if (special >= 0 && code) bytes += String.fromCharCode(0x80 + special);
    else if (SIGNS[letter]) bytes += SIGNS[letter];
    else { bytes += '\x95'; hidden += 1; }
  }
  return { bytes: bytes.replace(/[\\()]/g, '\\$&'), hidden };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const colour = hex => [1, 3, 5].map(at => (parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(3)).join(' ');

/** @param {{ svg: string, width: number, height: number }} picture */
export async function picturePng({ svg, width, height }, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
  const drawn = [], lines = [];
  let hidden = 0;
  for (const [, tag, given, inner = ''] of svg.matchAll(/<(rect|path|text) ([^>]*?)\/?>(?:([^<]*)<\/text>)?/g)) {
    const at = Object.fromEntries([...given.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
    if (tag === 'text') {
      const text = encode(inner.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name])), size = Number(at['font-size']);
      hidden += text.hidden;
      lines.push({ top: Number(at.y) - size, bottom: Number(at.y) + 4 });
      drawn.push(`BT ${colour(at.fill)} rg /${Number(at['font-weight']) >= 600 ? 'F2' : 'F1'} ${size} Tf 1 0 0 -1 ${at.x} ${at.y} Tm (${text.bytes}) Tj ET`);
    } else if (tag === 'rect') {
      drawn.push(`${colour(at.fill)} rg ${at.stroke ? colour(at.stroke) + ' RG 1 w ' : ''}${at.x ?? 0} ${at.y ?? 0} ${at.width} ${at.height} re ${at.stroke ? 'B' : 'f'}`);
    } else {
      const n = (at.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      drawn.push(at.stroke
        ? `${colour(at.stroke)} RG ${at['stroke-width']} w [${at['stroke-dasharray'] ?? ''}] 0 d ${n[0]} ${n[1]} m ${n.slice(2).join(' ')} c S [] 0 d`
        : `${colour(at.fill)} rg ${n[0]} ${n[1]} m ${n[0] + n[2]} ${n[1] + n[3]} l ${n[0] + n[2] + n[4]} ${n[1] + n[3] + n[5]} l h f`);
    }
  }
  // A tall picture is cut between lines of text, so each piece stays large enough to read.
  const pages = [];
  for (let top = 0; top < height && pages.length < MAX_PAGES;) {
    const limit = top + PAGE;
    const cut = height <= limit ? height : Math.min(limit, ...lines.filter(line => line.top > top && line.top < limit && line.bottom > limit).map(line => line.top));
    pages.push([top, cut]);
    top = cut;
  }
  const bytes = pdf(`1 0 0 -1 0 ${height} cm\n${drawn.join('\n')}`, pages.map(([top, bottom]) => `0 ${height - bottom} ${width} ${height - top}`));
  const images = [];
  for (let page = 1; page <= pages.length; page += 1) images.push(Buffer.from((await renderPdfPage(bytes, { page, signal })).bytes).toString('base64'));
  return { images, hidden, cut: pages[pages.length - 1][1] < height };
}

function pdf(content, boxes) {
  const font = name => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${boxes.length} /Kids [${boxes.map((_, index) => `${6 + index} 0 R`).join(' ')}] >>`,
    font('Helvetica'), font('Helvetica-Bold'),
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...boxes.map(box => `<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 5 0 R >>`),
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
