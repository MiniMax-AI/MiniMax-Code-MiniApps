// @ts-check
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createUsbStreamer, UsbStreamError } from './usb-stream.mjs';

const XCRUN = '/usr/bin/xcrun';
const SIPS = '/usr/bin/sips';
const IS_MAC = process.platform === 'darwin';
const INTERVAL_MIN = 500;
const INTERVAL_MAX = 10000;
const DEFAULT_STATE = Object.freeze({ selectedId: null, autoRefresh: true, intervalMs: 1000 });
const PAGE_ROUTES = new Set(['/', '/dashboard']);
const STATIC_ROUTES = {
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};
const DEVICE_ID_RE = /^[ps]:[A-Za-z0-9-]{1,64}$/;
const BODY_LIMIT = 16 * 1024;
const FRAME_FRESH_MS = 350;

/**
 * @param {any} context
 */
export async function start(context) {
  const dataDir = context.dataDir;
  const tmpDir = join(dataDir, 'tmp');
  const stateFile = join(dataDir, 'state.json');
  const children = new Set();
  const tmpFiles = new Set();

  await mkdir(tmpDir, { recursive: true });
  await removeStaleTmp(tmpDir);
  const usbStreamer = createUsbStreamer({ pluginRoot: context.pluginRoot, tmpDir });

  let state = await loadState(stateFile);
  let writeChain = Promise.resolve();

  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const pageHtml = await readFile(join(clientRoot, 'index.html'));
  const staticAssets = {};
  for (const route of Object.keys(STATIC_ROUTES)) {
    staticAssets[route] = await readFile(join(clientRoot, STATIC_ROUTES[route].file));
  }

  let snapshot = null;
  let snapshotPromise = null;
  const frames = new Map();
  const framesInFlight = new Map();
  const bootsInFlight = new Map();
  let disposed = false;

  function commitState(patch) {
    const next = {
      selectedId: state.selectedId,
      autoRefresh: state.autoRefresh,
      intervalMs: state.intervalMs,
      ...patch,
    };
    writeChain = writeChain.catch(() => undefined).then(async () => {
      const tmp = stateFile + '.' + process.pid + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
      await rename(tmp, stateFile);
      state = next;
    });
    return writeChain;
  }

  async function scanDevices() {
    const scannedAt = Date.now();
    if (!IS_MAC) {
      return {
        scannedAt,
        devices: [],
        sources: {
          simulators: { ok: false, message: '仅支持在 macOS 上读取 iPhone 模拟器' },
          physical: { ok: false, message: '仅支持在 macOS 上读取 iPhone 真机' },
        },
      };
    }
    const [simResult, devResult] = await Promise.all([
      runCommand(children, XCRUN, ['simctl', 'list', 'devices', '--json'], { timeoutMs: 8000, maxBytes: 4 * 1024 * 1024 }),
      runCommand(children, XCRUN, ['devicectl', 'list', 'devices', '--omit-deprecated-fields-in-json', '--json-output', '-'], { timeoutMs: 14000, maxBytes: 4 * 1024 * 1024 }),
    ]);

    const devices = [];
    const sources = { simulators: { ok: true }, physical: { ok: true } };

    if (simResult.code === 0 && !simResult.timedOut) {
      try {
        devices.push(...parseSimulators(simResult.stdout));
      } catch {
        sources.simulators = { ok: false, message: '模拟器列表格式无法识别' };
      }
    } else {
      sources.simulators = { ok: false, message: scanErrorMessage(simResult, '模拟器列表') };
    }

    if (devResult.code === 0 && !devResult.timedOut) {
      try {
        devices.push(...parsePhysical(devResult.stdout));
      } catch {
        sources.physical = { ok: false, message: '真机列表格式无法识别' };
      }
    } else {
      sources.physical = { ok: false, message: scanErrorMessage(devResult, '真机列表') };
    }

    const order = { physConnected: 0, simBooted: 1, physOffline: 2, simIdle: 3 };
    devices.sort((a, b) => {
      const diff = order[groupOrder(a)] - order[groupOrder(b)];
      if (diff !== 0) return diff;
      return String(a.name).localeCompare(String(b.name), 'zh-CN');
    });

    const viewable = new Set(devices.filter((d) => d.viewable).map((d) => d.id));
    for (const key of [...frames.keys()]) {
      if (!viewable.has(key)) frames.delete(key);
    }

    return { scannedAt, devices, sources };
  }

  async function getDevices(options) {
    const opts = options || {};
    const maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : 2000;
    if (opts.force) {
      if (snapshotPromise) {
        try { await snapshotPromise; } catch { /* ignore */ }
      }
      snapshot = null;
    }
    if (snapshot && Date.now() - snapshot.scannedAt <= maxAgeMs) return snapshot;
    if (snapshotPromise) return snapshotPromise;
    snapshotPromise = scanDevices()
      .then((fresh) => {
        snapshot = fresh;
        return fresh;
      })
      .finally(() => {
        snapshotPromise = null;
      });
    return snapshotPromise;
  }

  function buildOverview(snap) {
    const connected = snap.devices.filter((d) => d.viewable);
    let activeId = null;
    if (state.selectedId && connected.some((d) => d.id === state.selectedId)) activeId = state.selectedId;
    else if (connected.length > 0) activeId = connected[0].id;
    return {
      state: {
        selectedId: state.selectedId,
        activeId,
        autoRefresh: state.autoRefresh,
        intervalMs: state.intervalMs,
      },
      devices: snap.devices,
      sources: snap.sources,
      scannedAt: snap.scannedAt,
    };
  }

  async function handleFrame(deviceId, response) {
    if (!DEVICE_ID_RE.test(deviceId)) {
      sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      return;
    }
    const snap = await getDevices({ maxAgeMs: 2000 });
    const device = snap.devices.find((d) => d.id === deviceId);
    if (!device) {
      sendJson(response, 404, errorPayload('device_not_found', '设备已移除或不存在，请重新选择设备'));
      return;
    }
    if (!device.viewable) {
      const isSim = device.kind === 'simulator';
      sendJson(response, 409, errorPayload(
        isSim ? 'device_not_booted' : 'device_disconnected',
        isSim ? '模拟器尚未启动，请先启动模拟器' : '真机未连接，请检查数据线连接',
      ));
      return;
    }
    try {
      const frame = await getFrame(device);
      send(response, 200, frame.buffer, frame.contentType, {
        'x-captured-at': String(frame.capturedAt),
        'x-capture-ms': String(frame.elapsedMs),
        'x-screen-width': String(frame.width || 0),
        'x-screen-height': String(frame.height || 0),
      });
    } catch (err) {
      if (err instanceof FrameError) {
        sendJson(response, 502, { error: { code: err.code, message: err.message, detail: err.detail || '' } });
      } else {
        context.logger?.warn?.('miniapp.capture.error', { code: 'capture_failed' });
        sendJson(response, 502, errorPayload('capture_failed', '截屏失败，请稍后重试'));
      }
    }
  }

  async function handleStream(deviceId, response) {
    if (!DEVICE_ID_RE.test(deviceId)) {
      sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      return;
    }
    const snap = await getDevices({ maxAgeMs: 2000 });
    const device = snap.devices.find((d) => d.id === deviceId);
    if (!device) {
      sendJson(response, 404, errorPayload('device_not_found', '设备已移除或不存在，请重新选择设备'));
      return;
    }
    if (!device.viewable) {
      sendJson(response, 409, errorPayload('device_disconnected', '真机未连接，请检查数据线连接'));
      return;
    }
    try {
      await usbStreamer.open(device, snap, response);
    } catch (err) {
      if (response.headersSent) {
        if (!response.writableEnded) response.end();
        return;
      }
      context.logger?.info?.('miniapp.stream.fallback', { code: err instanceof UsbStreamError ? err.code : 'stream_unavailable' });
      sendJson(response, 503, errorPayload('stream_unavailable', 'USB 视频流不可用，将使用截图回退'));
    }
  }

  async function getFrame(device) {
    const cached = frames.get(device.id);
    if (cached && Date.now() - cached.capturedAt < FRAME_FRESH_MS) return cached;
    const pending = framesInFlight.get(device.id);
    if (pending) return pending;
    const job = captureFrame(device, context, tmpDir, children, tmpFiles)
      .then((frame) => {
        frames.set(device.id, frame);
        return frame;
      })
      .finally(() => {
        framesInFlight.delete(device.id);
      });
    framesInFlight.set(device.id, job);
    return job;
  }

  function bootSimulator(deviceId) {
    const existing = bootsInFlight.get(deviceId);
    if (existing) return existing;
    const job = (async () => {
      if (!DEVICE_ID_RE.test(deviceId)) throw new HttpError(400, 'invalid_device', '设备标识无效');
      const snap = await getDevices({ force: true });
      const device = snap.devices.find((d) => d.id === deviceId);
      if (!device) throw new HttpError(404, 'device_not_found', '模拟器不存在或已移除');
      if (device.kind !== 'simulator') throw new HttpError(400, 'unsupported_device', '只有模拟器可以从这里启动');
      if (device.viewable) {
        await commitState({ selectedId: deviceId });
        return { ...buildOverview(snap), pending: false };
      }
      if (!device.canBoot) throw new HttpError(409, 'device_busy', '模拟器正在启动或关闭中，请稍候');

      const booted = await runCommand(children, XCRUN, ['simctl', 'boot', device.udid], { timeoutMs: 20000 });
      if (booted.code !== 0 && !/current state:\s*booted/i.test(booted.stderr || '')) {
        const code = booted.timedOut ? 'timeout' : 'boot_failed';
        const message = booted.timedOut ? '启动模拟器超时，请稍后重试' : '启动模拟器失败，请稍后重试';
        throw new HttpError(502, code, message, sanitizeDetail(booted.stderr, tmpDir));
      }

      const deadline = Date.now() + 30000;
      let isReady = false;
      while (Date.now() < deadline && !disposed) {
        const list = await listSimulators(children);
        const found = list && list.find((d) => d.udid === device.udid);
        if (found && found.state === 'Booted') {
          isReady = true;
          break;
        }
        await sleep(700);
      }

      const fresh = await getDevices({ force: true });
      if (isReady) {
        await commitState({ selectedId: deviceId });
        return { ...buildOverview(fresh), pending: false };
      }
      return { ...buildOverview(fresh), pending: true };
    })();
    bootsInFlight.set(deviceId, job);
    return job.finally(() => {
      bootsInFlight.delete(deviceId);
    });
  }

  let control, busy = false;
  async function input(req, res) {
    const body = await readJsonBody(req);
    const fail = message => { throw new HttpError(409, 'control', message); };
    const {deviceId, action, token, x, y, dx, dy} = body || {};
    // Revocation is immediate and must not wait for a gesture already in flight.
    if (action === 'disable' && control && control.id === deviceId && control.token === token) {
      control = null;
      return sendJson(res, 200, { ok: true });
    }
    if (busy) fail('上一次手势仍在执行');
    busy = true;
    try {
      const selected = async () => buildOverview(await getDevices({maxAgeMs:1200})).state.activeId;
      if (!deviceId?.startsWith('p:') || await selected() !== deviceId) fail('请选择当前连接的真机');
      if (action !== 'enable' && (!control || control.id !== deviceId || control.token !== token)) fail('请重新开启控制');
      if (!context.tool) fail('当前版本不支持调用 iPhone Use');
      const {tools} = await context.tool.list();
      async function call(tool,args) {
        const item = tools.find(t=>t.kind==='mcp' && t.server==='iphone_use' && t.tool===tool);
        if (!item || item.permission==='deny') fail('请启用 Phone Use 插件，并允许此应用调用 iPhone Use');
        const r = await context.tool.call(item.name,args);
        let data = r.structuredContent;
        if (!data) { try { data = JSON.parse(r.content.find(c=>c.type==='text').text); } catch {} }
        if (!data || r.isError || data.ok===false || data.error || data.uncertain) fail('iPhone Use 调用未完成，请检查手机画面和连接后重新开启控制');
        return data;
      }
      const status = await call('pua_setup',{action:'status'});
      if ('p:'+status.config?.udid !== deviceId) fail('iPhone Use 绑定的设备与当前真机不一致');
      if (!status.service?.ready) fail('请先启动 iPhone Use 服务，再开启控制');
      if (action==='enable') {
        const result = await call('pua_ready',{screenshot:false,recover:true});
        const viewport = result.observation?.viewport;
        if (!result.ready || result.preview?.paused || !(viewport?.width>0 && viewport.height>0)) fail('请解锁手机并确认 iPhone Use 已就绪');
        control = {id:deviceId, token:randomUUID(), width:viewport.width,height:viewport.height};
        return sendJson(res,200,{token:control.token});
      }
      const {width:w,height:h} = control;
      const shotFrame = frames.get(deviceId);
      const liveFrame = usbStreamer.latest(deviceId);
      const frame = [shotFrame, liveFrame]
        .filter(Boolean)
        .sort((a, b) => (b.capturedAt || 0) - (a.capturedAt || 0))[0] || null;
      const usableFrame = Boolean(frame && Number.isFinite(frame.capturedAt) && Date.now() - frame.capturedAt <= 10000 && frame.width > 0 && frame.height > 0);
      const freshClientFrame = Number.isFinite(body.capturedAt) && Date.now() - body.capturedAt <= 10000;
      if ((action !== 'home' && !usableFrame) || !freshClientFrame || (usableFrame && Math.abs(frame.width / frame.height - w / h) > .02) || await selected() !== deviceId) fail('画面已过期或方向改变，请刷新后重新开启控制');
      if (![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)) fail('点击位置无效');
      if (action==='home') await call('pua_press_button',{name:'home',verify:true});
      else if (action==='back') {
        const tree=await call('pua_observe',{mode:'tree'});
        const btn=tree.nodes?.find(n=>n.type==='Button' && n.rect?.[0]<w*.25 && n.rect[1]<h*.2 && (n.name==='BackButton'||['返回','Back'].includes(n.label)));
        if (!btn) fail('没有识别到返回按钮，请直接点击应用内的返回入口');
        await call('pua_tap',{selector:{type:'Button',...(btn.name==='BackButton'?{name:btn.name}:{label:btn.label})},observation_id:tree.observation_id});
      }
      else if (action==='tap') await call('pua_tap',{x:Math.min(w-1,Math.round(x*w)),y:Math.min(h-1,Math.round(y*h))});
      else if (action==='swipe' && [dx,dy].every(v=>Number.isFinite(v)&&Math.abs(v)<=1)) {
        const swipe = swipeRegion({ width: w, height: h, x, y, dx, dy, shortcut: Boolean(body.shortcut) });
        await call('pua_swipe', body.shortcut && !swipe.horiz ? { direction: swipe.direction } : { direction: swipe.direction, region: swipe.region });
      } else fail('不支持此手势');
      await framesInFlight.get(deviceId)?.catch(()=>{});
      frames.delete(deviceId);
      return sendJson(res,200,{ok:true});
    } catch(e) {
      if (e instanceof HttpError) throw e;
      fail('控制请求未完成，请检查工具授权及手机画面，操作不会自动重试');
    } finally { busy = false; }
  }

  async function handleApi(request, response, pathname) {
    const method = request.method || 'GET';

    if (pathname === '/api/input' && method === 'POST') return input(request,response);
    if (pathname === '/api/overview') {
      if (method !== 'GET') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const snap = await getDevices({ maxAgeMs: 1500 });
      return sendJson(response, 200, buildOverview(snap));
    }

    if (pathname === '/api/selection') {
      if (method !== 'POST') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const body = await readJsonBody(request);
      const deviceId = body && body.deviceId;
      if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) {
        return sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      }
      const snap = await getDevices({ maxAgeMs: 1200 });
      const device = snap.devices.find((d) => d.id === deviceId);
      if (!device) return sendJson(response, 404, errorPayload('device_not_found', '设备不存在或已移除，请重新选择'));
      if (!device.viewable) {
        const isSim = device.kind === 'simulator';
        return sendJson(response, 409, errorPayload(
          isSim ? 'device_not_booted' : 'device_disconnected',
          isSim ? '模拟器尚未启动，请先启动后再选择' : '真机当前未连接，无法选择',
        ));
      }
      control = null;
      await commitState({ selectedId: deviceId });
      return sendJson(response, 200, buildOverview(snap));
    }

    if (pathname === '/api/settings') {
      if (method !== 'POST') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const body = await readJsonBody(request);
      const patch = {};
      if (body && Object.prototype.hasOwnProperty.call(body, 'autoRefresh')) {
        if (typeof body.autoRefresh !== 'boolean') return sendJson(response, 400, errorPayload('invalid_settings', '自动刷新设置无效'));
        patch.autoRefresh = body.autoRefresh;
      }
      if (body && Object.prototype.hasOwnProperty.call(body, 'intervalMs')) {
        if (typeof body.intervalMs !== 'number' || !Number.isFinite(body.intervalMs)) {
          return sendJson(response, 400, errorPayload('invalid_settings', '刷新间隔无效'));
        }
        if (body.intervalMs < INTERVAL_MIN || body.intervalMs > INTERVAL_MAX) {
          return sendJson(response, 400, errorPayload('invalid_settings', '刷新间隔需在 0.5 秒到 10 秒之间'));
        }
        patch.intervalMs = Math.round(body.intervalMs);
      }
      if (Object.keys(patch).length === 0) return sendJson(response, 400, errorPayload('invalid_settings', '没有可保存的设置'));
      await commitState(patch);
      const snap = await getDevices({ maxAgeMs: 4000 });
      return sendJson(response, 200, buildOverview(snap));
    }

    const frameMatch = /^\/api\/devices\/([^/]+)\/frame$/.exec(pathname);
    if (frameMatch) {
      if (method !== 'GET') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const deviceId = decodeSegment(frameMatch[1]);
      if (!deviceId) return sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      return handleFrame(deviceId, response);
    }

    const streamMatch = /^\/api\/devices\/([^/]+)\/stream$/.exec(pathname);
    if (streamMatch) {
      if (method !== 'GET') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const deviceId = decodeSegment(streamMatch[1]);
      if (!deviceId) return sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      return handleStream(deviceId, response);
    }

    const bootMatch = /^\/api\/devices\/([^/]+)\/boot$/.exec(pathname);
    if (bootMatch) {
      if (method !== 'POST') return sendJson(response, 405, errorPayload('method_not_allowed', '不支持的请求方法'));
      const deviceId = decodeSegment(bootMatch[1]);
      if (!deviceId || !DEVICE_ID_RE.test(deviceId)) {
        return sendJson(response, 400, errorPayload('invalid_device', '设备标识无效'));
      }
      try {
        const overview = await bootSimulator(deviceId);
        return sendJson(response, 200, overview);
      } catch (err) {
        if (err instanceof HttpError) {
          return sendJson(response, err.status, { error: { code: err.code, message: err.message, detail: err.detail || '' } });
        }
        throw err;
      }
    }

    return sendJson(response, 404, errorPayload('not_found', '接口不存在'));
  }

  async function handleRequest(request, response) {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      const pathname = url.pathname;
      const method = request.method || 'GET';

      if (method === 'GET' && PAGE_ROUTES.has(pathname)) {
        return send(response, 200, pageHtml, 'text/html; charset=utf-8');
      }
      if (method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_ROUTES, pathname)) {
        return send(response, 200, staticAssets[pathname], STATIC_ROUTES[pathname].type);
      }
      if (pathname.startsWith('/api/')) {
        return await handleApi(request, response, pathname);
      }
      return sendJson(response, 404, errorPayload('not_found', '页面不存在'));
    } catch (err) {
      if (err instanceof HttpError) {
        if (!response.headersSent) sendJson(response, err.status, { error: { code: err.code, message: err.message, detail: err.detail || '' } });
        return;
      }
      if (err instanceof BodyError) {
        if (!response.headersSent) sendJson(response, err.status, errorPayload(err.code, err.message));
        return;
      }
      context.logger?.warn?.('miniapp.request.error', { code: 'internal_error' });
      if (!response.headersSent) sendJson(response, 500, errorPayload('internal_error', '服务暂时不可用，请稍后重试'));
      else if (!response.writableEnded) response.end();
    }
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger?.info?.('miniapp.runtime.listening');

  let disposal = null;
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  function dispose() {
    if (disposal) return disposal;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    const streamDisposal = usbStreamer.dispose();
    for (const child of children) {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    children.clear();
    framesInFlight.clear();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    const closeServer = new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve(undefined);
      };
      const guard = setTimeout(done, 1200);
      guard.unref?.();
      try {
        server.close(() => done());
      } catch {
        done();
      }
    });
    disposal = Promise.all([closeServer, streamDisposal]).then(async () => {
      await Promise.all([...tmpFiles].map((f) => unlink(f).catch(() => undefined)));
      tmpFiles.clear();
    });
    return disposal;
  }
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

export function swipeRegion({ width: w, height: h, x, y, dx, dy, shortcut = false }) {
  const horiz = Math.abs(dx * w) > Math.abs(dy * h);
  const direction = horiz ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
  if (horiz && shortcut) {
    const height = Math.round(h * 0.18);
    return {
      horiz,
      direction,
      region: {
        x: 0,
        width: w,
        height,
        y: Math.round(Math.max(0, Math.min(h - height, 0.69 * h - height / 2))),
      },
    };
  }
  const width = Math.min(w, Math.max(90, Math.abs(dx * w) * 1.25));
  const height = Math.min(h, Math.max(horiz ? 90 : h * 0.42, Math.abs(dy * h) * 1.25));
  const region = {
    width,
    height,
    x: Math.max(0, Math.min(w - width, (x + dx / 2) * w - width / 2)),
    y: Math.max(0, Math.min(h - height, (y + dy / 2) * h - height / 2)),
  };
  return { horiz, direction, region };
}

class HttpError extends Error {
  constructor(status, code, message, detail) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail || '';
  }
}

class BodyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class FrameError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail || '';
  }
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
}

function send(response, status, body, contentType, extraHeaders) {
  if (response.writableEnded) return;
  const headers = {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(extraHeaders || {}),
  };
  response.writeHead(status, headers);
  response.end(body);
}

function sendJson(response, status, payload) {
  send(response, status, JSON.stringify(payload), 'application/json; charset=utf-8');
}

function errorPayload(code, message) {
  return { error: { code, message } };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let overflow = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        overflow = true;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (overflow) {
        reject(new BodyError(413, 'payload_too_large', '请求内容过大'));
        return;
      }
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new BodyError(400, 'invalid_body', '请求内容格式无效'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new BodyError(400, 'invalid_body', '请求内容格式无效'));
      }
    });
    request.on('error', () => {
      reject(new BodyError(400, 'invalid_body', '请求内容读取失败'));
    });
  });
}

function runCommand(children, file, args, options) {
  const opts = options || {};
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 15000;
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : 256 * 1024;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err && err.message ? err.message : err), timedOut: false, spawnError: true });
      return;
    }
    children.add(child);
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      children.delete(child);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      if (outBytes >= maxBytes) return;
      const slice = chunk.length > maxBytes - outBytes ? chunk.subarray(0, maxBytes - outBytes) : chunk;
      outBytes += slice.length;
      outChunks.push(slice);
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes >= 64 * 1024) return;
      const slice = chunk.length > 64 * 1024 - errBytes ? chunk.subarray(0, 64 * 1024 - errBytes) : chunk;
      errBytes += slice.length;
      errChunks.push(slice);
    });
    child.on('error', (err) => {
      finish({ code: -1, stdout: '', stderr: String(err && err.message ? err.message : err), timedOut, spawnError: true });
    });
    child.on('close', (code) => {
      finish({
        code: typeof code === 'number' ? code : -1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        timedOut,
        spawnError: false,
      });
    });
  });
}

function scanErrorMessage(result, label) {
  if (result.timedOut) return '读取' + label + '超时';
  if (result.spawnError) return '未找到 Xcode 命令行工具（xcrun），无法读取' + label;
  return '无法读取' + label;
}

function prettyRuntime(runtimeKey) {
  const raw = String(runtimeKey || '').split('.').pop() || '';
  const match = /^(.*?)-(\d+)-(\d+)$/.exec(raw);
  if (match) return match[1] + ' ' + match[2] + '.' + match[3];
  return raw.replace(/-/g, ' ') || 'iOS';
}

function prettyModel(typeId, fallback) {
  const tail = String(typeId || '').split('.').pop() || '';
  if (!tail) return fallback || 'iPhone';
  return tail.replace(/-/g, ' ');
}

function parseSimulators(stdout) {
  const data = JSON.parse(stdout);
  const runtimeMap = data && data.devices;
  if (!runtimeMap || typeof runtimeMap !== 'object') throw new Error('unexpected simctl output');
  const out = [];
  for (const [runtimeKey, list] of Object.entries(runtimeMap)) {
    if (!Array.isArray(list)) continue;
    const runtime = prettyRuntime(runtimeKey);
    for (const item of list) {
      if (!item || item.isAvailable === false) continue;
      const typeId = item.deviceTypeIdentifier || '';
      if (!typeId.includes('.iPhone-')) continue;
      if (typeof item.udid !== 'string' || !item.udid) continue;
      const state = typeof item.state === 'string' ? item.state : 'Shutdown';
      out.push({
        id: 's:' + item.udid,
        kind: 'simulator',
        udid: item.udid,
        name: item.name || prettyModel(typeId, 'iPhone'),
        model: prettyModel(typeId, item.name || 'iPhone'),
        runtime,
        osVersion: null,
        transport: null,
        state,
        stateLabel: simulatorStateLabel(state),
        viewable: state === 'Booted',
        canBoot: state === 'Shutdown',
      });
    }
  }
  return out;
}

function simulatorStateLabel(state) {
  if (state === 'Booted') return '已启动';
  if (state === 'Shutdown') return '未启动';
  if (state === 'Booting') return '正在启动';
  if (state === 'Shutting Down') return '正在关闭';
  if (state === 'Creating') return '正在创建';
  return state || '未启动';
}

function parsePhysical(stdout) {
  const data = JSON.parse(stdout);
  const list = data && data.result && data.result.devices;
  if (!Array.isArray(list)) throw new Error('unexpected devicectl output');
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const props = item.properties || {};
    const hw = props.hardware || {};
    const conn = props.connection || {};
    // Current CoreDevice omits the legacy reality/deviceType fields when
    // --omit-deprecated-fields-in-json is used. sameMachine denotes simulators.
    const physical = hw.reality
      ? hw.reality === 'physical'
      : ['wired', 'localNetwork'].includes(conn.transportType);
    const iPhone = hw.deviceType ? hw.deviceType === 'iPhone' : hw.productFamily === 'iPhone';
    if (!physical || !iPhone) continue;
    const udid = typeof hw.udid === 'string' && hw.udid ? hw.udid : item.identifier;
    if (typeof udid !== 'string' || !udid) continue;
    if (!/^[A-Za-z0-9-]+$/.test(udid)) continue;
    const st = props.state || {};
    // devicectl only lists devices CoreDevice can currently see; connection.state can read
    // "disconnected" while the tunnel is idle even though capture still succeeds, so a listed,
    // paired iPhone is treated as viewable and capture reports any real connection failure.
    const connState = typeof conn.state === 'string' ? conn.state.toLowerCase() : '';
    const pairingState = typeof conn.pairingState === 'string' ? conn.pairingState.toLowerCase() : '';
    if (connState.includes('unavailable')) continue;
    if (pairingState && pairingState !== 'paired') continue;
    if (st.bootState === 'shutdown') continue;
    const transportRaw = typeof conn.transportType === 'string' ? conn.transportType : '';
    const transport = transportRaw === 'wired' ? 'USB' : transportRaw && transportRaw !== 'sameMachine' ? transportRaw : null;
    out.push({
      id: 'p:' + udid,
      kind: 'physical',
      udid,
      name: st.name || item.identifier || 'iPhone',
      model: hw.marketingName || 'iPhone',
      runtime: null,
      osVersion: props.software && props.software.osVersionNumber && props.software.osVersionNumber.stringValue
        ? props.software.osVersionNumber.stringValue
        : null,
      transport,
      state: 'Booted',
      stateLabel: '已连接',
      viewable: true,
      canBoot: false,
    });
  }
  return out;
}

async function listSimulators(children) {
  const result = await runCommand(children, XCRUN, ['simctl', 'list', 'devices', '--json'], { timeoutMs: 8000, maxBytes: 4 * 1024 * 1024 });
  if (result.code !== 0 || result.timedOut) return null;
  try {
    return parseSimulators(result.stdout);
  } catch {
    return null;
  }
}

function sanitizeDetail(text, tmpDir) {
  if (!text) return '';
  let value = String(text);
  if (tmpDir) value = value.split(tmpDir).join('<tmp>');
  const home = homedir();
  if (home) value = value.split(home).join('~');
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return '';
  const picked = lines.filter((line) => /error|fail|unable|not |could not|unsupported|denied|locked/i.test(line)).pop() || lines[lines.length - 1];
  return picked.replace(/\s+/g, ' ').slice(0, 180);
}

function captureFailure(device, result, tmpDir) {
  if (result.timedOut) return new FrameError('timeout', '截屏超时，请确认设备已解锁后重试', '');
  if (result.spawnError) return new FrameError('tools_unavailable', '未找到 Xcode 命令行工具（xcrun），无法截屏', '');
  const raw = (result.stderr || '') + '\n' + (result.stdout || '');
  const lower = raw.toLowerCase();
  const detail = sanitizeDetail(result.stderr || result.stdout || '', tmpDir);
  if (/unable to find utility|xcrun: error/.test(lower)) {
    return new FrameError('tools_unavailable', '未找到可用的 Xcode 命令行工具组件', detail);
  }
  if (device.kind === 'simulator' && /booted|current state|invalid device state|unable to lookup/.test(lower)) {
    return new FrameError('device_not_booted', '模拟器尚未启动，请先启动模拟器', detail);
  }
  if (/locked|passcode/.test(lower)) {
    return new FrameError('device_locked', '设备已锁定，请先在设备上解锁', detail);
  }
  if (/timed out|timeout/.test(lower)) {
    return new FrameError('timeout', '截屏超时，请确认设备已解锁后重试', detail);
  }
  if (/not connected|disconnected|no device|not paired|could not find|device.*unavailable|invalid device/.test(lower)) {
    return new FrameError(
      device.kind === 'simulator' ? 'device_not_booted' : 'device_disconnected',
      device.kind === 'simulator' ? '模拟器当前不可用，请重新启动后再试' : '真机连接已断开，请检查数据线后重试',
      detail,
    );
  }
  return new FrameError(
    'capture_failed',
    device.kind === 'simulator' ? '模拟器截屏失败，请稍后重试' : '真机截屏失败，请确认设备已解锁后重试',
    detail,
  );
}

function pngDimensions(buffer) {
  if (buffer && buffer.length >= 24 && buffer.readUInt32BE(12) === 0x49484452) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width > 0 && height > 0 && width < 100000 && height < 100000) return { width, height };
  }
  return null;
}

async function captureFrame(device, context, tmpDir, children, tmpFiles) {
  const key = randomUUID();
  const pngPath = join(tmpDir, key + '.png');
  const jpgPath = join(tmpDir, key + '.jpg');
  tmpFiles.add(pngPath);
  tmpFiles.add(jpgPath);
  const started = Date.now();
  try {
    const args = device.kind === 'simulator'
      ? ['simctl', 'io', device.udid, 'screenshot', pngPath]
      : ['devicectl', 'device', 'capture', 'screenshot', '--device', device.udid, '--destination', pngPath];
    const result = await runCommand(children, XCRUN, args, { timeoutMs: device.kind === 'simulator' ? 12000 : 20000 });
    if (result.timedOut || result.code !== 0) {
      throw captureFailure(device, result, tmpDir);
    }
    let pngBuffer = null;
    try {
      pngBuffer = await readFile(pngPath);
    } catch {
      throw new FrameError('capture_failed', '截屏结果读取失败，请重试');
    }
    const dims = pngDimensions(pngBuffer);
    const converted = await runCommand(children, SIPS, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '1400', pngPath, '--out', jpgPath], { timeoutMs: 8000 });
    let buffer = null;
    let contentType = 'image/png';
    if (converted.code === 0 && !converted.timedOut) {
      try {
        const jpgBuffer = await readFile(jpgPath);
        if (jpgBuffer.length > 0 && jpgBuffer[0] === 0xff && jpgBuffer[1] === 0xd8) {
          buffer = jpgBuffer;
          contentType = 'image/jpeg';
        }
      } catch {
        buffer = null;
      }
    }
    if (!buffer) {
      buffer = pngBuffer;
      contentType = 'image/png';
    }
    return {
      buffer,
      contentType,
      width: dims ? dims.width : 0,
      height: dims ? dims.height : 0,
      capturedAt: Date.now(),
      elapsedMs: Date.now() - started,
    };
  } finally {
    tmpFiles.delete(pngPath);
    tmpFiles.delete(jpgPath);
    await unlink(pngPath).catch(() => undefined);
    await unlink(jpgPath).catch(() => undefined);
  }
}

function groupOrder(device) {
  if (device.kind === 'physical') return device.viewable ? 'physConnected' : 'physOffline';
  return device.viewable ? 'simBooted' : 'simIdle';
}

function clampInterval(value) {
  return Math.min(INTERVAL_MAX, Math.max(INTERVAL_MIN, Math.round(value)));
}

async function loadState(stateFile) {
  try {
    const raw = JSON.parse(await readFile(stateFile, 'utf8'));
    const next = { ...DEFAULT_STATE };
    if (raw && typeof raw === 'object') {
      if (typeof raw.selectedId === 'string' && DEVICE_ID_RE.test(raw.selectedId)) next.selectedId = raw.selectedId;
      if (typeof raw.autoRefresh === 'boolean') next.autoRefresh = raw.autoRefresh;
      if (typeof raw.intervalMs === 'number' && Number.isFinite(raw.intervalMs)) next.intervalMs = clampInterval(raw.intervalMs);
    }
    return next;
  } catch {
    return { ...DEFAULT_STATE };
  }
}

async function removeStaleTmp(tmpDir) {
  try {
    const entries = await readdir(tmpDir);
    for (const name of entries) {
      if (!/\.(png|jpg)$/.test(name) && !/^usb-capture-[a-f0-9-]+$/.test(name)) continue;
      await unlink(join(tmpDir, name)).catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}
