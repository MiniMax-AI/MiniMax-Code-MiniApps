/**
 * HTTP routes for the Mini App page and its API.
 *
 * The page and the editor share this server's origin: the launcher page lives
 * at `/`, the API under `/api/`, and the VS Code Server is reverse proxied
 * under `/vscode/` so the editor needs no second origin or port.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

const MAX_BODY_BYTES = 64 * 1024;

const STATIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.js", "app.js"],
  ["/app.css", "app.css"],
]);

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

/** Send a JSON response. */
function sendJson(res, status, value, extra = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...NO_STORE,
    ...extra,
  });
  res.end(body);
}

function sendError(res, status, error) {
  sendJson(res, status, { error });
}

/** Read a small JSON object body. Empty bodies read as `{}`. */
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("request body too large");
      error.code = "BODY_TOO_LARGE";
      throw error;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const error = new Error("invalid JSON body");
    error.code = "INVALID_JSON";
    throw error;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = new Error("JSON body must be an object");
    error.code = "INVALID_JSON";
    throw error;
  }
  return parsed;
}

/**
 * Build the request handler for the Mini App.
 * @param service - the VS Code service from `service.mjs`.
 * @param options.clientDir - directory holding index.html, app.js and app.css.
 * @param [options.logger] - `{ error(message) }` sink for unexpected failures.
 */
export function createRequestHandler(service, { clientDir, logger } = {}) {
  const proxy = service.getProxy();
  const mountWithSlash = `${proxy.mountPath}/`;

  const serveStatic = async (req, res, file) => {
    let body;
    try {
      body = await readFile(path.join(clientDir, file));
    } catch {
      sendError(res, 404, "not_found");
      return;
    }
    const type = file.endsWith(".html")
      ? "text/html; charset=utf-8"
      : file.endsWith(".js")
        ? "text/javascript; charset=utf-8"
        : "text/css; charset=utf-8";
    const headers = { "content-type": type, ...NO_STORE };
    if (file === "index.html") headers["content-security-policy"] = PAGE_CSP;
    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(body);
  };

  const handleApi = async (req, res, pathname) => {
    const method = req.method ?? "GET";
    if (pathname === "/api/status") {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "method_not_allowed" }, { allow: "GET, HEAD" });
        return;
      }
      void Promise.resolve(service.ensureStarted()).catch(() => {});
      sendJson(res, 200, service.getStatus());
      return;
    }
    if (pathname === "/api/start") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { allow: "POST" });
        return;
      }
      const body = await readJsonBody(req);
      const pending = service.userAction({
        acceptLicense: body.acceptLicense === true,
        download: body.download === true,
        retry: body.retry === true,
      });
      void Promise.resolve(pending).catch(() => {});
      sendJson(res, 200, service.getStatus());
      return;
    }
    if (pathname === "/api/context") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { allow: "POST" });
        return;
      }
      const body = await readJsonBody(req);
      const result = service.setContext(body);
      if (!result.ok) {
        sendJson(res, 400, result);
        return;
      }
      sendJson(res, 200, result);
      return;
    }
    if (pathname === "/api/settings") {
      if (method === "GET" || method === "HEAD") {
        sendJson(res, 200, { settings: service.getSettings() });
        return;
      }
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { allow: "GET, POST" });
        return;
      }
      const body = await readJsonBody(req);
      const patch = body.settings !== undefined ? body.settings : body;
      if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
        sendError(res, 400, "invalid_settings");
        return;
      }
      const result = service.updateSettings(patch);
      if (result.restartRequired) {
        void Promise.resolve(service.ensureStarted()).catch(() => {});
      }
      sendJson(res, 200, { ...result, status: service.getStatus() });
      return;
    }
    sendError(res, 404, "not_found");
  };

  return async function handleRequest(req, res) {
    try {
      const method = req.method ?? "GET";
      let pathname;
      try {
        pathname = new URL(req.url ?? "/", "http://miniapp.local").pathname;
      } catch {
        sendError(res, 400, "bad_request");
        return;
      }
      if (pathname === "/vscode" || pathname.startsWith(mountWithSlash)) {
        proxy.handler(req, res);
        return;
      }
      if (pathname === "/favicon.ico") {
        res.writeHead(204, { "cache-control": "no-store" });
        res.end();
        return;
      }
      if (pathname.startsWith("/api/")) {
        await handleApi(req, res, pathname);
        return;
      }
      const file = STATIC_FILES.get(pathname);
      if (file !== undefined) {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: "method_not_allowed" }, { allow: "GET, HEAD" });
          return;
        }
        await serveStatic(req, res, file);
        return;
      }
      sendError(res, 404, "not_found");
    } catch (error) {
      const code = error?.code;
      if (res.headersSent) {
        res.end();
        return;
      }
      if (code === "INVALID_JSON") {
        sendError(res, 400, "invalid_json");
        return;
      }
      if (code === "BODY_TOO_LARGE") {
        sendJson(res, 413, { error: "body_too_large" }, { connection: "close" });
        return;
      }
      logger?.error?.(`request failed: ${error?.message ?? String(error)}`);
      sendError(res, 500, "internal_error");
    }
  };
}

/**
 * Build the websocket upgrade handler: only `/vscode/` upgrades reach the
 * editor; anything else is closed.
 */
export function createUpgradeHandler(service) {
  const proxy = service.getProxy();
  const mountWithSlash = `${proxy.mountPath}/`;
  return function handleUpgrade(req, socket, head) {
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://miniapp.local").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === proxy.mountPath || pathname.startsWith(mountWithSlash)) {
      proxy.upgrade(req, socket, head);
      return;
    }
    socket.destroy();
  };
}
