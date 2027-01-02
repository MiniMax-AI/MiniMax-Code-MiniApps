// @ts-check

import { access, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';

const STATE_FILE = 'drawing.json';
const MAX_STATE_BODY = 16 * 1024 * 1024;
const MAX_PNG_BODY = 32 * 1024 * 1024;
const MAX_STROKES = 5000;
const MAX_POINTS_PER_STROKE = 20000;
const MAX_POINTS_TOTAL = 600000;
const MAX_COORD = 100000;

const TOOLS = new Set(['pen', 'eraser', 'line', 'arrow', 'rect', 'ellipse']);
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/* ---------- H3 image generation (local account lease + matrix connector API) ---------- */

const CLOUD_API = 'https://agent.minimax.cn/minimax-cloud/api/v1/connectors';
const AI_TOOLS = {
  generate: { provider: 'matrix', provider_tool_name: 'matrix_generate_image', runtime_tool_name: 'connector__matrix__generate_image' },
  upload: { provider: 'matrix', provider_tool_name: 'matrix_upload_temp_url', runtime_tool_name: 'connector__matrix__upload_temp_url' },
  asset: { provider: 'matrix', provider_tool_name: 'get_asset_url', runtime_tool_name: 'connector__matrix__get_asset_url' },
};

// Hidden prompt guidance: the sketch (Picture 1) is the layout authority; the model only cleans and finishes it.
const AI_PROMPT_PREFIX = [
  'Turn Picture 1, a rough hand-drawn sketch made by the artist, into a finished, publication-quality illustration.',
  'Picture 1 is the layout and shaping guide: keep its composition, subject placement, proportions, pose, silhouette and the arrangement of every element faithful to the sketch; do not add, remove or relocate major elements.',
  'Clean up the loose hand-drawn strokes: close small gaps naturally, make lines confident and deliberate, and infer and complete the details, forms and anatomy that the sketch implies.',
  'Render it fully with coherent lighting, clean edges and rich material detail. No leftover construction lines, no stray scribbles, no text, no lettering, no watermark, no border, no signature.',
].join(' ');

const AI_STYLE_PROMPTS = {
  anime: ' Japanese anime illustration style: crisp ink outline, cel shading with flat base colors and clean hard-edged shadows, vivid harmonious palette, expressive eyes and detailed hair.',
  manga: ' Black-and-white Japanese manga art: sharp ink linework, screentone dot shading, dramatic hatching and high-contrast monochrome shadows, printed manga page finish.',
  watercolor: ' Soft watercolor illustration: translucent pigment washes, gentle color blooms, fine pigment granulation, warm textured watercolor paper, delicate hand-inked linework.',
  impasto: ' Digital impasto painting: visible thick brush texture, rich color blending, painterly light and shadow, semi-realistic finished illustration with depth.',
  lineart: ' Clean refined line art only: black ink outlines on a plain white background, no color and no shading; confident uniform linework with the details of the sketch cleaned and completed.',
};

/** @param {string} styleId @param {string} userText */
function composeAiPrompt(styleId, userText) {
  let prompt = AI_PROMPT_PREFIX;
  const style = AI_STYLE_PROMPTS[styleId];
  if (style) prompt += style;
  const extra = String(userText || '').trim().replace(/\s+/g, ' ');
  if (extra) prompt += ' Additional direction from the artist (follow it as much as the reference allows): ' + extra.slice(0, 600);
  return prompt;
}

const MCODE_HOME = process.env.MCODE_DATA_HOME || join(homedir(), '.minimax');

/** @param {string} text */
function parseLeaseCmd(text) {
  /** @param {string} key */
  const pick = (key) => {
    const re = new RegExp('set\\s+"?' + key + '=(.*?)"?(?:\\r?\\n|$)', 'gi');
    let val = null;
    for (const m of text.matchAll(re)) {
      const v = (m[1] || '').trim();
      if (v) val = v;
    }
    return val;
  };
  return { endpoint: pick('MCODE_AUTH_BROKER_ENDPOINT'), capFile: pick('MCODE_AUTH_BROKER_CAPABILITY_FILE') };
}

async function collectLeaseCandidates() {
  const bin = join(MCODE_HOME, 'bin');
  /** @type {string[]} */
  const files = [];
  for (const name of ['mcode-tools-cn.cmd', 'mcode-tools-global.cmd']) {
    try {
      for (const d of await readdir(bin, { withFileTypes: true })) {
        if (d.isDirectory()) files.push(join(bin, d.name, name));
      }
    } catch { /* bin missing */ }
  }
  files.push(join(bin, 'mcode-tools-cn.cmd'), join(bin, 'mcode-tools-global.cmd'));
  /** @type {{ endpoint: string, capFile: string }[]} */
  const cands = [];
  const seen = new Set();
  /** @param {string|null} endpoint @param {string|null} capFile */
  const add = (endpoint, capFile) => {
    if (!endpoint || !capFile) return;
    const key = endpoint + '|' + capFile;
    if (seen.has(key)) return;
    seen.add(key);
    cands.push({ endpoint, capFile });
  };
  if (process.env.MCODE_AUTH_BROKER_ENDPOINT && process.env.MCODE_AUTH_BROKER_CAPABILITY_FILE) {
    add(process.env.MCODE_AUTH_BROKER_ENDPOINT, process.env.MCODE_AUTH_BROKER_CAPABILITY_FILE);
  }
  for (const f of files) {
    try {
      const parsed = parseLeaseCmd(await readFile(f, 'utf8'));
      add(parsed.endpoint, parsed.capFile);
    } catch { /* skip missing */ }
  }
  return cands;
}

/** @param {string} endpoint @param {string} capability @param {number} [minValidityMs] */
function leaseOnce(endpoint, capability, minValidityMs = 300000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('lease_timeout')); }, 6000);
    socket.on('connect', () => {
      const payload = Buffer.from(JSON.stringify({ version: 1, requestId: randomUUID(), capability, method: 'lease', minValidityMs }), 'utf8');
      const prefix = Buffer.allocUnsafe(4);
      prefix.writeUInt32BE(payload.length, 0);
      socket.write(Buffer.concat([prefix, payload]));
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const len = buffer.readUInt32BE(0);
        if (buffer.length < 4 + len) break;
        try {
          const frame = JSON.parse(buffer.subarray(4, 4 + len).toString('utf8'));
          clearTimeout(timer);
          socket.end();
          resolve(frame);
        } catch (e) {
          clearTimeout(timer);
          socket.destroy();
          reject(e);
        }
        return;
      }
    });
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/** @type {{ token: string, at: number } | null} */
let aiLeaseCache = null;

/** @param {boolean} [force] */
async function resolveAiLease(force) {
  if (aiLeaseCache && !force && Date.now() - aiLeaseCache.at < 8 * 60 * 1000) return aiLeaseCache.token;
  const cands = await collectLeaseCandidates();
  for (const c of cands) {
    try {
      const capability = (await readFile(c.capFile, 'utf8')).trim();
      const frame = await leaseOnce(c.endpoint, capability);
      const result = frame && frame.result ? frame.result : {};
      const token = result.accessToken || result.access_token || result.token;
      if (!token) continue;
      aiLeaseCache = { token: String(token), at: Date.now() };
      return aiLeaseCache.token;
    } catch { /* try next candidate */ }
  }
  aiLeaseCache = null;
  throw new Error('lease_unavailable');
}

/**
 * @param {string} toolName
 * @param {Record<string, any>} args
 * @param {number} timeoutMs
 * @param {AbortSignal} [extSignal]
 */
async function cloudTool(toolName, args, timeoutMs, extSignal) {
  const tool = AI_TOOLS[toolName];
  if (!tool) throw new Error('unknown_tool');
  /** @param {boolean} forceLease */
  const once = async (forceLease) => {
    const token = await resolveAiLease(forceLease);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 60000);
    const onAbort = () => controller.abort();
    if (extSignal) {
      if (extSignal.aborted) controller.abort();
      else extSignal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const res = await fetch(CLOUD_API + '/tools/call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({
          provider: tool.provider,
          provider_tool_name: tool.provider_tool_name,
          runtime_tool_name: tool.runtime_tool_name,
          arguments_json: JSON.stringify(args),
        }),
        signal: controller.signal,
      });
      return { status: res.status, text: await res.text() };
    } finally {
      clearTimeout(timer);
      if (extSignal) extSignal.removeEventListener('abort', onAbort);
    }
  };
  let r = await once(false);
  if (r.status === 401) r = await once(true);
  if (r.status === 403) aiLeaseCache = null;
  if (r.status !== 200) throw new Error('cloud_http_' + r.status);
  /** @type {any} */
  let outer;
  try { outer = JSON.parse(r.text); } catch { throw new Error('cloud_bad_response'); }
  if (outer && typeof outer === 'object') {
    if (typeof outer.result_json === 'string') {
      try { return JSON.parse(outer.result_json); } catch { return outer; }
    }
    if (typeof outer.result === 'string') {
      try { return JSON.parse(outer.result); } catch { return outer; }
    }
  }
  return outer;
}

/* ---------- screen capture (Windows / PowerShell) ---------- */

const CAPTURE_PS1 = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  'Add-Type -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\' -Name Native -Namespace Cap',
  '[void][Cap.Native]::SetProcessDPIAware()',
  '$x = [int]$env:DRAW_CAP_X; $y = [int]$env:DRAW_CAP_Y; $w = [int]$env:DRAW_CAP_W; $h = [int]$env:DRAW_CAP_H',
  '$bmp = New-Object System.Drawing.Bitmap $w, $h',
  '$g = [System.Drawing.Graphics]::FromImage($bmp)',
  '$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))',
  '$bmp.Save($env:DRAW_CAP_OUT, [System.Drawing.Imaging.ImageFormat]::Png)',
  '$g.Dispose(); $bmp.Dispose()',
].join('\r\n');

/**
 * @param {string} scriptPath
 * @param {Record<string, string>} envVars
 * @param {number} timeoutMs
 */
function runPsCapture(scriptPath, envVars, timeoutMs) {
  return new Promise((resolve) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], {
        env: Object.assign({}, process.env, envVars),
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch {
      resolve({ ok: false, message: 'spawn_failed' });
      return;
    }
    let errText = '';
    let done = false;
    const finish = (/** @type {{ ok: boolean, message?: string }} */ value) => { if (!done) { done = true; resolve(value); } };
    if (child.stderr) child.stderr.on('data', (chunk) => { if (errText.length < 2000) errText += String(chunk); });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish({ ok: false, message: 'timeout' }); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); finish({ ok: false, message: 'spawn_error' }); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, message: (errText || 'exit ' + code).replace(/\s+/g, ' ').trim().slice(0, 200) });
    });
  });
}

/** @param {unknown} value */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** @param {number} value */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/** @param {unknown} raw */
function cleanStroke(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = /** @type {Record<string, any>} */ (raw);
  const { id, tool, color, size } = item;
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  if (typeof tool !== 'string' || !TOOLS.has(tool)) return null;
  if (!isFiniteNumber(size) || size < 1 || size > 120) return null;
  const colorOk = tool === 'eraser' ? true : typeof color === 'string' && HEX_RE.test(color);
  if (!colorOk) return null;
  const cleanColor = tool === 'eraser' ? '#000000' : String(color).toLowerCase();
  const cleanSize = round2(/** @type {number} */ (size));

  if (tool === 'pen' || tool === 'eraser') {
    const pts = item.pts;
    if (!Array.isArray(pts) || pts.length < 1 || pts.length > MAX_POINTS_PER_STROKE) return null;
    const out = [];
    for (const p of pts) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const x = p[0];
      const y = p[1];
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
      if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return null;
      out.push([round2(x), round2(y)]);
    }
    /** @type {Record<string, any>} */
    const cleanFree = { id, tool, color: cleanColor, size: cleanSize, pts: out };
    if (tool === 'pen' && item.smooth === true) cleanFree.smooth = true;
    return cleanFree;
  }

  const { x1, y1, x2, y2 } = item;
  for (const v of [x1, y1, x2, y2]) {
    if (!isFiniteNumber(v) || Math.abs(v) > MAX_COORD) return null;
  }
  return { id, tool, color: cleanColor, size: cleanSize, x1: round2(x1), y1: round2(y1), x2: round2(x2), y2: round2(y2) };
}

/** @param {unknown} raw */
function cleanPrefs(raw) {
  /** @type {Record<string, any>} */
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const p = /** @type {Record<string, any>} */ (raw);
  if (typeof p.tool === 'string' && TOOLS.has(p.tool)) out.tool = p.tool;
  if (typeof p.color === 'string' && HEX_RE.test(p.color)) out.color = p.color.toLowerCase();
  if (isFiniteNumber(p.size)) out.size = Math.min(120, Math.max(1, round2(p.size)));
  if (typeof p.overlay === 'boolean') out.overlay = p.overlay;
  if (typeof p.correct === 'boolean') out.correct = p.correct;
  return out;
}

/** @param {unknown} raw */
function validateStatePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid_body' };
  const body = /** @type {Record<string, any>} */ (raw);
  if (!Array.isArray(body.strokes) || body.strokes.length > MAX_STROKES) return { ok: false, error: 'invalid_strokes' };
  /** @type {any[]} */
  const strokes = [];
  let points = 0;
  for (const item of body.strokes) {
    const stroke = cleanStroke(item);
    if (!stroke) return { ok: false, error: 'invalid_stroke' };
    points += Array.isArray(stroke.pts) ? stroke.pts.length : 1;
    if (points > MAX_POINTS_TOTAL) return { ok: false, error: 'too_many_points' };
    strokes.push(stroke);
  }
  return { ok: true, strokes, prefs: cleanPrefs(body.prefs) };
}

/** @param {unknown} raw */
function cleanState(raw) {
  const state = { version: 1, strokes: [], prefs: /** @type {Record<string, any>} */ ({}), updatedAt: /** @type {string|null} */ (null) };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return state;
  const body = /** @type {Record<string, any>} */ (raw);
  if (Array.isArray(body.strokes)) {
    let points = 0;
    for (const item of body.strokes.slice(0, MAX_STROKES)) {
      const stroke = cleanStroke(item);
      if (!stroke) continue;
      points += Array.isArray(stroke.pts) ? stroke.pts.length : 1;
      if (points > MAX_POINTS_TOTAL) break;
      state.strokes.push(stroke);
    }
  }
  state.prefs = cleanPrefs(body.prefs);
  if (typeof body.updatedAt === 'string') state.updatedAt = body.updatedAt;
  return state;
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @param {number} limit
 */
function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const error = /** @type {Error & { status?: number }} */ (new Error('payload_too_large'));
        error.status = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    request.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} payload */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

/** @param {import('node:http').ServerResponse} response @param {number} status @param {string} type @param {Buffer|string} body */
function sendText(response, status, type, body) {
  const buffer = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': buffer.length,
  });
  response.end(buffer);
}

/** @param {Date} date */
function compactStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

/** @param {string} target @param {string} payload */
async function atomicWrite(target, payload) {
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  await writeFile(tmp, payload, 'utf8');
  await rename(tmp, target);
}

/**
 * @param {any} context
 */
export async function start(context) {
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const [htmlBuf, jsBuf, cssBuf] = await Promise.all([
    readFile(join(clientDir, 'index.html')),
    readFile(join(clientDir, 'assets', 'app.js')),
    readFile(join(clientDir, 'assets', 'app.css')),
  ]);

  await mkdir(context.dataDir, { recursive: true });
  const statePath = join(context.dataDir, STATE_FILE);
  /** @type {{ version: number, strokes: any[], prefs: Record<string, any>, updatedAt: string|null }} */
  let state = { version: 1, strokes: [], prefs: {}, updatedAt: null };
  try {
    const parsed = JSON.parse(await readFile(statePath, 'utf8'));
    state = cleanState(parsed);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : 'parse_error';
    if (code !== 'ENOENT') {
      try {
        await rename(statePath, statePath + '.corrupt-' + Date.now());
      } catch {
        /* first run or already moved */
      }
      context.logger.warn('drawing.state.unreadable', { code: String(code) });
    }
  }

  /** @type {Promise<unknown>} */
  let writeChain = Promise.resolve();
  /** @param {any} next */
  function persist(next) {
    const payload = JSON.stringify(next);
    const run = writeChain.then(() => atomicWrite(statePath, payload));
    writeChain = run.catch(() => undefined);
    return run;
  }

  /* ---------- H3 image jobs & screen capture ---------- */

  const aiDir = join(context.dataDir, 'ai');
  const genDir = join(context.dataDir, 'generated');
  const capDir = join(context.dataDir, 'captures');
  const capScript = join(context.dataDir, 'capture-screen.ps1');
  await mkdir(aiDir, { recursive: true });
  await mkdir(genDir, { recursive: true });
  await mkdir(capDir, { recursive: true });
  await writeFile(capScript, CAPTURE_PS1, 'utf8');

  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** @type {string | null} */
  let activeJobId = null;

  /** @param {any} err */
  function aiFriendlyError(err) {
    const msg = err && err.message ? String(err.message) : 'unknown';
    if (msg === 'lease_unavailable' || msg === 'lease_timeout') return '生图服务暂不可用，请确认 MiniMax Code 正在运行后重试';
    if (msg.indexOf('cloud_http_401') === 0 || msg.indexOf('cloud_http_403') === 0) return '生图服务鉴权失败，请稍后重试';
    if (msg === 'unknown') return '生成失败';
    if (err && err.name === 'AbortError') return '生成已取消';
    return '生成失败（' + msg.slice(0, 60) + '）';
  }

  /** @param {string} filePath @param {AbortSignal} signal */
  async function uploadSketchForAi(filePath, signal) {
    const bytes = await readFile(filePath);
    const signed = await cloudTool('upload', { filename: 'sketch.png', mime_type: 'image/png' }, 30000, signal);
    if (!signed || !signed.upload_host || !signed.temp_url) throw new Error('upload_not_signed');
    const form = new FormData();
    for (const [k, v] of Object.entries(signed.fields || {})) form.append(k, String(v));
    form.append(signed.file_field_name || 'file', new Blob([bytes], { type: 'image/png' }), 'sketch.png');
    const res = await fetch(signed.upload_host, { method: 'POST', body: form, signal });
    if (!res.ok) throw new Error('upload_http_' + res.status);
    return String(signed.temp_url);
  }

  /** @param {any} job @param {string} inputPath @param {string} styleId @param {string} userPrompt */
  async function runAiJob(job, inputPath, styleId, userPrompt) {
    const signal = job.controller.signal;
    try {
      job.step = 'upload';
      const tempUrl = await uploadSketchForAi(inputPath, signal);
      job.step = 'generate';
      const prompt = composeAiPrompt(styleId, userPrompt);
      const gen = await cloudTool('generate', {
        requests: [{ prompt, reference_images: [{ url: tempUrl, mime_type: 'image/png' }], aspect_ratio: 'auto' }],
      }, 420000, signal);
      const items = (gen && (gen.success_items || (gen.data && gen.data.success_items))) || [];
      const item = items[0];
      if (!item || !item.node_id) {
        const fails = (gen && (gen.fail_items || gen.message)) || gen;
        throw new Error('no_result ' + JSON.stringify(fails).slice(0, 100));
      }
      job.step = 'download';
      const asset = await cloudTool('asset', { node_id: String(item.node_id) }, 30000, signal);
      const dl = asset && (asset.download_url || asset.url);
      if (!dl) throw new Error('no_asset_url');
      const res = await fetch(String(dl), { signal });
      if (!res.ok) throw new Error('download_http_' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      const fname = typeof item.file_name === 'string' ? item.file_name : '';
      const ext = /\.(png|jpe?g|webp)$/i.test(fname) ? '.' + fname.split('.').pop().toLowerCase() : '.jpg';
      const name = 'gen-' + compactStamp(new Date()) + '-' + job.id.slice(-4) + ext;
      const outPath = join(genDir, name);
      await writeFile(outPath, buf);
      job.step = 'done';
      job.status = 'done';
      job.result = { name, path: outPath, size: buf.length };
    } catch (err) {
      job.step = 'error';
      job.status = 'error';
      job.error = aiFriendlyError(err);
    } finally {
      if (activeJobId === job.id) activeJobId = null;
      try { await unlink(inputPath); } catch { /* ignore */ }
    }
  }

  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response @param {URLSearchParams} params */
  async function handleAiGenerate(request, response, params) {
    const style = String(params.get('style') || '');
    if (!Object.prototype.hasOwnProperty.call(AI_STYLE_PROMPTS, style)) {
      sendJson(response, 400, { error: 'invalid_style' });
      return;
    }
    const userPrompt = String(params.get('prompt') || '').slice(0, 600);
    if (activeJobId) {
      const cur = jobs.get(activeJobId);
      if (cur && cur.status === 'running') {
        sendJson(response, 409, { error: 'busy' });
        return;
      }
    }
    const png = await readBody(request, MAX_PNG_BODY);
    if (png.length < PNG_SIGNATURE.length || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      sendJson(response, 400, { error: 'invalid_png' });
      return;
    }
    const jobId = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const inputPath = join(aiDir, 'input-' + jobId + '.png');
    await writeFile(inputPath, png);
    const job = {
      id: jobId,
      status: 'running',
      step: 'upload',
      createdAt: Date.now(),
      result: /** @type {any} */ (null),
      error: /** @type {string | null} */ (null),
      controller: new AbortController(),
    };
    jobs.set(jobId, job);
    while (jobs.size > 24) {
      const oldest = jobs.keys().next().value;
      if (oldest === undefined || oldest === jobId) break;
      jobs.delete(oldest);
    }
    activeJobId = jobId;
    sendJson(response, 202, { ok: true, jobId });
    void runAiJob(job, inputPath, style, userPrompt);
  }

  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
  async function handleCapture(request, response) {
    if (process.platform !== 'win32') {
      sendJson(response, 501, { error: 'capture_unsupported' });
      return;
    }
    const raw = await readBody(request, 8 * 1024);
    /** @type {any} */
    let body = null;
    try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; }
    if (!body || typeof body !== 'object') {
      sendJson(response, 400, { error: 'invalid_body' });
      return;
    }
    const x = Math.round(Number(body.x));
    const y = Math.round(Number(body.y));
    const w = Math.round(Number(body.width));
    const h = Math.round(Number(body.height));
    if (![x, y, w, h].every(Number.isFinite) || w < 16 || h < 16 || w > 10000 || h > 10000 || Math.abs(x) > 30000 || Math.abs(y) > 30000) {
      sendJson(response, 400, { error: 'invalid_rect' });
      return;
    }
    const outPath = join(capDir, 'cap-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36) + '.png');
    const capped = await runPsCapture(capScript, {
      DRAW_CAP_X: String(x),
      DRAW_CAP_Y: String(y),
      DRAW_CAP_W: String(w),
      DRAW_CAP_H: String(h),
      DRAW_CAP_OUT: outPath,
    }, 20000);
    if (!capped.ok) {
      sendJson(response, 502, { error: 'capture_failed', detail: capped.message || '' });
      return;
    }
    /** @type {Buffer} */
    let bytes;
    try {
      bytes = await readFile(outPath);
    } catch {
      sendJson(response, 502, { error: 'capture_failed', detail: 'empty_capture' });
      return;
    }
    void unlink(outPath).catch(() => {});
    sendText(response, 200, 'image/png', bytes);
  }

  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response @param {string|null} kind */
  async function handleExport(request, response, kind) {
    const png = await readBody(request, MAX_PNG_BODY);
    if (png.length < PNG_SIGNATURE.length || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      sendJson(response, 400, { error: 'invalid_png' });
      return;
    }
    const exportDir = join(context.dataDir, 'exports');
    await mkdir(exportDir, { recursive: true });
    const base = (kind === 'notes' ? 'notes-' : 'drawing-') + compactStamp(new Date());
    let name = base + '.png';
    let filePath = join(exportDir, name);
    let written = false;
    for (let i = 1; i <= 200; i++) {
      try {
        await writeFile(filePath, png, { flag: 'wx' });
        written = true;
        break;
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        name = base + '-' + (i + 1) + '.png';
        filePath = join(exportDir, name);
      }
    }
    if (!written) {
      sendJson(response, 500, { error: 'export_failed' });
      return;
    }
    sendJson(response, 200, { ok: true, name, path: filePath });
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url || '/', 'http://miniapp.local');
      const method = request.method || 'GET';
      const pathname = url.pathname;

      try {
        if (method === 'GET' && pathname === '/dashboard') {
          sendText(response, 200, 'text/html; charset=utf-8', htmlBuf);
          return;
        }
        if (method === 'GET' && pathname === '/assets/app.js') {
          sendText(response, 200, 'text/javascript; charset=utf-8', jsBuf);
          return;
        }
        if (method === 'GET' && pathname === '/assets/app.css') {
          sendText(response, 200, 'text/css; charset=utf-8', cssBuf);
          return;
        }
        if (method === 'GET' && pathname === '/api/state') {
          sendJson(response, 200, { strokes: state.strokes, prefs: state.prefs, updatedAt: state.updatedAt });
          return;
        }
        if (method === 'PUT' && pathname === '/api/state') {
          const raw = await readBody(request, MAX_STATE_BODY);
          /** @type {unknown} */
          let parsed;
          try {
            parsed = JSON.parse(raw.toString('utf8'));
          } catch {
            sendJson(response, 400, { error: 'invalid_json' });
            return;
          }
          const checked = validateStatePayload(parsed);
          if (!checked.ok) {
            sendJson(response, 400, { error: checked.error });
            return;
          }
          const next = { version: 1, strokes: checked.strokes, prefs: checked.prefs, updatedAt: new Date().toISOString() };
          await persist(next);
          state = next;
          sendJson(response, 200, { ok: true, updatedAt: next.updatedAt });
          return;
        }
        if (method === 'POST' && pathname === '/api/export') {
          await handleExport(request, response, url.searchParams.get('kind'));
          return;
        }
        if (method === 'POST' && pathname === '/api/capture') {
          await handleCapture(request, response);
          return;
        }
        if (method === 'POST' && pathname === '/api/ai/generate') {
          await handleAiGenerate(request, response, url.searchParams);
          return;
        }
        if (method === 'GET' && pathname.indexOf('/api/ai/job/') === 0) {
          const id = pathname.slice('/api/ai/job/'.length);
          const job = jobs.get(id);
          if (!job) {
            sendJson(response, 404, { error: 'job_not_found' });
            return;
          }
          sendJson(response, 200, { id: job.id, status: job.status, step: job.step, result: job.result || null, error: job.error || null });
          return;
        }
        if (method === 'GET' && pathname === '/api/ai/gallery') {
          /** @type {{ name: string, size: number, mtime: number, path: string }[]} */
          const metas = [];
          try {
            for (const n of await readdir(genDir)) {
              if (!/^gen-[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(n)) continue;
              try {
                const full = join(genDir, n);
                const s = await stat(full);
                if (s.isFile()) metas.push({ name: n, size: s.size, mtime: s.mtimeMs, path: full });
              } catch { /* skip */ }
            }
          } catch { /* empty */ }
          metas.sort((a, b) => b.mtime - a.mtime);
          sendJson(response, 200, { images: metas.slice(0, 12) });
          return;
        }
        if (method === 'GET' && pathname.indexOf('/api/ai/file/') === 0) {
          /** @type {string} */
          let name = '';
          try { name = decodeURIComponent(pathname.slice('/api/ai/file/'.length)); } catch { name = ''; }
          if (!/^gen-[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(name)) {
            sendJson(response, 404, { error: 'not_found' });
            return;
          }
          try {
            const bytes = await readFile(join(genDir, name));
            const type = /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg';
            sendText(response, 200, type, bytes);
          } catch {
            sendJson(response, 404, { error: 'not_found' });
          }
          return;
        }
        sendJson(response, 404, { error: 'not_found' });
      } catch (error) {
        const status = error && typeof error === 'object' && 'status' in error && error.status === 413 ? 413 : 500;
        if (status === 413) {
          sendJson(response, 413, { error: 'payload_too_large' });
          return;
        }
        context.logger.warn('drawing.request_failed', { path: pathname, method });
        if (!response.headersSent) sendJson(response, 500, { error: 'internal_error' });
        else response.end();
      }
    })();
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('drawing.server.ready');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const job of jobs.values()) {
      try { if (job && job.controller) job.controller.abort(); } catch { /* ignore */ }
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    await writeChain.catch(() => undefined);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
