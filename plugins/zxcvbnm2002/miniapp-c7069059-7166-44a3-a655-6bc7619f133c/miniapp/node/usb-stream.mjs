import { spawn } from 'node:child_process';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const FRAME_BOUNDARY = '--frame\r\n';
const FRAME_END = Buffer.from('\r\n');
const CAPTURE_FIRST_FRAME_TIMEOUT_MS = 20000;
export const CAPTURE_STALL_TIMEOUT_MS = 3000;
export const CAPTURE_WATCHDOG_INTERVAL_MS = 500;

export function createStallWatchdog({ stallMs, checkMs, onStall }) {
  let timer = null;
  let lastFrameAt = 0;
  let active = false;
  const check = () => {
    if (!active || Date.now() - lastFrameAt <= stallMs) return;
    stop();
    onStall();
  };
  const stop = () => {
    active = false;
    if (timer) clearInterval(timer);
    timer = null;
  };
  return {
    touch(at = Date.now()) {
      lastFrameAt = at;
      if (active) return;
      active = true;
      timer = setInterval(check, checkMs);
      timer.unref?.();
    },
    stop,
  };
}
const CHILD_STOP_GRACE_MS = 700;

export class UsbStreamError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createUsbStreamer(options) {
  const pluginRoot = options.pluginRoot;
  const tmpDir = options.tmpDir;
  const children = new Set();
  const exits = new Map();
  const captures = new Map();
  let helperPath = null;
  let helperPromise = null;
  let disposed = false;

  async function compileHelper() {
    if (helperPath) return helperPath;
    if (helperPromise) return helperPromise;
    helperPromise = (async () => {
      const sourcePath = join(pluginRoot, 'miniapp/node/usb-capture.swift');
      const source = await readFile(sourcePath);
      if (!source.length) throw new Error('native helper source is empty');
      await mkdir(tmpDir, { recursive: true });
      const outputPath = join(tmpDir, 'usb-capture-' + randomUUID());
      const result = await runBounded('/usr/bin/swiftc', [
        '-O',
        '-framework', 'AVFoundation',
        '-framework', 'CoreMediaIO',
        '-framework', 'CoreVideo',
        '-framework', 'CoreImage',
        '-framework', 'ImageIO',
        '-o', outputPath,
        sourcePath,
      ], 30000, 256 * 1024);
      if (result.timedOut || result.code !== 0) {
        await unlink(outputPath).catch(() => undefined);
        throw new Error('native helper compilation failed');
      }
      helperPath = outputPath;
      return outputPath;
    })().catch((error) => {
      helperPromise = null;
      throw error;
    });
    return helperPromise;
  }

  function runBounded(file, args, timeoutMs, maxBytes) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch {
        resolve({ code: -1, stdout: '', stderr: '', timedOut: false, spawnError: true });
        return;
      }
      children.add(child);
      let outBytes = 0;
      let errBytes = 0;
      const outChunks = [];
      const errChunks = [];
      let timedOut = false;
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        children.delete(child);
        resolve(result);
      };
      exits.set(child, new Promise((done) => child.once('close', done)));
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, timeoutMs);
      timer.unref?.();
      child.stdout.on('data', (chunk) => {
        if (outBytes >= maxBytes) return;
        const part = chunk.length > maxBytes - outBytes ? chunk.subarray(0, maxBytes - outBytes) : chunk;
        outBytes += part.length;
        outChunks.push(part);
      });
      child.stderr.on('data', (chunk) => {
        if (errBytes >= maxBytes) return;
        const part = chunk.length > maxBytes - errBytes ? chunk.subarray(0, maxBytes - errBytes) : chunk;
        errBytes += part.length;
        errChunks.push(part);
      });
      child.once('error', () => finish({ code: -1, stdout: '', stderr: '', timedOut, spawnError: true }));
      child.once('close', (code) => {
        exits.delete(child);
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

  async function activateProcess(capture, file, args, source) {
    if (disposed) throw new UsbStreamError('stream_unavailable', 'USB 视频采集已停止');
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch {
        reject(new UsbStreamError('stream_unavailable', 'USB 视频源不可用'));
        return;
      }
      capture.child = child;
      capture.source = source;
      capture.pending = Buffer.alloc(0);
      children.add(child);
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        capture.onFirstFrame = null;
        if (error) reject(error);
        else resolve(undefined);
      };
      capture.onFirstFrame = () => finish(null);
      exits.set(child, new Promise((done) => child.once('close', done)));
      const timer = setTimeout(() => {
        finish(new UsbStreamError('stream_timeout', 'USB 视频源未及时输出画面'));
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      }, CAPTURE_FIRST_FRAME_TIMEOUT_MS);
      timer.unref?.();
      child.stdout.on('data', (chunk) => consumeFrames(capture, chunk));
      child.stderr.on('data', () => { /* Diagnostics are intentionally not exposed. */ });
      child.once('error', () => {
        children.delete(child);
        exits.delete(child);
        if (capture.child === child) capture.child = null;
        finish(new UsbStreamError('stream_unavailable', 'USB 视频源不可用'));
      });
      child.once('close', () => {
        children.delete(child);
        exits.delete(child);
        capture.watchdog?.stop();
        if (capture.child === child) capture.child = null;
        if (!settled) finish(new UsbStreamError('stream_unavailable', 'USB 视频源未能启动'));
        if (capture.active && capture.child === null) {
          capture.active = false;
          for (const subscriber of [...capture.subscribers]) {
            try { subscriber.response.end(); } catch { /* ignore */ }
          }
          capture.subscribers.clear();
          if (captures.get(capture.device.id) === capture) captures.delete(capture.device.id);
        }
      });
    });
  }

  function consumeFrames(capture, chunk) {
    const combined = capture.pending.length ? Buffer.concat([capture.pending, chunk]) : chunk;
    let cursor = 0;
    while (cursor < combined.length) {
      const start = combined.indexOf(SOI, cursor);
      if (start < 0) {
        capture.pending = combined.length && combined[combined.length - 1] === 0xff
          ? Buffer.from([0xff])
          : Buffer.alloc(0);
        return;
      }
      const end = combined.indexOf(EOI, start + 2);
      if (end < 0) {
        capture.pending = Buffer.from(combined.subarray(start));
        if (capture.pending.length > 8 * 1024 * 1024) capture.pending = Buffer.alloc(0);
        return;
      }
      const jpeg = Buffer.from(combined.subarray(start, end + 2));
      const dimensions = jpegDimensions(jpeg);
      const frame = {
        buffer: jpeg,
        capturedAt: Date.now(),
        width: dimensions ? dimensions.width : 0,
        height: dimensions ? dimensions.height : 0,
      };
      capture.latest = frame;
      capture.frames += 1;
      capture.active = true;
      if (!capture.stopping) capture.watchdog?.touch(frame.capturedAt);
      if (capture.onFirstFrame) capture.onFirstFrame();
      for (const subscriber of capture.subscribers) writeFrame(subscriber, frame, capture.source);
      cursor = end + 2;
    }
    capture.pending = Buffer.alloc(0);
  }

  function jpegDimensions(buffer) {
    if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (offset + 4 > buffer.length) break;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > buffer.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += 2 + length;
    }
    return null;
  }

  function writeFrame(subscriber, frame, source) {
    const response = subscriber.response;
    if (response.destroyed || response.writableEnded) return;
    if (subscriber.blocked) {
      subscriber.pending = frame;
      return;
    }
    const header = Buffer.from(
      FRAME_BOUNDARY +
      'Content-Type: image/jpeg\r\n' +
      'Content-Length: ' + frame.buffer.length + '\r\n' +
      'X-Captured-At: ' + frame.capturedAt + '\r\n' +
      'X-Screen-Width: ' + frame.width + '\r\n' +
      'X-Screen-Height: ' + frame.height + '\r\n' +
      'X-Stream-Source: ' + source + '\r\n\r\n',
      'ascii'
    );
    const part = Buffer.concat([header, frame.buffer, FRAME_END]);
    if (!response.write(part)) {
      subscriber.blocked = true;
      response.once('drain', () => {
        subscriber.blocked = false;
        const pending = subscriber.pending;
        subscriber.pending = null;
        if (pending) writeFrame(subscriber, pending, source);
      });
    }
  }

  async function ensureCapture(device, snapshot) {
    const existing = captures.get(device.id);
    if (existing) {
      if (existing.stopping) await existing.stopping;
      else {
        await existing.startPromise;
        if (existing.child && existing.latest) return existing;
      }
      if (captures.get(device.id) === existing) captures.delete(device.id);
      return ensureCapture(device, snapshot);
    }
    if (disposed) throw new UsbStreamError('stream_unavailable', 'USB 视频采集已停止');
    const capture = {
      device,
      child: null,
      source: '',
      pending: Buffer.alloc(0),
      latest: null,
      frames: 0,
      active: false,
      watchdog: null,
      stopping: null,
      startPromise: null,
      onFirstFrame: null,
      subscribers: new Set(),
    };
    capture.watchdog = createStallWatchdog({
      stallMs: CAPTURE_STALL_TIMEOUT_MS,
      checkMs: CAPTURE_WATCHDOG_INTERVAL_MS,
      onStall: () => {
        if (disposed || !capture.active || capture.stopping) return;
        // A live source stopped producing complete frames without exiting.
        // End subscribers immediately and terminate its native capture process.
        void stopCapture(capture).catch(() => undefined);
      },
    });
    captures.set(device.id, capture);
    capture.startPromise = (async () => {
      const usbDevices = snapshot.devices.filter((entry) => entry.kind === 'physical' && entry.viewable && entry.transport === 'USB');
      if (device.kind !== 'physical' || device.transport !== 'USB' || usbDevices.length !== 1 || usbDevices[0].id !== device.id) {
        throw new UsbStreamError('stream_unavailable', '未能安全匹配 USB 视频源');
      }
      try {
        const binary = await compileHelper();
        await activateProcess(capture, binary, [device.udid, device.name || ''], 'avfoundation');
        return capture;
      } catch (error) {
        // FFmpeg's AVFoundation device list exposes names and indices only.
        // Without a verified screen-source identity, use device screenshots.
        await stopChild(capture);
        throw error;
      }
    })().catch((error) => {
      if (captures.get(device.id) === capture) captures.delete(device.id);
      throw error instanceof UsbStreamError ? error : new UsbStreamError('stream_unavailable', 'USB 视频流不可用');
    });
    return capture.startPromise;
  }

  async function stopChild(capture) {
    const child = capture.child;
    if (!child) return;
    const exit = exits.get(child);
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    if (exit) await Promise.race([exit, delay(CHILD_STOP_GRACE_MS)]);
    if (capture.child === child) {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      if (exit) await Promise.race([exit, delay(250)]);
    }
  }

  function stopCapture(capture) {
    if (capture.stopping) return capture.stopping;
    capture.stopping = (async () => {
      capture.watchdog?.stop();
      capture.active = false;
      for (const subscriber of [...capture.subscribers]) {
        try { subscriber.response.end(); } catch { /* ignore */ }
      }
      capture.subscribers.clear();
      await stopChild(capture);
      if (captures.get(capture.device.id) === capture) captures.delete(capture.device.id);
    })();
    return capture.stopping;
  }

  async function open(device, snapshot, response) {
    if (device.kind !== 'physical' || device.transport !== 'USB') {
      throw new UsbStreamError('stream_unavailable', '此设备使用截图回退');
    }
    const capture = await ensureCapture(device, snapshot);
    if (response.destroyed || disposed || !capture.child || !capture.latest) {
      if (capture.subscribers.size === 0) await stopCapture(capture);
      throw new UsbStreamError('stream_unavailable', 'USB 视频流已断开');
    }
    response.writeHead(200, {
      'content-type': 'multipart/x-mixed-replace; boundary=frame',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-stream-source': capture.source,
    });
    response.flushHeaders?.();
    const subscriber = { response, blocked: false, pending: null };
    capture.subscribers.add(subscriber);
    const remove = () => {
      capture.subscribers.delete(subscriber);
      if (capture.subscribers.size === 0 && !capture.stopping) void stopCapture(capture);
    };
    response.once('close', remove);
    writeFrame(subscriber, capture.latest, capture.source);
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    await Promise.all([...captures.values()].map((capture) => stopCapture(capture)));
    const pendingChildren = [...children];
    for (const child of pendingChildren) {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    const waits = pendingChildren.map((child) => exits.get(child)).filter(Boolean);
    if (waits.length) await Promise.race([Promise.all(waits), delay(CHILD_STOP_GRACE_MS)]);
    for (const child of [...children]) {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    if (helperPath) await unlink(helperPath).catch(() => undefined);
    helperPath = null;
  }

  function latest(deviceId) {
    const capture = captures.get(deviceId);
    if (!capture || !capture.active || capture.stopping || !capture.child || !capture.latest) return null;
    return {
      capturedAt: capture.latest.capturedAt,
      width: capture.latest.width,
      height: capture.latest.height,
    };
  }

  return { open, latest, dispose };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
