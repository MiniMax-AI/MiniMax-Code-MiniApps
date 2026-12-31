// MOSS-Image Mini App - Node service
// Bridges the Mini App page to the local ComfyUI service that Kano manages.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';

const COMFY_BASE = 'http://127.0.0.1:8188';
const ASPECTS = new Set([
  '1:1 (Square)',
  '3:2 (Photo)',
  '2:3 (Portrait Photo)',
  '4:3 (Standard)',
  '3:4 (Portrait Standard)',
  '16:9 (Widescreen)',
  '9:16 (Portrait Widescreen)',
  '21:9 (Ultrawide)',
]);
const LIMITS = {
  promptMax: 2000,
  negativeMax: 600,
  stepsMin: 4,
  stepsMax: 50,
  mpMin: 0.3,
  mpMax: 2.0,
  seedMax: 281474976710655,
  jobsMax: 40,
  jobsReturned: 20,
  bodyMax: 64 * 1024,
};
const DEFAULT_ASPECT = '1:1 (Square)';
const COMFY_DOWN_MESSAGE = '无法连接生成服务，请先在 Kano 中启动 ComfyUI。';
const STATUSES = new Set(['queued', 'running', 'succeeded', 'failed']);

/** @param {any} context */
export async function start(context) {
  const root = context.pluginRoot;
  const dataDir = context.dataDir;
  await mkdir(dataDir, { recursive: true });

  const [clientEntry, workflowRaw] = await Promise.all([
    readFile(join(root, 'miniapp/client/index.html'), 'utf8'),
    readFile(join(root, 'miniapp/node/workflow.json'), 'utf8'),
  ]);
  const workflowTemplate = JSON.parse(workflowRaw);

  const jobsFile = join(dataDir, 'jobs.json');
  const activeFile = join(dataDir, 'active.json');

  /** @type {any[]} */
  let jobs = [];
  /** @type {{jobId: string} | null} */
  let active = null;
  /** @type {string | null} */
  let storageWarning = null;
  let chain = Promise.resolve();

  function withLock(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function readJsonFile(file) {
    try {
      const raw = await readFile(file, 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function quarantine(file) {
    try {
      await rename(file, file + '.corrupt-' + Date.now());
    } catch {
      /* keep original file if the backup rename is not possible */
    }
  }

  function isValidJob(job) {
    return Boolean(job) && typeof job === 'object'
      && typeof job.id === 'string' && typeof job.promptId === 'string'
      && typeof job.prompt === 'string' && STATUSES.has(job.status)
      && Array.isArray(job.images);
  }

  try {
    const loadedJobs = await readJsonFile(jobsFile);
    if (Array.isArray(loadedJobs)) {
      jobs = loadedJobs.filter(isValidJob);
    } else if (loadedJobs !== null) {
      storageWarning = '历史记录文件格式异常，已保留原文件备份。';
      await quarantine(jobsFile);
    }
    const loadedActive = await readJsonFile(activeFile);
    if (loadedActive && typeof loadedActive.jobId === 'string') {
      active = { jobId: loadedActive.jobId };
    }
  } catch {
    storageWarning = '读取本机历史记录失败，原文件已保留。';
    context.logger.warn?.('moss.storage.read_failed');
    await quarantine(jobsFile);
  }

  async function writeJsonAtomic(file, data) {
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(tmp, JSON.stringify(data), 'utf8');
    await rename(tmp, file);
  }

  async function persistJobs() {
    if (jobs.length > LIMITS.jobsMax) jobs = jobs.slice(0, LIMITS.jobsMax);
    await writeJsonAtomic(jobsFile, jobs);
  }

  async function persistActive() {
    await writeJsonAtomic(activeFile, active ? { jobId: active.jobId } : null);
  }

  // ---- ComfyUI bridge ----
  /** @type {Set<AbortController>} */
  const inflight = new Set();

  async function comfyFetch(path, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    inflight.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(COMFY_BASE + path, { ...options, signal: controller.signal });
      return res;
    } finally {
      clearTimeout(timer);
      inflight.delete(controller);
    }
  }

  function deviceLabel(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    const parts = raw.split(':');
    let name = raw;
    if (/^[a-zA-Z]+\d+$/.test(parts[0].trim()) && parts.length > 1) {
      name = parts.slice(1).join(':').trim();
    }
    const idx = name.lastIndexOf(' : ');
    if (idx > 0) name = name.slice(0, idx).trim();
    return name || null;
  }

  async function probeComfy() {
    try {
      const res = await comfyFetch('/api/system_stats', {}, 2500);
      if (!res.ok) return { connected: false };
      const data = await res.json();
      const dev = Array.isArray(data.devices) && data.devices[0] ? data.devices[0] : null;
      let queueRunning = 0;
      let queuePending = 0;
      try {
        const qr = await comfyFetch('/api/queue', {}, 2500);
        if (qr.ok) {
          const q = await qr.json();
          queueRunning = Array.isArray(q.queue_running) ? q.queue_running.length : 0;
          queuePending = Array.isArray(q.queue_pending) ? q.queue_pending.length : 0;
        }
      } catch {
        /* queue probe is best-effort */
      }
      return {
        connected: true,
        comfy: {
          version: data && data.system && typeof data.system.comfyui_version === 'string' ? data.system.comfyui_version : null,
          deviceName: deviceLabel(dev && dev.name),
          vramTotal: dev && typeof dev.vram_total === 'number' ? dev.vram_total : null,
          vramFree: dev && typeof dev.vram_free === 'number' ? dev.vram_free : null,
          queueRunning,
          queuePending,
        },
      };
    } catch {
      return { connected: false };
    }
  }

  function publicJob(job) {
    if (!job) return null;
    return {
      id: job.id,
      prompt: job.prompt,
      negative: job.negative,
      aspect: job.aspect,
      megapixels: job.megapixels,
      steps: job.steps,
      seed: job.seed,
      enhance: job.enhance,
      status: job.status,
      error: job.error || null,
      createdAtMs: job.createdAtMs,
      finishedAtMs: job.finishedAtMs || null,
      images: Array.isArray(job.images) ? job.images.map((im) => ({ filename: im.filename, subfolder: im.subfolder || '', type: im.type || 'output' })) : [],
    };
  }

  async function settleJob(job, status, error) {
    job.status = status;
    job.error = error || null;
    if (status === 'succeeded' || status === 'failed') {
      job.finishedAtMs = Date.now();
      active = null;
      await persistJobs();
      await persistActive();
      context.logger.info?.('moss.job.' + status, { jobId: job.id });
    }
  }

  async function refreshActiveLocked() {
    if (!active) return;
    const job = jobs.find((j) => j.id === active.jobId);
    if (!job) {
      active = null;
      await persistActive();
      return;
    }
    if (job.status === 'succeeded' || job.status === 'failed') {
      active = null;
      await persistActive();
      return;
    }
    // 1) Check whether ComfyUI already finished the prompt.
    try {
      const hr = await comfyFetch('/api/history/' + encodeURIComponent(job.promptId), {}, 6000);
      if (hr.ok) {
        const hist = await hr.json();
        const entry = hist && typeof hist === 'object' ? hist[job.promptId] : null;
        if (entry) {
          const st = entry.status && entry.status.status_str;
          if (st === 'success') {
            const images = [];
            const outputs = entry.outputs && typeof entry.outputs === 'object' ? entry.outputs : {};
            for (const out of Object.values(outputs)) {
              if (out && Array.isArray(out.images)) {
                for (const im of out.images) {
                  if (im && typeof im.filename === 'string') {
                    images.push({
                      filename: im.filename,
                      subfolder: typeof im.subfolder === 'string' ? im.subfolder : '',
                      type: im.type === 'temp' ? 'temp' : 'output',
                    });
                  }
                }
              }
            }
            if (images.length > 0) {
              job.images = images;
              job.missingSince = null;
              await settleJob(job, 'succeeded', null);
            } else {
              await settleJob(job, 'failed', '生成完成但没有返回图片。');
            }
            return;
          }
          if (st === 'error') {
            await settleJob(job, 'failed', '模型执行出错，请调整提示词或参数后重试。');
            return;
          }
        }
      }
    } catch {
      return; // ComfyUI unreachable right now; keep the job pending.
    }
    // 2) Not in history yet: inspect the queue to update status.
    try {
      const qr = await comfyFetch('/api/queue', {}, 6000);
      if (!qr.ok) return;
      const q = await qr.json();
      const running = Array.isArray(q.queue_running) ? q.queue_running : [];
      const pending = Array.isArray(q.queue_pending) ? q.queue_pending : [];
      const inRunning = running.some((it) => Array.isArray(it) && it[1] === job.promptId);
      const inPending = pending.some((it) => Array.isArray(it) && it[1] === job.promptId);
      if (inRunning) {
        if (job.status !== 'running') { job.status = 'running'; await persistJobs(); }
        job.missingSince = null;
      } else if (inPending) {
        job.missingSince = null;
      } else {
        job.missingSince = job.missingSince || Date.now();
        if (Date.now() - job.missingSince > 8000) {
          await settleJob(job, 'failed', '任务已中断（ComfyUI 可能已重启）。');
        }
      }
    } catch {
      /* ignore transient queue errors */
    }
  }

  function validateInput(body) {
    if (!body || typeof body !== 'object') return { error: '请求格式不正确。' };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) return { error: '请填写提示词。' };
    if (prompt.length > LIMITS.promptMax) return { error: '提示词过长（最多 2000 字）。' };
    const negative = typeof body.negative === 'string' ? body.negative.trim() : '';
    if (negative.length > LIMITS.negativeMax) return { error: '反向提示词过长（最多 600 字）。' };
    const aspect = typeof body.aspect === 'string' && ASPECTS.has(body.aspect) ? body.aspect : DEFAULT_ASPECT;
    if (typeof body.aspect === 'string' && !ASPECTS.has(body.aspect)) return { error: '不支持的画面比例。' };
    const mpNum = Number(body.megapixels);
    if (!Number.isFinite(mpNum) || mpNum < LIMITS.mpMin || mpNum > LIMITS.mpMax) return { error: '画面尺寸超出支持范围。' };
    const megapixels = Math.round(mpNum * 100) / 100;
    const stepsNum = Number(body.steps);
    if (!Number.isInteger(stepsNum) || stepsNum < LIMITS.stepsMin || stepsNum > LIMITS.stepsMax) return { error: '采样步数需为 4–50 的整数。' };
    let seed;
    if (body.seed === null || body.seed === undefined || body.seed === '') {
      seed = randomInt(0, LIMITS.seedMax);
    } else {
      const seedNum = Number(body.seed);
      if (!Number.isInteger(seedNum) || seedNum < 0 || seedNum > LIMITS.seedMax) return { error: '随机种子无效。' };
      seed = seedNum;
    }
    const enhance = body.enhance !== false;
    return { value: { prompt, negative, aspect, megapixels, steps: stepsNum, seed, enhance } };
  }

  function applyWorkflow(input) {
    const wf = JSON.parse(JSON.stringify(workflowTemplate));
    wf['18:17'].inputs.value = input.prompt;
    wf['18:5'].inputs.text = input.negative;
    wf['18:7'].inputs.seed = input.seed;
    wf['18:7'].inputs.steps = input.steps;
    wf['18:7'].inputs.cfg = 2.5;
    wf['19'].inputs.aspect_ratio = input.aspect;
    wf['19'].inputs.megapixels = input.megapixels;
    wf['18:16'].inputs.switch = input.enhance;
    wf['9'].inputs.filename_prefix = 'moss_studio/moss_t2i';
    return wf;
  }

  async function submitGeneration(rawBody) {
    const checked = validateInput(rawBody);
    if (checked.error) return { status: 400, body: { error: 'invalid_input', message: checked.error } };
    const input = checked.value;
    return withLock(async () => {
      if (active) return { status: 409, body: { error: 'busy', message: '已有任务正在生成，请等待完成后再试。' } };
      let queueInfo;
      try {
        const qr = await comfyFetch('/api/queue', {}, 4000);
        if (!qr.ok) throw new Error('queue_unavailable');
        queueInfo = await qr.json();
      } catch {
        return { status: 503, body: { error: 'comfy_unreachable', message: COMFY_DOWN_MESSAGE } };
      }
      const running = Array.isArray(queueInfo.queue_running) ? queueInfo.queue_running.length : 0;
      const pending = Array.isArray(queueInfo.queue_pending) ? queueInfo.queue_pending.length : 0;
      if (running + pending > 0) return { status: 409, body: { error: 'busy', message: 'ComfyUI 正在处理其它任务，请稍后再试。' } };

      let wf;
      try {
        wf = applyWorkflow(input);
      } catch {
        context.logger.error?.('moss.workflow.template_invalid');
        return { status: 500, body: { error: 'internal', message: '工作流模板异常，请重新发布应用。' } };
      }
      const jobId = randomUUID();
      const payload = { prompt: wf, client_id: 'moss-studio-' + jobId };
      let parsed = null;
      let httpStatus = 0;
      try {
        const pr = await comfyFetch('/api/prompt', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }, 15000);
        httpStatus = pr.status;
        const text = await pr.text();
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      } catch {
        return { status: 502, body: { error: 'comfy_unreachable', message: '提交生成任务失败：' + COMFY_DOWN_MESSAGE } };
      }
      if (httpStatus !== 200 || !parsed || typeof parsed.prompt_id !== 'string') {
        context.logger.warn?.('moss.submit.rejected', { status: httpStatus });
        return { status: 502, body: { error: 'submit_failed', message: '生成服务拒绝了这次任务，请检查参数后重试。' } };
      }

      const job = {
        id: jobId,
        promptId: parsed.prompt_id,
        prompt: input.prompt,
        negative: input.negative,
        aspect: input.aspect,
        megapixels: input.megapixels,
        steps: input.steps,
        seed: input.seed,
        enhance: input.enhance,
        status: 'queued',
        error: null,
        createdAtMs: Date.now(),
        finishedAtMs: null,
        missingSince: null,
        images: [],
      };
      jobs.unshift(job);
      active = { jobId };
      try {
        await persistJobs();
        await persistActive();
      } catch {
        context.logger.error?.('moss.storage.write_failed');
        return { status: 500, body: { error: 'internal', message: '任务已提交，但保存记录失败。' } };
      }
      context.logger.info?.('moss.job.submitted', { jobId });
      return { status: 200, body: { job: publicJob(job) } };
    });
  }

  async function getState() {
    await withLock(refreshActiveLocked).catch(() => undefined);
    const probe = await probeComfy();
    let activeJob = null;
    if (active) {
      const found = jobs.find((j) => j.id === active.jobId);
      if (found) activeJob = publicJob(found);
    }
    return {
      connected: Boolean(probe.connected),
      comfy: probe.comfy || null,
      active: activeJob,
      jobs: jobs.slice(0, LIMITS.jobsReturned).map(publicJob),
      now: Date.now(),
      warning: storageWarning,
    };
  }

  // ---- HTTP plumbing ----
  function sendJson(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': body.length });
    res.end(body);
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          const err = new Error('too_large');
          err.code = 'TOO_LARGE';
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', (err) => reject(err));
    });
  }

  async function serveImage(res, jobId, index) {
    const job = jobs.find((j) => j.id === jobId);
    if (!job || !Array.isArray(job.images) || index < 0 || index >= job.images.length) {
      sendJson(res, 404, { error: 'not_found', message: '图片不存在。' });
      return;
    }
    const img = job.images[index];
    if (!img || typeof img.filename !== 'string') {
      sendJson(res, 404, { error: 'not_found', message: '图片不存在。' });
      return;
    }
    const allowedType = img.type === 'temp' ? 'temp' : 'output';
    const url = '/api/view?filename=' + encodeURIComponent(img.filename)
      + '&subfolder=' + encodeURIComponent(img.subfolder || '')
      + '&type=' + encodeURIComponent(allowedType);
    let up;
    try {
      up = await comfyFetch(url, {}, 25000);
    } catch {
      sendJson(res, 502, { error: 'comfy_unreachable', message: '暂时无法读取图片，请确认 ComfyUI 正在运行。' });
      return;
    }
    if (!up.ok) {
      sendJson(res, 502, { error: 'image_unavailable', message: '图片暂时不可用。' });
      return;
    }
    const buf = Buffer.from(await up.arrayBuffer());
    res.writeHead(200, {
      'content-type': up.headers.get('content-type') || 'image/png',
      'content-length': buf.length,
      'cache-control': 'private, max-age=86400',
    });
    res.end(buf);
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://miniapp.local');
    const pathname = url.pathname;
    if (req.method === 'GET' && (pathname === '/dashboard' || pathname === '/')) {
      const html = Buffer.from(clientEntry, 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': html.length });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, await getState());
      return;
    }
    if (req.method === 'POST' && pathname === '/api/generate') {
      let raw;
      try {
        const text = await readBody(req, LIMITS.bodyMax);
        raw = text ? JSON.parse(text) : null;
      } catch (error) {
        if (error && error.code === 'TOO_LARGE') { sendJson(res, 413, { error: 'too_large', message: '请求内容过大。' }); return; }
        sendJson(res, 400, { error: 'bad_request', message: '请求格式不正确。' });
        return;
      }
      const result = await submitGeneration(raw);
      sendJson(res, result.status, result.body);
      return;
    }
    const imgMatch = /^\/api\/image\/([0-9a-fA-F-]{36})\/(\d{1,2})$/.exec(pathname);
    if (req.method === 'GET' && imgMatch) {
      await serveImage(res, imgMatch[1].toLowerCase(), Number(imgMatch[2]));
      return;
    }
    sendJson(res, 404, { error: 'not_found', message: '未找到该资源。' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      context.logger.error?.('moss.request_failed', { code: error && error.code ? String(error.code) : 'E' });
      if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: '服务暂时不可用，请稍后重试。' });
      else {
        try { res.end(); } catch { /* ignore */ }
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info?.('moss.studio.listening');

  let disposed = false;
  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const controller of inflight) {
      try { controller.abort(); } catch { /* ignore */ }
    }
    inflight.clear();
    disposal = new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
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
