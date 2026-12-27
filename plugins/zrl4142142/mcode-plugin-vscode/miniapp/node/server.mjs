/**
 * Mini App Node entry: serves the launcher page, its API, and the reverse
 * proxied VS Code Server on one loopback listener.
 */
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequestHandler, createUpgradeHandler } from "./http.mjs";
import { createVscodeService } from "./service.mjs";

const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

const SILENT_LOGGER = { debug() {}, info() {}, warn() {}, error() {} };

/** Listen on exactly the address the Host assigned. */
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolve();
    });
  });
}

/**
 * Start the Mini App.
 * @param context - the Host context: pluginRoot, dataDir, listen, signal, logger.
 * @returns `{ dispose }` closing the HTTP server, sockets and the editor process.
 */
export async function start(context) {
  const pluginRoot = context.pluginRoot ?? PACKAGE_ROOT;
  const logger = context.logger ?? SILENT_LOGGER;
  const clientDir = path.join(pluginRoot, "miniapp", "client");
  const fontsDir = path.join(pluginRoot, "miniapp", "node", "fonts");
  const service = createVscodeService({ dataDir: context.dataDir, pluginRoot, logger, fontsDir });
  const handler = createRequestHandler(service, { clientDir, logger });
  const upgrade = createUpgradeHandler(service);

  const sockets = new Set();
  const server = createServer((request, response) => {
    void handler(request, response);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket, head) => {
    try {
      upgrade(request, socket, head);
    } catch (error) {
      logger.warn(`websocket upgrade failed: ${error?.message ?? String(error)}`);
      socket.destroy();
    }
  });

  await listen(server, context.listen.host, context.listen.port);
  logger.info("vscode-web.listening");

  let disposed = false;
  const onExit = () => service.killNow();
  process.once("exit", onExit);

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal?.removeEventListener?.("abort", onAbort);
    process.off("exit", onExit);
    try {
      service.dispose();
    } catch {
      // The service is already shutting down.
    }
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, 800);
      timer.unref?.();
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  const onAbort = () => {
    void dispose();
  };
  context.signal?.addEventListener?.("abort", onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose };
}
