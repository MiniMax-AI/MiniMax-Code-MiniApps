import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MD = /\.(md|markdown)$/i;

export function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

export function workspaceKeyFromPath(resolvedPath) {
  if (!resolvedPath) return '__default__';
  const abs = path.resolve(String(resolvedPath));
  const trimmed = abs.replace(/[\\/]+$/, '');
  const normalized = trimmed || abs;
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export async function resolveWorkspace(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { key: '__default__', root: null };
  const abs = path.resolve(text);
  const root = await fs.realpath(abs).catch(() => abs);
  return { key: workspaceKeyFromPath(root), root };
}

export async function sameTree(a, b) {
  if (!a || !b) return false;
  const { key: one } = await resolveWorkspace(a);
  const { key: two } = await resolveWorkspace(b);
  if (one === '__default__' || two === '__default__') return false;
  const sep = path.sep;
  const p1 = one === sep ? '' : one;
  const p2 = two === sep ? '' : two;
  return one === two || one.startsWith(p2 + sep) || two.startsWith(p1 + sep);
}

export async function listDirectory(requested) {
  if (!requested) return roots();
  const abs = path.resolve(String(requested));
  const real = await fs.realpath(abs).catch(() => null);
  if (!real) throw new Error('DIR_NOT_FOUND');
  const stat = await fs.stat(real);
  if (!stat.isDirectory()) throw new Error('NOT_A_DIRECTORY');
  const entries = await fs.readdir(real, { withFileTypes: true });
  const dirs = [];
  const mdFiles = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(real, entry.name);
    if (entry.isDirectory()) dirs.push({ name: entry.name, path: full });
    else if (entry.isFile() && MD.test(entry.name)) mdFiles.push({ name: entry.name, path: full });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  mdFiles.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return { dir: real, parent: path.dirname(real) === real ? null : path.dirname(real), dirs, files: mdFiles };
}

async function roots() {
  if (process.platform === 'win32') {
    const dirs = [];
    for (const letter of 'CDEFGHIJ'.split('')) {
      const root = letter + ':\\';
      try {
        await fs.access(root);
        dirs.push({ name: root, path: root });
      } catch {
        // drive is not mounted
      }
    }
    return { dir: '', parent: null, dirs, files: [] };
  }
  const home = os.homedir();
  return { dir: '', parent: null, dirs: [{ name: home, path: home }], files: [] };
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.minimax', 'vendor']);

export async function listWorkspaceMarkdown(root, limit = 400) {
  const real = await fs.realpath(path.resolve(String(root))).catch(() => null);
  if (!real) throw new Error('DIR_NOT_FOUND');
  const files = [];
  const walk = async (dir, depth) => {
    if (files.length >= limit || depth > 8) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= limit) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) await walk(full, depth + 1);
      } else if (entry.isFile() && MD.test(entry.name)) {
        files.push({
          name: entry.name,
          rel: path.relative(real, full).split(path.sep).join('/'),
          path: full,
        });
      }
    }
  };
  await walk(real, 0);
  files.sort((a, b) => a.rel.localeCompare(b.rel, 'en'));
  return { root: real, files };
}

export async function findWorkspaceMarkdown(root, query, limit = 20) {
  const listed = await listWorkspaceMarkdown(root, 400);
  const q = String(query ?? '').toLowerCase();
  if (!q) return { root: listed.root, matches: [], truncated: false };
  const byPath = listed.files.filter((file) => file.rel.toLowerCase().includes(q));
  if (byPath.length) {
    return {
      root: listed.root,
      matches: byPath.slice(0, limit).map((file) => ({ path: file.path, rel: file.rel })),
      truncated: byPath.length > limit,
    };
  }
  const matches = [];
  for (const file of listed.files) {
    const data = await fs.readFile(file.path, 'utf8').catch(() => null);
    if (!data || data.length > 512 * 1024) continue;
    const index = data.toLowerCase().indexOf(q);
    if (index < 0) continue;
    matches.push({ path: file.path, rel: file.rel, line: data.slice(0, index).split('\n').length });
    if (matches.length >= limit) break;
  }
  return { root: listed.root, matches, truncated: matches.length >= limit };
}
