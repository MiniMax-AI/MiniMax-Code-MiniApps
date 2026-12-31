import { readFile, writeFile, mkdir, open, rename } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

// 只读/只写使用者自己指定的那一个日志文件。路径不预置：
// 优先环境变量 TEA_LOG_PATH，其次是页面上填写并存进 dataDir 的设置。
const MAX_TEXT = 4000;

const ALLOWED_TYPE = new Set(['message', 'reply']);

// 收件人是一个名字或 all：限长、限字符，避免它变成注入通道。
function isValidTo(value) {
  return /^[^\s]{1,32}$/u.test(value) && !/[\\/"'<>\r\n]/.test(value);
}

let settingsPath = '';

async function readSettings() {
  try {
    return JSON.parse(await readFile(settingsPath, 'utf8'));
  } catch {
    return {};
  }
}

async function writeSettings(next) {
  const temporary = settingsPath + '.tmp';
  await writeFile(temporary, JSON.stringify(next, null, 2), 'utf8');
  await rename(temporary, settingsPath);
}

async function resolveLogPath() {
  if (process.env.TEA_LOG_PATH) return process.env.TEA_LOG_PATH;
  const settings = await readSettings();
  return typeof settings.logPath === 'string' ? settings.logPath.trim() : '';
}

async function resolveAuthor() {
  const settings = await readSettings();
  const author = typeof settings.author === 'string' ? settings.author.trim() : '';
  return author ? author.slice(0, 32) : '主持人';
}

function looksLikeLogPath(value) {
  if (!value) return false;
  if (!value.toLowerCase().endsWith('.jsonl')) return false;
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith('/');
}

async function parseLog(logPath) {
  let text = '';
  try {
    text = await readFile(logPath, 'utf8');
  } catch {
    return {
      exists: false,
      records: 0,
      physical: 0,
      blanks: 0,
      currentRound: '01',
      counts: {},
      rounds: {},
      recent: [],
      lastStop: null,
      parseFailures: 0,
    };
  }
  const parts = text.split(/\r?\n/);
  const physical = parts.length;
  const endsWithNewline = text.endsWith('\n');
  const blanks = parts.filter((line, index) => line.trim() === '' && !(endsWithNewline && index === parts.length - 1)).length;

  const records = [];
  let parseFailures = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const line = parts[index];
    if (line.trim() === '') continue;
    try {
      records.push({ ...JSON.parse(line), rec: records.length + 1, physical: index + 1 });
    } catch {
      parseFailures += 1;
      // 粘行：一条物理行里挤了两条 JSON，按对象边界拆开
      const pieces = line.replace(/\}\s*\{/g, '}\n{').split('\n');
      for (const piece of pieces) {
        if (!piece.trim()) continue;
        try {
          records.push({ ...JSON.parse(piece), rec: records.length + 1, physical: index + 1 });
        } catch {
          /* 这段真的坏了，跳过并计数 */
        }
      }
    }
  }

  const counts = {};
  const rounds = {};
  for (const record of records) {
    const who = String(record.from ?? '?');
    counts[who] = (counts[who] ?? 0) + 1;
    const round = String(record.round ?? '');
    rounds[round] = (rounds[round] ?? 0) + 1;
  }
  const last = records[records.length - 1];
  const stop = [...records].reverse().find((record) => record.type === 'stop');

  return {
    exists: true,
    records: records.length,
    physical,
    blanks,
    currentRound: last ? String(last.round ?? '01') : '01',
    counts,
    rounds,
    lastStop: stop ? { rec: stop.rec, id: stop.id, round: stop.round } : null,
    parseFailures,
    recent: records.slice(-40).reverse(),
  };
}

function buildMessage({ round, to, type, text, replyTo, author }) {
  const message = {
    round,
    id: randomUUID(),
    from: author,
    to,
    type,
    text,
  };
  if (type === 'reply' && replyTo) message.reply_to = replyTo;
  return message;
}

async function appendWithPowerShell(logPath, message) {
  const scriptPath = join(pluginRoot, 'miniapp/node/append.ps1');
  const tempPath = join(dataDir, 'pending-line.txt');
  await mkdir(dataDir, { recursive: true });
  // 临时文件：第 1 行是日志路径，第 2 行是要写入的那一行 JSON。
  // 路径不进命令行——它是页面传来的用户输入。
  await writeFile(tempPath, logPath + '\n' + JSON.stringify(message) + '\n', 'utf8');
  return new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-TempFile', tempPath],
      { windowsHide: true },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', () => resolve({ ok: false, error: 'spawn_failed' }));
    child.on('close', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop() ?? '';
      try {
        const parsed = JSON.parse(line);
        resolve(parsed.ok ? parsed : { ok: false, error: parsed.error ?? 'append_failed' });
      } catch {
        resolve({ ok: false, error: code === 2 ? 'locked' : 'append_failed', detail: err.slice(0, 120) });
      }
    });
  });
}

async function appendWithNode(logPath, message) {
  const handle = await open(logPath, 'a');
  try {
    await handle.write(Buffer.from(JSON.stringify(message) + '\n', 'utf8'));
    return { ok: true };
  } finally {
    await handle.close();
  }
}

async function appendMessage(logPath, message) {
  const viaPowerShell = await appendWithPowerShell(logPath, message);
  if (viaPowerShell.ok) return viaPowerShell;
  if (viaPowerShell.error === 'locked') return { ok: false, error: 'locked' };
  // 独占写不可用时退回普通追加，并如实标记
  try {
    await appendWithNode(logPath, message);
    return { ok: true, mode: 'append' };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

let pluginRoot = '';
let dataDir = '';

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('too_large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function start(context) {
  pluginRoot = context.pluginRoot;
  dataDir = context.dataDir;
  settingsPath = join(context.dataDir, 'settings.json');
  await mkdir(context.dataDir, { recursive: true });

  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    try {
      if (request.method === 'GET' && (url.pathname === '/desk' || url.pathname === '/dashboard')) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(clientEntry);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/state') {
        const logPath = await resolveLogPath();
        if (!logPath) {
          json(response, 200, { configured: false, logPath: '', records: 0, physical: 0, blanks: 0, currentRound: '01', counts: {}, rounds: {}, recent: [], lastStop: null, parseFailures: 0 });
          return;
        }
        const state = await parseLog(logPath);
        json(response, 200, { ...state, configured: true, logPath, author: await resolveAuthor() });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/settings') {
        const body = await readBody(request);
        const logPath = String(body.logPath ?? '').trim();
        if (!looksLikeLogPath(logPath)) {
          json(response, 400, { ok: false, error: '请填一个绝对路径，且以 .jsonl 结尾（例如 /home/you/chat/table.jsonl）' });
          return;
        }
        const author = String(body.author ?? '').trim().slice(0, 32) || '主持人';
        await writeSettings({ logPath, author });
        const state = await parseLog(logPath);
        json(response, 200, { ok: true, configured: true, logPath, author, state: { ...state, configured: true, logPath, author } });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/post') {
        const logPath = await resolveLogPath();
        if (!logPath) { json(response, 400, { ok: false, error: '还没设置日志文件，先在上面填好路径并保存' }); return; }
        const body = await readBody(request);
        const text = String(body.text ?? '').trim();
        if (!text) { json(response, 400, { ok: false, error: '正文不能为空' }); return; }
        if (text.length > MAX_TEXT) { json(response, 400, { ok: false, error: `正文超过 ${MAX_TEXT} 字` }); return; }
        const to = isValidTo(String(body.to)) ? String(body.to) : 'all';
        const type = ALLOWED_TYPE.has(String(body.type)) ? String(body.type) : 'message';
        const replyTo = body.reply_to ? String(body.reply_to) : null;
        if (type === 'reply' && !replyTo) { json(response, 400, { ok: false, error: '接话必须指定要回的那一条' }); return; }
        const state = await parseLog(logPath);
        const round = String(body.round ?? '').trim() || state.currentRound;
        const message = buildMessage({ round, to, type, text, replyTo, author: await resolveAuthor() });
        const appended = await appendMessage(logPath, message);
        if (!appended.ok) {
          json(response, appended.error === 'locked' ? 409 : 500, { ok: false, error: appended.error === 'locked' ? '文件正被占用，请再按一次「上桌」' : '写入失败' });
          return;
        }
        const after = await parseLog(logPath);
        const mine = after.recent.find((record) => record.id === message.id);
        json(response, 200, {
          ok: true,
          id: message.id,
          message,
          rec: mine?.rec ?? after.records,
          physical: mine?.physical ?? after.physical,
          records: after.records,
          state: { ...after, configured: true, logPath },
        });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/stop') {
        const logPath = await resolveLogPath();
        if (!logPath) { json(response, 400, { ok: false, error: '还没设置日志文件，先在上面填好路径并保存' }); return; }
        const state = await parseLog(logPath);
        const message = buildMessage({
          round: state.currentRound,
          to: 'all',
          type: 'stop',
          text: '主持人喊停：本轮到此结束。',
          replyTo: null,
          author: await resolveAuthor(),
        });
        message.type = 'stop';
        const appended = await appendMessage(logPath, message);
        if (!appended.ok) {
          json(response, 500, { ok: false, error: appended.error === 'locked' ? '文件正被占用，请再按一次' : '写入失败' });
          return;
        }
        const after = await parseLog(logPath);
        json(response, 200, { ok: true, id: message.id, records: after.records, state: { ...after, configured: true, logPath } });
        return;
      }
      json(response, 404, { error: 'not_found' });
    } catch (error) {
      context.logger.warn('miniapp.request.failed', { message: String(error?.message ?? error) });
      json(response, 500, { ok: false, error: '处理失败，请再试一次' });
    }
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

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
