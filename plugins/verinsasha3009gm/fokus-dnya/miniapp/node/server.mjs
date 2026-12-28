import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FocusService, ServiceError } from './focus-service.mjs';
import { CardsService } from './cards-service.mjs';
import { FoodService } from './food-service.mjs';
import { WorkoutService } from './workout-service.mjs';

const CLIENT_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const ROUTES = {
  'POST /api/focus': (service, body) => service.updateFocus(body),
  'POST /api/priority': (service, body) => service.setPriority(body.index),
  'POST /api/inbox': (service, body) => service.addInbox(body.text),
  'POST /api/inbox/remove': (service, body) => service.removeInbox(body.index),
  'POST /api/shift': (service, body) => service.setShift(body),
  'POST /api/plan': (service, body) => service.savePlan(body),
  'POST /api/journal': (service, body) => service.addJournal(body),
  'POST /api/cards/rate': (service, body, cards) => cards.rate(body),
  'POST /api/cards/add': (service, body, cards) => cards.add(body),
  'POST /api/cards/settings': (service, body, cards) => cards.setSettings(body),
  'POST /api/food/add': (service, body, cards, food) => food.add(body),
  'POST /api/food/remove': (service, body, cards, food) => food.remove(body),
  'POST /api/food/norm': (service, body, cards, food) => food.setNorm(body),
  'POST /api/workout/complete': (service, body, cards, food, workout) => workout.complete(body),
  'POST /api/workout/remove': (service, body, cards, food, workout) => workout.remove(body),
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 65536) {
        request.destroy();
        reject(new ServiceError('invalid', 'Слишком большой запрос'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ServiceError('invalid', 'Некорректный JSON'));
      }
    });
    request.on('error', () => reject(new ServiceError('invalid', 'Ошибка чтения запроса')));
  });
}

// Обработчик запросов страницы: статические файлы и маршруты данных. Хост и отдельный локальный
// запуск используют его одинаково, поэтому набор маршрутов и правила записи остаются одними.
export function createApp(options) {
  const clientRoot = options.clientRoot;
  const service = options.service;
  const cards = options.cards;
  const food = options.food;
  const workout = options.workout;
  const logger = options.logger || { info() {}, warn() {} };

  const handle = async (request, response) => {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const path = url.pathname;
    const key = request.method + ' ' + path;

    if (request.method === 'GET' && CLIENT_FILES[path]) {
      const entry = CLIENT_FILES[path];
      try {
        const content = await readFile(join(clientRoot, entry.file));
        response.writeHead(200, { 'content-type': entry.type, 'cache-control': 'no-store' });
        response.end(content);
      } catch {
        sendJson(response, 500, { error: 'client_file_missing' });
      }
      return;
    }

    if (request.method === 'GET' && path === '/api/state') {
      try {
        sendJson(response, 200, await service.getState());
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : 'internal';
        logger.warn('miniapp.focus.state_failed', { code });
        const unavailable = code === 'files_unavailable' || code === 'not_configured';
        sendJson(response, unavailable ? 503 : 500, { error: code });
      }
      return;
    }

    if (request.method === 'GET' && path === '/api/cards') {
      try {
        sendJson(response, 200, await cards.getQueue(url.searchParams.get('deck') || ''));
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : 'internal';
        logger.warn('miniapp.cards.state_failed', { code });
        const unavailable = code === 'files_unavailable' || code === 'not_configured';
        sendJson(response, unavailable ? 503 : 500, { error: code });
      }
      return;
    }

    if (request.method === 'GET' && path === '/api/food') {
      try {
        sendJson(response, 200, await food.getDay(url.searchParams.get('date') || ''));
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : 'internal';
        logger.warn('miniapp.food.state_failed', { code });
        const unavailable = code === 'files_unavailable' || code === 'not_configured';
        const status = unavailable ? 503 : code === 'invalid' ? 400 : 500;
        sendJson(response, status, { error: code, message: error.message });
      }
      return;
    }

    if (request.method === 'GET' && path === '/api/workout') {
      try {
        sendJson(response, 200, await workout.getDay(url.searchParams.get('date') || ''));
      } catch (error) {
        const code = error instanceof ServiceError ? error.code : 'internal';
        logger.warn('miniapp.workout.state_failed', { code });
        const unavailable = code === 'files_unavailable' || code === 'not_configured';
        const status = unavailable ? 503 : code === 'invalid' ? 400 : 500;
        sendJson(response, status, { error: code, message: error.message });
      }
      return;
    }

    const route = ROUTES[key];
    if (request.method === 'POST' && route) {
      try {
        const body = await readBody(request);
        sendJson(response, 200, await route(service, body || {}, cards, food, workout));
      } catch (error) {
        if (error instanceof ServiceError) {
          const unavailable = error.code === 'files_unavailable' || error.code === 'not_configured';
          sendJson(response, unavailable ? 503 : 400, { error: error.code, message: error.message });
          return;
        }
        const label = path.indexOf('/api/cards') === 0
          ? 'miniapp.cards.write_failed'
          : path.indexOf('/api/food') === 0
            ? 'miniapp.food.write_failed'
            : path.indexOf('/api/workout') === 0
              ? 'miniapp.workout.write_failed'
              : 'miniapp.focus.write_failed';
        logger.warn(label, { route: key });
        sendJson(response, 500, { error: 'internal' });
      }
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  };

  return (request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) sendJson(response, 500, { error: 'internal' });
      else response.end();
    });
  };
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const service = new FocusService({ logger: context.logger });
  const cards = new CardsService({ logger: context.logger, dataRoot: service.dataRoot });
  const food = new FoodService({ logger: context.logger, dataRoot: service.dataRoot });
  const workout = new WorkoutService({ logger: context.logger, dataRoot: service.dataRoot });

  const server = createServer(createApp({ clientRoot, service, cards, food, workout, logger: context.logger }));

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
    disposal = new Promise((resolve) => {
      server.close(() => resolve());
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
