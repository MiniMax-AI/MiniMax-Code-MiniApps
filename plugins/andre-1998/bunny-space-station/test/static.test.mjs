// 页面要能真的打开：index.html 引到的每个模块，运行时都得发得出去。
// 漏一个模块，浏览器的 import 就 404，整个模块图加载失败 —— 页面直接空白，而且没有任何报错提示。
// 这条线守的就是那次真踩到的坑：加了 ask.js 却忘了加进静态文件白名单。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { boot, get, pkgRoot } from './helpers.mjs';

const CLIENT_DIR = path.join(pkgRoot, 'miniapp', 'client');

/** 从一段源码里找出它 import 的本地模块（相对路径且带扩展名）。 */
function localImports(source) {
  const out = new Set();
  const pattern = /(?:^|\n)\s*import\s+(?:[^'"]*?from\s*)?['"](\.[^'"]+)['"]/g;
  let match = pattern.exec(source);
  while (match) {
    out.add(match[1]);
    match = pattern.exec(source);
  }
  return out;
}

/** 从 index.html 一路把 import 图走完。 */
async function clientGraph() {
  const html = await fs.readFile(path.join(CLIENT_DIR, 'index.html'), 'utf8');
  const entry = /<script[^>]+src="\.\/([^"]+)"/.exec(html);
  assert.ok(entry, 'index.html 里得有入口脚本');
  const files = new Set([entry[1]]);
  const queue = [entry[1]];
  while (queue.length) {
    const current = queue.shift();
    const source = await fs.readFile(path.join(CLIENT_DIR, current), 'utf8');
    for (const spec of localImports(source)) {
      const name = spec.replace(/^\.\//, '');
      if (files.has(name)) continue;
      files.add(name);
      queue.push(name);
    }
  }
  return files;
}

test('静态文件：页面引到的每个模块都发得出去，缺一个就是空白页', async () => {
  const panel = await boot();
  try {
    const files = await clientGraph();
    assert.ok(files.size >= 4, 'import 图至少要有几个模块，实际 ' + files.size);
    for (const name of files) {
      const res = await get(panel.port, '/' + name);
      assert.equal(res.status, 200, `/${name} 应该发得出去，实际 ${res.status}`);
      assert.ok(res.text.length > 0, `/${name} 发的是空文件`);
    }
    const html = await get(panel.port, '/dashboard');
    assert.equal(html.status, 200, '页面本身要打得开');
    assert.ok(html.text.includes('app.js'), '页面里得有入口脚本');
  } finally {
    await panel.handle.dispose();
  }
});

test('静态文件：没登记的模块发不出去（404），别默默吞掉', async () => {
  const panel = await boot();
  try {
    const res = await get(panel.port, '/not-a-real-file.js');
    assert.equal(res.status, 404, '没登记的路径就该是 404');
  } finally {
    await panel.handle.dispose();
  }
});
