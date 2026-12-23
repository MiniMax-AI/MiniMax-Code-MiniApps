import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const SETTINGS = '/api/widget-settings';
const CLIP = '/api/widget-settings/clip';
const MOVE = '/api/widget-settings/move';
const defaultOpacities = { dark: 82, light: 100 };
const defaultSizes = { expanded: { width: 480, height: 400 }, compact: { width: 360, height: 272 } };

function validSize(value) {
  return Number.isInteger(value?.width) && value.width >= 320 && value.width <= 720 &&
    Number.isInteger(value?.height) && value.height >= 220 && value.height <= 640;
}

const validators = {
  opacity: (value) => Number.isInteger(value) && value >= 35 && value <= 100,
  theme: (value) => value === 'light' || value === 'dark',
  compact: (value) => typeof value === 'boolean',
  dockMinimized: (value) => typeof value === 'boolean',
  quotaEnabled: (value) => typeof value === 'boolean',
  size: (value) => validSize(value) && Object.hasOwn(defaultSizes, value.layout),
};

function json(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

async function readSettings(file) {
  let values;
  try {
    values = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError) && error?.code !== 'ENOENT') throw error;
  }
  const theme = values?.theme === 'light' ? 'light' : 'dark';
  const opacities = { ...defaultOpacities };
  if (validators.opacity(values?.opacity)) opacities[theme] = values.opacity;
  for (const palette of Object.keys(opacities)) {
    const opacity = values?.opacities?.[palette];
    if (validators.opacity(opacity)) opacities[palette] = opacity;
  }
  const sizes = Object.fromEntries(Object.entries(defaultSizes).map(([layout, fallback]) => {
    const size = values?.sizes?.[layout];
    return [layout, validSize(size) ? { width: size.width, height: size.height } : fallback];
  }));
  return {
    opacity: opacities[theme],
    theme,
    compact: values?.compact === true,
    dockMinimized: values?.dockMinimized === true,
    quotaEnabled: values?.quotaEnabled === true,
    opacities,
    sizes,
  };
}

function isPatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = Object.entries(value);
  return fields.length > 0 && fields.every(([key, item]) =>
    Object.hasOwn(validators, key) && validators[key](item));
}

async function readJson(request, response) {
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    request.resume();
    json(response, 403, { error: 'cross_site' });
    return;
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    request.resume();
    json(response, 415, { error: 'expected_json' });
    return;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 256) {
      request.resume();
      json(response, 413, { error: 'body_too_large' });
      return;
    }
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    json(response, 400, { error: 'invalid_json' });
  }
}

function createBadgeClipWorker(pluginRoot) {
  let worker;
  let pending;
  let requests = Promise.resolve();
  let stopped = false;

  function disconnect(child, error) {
    if (worker !== child) return;
    worker = undefined;
    pending?.finish(error);
  }

  async function connect() {
    const script = await readFile(join(pluginRoot, 'miniapp/node/widget-clip.ps1'), 'utf8');
    if (stopped) throw new Error('badge_clipper_stopped');
    const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    worker = child;
    child.once('error', (error) => disconnect(child, error));
    child.once('close', () => disconnect(child, new Error('badge_clipper_closed')));
    child.stdin.on('error', (error) => disconnect(child, error));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (worker !== child) return;
      if (line === 'ok') pending?.finish(undefined, true);
      else if (line === 'ignored') pending?.finish(undefined, false);
      else if (line === 'error') pending?.finish(new Error('badge_clip_failed'));
    });
    return child;
  }

  return {
    send(command) {
      const task = requests.then(async () => {
        if (stopped) throw new Error('badge_clipper_stopped');
        const child = worker ?? await connect();
        if (worker !== child) throw new Error('badge_clipper_closed');
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            disconnect(child, new Error('badge_clipper_timeout'));
            child.kill();
          }, 6_000);
          pending = {
            finish(error, result) {
              clearTimeout(timeout);
              pending = undefined;
              if (error) reject(error);
              else resolve(result);
            },
          };
          child.stdin.write(command + '\n');
        });
      });
      requests = task.catch(() => {});
      return task;
    },
    async dispose() {
      stopped = true;
      if (worker) {
        const child = worker;
        disconnect(child, new Error('badge_clipper_stopped'));
        child.kill();
      }
      await requests;
    },
  };
}

export function createWidgetSettings({ dataDir, pluginRoot }) {
  const file = join(dataDir, 'widget-settings.json');
  const clipper = process.platform === 'win32' ? createBadgeClipWorker(pluginRoot) : undefined;
  let writes = Promise.resolve();

  async function get() {
    await writes;
    return readSettings(file);
  }

  function save(patch) {
    const write = writes.then(async () => {
      const current = await readSettings(file);
      const theme = patch.theme ?? current.theme;
      const opacity = patch.opacity ?? current.opacities[theme];
      const sizes = { ...current.sizes };
      if (patch.size) {
        const { layout, width, height } = patch.size;
        sizes[layout] = { width, height };
      }
      const settings = {
        theme,
        opacity,
        compact: patch.compact ?? current.compact,
        dockMinimized: patch.dockMinimized ?? current.dockMinimized,
        quotaEnabled: patch.quotaEnabled ?? current.quotaEnabled,
        opacities: { ...current.opacities, [theme]: opacity },
        sizes,
      };
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(settings), { flag: 'wx' });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
      return settings;
    });
    writes = write.catch(() => {});
    return write;
  }

  return {
    get,
    handles(path, method) {
      return (path === SETTINGS && (method === 'GET' || method === 'PUT')) ||
        ((path === CLIP || path === MOVE) && method === 'POST');
    },
    async handle(request, response) {
      try {
        if (request.method === 'GET') {
          await writes;
          json(response, 200, await readSettings(file));
          return;
        }
        const input = await readJson(request, response);
        if (!input) return;
        if (request.method === 'POST') {
          if (new URL(request.url ?? '/', 'http://miniapp.local').pathname === MOVE) {
            const action = input.value?.action;
            if (action === 'warm' || action === 'stop') {
              json(response, 200, { started: await clipper?.send(action) === true });
              return;
            }
            const { dx, dy } = input.value ?? {};
            if (![dx, dy].every((offset) => Number.isInteger(offset) && Math.abs(offset) <= 512)) {
              json(response, 400, { error: 'invalid_badge_move' });
              return;
            }
            const started = await clipper?.send(`move ${dx} ${dy}`);
            json(response, 200, { started: started === true });
            return;
          }
          const count = input.value?.count;
          if (!Number.isInteger(count) || count < 0 || count > 4) {
            json(response, 400, { error: 'invalid_badge_count' });
            return;
          }
          await clipper?.send(String(count));
          json(response, 200, { clipped: !!clipper && count > 0 });
          return;
        }
        if (!isPatch(input.value)) {
          json(response, 400, { error: 'invalid_widget_preferences' });
          return;
        }
        json(response, 200, await save(input.value));
      } catch {
        json(response, 500, { error: 'widget_settings_unavailable' });
      }
    },
    async dispose() {
      await Promise.all([writes, clipper?.dispose()]);
    },
  };
}
