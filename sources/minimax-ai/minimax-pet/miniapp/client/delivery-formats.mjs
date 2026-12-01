const rasterTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'], ['gif', 'image/gif'],
]);
const textTypes = new Set([
  'txt', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'toml', 'sql', 'js', 'mjs',
  'cjs', 'ts', 'tsx', 'jsx', 'py', 'ps1', 'sh', 'java', 'html', 'css', 'log',
]);

export function deliveryFormat(path) {
  const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1].toLowerCase();
  const mime = rasterTypes.get(extension);
  if (mime) return { kind: 'image', mime };
  if (['md', 'markdown'].includes(extension)) return { kind: 'markdown', mime: 'text/plain; charset=utf-8' };
  if (textTypes.has(extension)) return { kind: 'text', mime: 'text/plain; charset=utf-8' };
  return null;
}
