import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

export const STATIC_PREFIX = '/app/';

const ALLOWED_MIME_TYPES = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.json', 'application/json; charset=utf-8'],
]);

function isInsideRoot(rootPath, candidatePath) {
  const normalizedRoot = rootPath.endsWith(sep) ? rootPath : `${rootPath}${sep}`;
  if (process.platform === 'win32') {
    return candidatePath.toLowerCase().startsWith(normalizedRoot.toLowerCase());
  }
  return candidatePath.startsWith(normalizedRoot);
}

function sendStaticJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

export async function handleStaticAsset(request, response, clientRoot, pathname) {
  if (!pathname.startsWith(STATIC_PREFIX)) return false;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendStaticJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  let relativeRaw;
  try {
    relativeRaw = decodeURIComponent(pathname.slice(STATIC_PREFIX.length));
  } catch {
    sendStaticJson(response, 400, { error: 'invalid_asset_path' });
    return true;
  }

  if (
    !relativeRaw ||
    relativeRaw.includes('\0') ||
    relativeRaw.includes('\\') ||
    relativeRaw.startsWith('/') ||
    /^[A-Za-z]:/.test(relativeRaw)
  ) {
    sendStaticJson(response, 400, { error: 'invalid_asset_path' });
    return true;
  }

  const segments = relativeRaw.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    sendStaticJson(response, 400, { error: 'invalid_asset_path' });
    return true;
  }

  const extension = extname(relativeRaw).toLowerCase();
  const contentType = ALLOWED_MIME_TYPES.get(extension);
  if (!contentType) {
    sendStaticJson(response, 404, { error: 'asset_not_allowed' });
    return true;
  }

  const resolvedRoot = resolve(clientRoot);
  const candidatePath = resolve(resolvedRoot, ...segments);
  if (!isInsideRoot(resolvedRoot, candidatePath)) {
    sendStaticJson(response, 400, { error: 'invalid_asset_path' });
    return true;
  }

  let realRoot;
  let realTarget;
  try {
    realRoot = await realpath(resolvedRoot);
    realTarget = await realpath(candidatePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      sendStaticJson(response, 404, { error: 'not_found' });
      return true;
    }
    throw error;
  }

  if (!isInsideRoot(realRoot, realTarget)) {
    sendStaticJson(response, 400, { error: 'invalid_asset_path' });
    return true;
  }

  const info = await stat(realTarget);
  if (!info.isFile()) {
    sendStaticJson(response, 404, { error: 'not_found' });
    return true;
  }

  const body = await readFile(realTarget);
  response.writeHead(200, {
    'content-type': contentType,
    'content-length': body.length,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
  return true;
}
