// MiniMax Code imports this module from the built payload. Its node:http
// loopback guard authenticates requests before our handler is called.
import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createKanbanService } from "./server/service.mjs";
import { hasPairedSync } from "./server/paired-sync.mjs";
import { hasBackupSchedule } from "./server/backup-schedule.mjs";
import { hasBriefSchedule } from "./server/brief-schedule.mjs";
import { json } from "./server/http.mjs";
import { standaloneDataDir, standaloneRoute } from "./server/board-runtime.mjs";

const PAGE_FILES = new Map([
  ["/", "index.html"],
  ["/board.js", "board.js"],
  ["/react.js", "react.js"],
  ["/react-dom.js", "react-dom.js"],
]);
const API = "/super-kanban/api";
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "connect-src 'self'", "base-uri 'none'", "form-action 'none'",
].join("; ");

// The host installs its guard before importing the entry and strips its
// credential before dispatch. An ordinary HTTP client must never reach us.
// Probe the assigned socket directly, without a proxy, redirects or cookies.
function checkLoopbackGuard({ host, port }, signal) {
  return new Promise((resolve, reject) => {
    const probe = request({ host, port, method: "HEAD", path: "/", agent: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) }, response => {
      response.resume();
      if (response.statusCode === 401) resolve();
      else reject(new Error("Mini App loopback authentication required"));
    });
    probe.once("error", reject);
    probe.end();
  });
}

export async function start(context) {
  const { dataDir, pluginRoot, listen, signal } = context;
  if (listen?.host !== "127.0.0.1" || !Number.isSafeInteger(listen.port) || listen.port < 1 || listen.port > 65535 ||
      !isAbsolute(pluginRoot) || !isAbsolute(dataDir)) throw new Error("Invalid Mini App runtime");
  signal.throwIfAborted();
  // Check the write lock before announcing readiness, without opening any files.
  const runtime = { kind: "standalone", dataDir };
  standaloneDataDir(runtime);
  const authority = `${listen.host}:${listen.port}`;
  const origin = "http://" + authority;
  const pages = new Map(await Promise.all(Array.from(PAGE_FILES, async ([route, file]) =>
    [route, await readFile(join(pluginRoot, "miniapp/client", file), { signal })])));
  signal.throwIfAborted();
  let service, closing, ready = false;
  async function respond(req, res) {
    const { method, headers } = req;
    const reject = (status, error) => json(res, status, { ok: false, error });
    if (!ready || closing || signal.aborted) return reject(503, "unavailable");
    if (headers.host !== authority || ((method === "POST" || headers.origin !== undefined) && headers.origin !== origin)) {
      return reject(403, "forbidden");
    }
    if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) return reject(400, "invalid-url");
    const url = new URL(req.url, origin);
    const { pathname } = url;
    if (method === "GET" && pages.has(pathname)) {
      res.writeHead(200, {
        "Content-Type": pathname === "/" ? "text/html; charset=utf-8" : "application/javascript; charset=utf-8",
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        // A no-referrer page can send Origin: null even on same-origin POSTs.
        "Referrer-Policy": "same-origin",
      });
      return res.end(pages.get(pathname));
    }
    const route = pathname.startsWith(API + "/") ? pathname.slice(API.length) : "";
    if (!standaloneRoute(method, route)) return reject(404, "not-found");
    // Defer private state loading until the first permitted API call.
    // Never forward the host context or its Agent and Session services.
    service ??= createKanbanService({ runtime });
    return service.handle(req, res, { route, url, method });
  }
  // Limit incomplete requests without imposing an idle timeout on SSE.
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 120_000 }, (req, res) => {
    respond(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else json(res, 500, { ok: false, error: "internal" });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listen.port, listen.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  function dispose() {
    closing ??= new Promise(resolve => {
      signal.removeEventListener("abort", dispose);
      server.close(resolve);
      try { service?.stop(); }
      finally { server.closeAllConnections(); }
    });
    return closing;
  }
  // Resolving start() tells the host that the service is ready. It may have
  // cancelled while listen() was pending, or a profile check may fail.
  try {
    signal.throwIfAborted();
    await checkLoopbackGuard(listen, signal);
    signal.throwIfAborted();
    if (hasBriefSchedule(dataDir) || hasBackupSchedule(dataDir) || hasPairedSync(dataDir)) {
      service ??= createKanbanService({ runtime });
    }
    signal.addEventListener("abort", dispose, { once: true });
    ready = true;
    return { dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
