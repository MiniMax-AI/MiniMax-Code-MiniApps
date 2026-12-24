// 全项目文件清单：供命令面板与「最近文件」跳转使用（只读、不跟随符号链接、带上限）。
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** 全局搜索与文件索引默认跳过的依赖与构建目录。 */
export const SEARCH_IGNORED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', '.venv', 'venv', '__pycache__',
  '.idea', '.next', '.nuxt', '.turbo', 'dist', 'build', 'coverage', 'target', '.gradle',
]);

/**
 * 列出项目根目录内的全部文件（相对路径，按路径排序）。
 * @param {string} root 项目根目录（realpath）
 * @param {{ includeHidden?: boolean, limit?: number }} [options] 选项
 * @returns {Promise<{ files: { path: string, name: string }[], truncated: boolean }>} 文件清单
 */
export async function listProjectFiles(root, options) {
  const includeHidden = !!(options && options.includeHidden);
  const limit = Number.isInteger(options && options.limit) && options.limit > 0 ? options.limit : 5000;
  /** @type {{ path: string, name: string }[]} */
  const files = [];
  let truncated = false;
  const queue = [{ abs: root, rel: '' }];

  while (queue.length > 0) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of dirents) {
      if (ent.name === '.DS_Store') continue;
      if (!includeHidden && ent.name.startsWith('.')) continue;
      if (ent.isSymbolicLink()) continue;
      const childRel = current.rel ? `${current.rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (SEARCH_IGNORED_DIRS.has(ent.name)) continue;
        queue.push({ abs: join(current.abs, ent.name), rel: childRel });
        continue;
      }
      if (!ent.isFile()) continue;
      if (files.length >= limit) {
        truncated = true;
        break;
      }
      files.push({ path: childRel, name: ent.name });
    }
    if (truncated) break;
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated };
}
