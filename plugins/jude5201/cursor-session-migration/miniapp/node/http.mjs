import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

export const MAX_BODY = 1024 * 1024;
export const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
};

export function tail(text, size = 600) {
  return typeof text === 'string' ? text.slice(-size) : '';
}

export function json(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

export async function sendFile(response, path, type) {
  try {
    const body = await readFile(path);
    response.writeHead(200, {
      'content-type': type || TYPES[extname(path)] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    response.end(body);
  } catch {
    json(response, 404, { error: 'not_found' });
  }
}

export function readJson(request) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        rejectPromise(new Error('请求过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        rejectPromise(new Error('无效的 JSON 请求'));
      }
    });
    request.on('error', rejectPromise);
  });
}
