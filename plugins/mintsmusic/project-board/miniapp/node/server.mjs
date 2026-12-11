// @ts-check

import { spawn } from 'node:child_process';
import { access, constants, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const PR_JSON_FIELDS = 'number,title,url,isDraft,updatedAt,headRefName,author';
const GH_TIMEOUT_MS = 25_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const VIEW_STATE_FILE = 'view-state.json';

/**
 * @param {string} owner
 * @param {string} number
 * @returns {string}
 */
function repositoryFieldQuery(owner, number) {
  return `query {
  user(login: "${owner}") {
    projectV2(number: ${number}) {
      items(first: 100) {
        nodes {
          id
          fieldValues(first: 30) {
            nodes {
              __typename
              ... on ProjectV2ItemFieldRepositoryValue {
                repository { name }
                field { ... on ProjectV2Field { name } }
              }
            }
          }
        }
      }
    }
  }
}`;
}

/** @type {Set<import('node:child_process').ChildProcess>} */
const activeChildren = new Set();

class BoardError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * gh can sit outside the Mini App process PATH; resolve a real entry point once.
 * @returns {Promise<string>}
 */
let ghBinaryPromise;
function resolveGhBinary() {
  if (!ghBinaryPromise) {
    ghBinaryPromise = (async () => {
      const candidates = [
        process.env.PROJECT_BOARD_GH_PATH,
        '/opt/homebrew/bin/gh',
        '/usr/local/bin/gh',
        '/usr/bin/gh',
      ].filter((value) => typeof value === 'string' && value.length > 0);
      for (const candidate of candidates) {
        try {
          await access(candidate, constants.X_OK);
          return candidate;
        } catch {
          // try the next candidate
        }
      }
      return 'gh';
    })();
  }
  return ghBinaryPromise;
}

/**
 * Run a fixed gh argument list. Page input never reaches this function.
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<unknown>}
 */
async function runGhJson(args, options = {}) {
  const binary = await resolveGhBinary();
  const timeoutMs = options.timeoutMs ?? GH_TIMEOUT_MS;
  const label = args.slice(0, 2).join(' ');

  const stdoutText = await new Promise((resolve, reject) => {
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      reject(new BoardError('gh_not_found', 'Не найден исполняемый файл gh.'));
      return;
    }
    activeChildren.add(child);

    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const onAbort = () => child.kill('SIGKILL');
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      activeChildren.delete(child);
      fn();
    };

    child.stdout?.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) {
        child.kill('SIGKILL');
        finish(() => reject(new BoardError('gh_output_too_large', 'Ответ gh слишком большой.')));
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      const notFound = /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT';
      finish(() =>
        reject(
          new BoardError(
            notFound ? 'gh_not_found' : 'gh_failed',
            notFound ? 'Не найден исполняемый файл gh.' : 'Не удалось запустить gh.',
          ),
        ),
      );
    });
    child.on('close', (code) => {
      finish(() => {
        if (timedOut) {
          reject(new BoardError('gh_timeout', 'GitHub не ответил за отведённое время.'));
          return;
        }
        if (code !== 0) {
          reject(classifyGhFailure(stderr));
          return;
        }
        resolve(stdout);
      });
    });
  });

  try {
    return JSON.parse(stdoutText);
  } catch {
    throw new BoardError('gh_parse', `Не удалось разобрать ответ gh (${label}).`);
  }
}

/**
 * Map gh failures to a page-safe message. Stderr never leaves the Node process.
 * @param {string} stderr
 * @returns {BoardError}
 */
function classifyGhFailure(stderr) {
  const text = stderr.toLowerCase();
  if (text.includes('not logged in') || text.includes('gh auth login') || text.includes('authentication')) {
    return new BoardError('gh_auth', 'Нет авторизации GitHub. Войдите через gh в терминале.', 401);
  }
  if (text.includes('403') || text.includes('resource not accessible') || text.includes('missing required scopes')) {
    return new BoardError('gh_permission', 'Недостаточно прав токена GitHub для чтения проекта.', 403);
  }
  if (text.includes('rate limit')) {
    return new BoardError('gh_rate_limit', 'Превышен лимит запросов GitHub. Повторите позже.', 429);
  }
  if (text.includes('could not resolve') || text.includes('not found')) {
    return new BoardError('gh_not_found', 'Проект или репозиторий не найден.', 404);
  }
  return new BoardError('gh_failed', 'GitHub вернул ошибку при чтении данных.');
}

/**
 * Read configuration from the process environment. Nothing here comes from the page.
 * @returns {{ owner: string, number: string, repositories: string[] }}
 */
function readConfig() {
  const owner = (process.env.PROJECT_BOARD_OWNER ?? '').trim();
  const number = (process.env.PROJECT_BOARD_NUMBER ?? '1').trim();
  const repositories = (process.env.PROJECT_BOARD_REPOS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  if (!OWNER_PATTERN.test(owner)) {
    throw new BoardError(
      'not_configured',
      'Не задан владелец проекта. Укажите переменную окружения PROJECT_BOARD_OWNER.',
      400,
    );
  }
  if (!/^\d{1,6}$/.test(number)) {
    throw new BoardError('not_configured', 'Некорректный номер проекта. Укажите PROJECT_BOARD_NUMBER.', 400);
  }
  if (repositories.some((repository) => !REPOSITORY_PATTERN.test(repository))) {
    throw new BoardError('not_configured', 'Некорректное имя репозитория в PROJECT_BOARD_REPOS.', 400);
  }
  return { owner, number, repositories };
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function repositoryName(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object' && 'name' in value) {
    const name = /** @type {{ name?: unknown }} */ (value).name;
    if (typeof name === 'string' && name.length > 0) return name;
  }
  return null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function optionalString(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * @param {unknown} raw
 * @returns {{ id: string, type: 'draft' | 'issue' | 'pr', title: string, url: string | null, repo: string | null, status: string | null }[]}
 */
function parseItems(raw) {
  const source = raw && typeof raw === 'object' && 'items' in raw ? /** @type {{ items?: unknown }} */ (raw).items : null;
  if (!Array.isArray(source)) {
    throw new BoardError('gh_parse', 'Не удалось разобрать список карточек проекта.');
  }
  return source.map((entry) => {
    const item = /** @type {Record<string, unknown>} */ (entry ?? {});
    const content = /** @type {Record<string, unknown>} */ (item.content ?? {});
    const rawType = typeof content.type === 'string' ? content.type : '';
    const type = rawType === 'PullRequest' ? 'pr' : rawType === 'Issue' ? 'issue' : 'draft';
    const title = optionalString(item.title) ?? optionalString(content.title) ?? 'Без названия';
    return {
      id: String(item.id ?? content.id ?? title),
      type,
      title,
      url: optionalString(content.url),
      repo: repositoryName(content.repository),
      status: optionalString(item.status),
    };
  });
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseStatuses(raw) {
  const source = raw && typeof raw === 'object' && 'fields' in raw ? /** @type {{ fields?: unknown }} */ (raw).fields : null;
  if (!Array.isArray(source)) {
    throw new BoardError('gh_parse', 'Не удалось разобрать поля проекта.');
  }
  const statusField = source.find((entry) => /** @type {Record<string, unknown>} */ (entry ?? {}).name === 'Status');
  const options = /** @type {Record<string, unknown>} */ (statusField ?? {}).options;
  if (!Array.isArray(options)) return [];
  return options
    .map((option) => optionalString(/** @type {Record<string, unknown>} */ (option ?? {}).name))
    .filter((name) => name !== null);
}

/**
 * @param {unknown} raw
 * @param {string} number
 * @returns {string}
 */
function parseProjectTitle(raw, number) {
  const source = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  return optionalString(source.title) ?? `Проект №${number}`;
}

/**
 * @param {unknown} raw
 * @returns {Map<string, string>}
 */
function parseRepositoryField(raw) {
  const map = new Map();
  const root = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const data = /** @type {Record<string, unknown>} */ (root.data ?? {});
  const user = /** @type {Record<string, unknown>} */ (data.user ?? {});
  const project = /** @type {Record<string, unknown>} */ (user.projectV2 ?? {});
  const items = /** @type {Record<string, unknown>} */ (project.items ?? {});
  const nodes = items.nodes;
  if (!Array.isArray(nodes)) return map;
  for (const node of nodes) {
    const entry = /** @type {Record<string, unknown>} */ (node ?? {});
    const id = optionalString(entry.id);
    const fieldValues = /** @type {Record<string, unknown>} */ (entry.fieldValues ?? {});
    const values = fieldValues.nodes;
    if (!id || !Array.isArray(values)) continue;
    for (const value of values) {
      const candidate = /** @type {Record<string, unknown>} */ (value ?? {});
      if (candidate.__typename !== 'ProjectV2ItemFieldRepositoryValue') continue;
      const name = repositoryName(candidate.repository);
      if (name) map.set(id, name);
    }
  }
  return map;
}

/**
 * @param {unknown} raw
 * @param {string} repo
 * @returns {{ repo: string, number: number, title: string, url: string, isDraft: boolean, updatedAt: string | null, branch: string | null, author: string | null }[]}
 */
function parsePullRequests(raw, repo) {
  if (!Array.isArray(raw)) {
    throw new BoardError('gh_parse', 'Не удалось разобрать список PR.');
  }
  return raw.map((entry) => {
    const pr = /** @type {Record<string, unknown>} */ (entry ?? {});
    const author = /** @type {Record<string, unknown>} */ (pr.author ?? {});
    return {
      repo,
      number: Number(pr.number ?? 0),
      title: optionalString(pr.title) ?? 'Без названия',
      url: optionalString(pr.url) ?? '',
      isDraft: pr.isDraft === true,
      updatedAt: optionalString(pr.updatedAt),
      branch: optionalString(pr.headRefName),
      author: optionalString(author.login),
    };
  });
}

/**
 * Read the whole board from GitHub. Read-only: no gh command in this file mutates anything.
 * @param {{ signal: AbortSignal, logger: MiniAppContext['logger'] }} deps
 */
async function readBoard({ signal, logger }) {
  const config = readConfig();
  const { owner, number } = config;
  /** @type {string[]} */
  const warnings = [];
  const projectArgs = ['project', 'view', number, '--owner', owner, '--format', 'json'];
  const fieldArgs = ['project', 'field-list', number, '--owner', owner, '--format', 'json'];
  const itemArgs = ['project', 'item-list', number, '--owner', owner, '--limit', '200', '--format', 'json'];

  const [projectRaw, fieldsRaw, itemsRaw] = await Promise.all([
    runGhJson(projectArgs, { signal }).catch((error) => {
      warnings.push('Название проекта не прочитано.');
      logger.warn('miniapp.board.project_view_failed', { code: errorCode(error) });
      return null;
    }),
    runGhJson(fieldArgs, { signal }),
    runGhJson(itemArgs, { signal }),
  ]);

  const repositoryFieldPromise = runGhJson(['api', 'graphql', '-f', `query=${repositoryFieldQuery(owner, number)}`], {
    signal,
  })
    .then(parseRepositoryField)
    .catch((error) => {
      warnings.push('Поле «Repository» проекта не прочитано.');
      logger.warn('miniapp.board.repository_field_failed', { code: errorCode(error) });
      return new Map();
    });

  const prPromises = config.repositories.map((repo) =>
    runGhJson(['pr', 'list', '-R', `${owner}/${repo}`, '--state', 'open', '--limit', '100', '--json', PR_JSON_FIELDS], {
      signal,
    })
      .then((raw) => parsePullRequests(raw, repo))
      .catch((error) => {
        warnings.push(`Открытые PR репозитория ${repo} не прочитаны.`);
        logger.warn('miniapp.board.pr_list_failed', { repo, code: errorCode(error) });
        return [];
      }),
  );

  const [repositoryFields, prGroups] = await Promise.all([repositoryFieldPromise, Promise.all(prPromises)]);

  const items = parseItems(itemsRaw).map((item) => ({
    ...item,
    repo: item.repo ?? repositoryFields.get(item.id) ?? null,
  }));

  const pullRequests = prGroups.flat().sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));

  return {
    generatedAt: new Date().toISOString(),
    project: {
      owner,
      number: Number(number),
      title: projectRaw ? parseProjectTitle(projectRaw, number) : `Проект №${number}`,
      url: `https://github.com/users/${owner}/projects/${number}`,
    },
    statuses: parseStatuses(fieldsRaw),
    repositories: config.repositories,
    items,
    pullRequests,
    warnings,
  };
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  return error instanceof BoardError ? error.code : 'unexpected';
}

/**
 * @param {string} dataDir
 * @returns {Promise<Record<string, unknown>>}
 */
async function readViewState(dataDir) {
  try {
    const raw = await readFile(join(dataDir, VIEW_STATE_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} dataDir
 * @param {Record<string, unknown>} state
 */
async function writeViewState(dataDir, state) {
  await mkdir(dataDir, { recursive: true });
  const target = join(dataDir, VIEW_STATE_FILE);
  const temporary = join(dataDir, `${VIEW_STATE_FILE}.tmp`);
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporary, target);
}

const ALLOWED_STATE_KEYS = ['search', 'repo', 'type', 'sort', 'hideDraftPrs'];
const MAX_STATE_STRING = 200;

/**
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
function sanitizeViewState(body) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? /** @type {Record<string, unknown>} */ (body) : {};
  /** @type {Record<string, unknown>} */
  const state = {};
  for (const key of ALLOWED_STATE_KEYS) {
    const value = source[key];
    if (typeof value === 'string') {
      state[key] = value.slice(0, MAX_STATE_STRING);
    } else if (typeof value === 'boolean') {
      state[key] = value;
    }
  }
  return state;
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<unknown>}
 */
async function readJsonBody(request) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new BoardError('bad_request', 'Слишком большой запрос.', 413);
    chunks.push(/** @type {Buffer} */ (chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.length === 0) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BoardError('bad_request', 'Некорректный JSON.', 400);
  }
}

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handleRequest(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const method = request.method ?? 'GET';

    if (method === 'GET' && (url.pathname === '/dashboard' || url.pathname === '/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(clientEntry);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/board') {
      const board = await readBoard({ signal: context.signal, logger: context.logger });
      context.logger.info('miniapp.board.read', {
        items: board.items.length,
        pullRequests: board.pullRequests.length,
        warnings: board.warnings.length,
      });
      sendJson(response, 200, board);
      return;
    }

    if (method === 'GET' && url.pathname === '/api/view-state') {
      sendJson(response, 200, { state: await readViewState(context.dataDir) });
      return;
    }

    if (method === 'POST' && url.pathname === '/api/view-state') {
      const state = sanitizeViewState(await readJsonBody(request));
      await writeViewState(context.dataDir, state);
      sendJson(response, 200, { state });
      return;
    }

    sendJson(response, 404, { error: 'not_found', message: 'Маршрут не найден.' });
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      const status = error instanceof BoardError ? error.status : 500;
      const code = errorCode(error);
      const message =
        error instanceof BoardError ? error.message : 'Внутренняя ошибка сервиса доски. Попробуйте обновить данные.';
      context.logger.error('miniapp.board.request_failed', { code, status });
      if (!response.headersSent) {
        sendJson(response, status, { error: code, message });
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    for (const child of activeChildren) child.kill('SIGKILL');
    activeChildren.clear();
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve(undefined)));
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
