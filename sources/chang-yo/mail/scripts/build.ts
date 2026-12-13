import { build as buildClient } from 'vite';
import { build as buildNode } from 'esbuild';
import { writeFile } from 'node:fs/promises';

await buildClient();
await buildNode({
  entryPoints: ['src/server/index.ts'],
  outfile: 'miniapp/node/app.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  // Escape multiline protocol strings; their significant whitespace must survive Git checks.
  supported: { 'template-literal': false },
  legalComments: 'none', // Full dependency notices are emitted by package.ts.
  drop: ['console'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
// Keep the official lifecycle export readable while minifying the bundled implementation.
await writeFile('miniapp/node/server.mjs', "export { start } from './app.mjs';\n");
console.log('邮箱 Mini App 已构建，运行时无需安装依赖');
