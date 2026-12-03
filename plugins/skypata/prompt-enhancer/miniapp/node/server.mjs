// @ts-check

import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, delimiter } from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';

const MAX_TEXT = 20000;
const MAX_BODY = 512 * 1024;
const RUN_TIMEOUT_MS = 180000;
const activeChildren = new Set();

// context 由 MiniMax Code 宿主注入：{ pluginRoot, dataDir, listen:{host,port}, signal, logger }
export async function start(context) {
  const systemPromptPath = join(context.pluginRoot, 'miniapp/node/prompts/system-prompt.md');
  const userTemplatePath = join(context.pluginRoot, 'miniapp/node/prompts/user-prompt-template.md');
  await mkdir(join(context.dataDir, 'work'), { recursive: true });

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    handle(context, request, response, url, { systemPromptPath, userTemplatePath }).catch((error) => {
      context.logger.error('miniapp.request.failed', { path: url.pathname, message: String(error?.message ?? error) });
      if (!response.headersSent) json(response, 500, { error: 'internal_error' });
    });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const child of activeChildren) child.kill('SIGKILL');
    activeChildren.clear();
    await close(server);
  };
  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}

async function handle(context, request, response, url, paths) {
  const path = url.pathname.replace(/\/$/, '') || '/';

  if (request.method === 'GET' && (path === '/' || path === '/dashboard')) {
    const html = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(html);
    return;
  }

  if (request.method === 'GET' && (path === '/styles.css' || path === '/app.js')) {
    const file = path === '/styles.css' ? 'styles.css' : 'app.js';
    const type = file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    const body = await readFile(join(context.pluginRoot, 'miniapp/client', file));
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    response.end(body);
    return;
  }

  if (request.method === 'GET' && path === '/api/models') {
    const config = await readConfig();
    json(response, 200, {
      defaultModel: config.defaultModel,
      models: buildModelList(config),
      source: config.path,
    });
    return;
  }

  if (request.method === 'POST' && path === '/api/enhance') {
    const body = await readJson(request);
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) {
      json(response, 400, { error: 'empty_input' });
      return;
    }
    if (text.length > MAX_TEXT) {
      json(response, 400, { error: 'text_too_long', limit: MAX_TEXT });
      return;
    }
    const config = await readConfig();
    const available = buildModelList(config);
    const requested = typeof body?.model === 'string' ? body.model.trim() : '';
    const model = available.find((item) => item.id === requested) ?? available.find((item) => item.id === config.defaultModel);
    if (!model) {
      json(response, 400, { error: 'model_unavailable' });
      return;
    }
    const entry = available.find((item) => item.id === model.id);
    const requestedEffort = typeof body?.effort === 'string' ? body.effort.trim() : '';
    const effort = requestedEffort && (entry?.efforts ?? []).includes(requestedEffort) ? requestedEffort : '';
    const userTemplate = await readFile(paths.userTemplatePath, 'utf-8');
    const unrestricted = body?.unrestricted === true;
    const result = await runEnhance(context, model.id, effort, unrestricted, renderUserPrompt(userTemplate, text), paths.systemPromptPath);
    json(response, 200, result);
    return;
  }

  json(response, 404, { error: 'not_found' });
}

// 组装 mcode exec 的命令行。--permission off 默认不传：只有用户在页面上
// 主动打开开关时才加，避免代理未经确认就执行操作。
export function buildMcodeArgs({ modelId, effort, unrestricted, systemPromptPath, workDir, outFile }) {
  return [
    'exec',
    '--model', modelId,
    '--system-prompt-file', systemPromptPath,
    '--input', '-',
    '--input-format', 'text',
    '--cwd', workDir,
    ...(unrestricted ? ['--permission', 'off'] : []),
    ...(effort && effort !== 'default' ? ['--effort', effort] : []),
    '--max-steps', '2',
    '--output-format', 'text',
    '-o', outFile,
  ];
}

// 用户输入原样插入模板。用函数式替换，避免 $&、$1、$'、$`、$$ 被当成
// String.replace 的替换模式，导致输入被改写。
export function renderUserPrompt(template, text) {
  return template.replace('{input}', () => text);
}

// 调 mcode exec：模型走 MiniMax Code 自己的配置与登录，提示词模板固定内置。
function runEnhance(context, modelId, effort, unrestricted, userPrompt, systemPromptPath) {
  return new Promise((resolve) => {
    const workDir = join(context.dataDir, 'work');
    const outFile = join(workDir, 'last-message-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.txt');
    const bin = resolveMcodeBin();
    const args = buildMcodeArgs({ modelId, effort, unrestricted, systemPromptPath, workDir, outFile });

    const startedAt = Date.now();
    let child;
    try {
      child = spawn(bin, args, { cwd: workDir, env: process.env, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (error) {
      resolve({ error: 'cli_unavailable', detail: String(error?.message ?? error) });
      return;
    }

    activeChildren.add(child);
    let stderr = '';
    let finished = false;
    const finish = (payload) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      context.signal.removeEventListener('abort', onAbort);
      void unlink(outFile).catch(() => undefined);
      resolve(payload);
    };

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 2000) stderr += String(chunk);
    });
    child.on('error', (error) => {
      finish({ error: 'cli_unavailable', detail: String(error?.message ?? error) });
    });
    child.on('close', (code) => {
      activeChildren.delete(child);
      readFile(outFile, 'utf-8')
        .then((content) => {
          const text = stripWrappingQuotes(content);
          if (!text) {
            finish({ error: 'empty_response', detail: stderr.slice(0, 300) || ('CLI 退出码 ' + code) });
            return;
          }
          finish({ text, model: modelId, durationMs: Date.now() - startedAt });
        })
        .catch(() => {
          finish({ error: 'empty_response', detail: stderr.slice(0, 300) || ('CLI 退出码 ' + code) });
        });
    });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref?.();
      finish({ error: 'timeout', detail: '模型调用超过 ' + Math.round(RUN_TIMEOUT_MS / 1000) + ' 秒' });
    }, RUN_TIMEOUT_MS);

    const onAbort = () => {
      child.kill('SIGTERM');
      finish({ error: 'cancelled' });
    };
    context.signal.addEventListener('abort', onAbort, { once: true });

    child.stdin.on('error', () => undefined);
    child.stdin.write(userPrompt);
    child.stdin.end();
  });
}

// 剥掉模型输出可能带的首尾成对引号。
function stripWrappingQuotes(text) {
  let value = String(text ?? '').trim();
  value = value.replace(/^["'“”‘’]/, '');
  value = value.replace(/["'“”‘’]$/, '');
  return value;
}

function resolveMcodeBin() {
  const candidates = [];
  if (process.env.MCODE_BIN) candidates.push(process.env.MCODE_BIN);
  if (process.env.MCODE_INSTALL_DIR) candidates.push(join(process.env.MCODE_INSTALL_DIR, 'bin', 'mcode'));
  candidates.push(join(homedir(), '.minimax-code', 'bin', 'mcode'));
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir) candidates.push(join(dir, 'mcode'));
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // 忽略不可读的候选路径
    }
  }
  return 'mcode';
}

function resolveDataDir() {
  const fromEnv = ['MAVIS_DATA_DIR', 'MINIMAX_DATA_DIR', '__MAVIS_PARENT_DATA_DIR', 'MCODE_CONFIG_DIR'];
  for (const key of fromEnv) {
    const value = process.env[key];
    if (value && existsSync(join(value, 'config.yaml'))) return value;
  }
  const home = homedir();
  for (const candidate of [join(home, '.minimax'), join(home, '.minimax-code'), join(home, '.mavis')]) {
    if (existsSync(join(candidate, 'config.yaml'))) return candidate;
  }
  return join(home, '.minimax');
}

async function readConfig() {
  const dataDir = resolveDataDir();
  const path = join(dataDir, 'config.yaml');
  let text = '';
  try {
    text = await readFile(path, 'utf-8');
  } catch {
    return { path, defaultModel: '', providers: new Map() };
  }
  const parsed = parseConfig(text);
  return { path, defaultModel: parsed.defaultModel, defaultEffort: parsed.defaultEffort, providers: parsed.providers };
}

// 逐行扫描 config.yaml 的 provider 段：只取 models / model_order / whitelist 三项，不引 YAML 依赖。
function parseConfig(text) {
  const providers = new Map();
  let defaultModel = '';
  let defaultEffort = '';
  let topKey = '';
  let inProvider = false;
  let providerId = '';
  let section = '';
  let modelId = '';
  let modelBlock = '';

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;

    if (indent === 0) {
      topKey = line.replace(/:.*$/, '');
      inProvider = topKey === 'provider';
      if (topKey === 'defaultModel') defaultModel = unquote(line.slice(line.indexOf(':') + 1).trim());
      providerId = '';
      section = '';
      modelId = '';
      modelBlock = '';
      continue;
    }

    if (topKey === 'defaultModelThinking' && indent === 2 && line.startsWith('effort:')) {
      defaultEffort = unquote(line.slice(line.indexOf(':') + 1).trim());
      continue;
    }

    if (!inProvider) continue;

    if (indent === 2 && line.endsWith(':')) {
      providerId = line.slice(0, -1).trim();
      if (!providers.has(providerId)) {
        providers.set(providerId, { models: [], order: [], info: new Map() });
      }
      section = '';
      modelId = '';
      modelBlock = '';
      continue;
    }
    if (!providerId) continue;
    const provider = providers.get(providerId);

    if (indent === 4) {
      const key = line.replace(/:$/, '');
      section = key === 'models' ? 'models' : key === 'model_order' ? 'model_order' : '';
      modelId = '';
      modelBlock = '';
      continue;
    }

    if (section === 'models' && indent === 6 && line.endsWith(':')) {
      modelId = line.slice(0, -1).trim();
      provider.models.push(modelId);
      provider.info.set(modelId, { name: modelId, enabled: true, efforts: [], defaultEffort: '' });
      modelBlock = '';
      continue;
    }

    if (section === 'models' && indent === 8 && modelId) {
      const info = provider.info.get(modelId);
      if (line.startsWith('name:')) { info.name = unquote(line.slice(5).trim()); continue; }
      if (line.startsWith('enabled:')) { info.enabled = line.slice(8).trim() !== 'false'; continue; }
      modelBlock = line === 'thinking:' ? 'thinking' : '';
      continue;
    }

    if (section === 'models' && modelBlock === 'thinking' && indent === 10 && modelId) {
      const info = provider.info.get(modelId);
      if (line.startsWith('effortOptions:')) { modelBlock = 'effortOptions'; continue; }
      if (line.startsWith('defaultEffort:')) {
        info.defaultEffort = unquote(line.slice(line.indexOf(':') + 1).trim());
        modelBlock = '';
        continue;
      }
      modelBlock = '';
      continue;
    }

    if (section === 'models' && modelBlock === 'effortOptions' && indent === 12 && line.startsWith('- ')) {
      provider.info.get(modelId).efforts.push(unquote(line.slice(2).trim()));
      continue;
    }

    if (section === 'model_order' && indent === 6 && line.startsWith('- ')) {
      provider.order.push(unquote(line.slice(2).trim()));
      continue;
    }
  }
  return { defaultModel, defaultEffort, providers };
}

function unquote(value) {
  return String(value ?? '').replace(/^["']|["']$/g, '');
}

function buildModelList(config) {
  const list = [];
  for (const [providerId, provider] of config.providers) {
    const usable = provider.models.filter((id) => {
      const info = provider.info.get(id);
      return !info || info.enabled !== false;
    });
    const remaining = new Set(usable);
    const ordered = provider.order.filter((id) => remaining.delete(id));
    for (const model of [...ordered, ...usable.filter((id) => remaining.has(id))]) {
      const info = provider.info.get(model) ?? {};
      const efforts = info.efforts ?? [];
      const own = info.defaultEffort && info.defaultEffort !== 'default' ? info.defaultEffort : '';
      const global = efforts.includes(config.defaultEffort) ? config.defaultEffort : '';
      list.push({
        id: providerId + '/' + model,
        provider: providerId,
        model,
        name: info.name ?? model,
        efforts,
        defaultEffort: own || global || info.defaultEffort || 'default',
      });
    }
  }
  return list;
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('payload_too_large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
