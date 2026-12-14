/**
 * 宿主 OAuth 租约客户端。
 *
 * MiniMax Code 桌面端在本地跑一个「租约代理」：拿到能力文件的一方连上它的命名管道
 * （Windows）或 unix socket，就能借到一枚**短期**访问令牌；刷新令牌始终留在宿主手里，
 * 不外泄、也不由本插件写回。协议见开源仓库 packages/oauth-lease-protocol（MIT）。
 *
 * 本模块只做三件事：找到代理、问它要令牌、把令牌交给调用方。
 * 令牌不落盘、不进日志、不进页面；能力文件只读不写。
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import net from 'node:net';

export const LEASE_PROTOCOL_VERSION = 1;
/** 宿主允许的最小有效期上限：5 分钟。 */
export const LEASE_MAX_MIN_VALIDITY_MS = 5 * 60 * 1000;
const LEASE_MAX_FRAME_BYTES = 64 * 1024;
const CAPABILITY_FILE = 'mcode-auth-lease-v1.cap';
const SOCKET_FILE = 'mcode-auth-lease-v1.sock';
const PIPE_PREFIX = '\\\\.\\pipe\\';
const CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/** 宿主的数据目录：环境变量优先，否则 ~/.minimax。 */
export function hostDataDir(env = process.env) {
  const raw = env.MINIMAX_DATA_DIR ?? env.MAVIS_DATA_DIR;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text ? resolve(text) : join(homedir(), '.minimax');
}

function trimTrailing(value, sep, root) {
  let end = value.length;
  while (end > root.length && value[end - 1] === sep) end -= 1;
  return value.slice(0, end);
}

/** 与宿主一致的目录规范化：Windows 下小写化，unix 下原样。 */
export function canonicalDir(dir, platform = process.platform) {
  if (platform === 'win32') {
    const normalized = win32.normalize(dir);
    return trimTrailing(normalized, win32.sep, win32.parse(normalized).root).toLowerCase();
  }
  const normalized = posix.normalize(dir);
  return trimTrailing(normalized, posix.sep, posix.parse(normalized).root);
}

/** 命名管道名：宿主用「小写化目录的 sha256 前 16 位」推导。 */
export function leasePipeName(dir, platform = process.platform) {
  const digest = createHash('sha256').update(canonicalDir(dir, platform)).digest('hex').slice(0, 16);
  return 'mcode-auth-lease-' + digest;
}

/**
 * 列出所有可能的租约代理端点：默认实例在前，隔离实例按目录修改时间从新到旧。
 * 找不到代理不是错误，返回空数组即可。
 */
export function discoverLeaseEndpoints({ dataDir = hostDataDir(), platform = process.platform } = {}) {
  const runDir = join(dataDir, 'run');
  const endpoints = [];
  const endpointOf = (dir) =>
    platform === 'win32'
      ? { transport: 'pipe', endpoint: PIPE_PREFIX + leasePipeName(dir, platform) }
      : { transport: 'unix', endpoint: join(dir, 'run') === runDir ? join(runDir, SOCKET_FILE) : join(dir, SOCKET_FILE) };

  endpoints.push({ kind: 'default', dir: dataDir, capabilityFile: join(runDir, CAPABILITY_FILE), ...endpointOf(dataDir) });

  try {
    const instances = readdirSync(runDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('mt-'))
      .map((entry) => {
        const dir = join(runDir, entry.name);
        let mtimeMs = 0;
        try {
          mtimeMs = statSync(dir).mtimeMs;
        } catch {
          mtimeMs = 0;
        }
        return { dir, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const instance of instances) {
      endpoints.push({
        kind: 'isolated',
        dir: instance.dir,
        capabilityFile: join(instance.dir, CAPABILITY_FILE),
        ...endpointOf(instance.dir),
      });
    }
  } catch {
    /* run 目录不存在：没有隔离实例，只剩默认端点 */
  }
  return endpoints;
}

export function encodeLeaseFrame(value) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8');
  if (payload.length === 0 || payload.length > LEASE_MAX_FRAME_BYTES) throw new Error('租约帧长度非法');
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(payload.length, 0);
  return Buffer.concat([prefix, payload]);
}

/** 解帧：4 字节大端长度前缀 + JSON。 */
export function decodeLeaseFrames(buffer) {
  const frames = [];
  let rest = buffer;
  while (rest.length >= 4) {
    const length = rest.readUInt32BE(0);
    if (length === 0 || length > LEASE_MAX_FRAME_BYTES) return { frames, rest: Buffer.alloc(0), invalid: true };
    if (rest.length < 4 + length) break;
    const payload = rest.subarray(4, 4 + length).toString('utf8');
    rest = rest.subarray(4 + length);
    try {
      frames.push(JSON.parse(payload));
    } catch {
      return { frames, rest: Buffer.alloc(0), invalid: true };
    }
  }
  return { frames, rest, invalid: false };
}

function readCapability(path) {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return CAPABILITY_PATTERN.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * 租约客户端。
 * @param {{dataDir?: string, platform?: string, timeoutMs?: number}} [options]
 */
export function createLeaseClient({
  dataDir = hostDataDir(),
  platform = process.platform,
  timeoutMs = 5000,
  // 连接口留成可注入的：测试里用假 socket 跑协议，不依赖真实命名管道
  connect = net.createConnection,
} = {}) {
  function request(endpoint, capability, body) {
    return new Promise((resolvePromise) => {
      let socket;
      try {
        socket = connect(endpoint);
      } catch (error) {
        resolvePromise({ ok: false, code: 'BROKER_UNAVAILABLE', detail: '租约代理连不上：' + (error?.message ?? error) });
        return;
      }
      const requestId = randomUUID();
      let buffer = Buffer.alloc(0);
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.destroy();
        } catch {
          /* 已经断了 */
        }
        resolvePromise(value);
      };
      const timer = setTimeout(
        () => finish({ ok: false, code: 'BROKER_UNAVAILABLE', detail: '租约代理响应超时' }),
        timeoutMs,
      );
      socket.on('error', (error) =>
        finish({ ok: false, code: 'BROKER_UNAVAILABLE', detail: '租约代理连不上：' + (error?.message ?? error) }),
      );
      socket.on('connect', () => {
        try {
          socket.write(encodeLeaseFrame({ version: LEASE_PROTOCOL_VERSION, requestId, capability, ...body }));
        } catch (error) {
          finish({ ok: false, code: 'BROKER_UNAVAILABLE', detail: '租约请求写不出去：' + (error?.message ?? error) });
        }
      });
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const decoded = decodeLeaseFrames(buffer);
        buffer = decoded.rest;
        if (decoded.invalid) {
          finish({ ok: false, code: 'PROTOCOL_MISMATCH', detail: '租约代理返回了看不懂的帧' });
          return;
        }
        for (const frame of decoded.frames) {
          if (!frame || frame.requestId !== requestId) continue;
          if (frame.ok === true) {
            finish({ ok: true, result: frame.result });
            return;
          }
          finish({
            ok: false,
            code: frame?.error?.code ?? 'PROTOCOL_MISMATCH',
            detail: frame?.error?.message ?? '租约代理拒绝了请求',
          });
          return;
        }
      });
    });
  }

  /** 依次尝试各端点；AUTH_REQUIRED 直接返回（宿主没登录，换端点也没用）。 */
  async function ask(method, body) {
    const endpoints = discoverLeaseEndpoints({ dataDir, platform });
    let last = { ok: false, code: 'BROKER_UNAVAILABLE', detail: '找不到宿主租约代理（宿主需要已登录并在运行）' };
    for (const endpoint of endpoints) {
      if (!existsSync(endpoint.capabilityFile)) continue;
      const capability = readCapability(endpoint.capabilityFile);
      if (!capability) continue;
      const response = await request(endpoint.endpoint, capability, body);
      if (response.ok) return { ...response, endpointKind: endpoint.kind };
      last = response;
      if (response.code === 'AUTH_REQUIRED') return response;
    }
    return last;
  }

  async function status() {
    const response = await ask('status', { method: 'status' });
    if (!response.ok) return response;
    return {
      ok: true,
      status: response.result?.status ?? 'unknown',
      generation: response.result?.generation ?? null,
      expiresAtMs: response.result?.expiresAtMs ?? null,
      endpointKind: response.endpointKind ?? null,
    };
  }

  async function lease({ minValidityMs = 60_000 } = {}) {
    const asked = Math.max(0, Math.min(LEASE_MAX_MIN_VALIDITY_MS, Math.trunc(Number(minValidityMs) || 60_000)));
    const response = await ask('lease', { method: 'lease', minValidityMs: asked });
    if (!response.ok) return response;
    const token = response.result?.accessToken;
    if (typeof token !== 'string' || token.length === 0) {
      return { ok: false, code: 'INVALID_REQUEST', detail: '租约代理没有给出访问令牌' };
    }
    return {
      ok: true,
      accessToken: token,
      expiresAtMs: response.result?.expiresAtMs ?? null,
      generation: response.result?.generation ?? null,
      audience: response.result?.audience ?? null,
      scopes: response.result?.scopes ?? null,
      endpointKind: response.endpointKind ?? null,
    };
  }

  return { status, lease, endpoints: () => discoverLeaseEndpoints({ dataDir, platform }) };
}
