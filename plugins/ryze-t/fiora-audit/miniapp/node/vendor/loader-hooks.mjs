// 把 circle-ir 对裸模块名（web-tree-sitter、yaml）的引用重定向到同级的 vendor 目录。
// Mini App 的产物目录不允许出现 node_modules，所以依赖平铺在 vendor/ 下，由这里做名字映射。
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
const root = fileURLToPath(new URL('.', import.meta.url));
const MAP = { 'web-tree-sitter': 'web-tree-sitter', yaml: 'yaml' };

// 读取包的 exports，把裸模块名解析成具体文件路径。
async function entryOf(pkg) {
  const manifest = JSON.parse(await readFile(join(root, pkg, 'package.json'), 'utf8'));
  const exp = manifest.exports?.['.'];
  const cond = exp?.import ?? exp?.node?.import ?? exp?.default ?? exp;
  const target = typeof cond === 'string' ? cond : cond?.default ?? cond?.import;
  return target ? pathToFileURL(join(root, pkg, target)).href : pathToFileURL(join(root, pkg, manifest.main ?? 'index.js')).href;
}
const resolved = new Map();
export async function resolve(specifier, context, next) {
  if (MAP[specifier] && (context.parentURL ?? '').includes('/vendor/circle-ir/')) {
    if (!resolved.has(specifier)) resolved.set(specifier, await entryOf(MAP[specifier]));
    return { url: resolved.get(specifier), shortCircuit: true };
  }
  return next(specifier, context);
}
