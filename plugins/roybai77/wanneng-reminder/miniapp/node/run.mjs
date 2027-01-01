// 万能提醒 — 独立启动器（脱离 MiniMax Code 宿主运行 server.mjs）
// 用法：node run.mjs
//   HOST / PORT              监听地址与端口（默认 127.0.0.1:8787）
//   WANNENG_PLUGIN_ROOT      插件根目录（默认按本文件位置推导：<pluginRoot>/miniapp/node/run.mjs）
//   WANNENG_DATA_DIR         数据目录（默认由 <LOCALAPPDATA>/万能提醒/data-root.txt 或系统默认目录决定）
//   WANNENG_API_TOKEN        访问令牌（设了则 /api 与 /mcp 需要带 token）
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// server.mjs 内部用 join(pluginRoot, 'miniapp', 'client') 找静态资源，
// 本文件在 <pluginRoot>/miniapp/node/，所以插件根是本目录的上两级。
const pluginRoot = process.env.WANNENG_PLUGIN_ROOT || resolve(here, '..', '..');

// .env 加载：Node 20.12+ 内置 process.loadEnvFile，零依赖。
// 放在动态 import server.mjs 之前，保证 WANNENG_API_TOKEN 等在 server.mjs 求值前就位。
for (const envFile of [resolve(here, '.env'), resolve(pluginRoot, '.env')]) {
  if (!existsSync(envFile)) continue;
  try {
    process.loadEnvFile(envFile);
  } catch {
    /* .env 解析失败不阻断启动 */
  }
}

const { start } = await import('./server.mjs');

const logger = {
  info: (m, meta) => console.log(`[info] ${m}${meta ? ' ' + JSON.stringify(meta) : ''}`),
  warn: (m, meta) => console.warn(`[warn] ${m}${meta ? ' ' + JSON.stringify(meta) : ''}`),
  error: (m, meta) => console.error(`[error] ${m}${meta ? ' ' + JSON.stringify(meta) : ''}`),
};

const abort = new AbortController();
const ctx = {
  pluginRoot,
  listen: {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8787),
  },
  logger,
  signal: abort.signal,
};

const handle = await start(ctx);
const port = handle?.port ?? ctx.listen.port;
console.log(`万能提醒已启动: http://${ctx.listen.host}:${port}/dashboard`);

const stop = async () => {
  await handle.dispose();
  process.exit(0);
};
process.on('SIGINT', () => abort.abort());
process.on('SIGTERM', () => abort.abort());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
