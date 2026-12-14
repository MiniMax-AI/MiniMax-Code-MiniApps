import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { start } from '../miniapp/node/server.mjs';

export const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function freePort() {
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

/**
 * 起一个面板实例。home 给了就把面板指向那个 Bunny 家目录（测试用合成数据，不碰真库）。
 * 面板只读数据源，测试全程不写 Bunny 任何东西。
 */
export async function boot(options = {}) {
  const dataDir = options.dataDir || await fs.mkdtemp(path.join(os.tmpdir(), 'space-panel-'));
  await fs.mkdir(dataDir, { recursive: true });
  if (options.home) process.env.BUNNY_STATION_HOME = options.home;
  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'bunny-space-station',
    pluginRoot: pkgRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    logger: { info() {}, warn() {}, error() {} },
    agent: options.agent || null,
    session: options.session || null,
    tool: options.tool || null,
    capabilities: options.capabilities || null,
  };
  const handle = await start(context);
  return { dataDir, port, handle, context, controller };
}

/** 目录快照：文件清单 + mtime + SHA256，用来证明面板没有写入任何东西。 */
export async function snapshotDir(root) {
  const out = {};
  async function walk(dir, prefix) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      const stat = await fs.stat(full);
      if (entry.isDirectory()) {
        out[rel] = { kind: 'dir', mtimeMs: stat.mtimeMs, size: null, sha256: null };
        await walk(full, rel);
      } else if (entry.isFile()) {
        out[rel] = { kind: 'file', mtimeMs: stat.mtimeMs, size: stat.size, sha256: await sha256File(full) };
      } else {
        out[rel] = { kind: 'other', mtimeMs: stat.mtimeMs, size: stat.size, sha256: null };
      }
    }
  }
  await walk(root, '');
  return out;
}

export async function sha256File(file) {
  const buf = await fs.readFile(file);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function request(port, method, p, body, headers = {}) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    let req = null;
    const finish = (result) => { clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => {
      if (req) req.destroy();
      resolve({ status: 'TIMEOUT', headers: null, body: null, text: '' });
    }, 10000);
    try {
      const base = payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {};
      req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...base, ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          finish({ status: res.statusCode, headers: res.headers, body: json, text });
        });
      });
    } catch (error) {
      finish({ status: 'ERR', headers: null, body: null, text: error.message });
      return;
    }
    req.on('error', (error) => finish({ status: 'ERR', headers: null, body: null, text: error.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

export const get = (port, p) => request(port, 'GET', p);
/** 面板自己的 POST 都带请求标记；要看守卫拦不拦，就显式传 {}。 */
export const post = (port, p, body, headers = { 'x-station-request': '1' }) => request(port, 'POST', p, body, headers);
