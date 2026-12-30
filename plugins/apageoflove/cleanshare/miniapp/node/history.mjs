import { isUtf8 } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { opaquePng } from './png.mjs';

const MiB = 1024 * 1024;
const limit = { text: 4 * MiB, image: 50 * MiB };
const mime = { text: 'text/plain;charset=utf-8', image: 'image/png' };
const filename = /^cs-([0-9]{13})-([a-f0-9]{32})-([a-f0-9]{64})\.(txt|png)$/;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validateRequest(req, listen) {
  const host = `${listen.host}:${listen.port}`;
  const headers = req.headers;
  if (listen.host !== '127.0.0.1' || req.headersDistinct.host?.length !== 1 || headers.host !== host ||
      headers['x-cleanshare'] !== '1' ||
      ((req.method !== 'GET' || headers.origin !== undefined) && headers.origin !== `http://${host}`) ||
      (headers['sec-fetch-site'] !== undefined && headers['sec-fetch-site'] !== 'same-origin')) {
    throw new RequestError(403, '请求来源无效');
  }
  const route = /^\/history(?:\/([a-f0-9]{32}))?$/.exec(req.url);
  if (!route) throw new RequestError(404, '历史地址无效');
  if (!['GET', 'DELETE'].includes(req.method) && !(req.method === 'POST' && !route[1])) {
    throw new RequestError(405, '请求方法无效');
  }
  if (['content-encoding', 'content-range', 'content-disposition', 'range'].some(key => headers[key] !== undefined) ||
      req.headersDistinct['content-type']?.length > 1 ||
      (req.method !== 'POST' && (headers['content-type'] !== undefined || headers['transfer-encoding'] !== undefined ||
        Number(headers['content-length'] ?? 0)))) {
    throw new RequestError(400, '请求格式无效');
  }
  return route[1];
}

async function receive(req) {
  const type = req.headers['content-type'] ?? '';
  const kind = /^text\/plain;\s*charset=utf-8$/i.test(type) ? 'text' : /^image\/png$/i.test(type) ? 'image' : null;
  if (!kind) throw new RequestError(415, '仅支持 UTF-8 文本或 PNG 图片');
  const tooLarge = new RequestError(413, '副本超出大小限制');
  if (Number(req.headers['content-length']) > limit[kind]) throw tooLarge;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit[kind]) throw tooLarge;
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks, bytes);
  if (!bytes || (kind === 'text' ? !isUtf8(body) || body.includes(0) : !opaquePng(body))) {
    throw new RequestError(400, '副本内容无效');
  }
  return { kind, body };
}

// The Host owns the parent. Never fall back to the working directory or
// accept a link in place of either directory or an individual copy.
async function directory(parent) {
  if (typeof parent !== 'string' || !isAbsolute(parent) || !(await lstat(resolve(parent))).isDirectory()) throw new Error();
  const dir = join(parent, 'cleanshare-history-v1');
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error();
  return dir;
}

async function privateFile(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error();
  return stat;
}

// A partial write has no usable content checksum. Give its temporary name
// a separate checksum so crash recovery never sweeps arbitrary .tmp files.
function stagingName(id) {
  const stamp = createHash('sha256').update(`CleanShare staging v1 ${id}`).digest('hex');
  return `.cs-${id}-${stamp}.tmp`;
}

function sameFile(a, b) {
  return a && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeMs === b.ctimeMs && b.nlink === 1;
}

// The atomic filename carries the anonymous index. A request id is only
// compared against discovered records and never used to build a path.
async function records(dir, verified) {
  const result = [];
  const ids = new Set();
  for (const name of await readdir(dir)) {
    const staged = /^\.cs-([a-f0-9]{32})-/.exec(name);
    if (staged && stagingName(staged[1]) === name) {
      const path = join(dir, name);
      await privateFile(path);
      await unlink(path);
      continue;
    }
    const match = filename.exec(name);
    if (!match) continue;
    const [, time, id, digest, ext] = match;
    const path = join(dir, name);
    const stat = await privateFile(path);
    const bytes = stat.size;
    const kind = ext === 'txt' ? 'text' : 'image';
    if (!bytes || bytes > limit[kind] || ids.has(id)) throw new Error();
    ids.add(id);
    const entry = { id, kind, at: new Date(Number(time)).toISOString(), bytes };
    const record = { entry, path, digest, stat };
    // Never let a changed or corrupt record displace another on restart.
    if (!sameFile(verified.get(path), stat)) await readCopy(record);
    result.push(record);
  }
  verified.clear();
  for (const record of result) verified.set(record.path, record.stat);
  return result.sort((a, b) => b.entry.at.localeCompare(a.entry.at));
}

function checksum(entry, body) {
  return createHash('sha256').update(JSON.stringify(entry)).update(body).digest('hex');
}

async function readCopy({ entry, path, digest, stat }) {
  const file = await open(path, readFlags);
  try {
    if (!sameFile(stat, await file.stat())) throw new Error();
    const body = Buffer.allocUnsafe(entry.bytes);
    for (let offset = 0; offset < body.length;) {
      const { bytesRead } = await file.read(body, offset, body.length - offset);
      if (!bytesRead) throw new Error();
      offset += bytesRead;
    }
    if (checksum(entry, body) !== digest) throw new Error();
    return body;
  } finally {
    await file.close();
  }
}

async function remove(records) {
  for (const { path, stat } of records) {
    if (!sameFile(stat, await privateFile(path))) throw new Error();
    await unlink(path);
  }
}

function overflow(records) {
  let total = 0;
  for (const [i, { entry }] of records.entries()) {
    total += entry.bytes;
    if (i >= 30 || total > 256 * MiB) return records.splice(i).reverse();
  }
  return [];
}

async function save(dir, list, { kind, body }) {
  const id = randomBytes(16).toString('hex');
  const time = Math.max(Date.now(), list.length ? Date.parse(list[0].entry.at) + 1 : 0);
  const entry = { id, kind, at: new Date(time).toISOString(), bytes: body.length };
  const ext = kind === 'text' ? 'txt' : 'png';
  const path = join(dir, `cs-${time}-${id}-${checksum(entry, body)}.${ext}`);
  const temp = join(dir, stagingName(id));
  const expired = overflow([{ entry }, ...list]);
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(body);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  // Rename commits the new copy. Only then may old copies be removed. A
  // cleanup interruption cannot turn this into a failed save after eviction.
  // The next request must finish any pruning before accessing the history.
  await remove(expired).catch(() => {});
  return entry;
}

export function historyHandler({ listen, dataDir }, common) {
  const verified = new Map();
  let pending = Promise.resolve();
  async function handle(req, res) {
    function json(status, body) {
      res.writeHead(status, { ...common, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    }
    try {
      const id = validateRequest(req, listen);
      const copy = req.method === 'POST' ? await receive(req) : null;
      if (res.destroyed) return;
      const dir = await directory(dataDir);
      const list = await records(dir, verified);
      await remove(overflow(list));
      const record = id && list.find(item => item.entry.id === id);
      if (id && !record) throw new RequestError(404, '历史记录不存在');
      if (copy) return json(200, { entry: await save(dir, list, copy) });
      if (req.method === 'DELETE') {
        await remove(record ? [record] : list);
        return json(200, { ok: true });
      }
      if (!record) return json(200, { entries: list.map(item => item.entry) });
      const body = await readCopy(record);
      res.writeHead(200, { ...common, 'Content-Type': mime[record.entry.kind] }).end(body);
    } catch (error) {
      if (res.destroyed) return;
      if (!req.complete) res.setHeader('Connection', 'close');
      if (error instanceof RequestError) return json(error.status, { error: error.message });
      json(503, { error: '本机历史记录暂不可用' });
    }
  }
  return {
    request(req, res) {
      pending = pending.then(() => !res.destroyed && handle(req, res));
    },
    done: () => pending,
  };
}
