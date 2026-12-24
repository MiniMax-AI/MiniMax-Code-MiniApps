/**
 * Reverse proxy for the local VS Code Server.
 *
 * The Mini App page and the editor share the Mini App's own origin: the page
 * frames the editor at `/vscode/`, and this handler carries every HTTP request
 * and websocket upgrade to the loopback-only VS Code Server.
 *
 * The proxy injects the server's `vscode-tkn` cookie on every request, so the
 * editor loads even before the browser holds one; the server's own Set-Cookie
 * stays in place because the workbench reads that cookie to build its websocket
 * auth message.
 *
 * The workbench HTML names its server in `remoteAuthority`, in absolute
 * resource URLs, and in its CSP; all three are rewritten to the address the
 * browser used to reach the Mini App page, which the page reported to the Node
 * service (the Host proxy rewrites the upstream Host header, so the browser's
 * own origin is not visible in request headers here).
 */
import { request as httpRequest } from "node:http";
import { connect } from "node:net";

/** Headers that must not be copied between the two hops. */
export const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * The authority the browser used, without a scheme.
 * @param headers - request headers.
 * @returns the Host header, or 127.0.0.1 when the request carries none.
 */
export function requestAuthority(headers) {
  const host = headers?.host;
  if (typeof host === "string" && host !== "") return host;
  return "127.0.0.1";
}

/**
 * The origin a request asked for, with the scheme it used.
 * @param headers - request headers.
 * @param secure - whether the request reached us over TLS.
 * @returns an absolute origin such as `http://host:3080`.
 */
export function requestOrigin(headers, secure) {
  const forwarded = headers?.["x-forwarded-proto"];
  const proto = typeof forwarded === "string" && forwarded.split(",")[0].trim() === "https" ? "https" : secure ? "https" : "http";
  return `${proto}://${requestAuthority(headers)}`;
}

/** The path prefix of a browser-facing base, or "" when it sits at the root. */
function basePathOf(origin) {
  try {
    const pathname = new URL(origin).pathname;
    return pathname === "/" ? "" : pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/**
 * Rewrite the workbench HTML to point at the browser-facing address.
 *
 * When the Mini App page is hosted under a path prefix (the Host proxy mounts
 * it at `/<segment>/`), root-relative `/vscode/...` references and the
 * workbench's path-only configuration values must carry that prefix as well.
 * HTML attributes are made absolute so a shared-path Host proxy does not add
 * its segment to a root-relative attribute a second time.
 */
export function rewriteWorkbench(html, { upstreamOrigin, upstreamAuthority, origin, authority }) {
  let out = html;
  if (upstreamOrigin !== "") out = out.split(upstreamOrigin).join(origin);
  if (upstreamAuthority !== "" && upstreamAuthority !== authority) {
    out = out.split(upstreamAuthority).join(authority);
  }
  const basePath = basePathOf(origin);
  if (basePath === "") return out;
  out = out.replace(
    /(\b(?:src|href|poster|data-settings)\s*=\s*["'])\/(vscode\b)/gi,
    (_match, head) => `${head}${origin}/vscode`,
  );
  out = out.replace(
    /((?:&quot;|")serverBasePath(?:&quot;|")\s*:\s*(?:&quot;|"))\/vscode((?:&quot;|"))/g,
    (_match, head, tail) => `${head}${basePath}/vscode${tail}`,
  );
  out = out.replace(
    /((?:&quot;|")callbackRoute(?:&quot;|")\s*:\s*(?:&quot;|"))\/vscode\//g,
    (_match, head) => `${head}${basePath}/vscode/`,
  );
  return out;
}

/** Rewrite an absolute URL in a response header (Location, CSP) to the browser-facing address. */
export function rewriteHeaderValue(value, { upstreamOrigin, upstreamAuthority, origin, authority }) {
  let out = value;
  if (upstreamOrigin !== "") out = out.split(upstreamOrigin).join(origin);
  if (upstreamAuthority !== "" && upstreamAuthority !== authority) {
    out = out.split(upstreamAuthority).join(authority);
  }
  return out;
}

/**
 * Normalize the browser-facing base URL a Mini App page reported.
 * `http://host:49152/prefix/` becomes `http://host:49152/prefix`.
 * Returns undefined when the value is not a usable absolute http(s) URL.
 */
export function normalizePublicBase(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 2048) return undefined;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "") return undefined;
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (url.pathname === "") url.pathname = "/";
  return url;
}

/**
 * Build the proxy handlers for one mounted VS Code Server.
 * @param options.mountPath - path the server is served under, always `/vscode`.
 * @param options.token - the server's connection token, injected as a cookie.
 * @param options.getUpstream - returns `{ host, port }` for the running server, or undefined.
 * @param options.getPublicBase - returns the browser-facing URL of the Mini App page, or "".
 * @returns handlers for the HTTP route and the upgrade route.
 */
export function createProxy({ mountPath = "/vscode", token, getUpstream, getPublicBase }) {
  const cookie = `vscode-tkn=${token}`;

  /** Resolve the browser-facing base and the upstream for one request. */
  const resolve = (req) => {
    const upstream = getUpstream?.();
    if (!upstream || !Number.isInteger(upstream.port) || upstream.port <= 0) return undefined;
    const upstreamHost = upstream.host || "127.0.0.1";
    const upstreamPort = upstream.port;
    const upstreamOrigin = `http://${upstreamHost}:${upstreamPort}`;
    const upstreamAuthority = `${upstreamHost}:${upstreamPort}`;
    const configured = normalizePublicBase(getPublicBase?.());
    let url;
    if (configured) {
      url = configured;
    } else {
      try {
        url = new URL(requestOrigin(req.headers, Boolean(req.socket?.encrypted)));
      } catch {
        url = new URL("http://127.0.0.1");
      }
    }
    const pathPrefix = url.pathname === "/" ? "" : url.pathname;
    const origin = url.origin + pathPrefix;
    return { upstreamHost, upstreamPort, upstreamOrigin, upstreamAuthority, origin, authority: url.host, pathPrefix };
  };

  /**
   * Answer one HTTP request from the editor.
   * @param req - the incoming request.
   * @param res - the outgoing response.
   */
  const handler = (req, res) => {
    const info = resolve(req);
    if (info === undefined) {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end("VS Code Server is not ready");
      return;
    }
    const { upstreamHost, upstreamPort, upstreamOrigin, upstreamAuthority, origin, authority, pathPrefix } = info;
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP.has(key) || key === "host" || key === "cookie") continue;
      if (key === "accept-encoding") continue;
      if (value !== undefined) headers[key] = value;
    }
    headers.host = upstreamAuthority;
    headers.cookie = cookie;
    const upstream = httpRequest(
      { host: upstreamHost, port: upstreamPort, path: req.url, method: req.method, headers },
      (response) => {
        const type = String(response.headers["content-type"] ?? "");
        const outHeaders = {};
        for (const [key, value] of Object.entries(response.headers)) {
          if (HOP_BY_HOP.has(key)) continue;
          if (key === "x-frame-options") continue;
          // The workbench reads this cookie to build its websocket auth
          // message, so it has to reach the browser as the server set it.
          if (key === "set-cookie") {
            outHeaders[key] = value;
            continue;
          }
          if (key === "location" && typeof value === "string") {
            let location = rewriteHeaderValue(value, { upstreamOrigin, upstreamAuthority, origin, authority });
            if (pathPrefix !== "" && location.startsWith("/") && !location.startsWith("//")) {
              location = `${origin}${location}`;
            }
            outHeaders[key] = location;
            continue;
          }
          if (key === "content-security-policy" && typeof value === "string") {
            outHeaders[key] = rewriteHeaderValue(value, {
              upstreamOrigin,
              upstreamAuthority,
              origin: new URL(origin).origin,
              authority,
            });
            continue;
          }
          if (value !== undefined) outHeaders[key] = value;
        }
        if (!type.includes("text/html")) {
          res.writeHead(response.statusCode ?? 502, outHeaders);
          response.pipe(res);
          return;
        }
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const body = rewriteWorkbench(Buffer.concat(chunks).toString("utf8"), {
            upstreamOrigin,
            upstreamAuthority,
            origin,
            authority,
          });
          outHeaders["content-length"] = String(Buffer.byteLength(body));
          delete outHeaders["content-encoding"];
          res.writeHead(response.statusCode ?? 200, outHeaders);
          res.end(body);
        });
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end("VS Code Server is not reachable");
    });
    req.pipe(upstream);
  };

  /**
   * Carry one websocket upgrade to the editor.
   * @param req - the incoming request.
   * @param socket - the raw client socket.
   * @param head - bytes already read from the client socket.
   */
  const upgrade = (req, socket, head) => {
    const info = resolve(req);
    if (info === undefined) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    const { upstreamHost, upstreamPort, upstreamAuthority } = info;
    const upstream = connect(upstreamPort, upstreamHost, () => {
      upstream.write(`GET ${req.url} HTTP/1.1\r\n`);
      for (const [key, value] of Object.entries(req.headers)) {
        if (key === "host" || key === "cookie" || key === "accept-encoding") continue;
        if (value !== undefined) upstream.write(`${key}: ${value}\r\n`);
      }
      upstream.write(`host: ${upstreamAuthority}\r\n`);
      upstream.write(`cookie: ${cookie}\r\n`);
      upstream.write("\r\n");
      if (head.length > 0) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  };

  return { handler, upgrade, mountPath };
}
