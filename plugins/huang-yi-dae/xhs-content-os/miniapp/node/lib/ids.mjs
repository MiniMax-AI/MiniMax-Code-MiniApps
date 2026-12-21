import { readdir } from 'node:fs/promises';

export const ITEM_ID_RE = /^XHS-\d{8}-\d{3}$/;
export const ITEM_FILE_RE = /^XHS-\d{8}-\d{3}_.+\.md$/;
export const MATERIAL_ID_RE = /^MAT-\d{8}-\d{3}$/;
export const MATERIAL_FILE_RE = /^MAT-\d{8}-\d{3}_.+\.md$/;
export const SKILL_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const MATERIAL_CONTENT_LIMIT = 1_000_000;
export const MATERIAL_FILENAME_LIMIT = 120;

export function beijingDate(now = new Date()) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function nextSequentialId(root, prefix, date) {
  const stamp = date.replaceAll('-', '');
  const idFileRe = new RegExp(`^${prefix}-${stamp}-(\\d{3})_.+\\.md$`);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') entries = [];
    else throw error;
  }
  let maxSequence = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(idFileRe);
    if (match) maxSequence = Math.max(maxSequence, Number(match[1]));
  }
  if (maxSequence >= 999) throw new Error('id_sequence_exhausted');
  return `${prefix}-${stamp}-${String(maxSequence + 1).padStart(3, '0')}`;
}

export function sanitizeFileName(value) {
  const fallback = '未命名素材';
  let name = String(value ?? '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name) name = fallback;
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  const maxLength = Math.max(1, MATERIAL_FILENAME_LIMIT - 'MAT-00000000-000_'.length - '.md'.length);
  if (name.length > maxLength) {
    let truncated = '';
    for (const character of name) {
      if ((truncated + character).length > maxLength) break;
      truncated += character;
    }
    name = truncated.replace(/[. ]+$/g, '');
  }
  return name || fallback;
}
