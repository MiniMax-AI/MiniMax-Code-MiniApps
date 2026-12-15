import { createHash } from 'node:crypto';

export function toLf(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

export function detectEol(raw) {
  const text = String(raw ?? '');
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const bareLf = (text.match(/\n/g) ?? []).length - crlf;
  return crlf > bareLf ? '\r\n' : '\n';
}

export function restoreEol(text, eol) {
  const lf = toLf(text);
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
}

export function hashBlock(markdown) {
  return createHash('sha256').update(toLf(markdown).trimEnd(), 'utf8').digest('hex').slice(0, 12);
}

export function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

const FRONTMATTER = /^---\n([\s\S]*?\n)---(?:\n|$)/;

export function splitFrontmatter(lfText) {
  const match = FRONTMATTER.exec(toLf(lfText));
  if (!match) return { frontmatter: '', body: toLf(lfText) };
  return { frontmatter: match[0], body: toLf(lfText).slice(match[0].length) };
}

export function joinFrontmatter(frontmatter, body) {
  return frontmatter ? frontmatter + body : body;
}
