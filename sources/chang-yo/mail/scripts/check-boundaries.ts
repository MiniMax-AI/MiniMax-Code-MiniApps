import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

// Make the standalone boundary enforceable: shared contains data contracts; neither side imports the other.
const source = resolve('src');
for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
  const path = resolve(entry.parentPath, entry.name);
  const area = relative(source, path).split(sep)[0];
  const ast = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const check = (node: ts.Node) => {
    const specifier =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : undefined;
    if (specifier && ts.isStringLiteral(specifier)) {
      const name = specifier.text;
      if (name === 'electron') throw new Error(`${path}: Electron is not available in Mini App`);
      if (name.startsWith('.')) {
        const target = relative(source, resolve(dirname(path), name));
        const targetArea = target.split(sep)[0];
        if (
          target.startsWith('..') ||
          (area === 'shared' && targetArea !== 'shared') ||
          (area === 'client' && targetArea === 'server') ||
          (area === 'server' && targetArea === 'client')
        ) {
          throw new Error(`${path}: invalid dependency ${name}`);
        }
      }
    }
    ts.forEachChild(node, check);
  };
  check(ast);
}
console.log('源码边界通过：client / server 只共享 shared，未引用其他项目。');
