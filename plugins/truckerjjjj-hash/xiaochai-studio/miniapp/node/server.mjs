// @ts-check

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, rename, mkdir, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */

const API_BASE = 'https://api-hk.rainbowchaii.com/api/canvas/v1';
const BALANCE_URL = 'https://api-hk.rainbowchaii.com/api/canvas/open-api/balance';
const MAX_BODY_BYTES = 48 * 1024 * 1024;
const MAX_REF_IMAGES = 4;
const MAX_REF_BYTES = 10 * 1024 * 1024;
const IMAGE_WAIT_TIMEOUT_MS = 15 * 60 * 1000;
const IMAGE_POLL_INTERVAL_MS = 8 * 1000;
const VIDEO_POLL_INTERVAL_MS = 8 * 1000;
const IMAGE_TRACK_TIMEOUT_MS = 20 * 60 * 1000;
const VIDEO_TRACK_TIMEOUT_MS = 45 * 60 * 1000;
const MODELS_TTL_MS = 10 * 60 * 1000;
const BALANCE_TTL_MS = 30 * 1000;
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const SIZE_RE = /^\d{2,5}x\d{2,5}$/;
const RATIO_RE = /^\d{1,2}:\d{1,2}$/;
const RESOLUTION_RE = /^[A-Za-z0-9]{1,12}$/;

class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {MiniAppContext} context
 */
export async function start(context) {
  const dataDir = context.dataDir;
  const outputsDir = join(dataDir, 'outputs');
  const credPath = join(dataDir, 'credentials.json');
  const tasksPath = join(dataDir, 'tasks.json');
  const modelsPath = join(dataDir, 'models-cache.json');
  const draftPath = join(dataDir, 'draft.json');
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  await mkdir(outputsDir, { recursive: true });

  // ---------- persistence helpers ----------
  async function readJsonFile(path, fallback) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        context.logger.warn('state.read_failed', { reason: String(error.name || 'error') });
      }
      return fallback;
    }
  }

  async function writeFileAtomic(path, data) {
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path);
  }

  let persistChain = Promise.resolve();
  function persistState(path, payload) {
    const text = JSON.stringify(payload);
    persistChain = persistChain
      .then(() => writeFileAtomic(path, text))
      .catch((error) => {
        context.logger.warn('state.persist_failed', { reason: String(error && error.code ? error.code : 'error') });
      });
    return persistChain;
  }

  // ---------- state ----------
  /** @type {{apiKey?: string}} */
  let credentials = await readJsonFile(credPath, {});
  if (!credentials || typeof credentials !== 'object') credentials = {};
  const savedKey = () => (typeof credentials.apiKey === 'string' ? credentials.apiKey : '');

  const tasksData = await readJsonFile(tasksPath, { tasks: [] });
  /** @type {Map<string, any>} */
  const tasks = new Map();
  for (const raw of Array.isArray(tasksData.tasks) ? tasksData.tasks : []) {
    if (!raw || typeof raw.id !== 'string' || !TASK_ID_RE.test(raw.id)) continue;
    tasks.set(raw.id, normalizeTask(raw));
  }

  /** @type {{fetchedAt: number, models: any[]} | null} */
  let modelsCache = await readJsonFile(modelsPath, null);
  if (!modelsCache || !Array.isArray(modelsCache.models)) modelsCache = null;

  /** @type {{image: any, video: any}} */
  let draft = await readJsonFile(draftPath, { image: {}, video: {} });
  if (!draft || typeof draft !== 'object') draft = { image: {}, video: {} };
  draft = { image: sanitizeDraftPart(draft.image), video: sanitizeDraftPart(draft.video) };

  let balanceCache = { at: 0, data: null };
  /** @type {Set<string>} */
  const inFlightImages = new Set();
  /** @type {Set<string>} */
  const videoChecks = new Set();
  let refreshing = false;

  // ---------- small utilities ----------
  function normalizeTask(raw) {
    return {
      id: raw.id,
      kind: raw.kind === 'video' ? 'video' : 'image',
      providerId: typeof raw.providerId === 'string' ? raw.providerId : '',
      model: typeof raw.model === 'string' ? raw.model : '',
      modelName: typeof raw.modelName === 'string' ? raw.modelName : '',
      prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
      params: raw.params && typeof raw.params === 'object' ? raw.params : {},
      status: raw.status === 'succeeded' || raw.status === 'failed' ? raw.status : 'running',
      error: typeof raw.error === 'string' ? raw.error : null,
      priceCny: typeof raw.priceCny === 'number' ? raw.priceCny : null,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
      output: raw.output && Array.isArray(raw.output.files) ? raw.output : null,
      lastCheckedAt: typeof raw.lastCheckedAt === 'number' ? raw.lastCheckedAt : 0
    };
  }

  function sanitizeDraftPart(part) {
    const src = part && typeof part === 'object' ? part : {};
    const out = {};
    for (const key of ['model', 'prompt', 'size', 'seconds', 'aspectRatio', 'resolution', 'n']) {
      const value = src[key];
      if (typeof value === 'string') out[key] = value.slice(0, 8000);
      else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    }
    return out;
  }

  function persistTasks() {
    return persistState(tasksPath, { tasks: Array.from(tasks.values()) });
  }

  function numOr(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function netSignal(timeoutMs) {
    const timeout = AbortSignal.timeout(timeoutMs);
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([context.signal, timeout]);
    return timeout;
  }

  function newInternalId() {
    return 't_' + randomUUID().replace(/-/g, '').slice(0, 16);
  }

  function newProviderTaskId() {
    return 'xc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  }

  function mapProviderStatus(status, serverMessage) {
    const map = {
      400: '请求参数不被接受，请检查模型、尺寸或参考图后重试。',
      401: 'API Key 无效，请到「API 设置」重新保存密钥。',
      402: '余额或密钥额度不足，请先在小柴控制台充值。',
      403: '密钥被停用、过期，或不允许使用该模型。',
      404: '接口或任务不存在。',
      409: '任务编号重复，请重试。',
      429: '并发或频率超限，请稍后再试。',
      503: '模型暂不可用，请换一个模型重试。'
    };
    if (map[status]) {
      return serverMessage ? `${map[status]}（${serverMessage}）` : map[status];
    }
    return serverMessage ? `小柴接口返回 ${status}：${serverMessage}` : `小柴接口返回 ${status}。`;
  }

  async function readErrorText(res) {
    try {
      const text = await res.text();
      if (!text) return '';
      try {
        const json = JSON.parse(text);
        const message = json && json.error && typeof json.error === 'object' ? json.error.message : json && (json.message || json.error);
        return typeof message === 'string' ? message.slice(0, 200) : '';
      } catch {
        return text.slice(0, 160);
      }
    } catch {
      return '';
    }
  }

  function extractMessage(json) {
    if (!json || typeof json !== 'object') return '';
    const raw = json.error && typeof json.error === 'object' ? json.error.message : json.error || json.message;
    return typeof raw === 'string' ? raw.slice(0, 200) : '';
  }

  // ---------- HTTP JSON helpers ----------
  /**
   * @param {import('node:http').IncomingMessage} req
   */
  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large', '请求内容过大（上限约 48 MB），请减少或压缩参考图。');
      chunks.push(chunk);
    }
    if (!size) return {};
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
      return parsed;
    } catch {
      throw new HttpError(400, 'invalid_json', '请求内容不是有效的 JSON。');
    }
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body)
    });
    res.end(body);
  }

  function sendError(res, error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: { code: error.code, message: error.message } });
      return;
    }
    context.logger.warn('http.unhandled_error', { reason: String(error && error.name ? error.name : 'error') });
    sendJson(res, 500, { error: { code: 'internal_error', message: '服务处理请求时出错，请稍后重试。' } });
  }

  // ---------- 小柴 API ----------
  async function getModels(force) {
    const now = Date.now();
    if (!force && modelsCache && now - modelsCache.fetchedAt < MODELS_TTL_MS) {
      return { models: modelsCache.models, fetchedAt: modelsCache.fetchedAt, stale: false, warning: null };
    }
    try {
      const res = await fetch(`${API_BASE}/models`, {
        headers: { accept: 'application/json' },
        signal: netSignal(20000)
      });
      if (!res.ok) throw new Error('http_' + res.status);
      const json = await res.json();
      const list = Array.isArray(json && json.data)
        ? json.data.filter((m) => m && typeof m.id === 'string' && (m.type === 'image' || m.type === 'video'))
        : [];
      if (!list.length) throw new Error('empty_list');
      modelsCache = { fetchedAt: Date.now(), models: list };
      await persistState(modelsPath, modelsCache);
      return { models: list, fetchedAt: modelsCache.fetchedAt, stale: false, warning: null };
    } catch {
      if (context.signal.aborted) throw new HttpError(503, 'shutting_down', '服务正在停止。');
      if (modelsCache && modelsCache.models.length) {
        return {
          models: modelsCache.models,
          fetchedAt: modelsCache.fetchedAt,
          stale: true,
          warning: '模型列表暂时无法刷新，显示的是上次缓存。'
        };
      }
      throw new HttpError(502, 'models_unavailable', '无法获取小柴模型列表，请检查网络后重试。');
    }
  }

  function modelNameFor(modelId) {
    if (!modelsCache) return '';
    const found = modelsCache.models.find((m) => m && m.id === modelId);
    return found && typeof found.name === 'string' ? found.name : '';
  }

  async function fetchBalance(key, force) {
    if (!force && balanceCache.data && Date.now() - balanceCache.at < BALANCE_TTL_MS) return balanceCache.data;
    const res = await fetch(BALANCE_URL, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: netSignal(15000)
    });
    if (!res.ok) {
      const serverMessage = await readErrorText(res);
      const code = res.status === 401 || res.status === 403 ? 'key_invalid' : 'balance_failed';
      const status = res.status === 401 || res.status === 403 ? 400 : 502;
      throw new HttpError(status, code, mapProviderStatus(res.status, serverMessage));
    }
    const json = await res.json();
    const data = {
      balanceCny: numOr(json.balanceCny, null),
      availableCny: numOr(json.availableCny, null),
      keyQuotaCny: numOr(json.keyQuotaCny, null),
      keySpentCny: numOr(json.keySpentCny, null),
      dgxOnlyCny: numOr(json.dgxOnlyCny, null)
    };
    balanceCache = { at: Date.now(), data };
    return data;
  }

  // ---------- task lifecycle ----------
  function dto(task) {
    return {
      id: task.id,
      kind: task.kind,
      providerId: task.providerId,
      model: task.model,
      modelName: task.modelName,
      prompt: task.prompt,
      params: task.params,
      status: task.status,
      error: task.error,
      priceCny: task.priceCny,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
      files: (task.output && Array.isArray(task.output.files) ? task.output.files : []).map((f, index) => ({
        url: `/api/files/${encodeURIComponent(task.id)}/${index}`,
        mime: f.mime,
        bytes: f.bytes
      }))
    };
  }

  function listTaskDtos() {
    return Array.from(tasks.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(dto);
  }

  async function failTask(task, message) {
    if (task.status !== 'running') return;
    task.status = 'failed';
    task.error = message;
    task.updatedAt = new Date().toISOString();
    task.completedAt = task.updatedAt;
    await persistTasks();
    context.logger.info('task.failed', { taskId: task.id, kind: task.kind });
  }

  async function completeTask(task, files, price) {
    if (task.status !== 'running') return;
    task.status = 'succeeded';
    task.error = null;
    task.output = { files };
    if (typeof price === 'number' && Number.isFinite(price)) task.priceCny = price;
    task.updatedAt = new Date().toISOString();
    task.completedAt = task.updatedAt;
    await persistTasks();
    context.logger.info('task.succeeded', { taskId: task.id, kind: task.kind });
  }

  function collectImageItems(json) {
    const items = [];
    const push = (value) => {
      if (value && typeof value === 'object') items.push(value);
    };
    if (Array.isArray(json.data)) json.data.forEach(push);
    else if (json.data && typeof json.data === 'object') push(json.data);
    if (Array.isArray(json.images)) json.images.forEach(push);
    if (typeof json.url === 'string') items.push({ url: json.url });
    if (typeof json.b64_json === 'string') items.push({ b64_json: json.b64_json });
    return items
      .filter((item) => typeof item.url === 'string' || typeof item.b64_json === 'string')
      .slice(0, 8);
  }

  function extractVideoUrl(json) {
    const candidates = [
      json.url,
      json.video_url,
      json.output && json.output.url,
      json.result && json.result.url,
      json.data && !Array.isArray(json.data) ? json.data.url : null,
      Array.isArray(json.data) && json.data[0] ? json.data[0].url : null
    ];
    for (const value of candidates) if (typeof value === 'string' && value) return value;
    return '';
  }

  function extFromMime(mime, fallback) {
    const value = String(mime || '').toLowerCase();
    if (value.includes('jpeg') || value.includes('jpg')) return 'jpg';
    if (value.includes('png')) return 'png';
    if (value.includes('webp')) return 'webp';
    if (value.includes('gif')) return 'gif';
    if (value.includes('webm')) return 'webm';
    if (value.includes('mp4')) return 'mp4';
    return fallback;
  }

  function mimeFromExt(url, fallback) {
    const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url || '');
    const ext = match ? match[1].toLowerCase() : '';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'mp4') return 'video/mp4';
    if (ext === 'webm') return 'video/webm';
    return fallback;
  }

  async function downloadToBuffer(url) {
    const absolute = new URL(url, API_BASE).toString();
    const res = await fetch(absolute, { signal: netSignal(180000) });
    if (!res.ok) throw new Error('download_http_' + res.status);
    const arrayBuffer = await res.arrayBuffer();
    const mime = String(res.headers.get('content-type') || '').split(';')[0].trim();
    return { buffer: Buffer.from(arrayBuffer), mime };
  }

  async function saveImageItems(task, items) {
    const files = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      let buffer;
      let mime;
      if (typeof item.url === 'string' && item.url) {
        const downloaded = await downloadToBuffer(item.url);
        buffer = downloaded.buffer;
        mime = downloaded.mime && downloaded.mime.startsWith('image/') ? downloaded.mime : mimeFromExt(item.url, 'image/png');
      } else {
        buffer = Buffer.from(String(item.b64_json || ''), 'base64');
        mime = 'image/png';
      }
      if (!buffer.length) throw new Error('empty_image');
      const ext = extFromMime(mime, 'png');
      const fileName = `${task.id}-${i + 1}.${ext}`;
      await writeFileAtomic(join(outputsDir, fileName), buffer);
      files.push({ file: fileName, mime, bytes: buffer.length });
    }
    return files;
  }

  async function saveVideo(task, url) {
    const downloaded = await downloadToBuffer(url);
    if (!downloaded.buffer.length) throw new Error('empty_video');
    const mime = downloaded.mime && downloaded.mime.startsWith('video/') ? downloaded.mime : mimeFromExt(url, 'video/mp4');
    const ext = extFromMime(mime, 'mp4');
    const fileName = `${task.id}.${ext}`;
    await writeFileAtomic(join(outputsDir, fileName), downloaded.buffer);
    return { file: fileName, mime, bytes: downloaded.buffer.length };
  }

  async function applyImageResult(task, json) {
    const status = typeof json.status === 'string' ? json.status.toLowerCase() : '';
    if (status === 'failed') {
      await failTask(task, extractMessage(json) || '生成失败，费用已自动退回。');
      return;
    }
    const items = collectImageItems(json);
    if (items.length) {
      try {
        const files = await saveImageItems(task, items);
        await completeTask(task, files, numOr(json.price_cny, null));
      } catch (error) {
        context.logger.warn('image.save_failed', { taskId: task.id, reason: String(error && error.message ? error.message : 'error') });
        await failTask(task, '图片已生成，但下载保存失败。请稍后重试或到小柴控制台下载。');
      }
      return;
    }
    if (status === 'processing' || status === 'in_progress' || status === 'queued' || status === 'running') {
      task.lastCheckedAt = Date.now();
      task.updatedAt = new Date().toISOString();
      await persistTasks();
      return;
    }
    if (status === 'succeeded' || status === 'completed') {
      await failTask(task, '生成结果显示成功，但没有返回图片数据。');
      return;
    }
    await failTask(task, '小柴接口返回了无法识别格式的结果。');
  }

  async function applyVideoResult(task, json) {
    const status = String(json.status || '').toLowerCase();
    if (status === 'completed' || status === 'succeeded' || status === 'success') {
      const url = extractVideoUrl(json);
      if (!url) {
        await failTask(task, '视频任务已完成，但没有返回视频地址。');
        return;
      }
      try {
        const file = await saveVideo(task, url);
        await completeTask(task, [file], numOr(json.price_cny, task.priceCny));
      } catch (error) {
        context.logger.warn('video.save_failed', { taskId: task.id, reason: String(error && error.message ? error.message : 'error') });
        task.lastCheckedAt = Date.now();
        task.updatedAt = new Date().toISOString();
        await persistTasks();
      }
      return;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'timeout' || status === 'expired') {
      await failTask(task, extractMessage(json) || '视频生成失败，费用已自动退回。');
      return;
    }
    task.lastCheckedAt = Date.now();
    task.updatedAt = new Date().toISOString();
    if (typeof json.price_cny === 'number' && Number.isFinite(json.price_cny)) task.priceCny = json.price_cny;
    await persistTasks();
  }

  async function checkTask(task) {
    const key = savedKey();
    if (!key || !task.providerId) return;
    if (task.kind === 'video') {
      if (videoChecks.has(task.id)) return;
      videoChecks.add(task.id);
      try {
        const res = await fetch(`${API_BASE}/videos/${encodeURIComponent(task.providerId)}`, {
          headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
          signal: netSignal(25000)
        });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json) await applyVideoResult(task, json);
        } else if (res.status === 404) {
          await failTask(task, '任务不存在，可能已过期。');
        } else {
          task.lastCheckedAt = Date.now();
          await persistTasks();
        }
      } catch {
        // transient; retried on next refresh
      } finally {
        videoChecks.delete(task.id);
      }
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/images/${encodeURIComponent(task.providerId)}?response_format=url`, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: netSignal(25000)
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json) await applyImageResult(task, json);
      } else if (res.status === 404 && Date.now() - Date.parse(task.createdAt) > 120000) {
        await failTask(task, '任务没有在小柴侧创建成功（请求可能中断），请重新提交。');
      } else {
        task.lastCheckedAt = Date.now();
        await persistTasks();
      }
    } catch {
      // transient; retried on next refresh
    }
  }

  async function refreshPending() {
    if (refreshing || !savedKey()) return;
    refreshing = true;
    try {
      const now = Date.now();
      const due = Array.from(tasks.values()).filter((task) => {
        if (task.status !== 'running' || !task.providerId) return false;
        if (task.kind === 'video') {
          return !videoChecks.has(task.id) && now - (task.lastCheckedAt || 0) >= VIDEO_POLL_INTERVAL_MS;
        }
        return !inFlightImages.has(task.id) && now - (task.lastCheckedAt || 0) >= IMAGE_POLL_INTERVAL_MS;
      });
      for (const task of due.slice(0, 6)) await checkTask(task);
      const after = Date.now();
      for (const task of Array.from(tasks.values())) {
        if (task.status !== 'running') continue;
        const age = after - Date.parse(task.createdAt);
        const limit = task.kind === 'video' ? VIDEO_TRACK_TIMEOUT_MS : IMAGE_TRACK_TIMEOUT_MS;
        if (age > limit) {
          await failTask(
            task,
            task.kind === 'video'
              ? '超过 45 分钟仍未完成，已停止跟踪；超时后小柴会自动退款，可到小柴控制台查看。'
              : '超过 20 分钟仍未完成，已停止跟踪；请到小柴控制台按任务编号查看。'
          );
        }
      }
    } finally {
      refreshing = false;
    }
  }

  function validateDataUrlImage(dataUrl, label) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!match) throw new HttpError(400, 'invalid_ref', `${label}格式不正确，请使用 PNG、JPEG 或 WebP 图片。`);
    const mime = match[1].toLowerCase();
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(mime)) throw new HttpError(400, 'invalid_ref', `${label}仅支持 PNG、JPEG、WebP 或 GIF。`);
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length) throw new HttpError(400, 'invalid_ref', `${label}是空文件。`);
    if (buffer.length > MAX_REF_BYTES) throw new HttpError(400, 'ref_too_large', `${label}不能超过 10 MB。`);
    return { mime, buffer };
  }

  function dataUrlToBlob(dataUrl, fallbackName) {
    const { mime, buffer } = validateDataUrlImage(dataUrl, '参考图');
    const ext = extFromMime(mime, 'png');
    const safeName = typeof fallbackName === 'string' && /^[\w.\-\u4e00-\u9fa5]{1,80}$/.test(fallbackName) ? fallbackName : `reference.${ext}`;
    return new Blob([buffer], { type: mime });
  }

  function buildImageRequest(task, payload, key) {
    const headers = {
      authorization: `Bearer ${key}`,
      'x-task-id': task.providerId,
      accept: 'application/json'
    };
    if (payload.refs.length) {
      const form = new FormData();
      form.append('model', payload.model);
      form.append('prompt', payload.prompt);
      if (payload.size) form.append('size', payload.size);
      form.append('n', String(payload.n));
      form.append('response_format', 'url');
      form.append('task_id', task.providerId);
      payload.refs.forEach((ref, index) => {
        const blob = dataUrlToBlob(ref.dataUrl, ref.name);
        form.append('image', blob, (ref.name && /^[\w.\-]{1,60}$/.test(ref.name) ? ref.name : `reference-${index + 1}.png`));
      });
      return { url: `${API_BASE}/images/edits`, init: { method: 'POST', headers, body: form, signal: netSignal(IMAGE_WAIT_TIMEOUT_MS) } };
    }
    const body = {
      model: payload.model,
      prompt: payload.prompt,
      n: payload.n,
      response_format: 'url',
      task_id: task.providerId
    };
    if (payload.size) body.size = payload.size;
    return {
      url: `${API_BASE}/images/generations`,
      init: { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: netSignal(IMAGE_WAIT_TIMEOUT_MS) }
    };
  }

  async function runImageTask(task, payload) {
    inFlightImages.add(task.id);
    try {
      const request = buildImageRequest(task, payload, savedKey());
      const res = await fetch(request.url, request.init);
      if (!res.ok) {
        const serverMessage = await readErrorText(res);
        await failTask(task, mapProviderStatus(res.status, serverMessage));
        return;
      }
      const json = await res.json().catch(() => null);
      if (!json) {
        await failTask(task, '小柴接口返回了无法解析的结果。');
        return;
      }
      await applyImageResult(task, json);
    } catch {
      if (context.signal.aborted) return;
      // Timeout or network interruption: the provider keeps working. Leave the task running so refreshPending can retrieve it by task id.
      task.lastCheckedAt = 0;
      task.updatedAt = new Date().toISOString();
      await persistTasks();
      context.logger.warn('image.request_interrupted', { taskId: task.id });
    } finally {
      inFlightImages.delete(task.id);
    }
  }

  // ---------- route handlers ----------
  async function statusPayload() {
    const key = savedKey();
    if (!key) return { hasKey: false, keyHint: '', balance: null, balanceError: null, apiBase: API_BASE };
    let balance = null;
    let balanceError = null;
    try {
      balance = await fetchBalance(key, false);
    } catch (error) {
      balanceError = error instanceof HttpError ? error.message : '余额查询失败。';
    }
    return { hasKey: true, keyHint: '••••' + key.slice(-4), balance, balanceError, apiBase: API_BASE };
  }

  async function handleSetKey(body) {
    const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!key || key.length < 12 || /\s/.test(key)) {
      throw new HttpError(400, 'invalid_key', 'API Key 格式不正确，应该是控制台创建的 sk-xc-… 密钥。');
    }
    balanceCache = { at: 0, data: null };
    try {
      await fetchBalance(key, true);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, 'balance_failed', '无法连接小柴接口验证密钥，请检查网络后重试。');
    }
    credentials = { apiKey: key };
    await persistState(credPath, credentials);
    context.logger.info('key.saved');
    return statusPayload();
  }

  async function handleDeleteKey() {
    credentials = {};
    balanceCache = { at: 0, data: null };
    await persistState(credPath, credentials);
    context.logger.info('key.removed');
    return { hasKey: false, keyHint: '', balance: null, balanceError: null, apiBase: API_BASE };
  }

  async function handleCreateImage(body) {
    const key = savedKey();
    if (!key) throw new HttpError(400, 'missing_key', '还没有配置 API Key，请先点「API 设置」保存小柴密钥。');
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!MODEL_ID_RE.test(model)) throw new HttpError(400, 'invalid_model', '请选择有效的图片模型。');
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) throw new HttpError(400, 'invalid_prompt', '请填写提示词。');
    if (prompt.length > 8000) throw new HttpError(400, 'invalid_prompt', '提示词过长（上限 8000 字）。');
    let n = Number(body.n);
    if (!Number.isInteger(n) || n < 1) n = 1;
    if (n > 4) throw new HttpError(400, 'invalid_count', '单次最多生成 4 张，请把数量改为 1–4。');
    let size = '';
    if (typeof body.size === 'string' && body.size.trim()) {
      size = body.size.trim();
      if (!SIZE_RE.test(size)) throw new HttpError(400, 'invalid_size', '尺寸格式应为「宽x高」，例如 1024x1024。');
    }
    const refsRaw = Array.isArray(body.refs) ? body.refs : [];
    if (refsRaw.length > MAX_REF_IMAGES) throw new HttpError(400, 'too_many_refs', `参考图最多 ${MAX_REF_IMAGES} 张。`);
    const refs = refsRaw.map((ref) => {
      const dataUrl = ref && typeof ref.dataUrl === 'string' ? ref.dataUrl : '';
      validateDataUrlImage(dataUrl, '参考图');
      return { name: ref && typeof ref.name === 'string' ? ref.name : '', dataUrl };
    });
    const now = new Date().toISOString();
    const task = normalizeTask({
      id: newInternalId(),
      kind: 'image',
      providerId: newProviderTaskId(),
      model,
      modelName: modelNameFor(model),
      prompt,
      params: { size: size || null, n, refs: refs.length },
      status: 'running',
      createdAt: now,
      updatedAt: now
    });
    tasks.set(task.id, task);
    await persistTasks();
    context.logger.info('image.submitted', { taskId: task.id, references: refs.length });
    void runImageTask(task, { model, prompt, size, n, refs });
    return { task: dto(task) };
  }

  async function handleCreateVideo(body) {
    const key = savedKey();
    if (!key) throw new HttpError(400, 'missing_key', '还没有配置 API Key，请先点「API 设置」保存小柴密钥。');
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!MODEL_ID_RE.test(model)) throw new HttpError(400, 'invalid_model', '请选择有效的视频模型。');
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) throw new HttpError(400, 'invalid_prompt', '请填写提示词。');
    if (prompt.length > 8000) throw new HttpError(400, 'invalid_prompt', '提示词过长（上限 8000 字）。');
    const payload = { model, prompt };
    let seconds = null;
    if (body.seconds !== undefined && body.seconds !== null && body.seconds !== '') {
      seconds = Number(body.seconds);
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 120) throw new HttpError(400, 'invalid_seconds', '视频秒数不正确。');
      payload.seconds = seconds;
    }
    let aspectRatio = '';
    if (typeof body.aspectRatio === 'string' && body.aspectRatio.trim()) {
      aspectRatio = body.aspectRatio.trim();
      if (!RATIO_RE.test(aspectRatio)) throw new HttpError(400, 'invalid_ratio', '画幅比例格式应为「宽:高」，例如 16:9。');
      payload.aspect_ratio = aspectRatio;
    }
    let resolution = '';
    if (typeof body.resolution === 'string' && body.resolution.trim()) {
      resolution = body.resolution.trim();
      if (!RESOLUTION_RE.test(resolution)) throw new HttpError(400, 'invalid_resolution', '清晰度格式不正确。');
      payload.resolution = resolution;
    }
    const imagesRaw = Array.isArray(body.images) ? body.images : [];
    if (imagesRaw.length > MAX_REF_IMAGES) throw new HttpError(400, 'too_many_refs', `参考图最多 ${MAX_REF_IMAGES} 张。`);
    const images = imagesRaw.map((item) => {
      const dataUrl = typeof item === 'string' ? item : item && typeof item.dataUrl === 'string' ? item.dataUrl : '';
      validateDataUrlImage(dataUrl, '参考图');
      return dataUrl;
    });
    if (images.length) payload.images = images;

    let res;
    try {
      res = await fetch(`${API_BASE}/videos`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: netSignal(60000)
      });
    } catch {
      if (context.signal.aborted) throw new HttpError(503, 'shutting_down', '服务正在停止。');
      throw new HttpError(502, 'network_error', '无法连接小柴视频接口，请检查网络后重试。');
    }
    if (!res.ok) {
      const serverMessage = await readErrorText(res);
      const status = res.status === 401 || res.status === 403 ? 400 : res.status === 402 || res.status === 429 ? res.status : res.status === 503 ? 503 : 502;
      throw new HttpError(status, 'provider_error', mapProviderStatus(res.status, serverMessage));
    }
    const json = await res.json().catch(() => null);
    const providerId = json && typeof json.id === 'string' ? json.id : '';
    if (!providerId) throw new HttpError(502, 'provider_error', '视频接口没有返回任务编号，请稍后重试。');
    const now = new Date().toISOString();
    const task = normalizeTask({
      id: newInternalId(),
      kind: 'video',
      providerId,
      model,
      modelName: modelNameFor(model),
      prompt,
      params: { seconds, aspectRatio: aspectRatio || null, resolution: resolution || null, refs: images.length },
      status: 'running',
      priceCny: numOr(json.price_cny, null),
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: Date.now()
    });
    tasks.set(task.id, task);
    await persistTasks();
    context.logger.info('video.submitted', { taskId: task.id, references: images.length });
    return { task: dto(task) };
  }

  async function handleDeleteTask(id) {
    const task = tasks.get(id);
    if (!task) throw new HttpError(404, 'not_found', '记录不存在或已被删除。');
    const files = task.output && Array.isArray(task.output.files) ? task.output.files : [];
    for (const file of files) {
      if (file && typeof file.file === 'string' && !file.file.includes('/') && !file.file.includes('\\')) {
        await unlink(join(outputsDir, file.file)).catch(() => undefined);
      }
    }
    tasks.delete(id);
    await persistTasks();
    context.logger.info('task.deleted', { taskId: id });
    return { ok: true };
  }

  async function serveTaskFile(req, res, taskId, index) {
    const task = tasks.get(taskId);
    const file = task && task.output && Array.isArray(task.output.files) ? task.output.files[index] : null;
    if (!file || typeof file.file !== 'string' || file.file.includes('/') || file.file.includes('\\')) {
      throw new HttpError(404, 'not_found', '文件不存在。');
    }
    const filePath = join(outputsDir, file.file);
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new HttpError(404, 'not_found', '文件已被清理或不存在。');
    }
    const mime = typeof file.mime === 'string' ? file.mime : 'application/octet-stream';
    const range = req.headers.range;
    if (typeof range === 'string' && /^bytes=\d*-\d*$/.test(range.trim())) {
      const [startText, endText] = range.trim().replace('bytes=', '').split('-');
      let start = startText ? Number(startText) : NaN;
      let end = endText ? Number(endText) : NaN;
      if (!Number.isFinite(start)) {
        const suffix = Number(endText);
        start = Number.isFinite(suffix) ? Math.max(0, info.size - suffix) : 0;
        end = info.size - 1;
      } else if (!Number.isFinite(end) || end >= info.size) {
        end = info.size - 1;
      }
      if (start > end || start >= info.size) {
        res.writeHead(416, { 'content-range': `bytes */${info.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'content-type': mime,
        'content-length': end - start + 1,
        'content-range': `bytes ${start}-${end}/${info.size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(filePath, { start, end });
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': mime,
      'content-length': info.size,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  async function handleGetDraft() {
    return { draft };
  }

  async function handlePutDraft(body) {
    const next = {
      image: sanitizeDraftPart(body && body.image),
      video: sanitizeDraftPart(body && body.video)
    };
    draft = next;
    await persistState(draftPath, draft);
    return { ok: true };
  }

  // ---------- static files ----------
  const staticFiles = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/studio', ['index.html', 'text/html; charset=utf-8']],
    ['/assets/styles.css', ['styles.css', 'text/css; charset=utf-8']],
    ['/assets/app.js', ['app.js', 'text/javascript; charset=utf-8']]
  ]);

  async function serveStatic(res, pathname) {
    const entry = staticFiles.get(pathname);
    if (!entry) return false;
    const content = await readFile(join(clientRoot, entry[0]));
    res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store', 'content-length': content.length });
    res.end(content);
    return true;
  }

  // ---------- request router ----------
  async function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (pathname === '/api/status' && method === 'GET') return sendJson(res, 200, await statusPayload());
    if (pathname === '/api/key' && method === 'POST') return sendJson(res, 200, await handleSetKey(await readJson(req)));
    if (pathname === '/api/key' && method === 'DELETE') return sendJson(res, 200, await handleDeleteKey());
    if (pathname === '/api/models' && method === 'GET') {
      const force = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, await getModels(force));
    }
    if (pathname === '/api/tasks' && method === 'GET') {
      if (url.searchParams.get('refresh') === '1') void refreshPending();
      return sendJson(res, 200, { tasks: listTaskDtos() });
    }
    if (pathname === '/api/images' && method === 'POST') return sendJson(res, 202, await handleCreateImage(await readJson(req)));
    if (pathname === '/api/videos' && method === 'POST') return sendJson(res, 202, await handleCreateVideo(await readJson(req)));
    if (pathname === '/api/draft' && method === 'GET') return sendJson(res, 200, await handleGetDraft());
    if (pathname === '/api/draft' && method === 'PUT') return sendJson(res, 200, await handlePutDraft(await readJson(req)));

    const fileRoute = /^\/api\/files\/([A-Za-z0-9_]+)\/(\d+)$/.exec(pathname);
    if (fileRoute && (method === 'GET' || method === 'HEAD')) return serveTaskFile(req, res, fileRoute[1], Number(fileRoute[2]));

    const deleteRoute = /^\/api\/tasks\/([A-Za-z0-9_]+)$/.exec(pathname);
    if (deleteRoute && method === 'DELETE') return sendJson(res, 200, await handleDeleteTask(deleteRoute[1]));

    if (method === 'GET' && (await serveStatic(res, pathname))) return;
    throw new HttpError(404, 'not_found', '未找到该接口。');
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error) => sendError(res, error));
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  let disposal = null;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      setTimeout(resolve, 1500);
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
