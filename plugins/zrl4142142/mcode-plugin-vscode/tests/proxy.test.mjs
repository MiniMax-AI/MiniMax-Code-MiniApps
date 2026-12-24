import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import {
  createProxy,
  normalizePublicBase,
  requestAuthority,
  requestOrigin,
  rewriteHeaderValue,
  rewriteWorkbench,
} from "../miniapp/node/proxy.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

test("normalizePublicBase accepts origins and path prefixes only", () => {
  assert.equal(normalizePublicBase("http://app.localhost:49152").href, "http://app.localhost:49152/");
  assert.equal(
    normalizePublicBase("https://example.test/miniapp/vscode/").href,
    "https://example.test/miniapp/vscode",
  );
  assert.equal(normalizePublicBase("http://example.test/?x=1"), undefined);
  assert.equal(normalizePublicBase("http://example.test/#top"), undefined);
  assert.equal(normalizePublicBase("http://user:pass@example.test"), undefined);
  assert.equal(normalizePublicBase("file:///tmp/page"), undefined);
  assert.equal(normalizePublicBase(""), undefined);
  assert.equal(normalizePublicBase(null), undefined);
});

test("request helpers derive host and origin from headers", () => {
  assert.equal(requestAuthority({ host: "app.localhost:49152" }), "app.localhost:49152");
  assert.equal(requestAuthority({}), "127.0.0.1");
  assert.equal(requestOrigin({ host: "app.localhost:49152" }, false), "http://app.localhost:49152");
  assert.equal(requestOrigin({ host: "app.localhost:49152", "x-forwarded-proto": "https" }, false), "https://app.localhost:49152");
  assert.equal(requestOrigin({ host: "app.localhost:49152" }, true), "https://app.localhost:49152");
});

test("rewrite helpers replace upstream origin and authority", () => {
  const options = {
    upstreamOrigin: "http://127.0.0.1:18080",
    upstreamAuthority: "127.0.0.1:18080",
    origin: "http://app.localhost:49152",
    authority: "app.localhost:49152",
  };
  assert.equal(
    rewriteWorkbench("<a href=\"http://127.0.0.1:18080/vscode/x\">127.0.0.1:18080</a>", options),
    "<a href=\"http://app.localhost:49152/vscode/x\">app.localhost:49152</a>",
  );
  assert.equal(
    rewriteHeaderValue("http://127.0.0.1:18080/vscode/next", options),
    "http://app.localhost:49152/vscode/next",
  );
  assert.equal(
    rewriteWorkbench('<link href="/vscode/a.css">', options),
    '<link href="/vscode/a.css">',
  );
});

test("rewrite helpers carry a public path prefix into shared-path workbench HTML", () => {
  const options = {
    upstreamOrigin: "http://127.0.0.1:18080",
    upstreamAuthority: "127.0.0.1:18080",
    origin: "http://127.0.0.1:49153/mcode-plugin-vscode",
    authority: "127.0.0.1:49153",
  };
  const html = [
    '<meta id="vscode-workbench-web-configuration" data-settings="{&quot;remoteAuthority&quot;:&quot;127.0.0.1:18080&quot;,&quot;serverBasePath&quot;:&quot;/vscode&quot;,&quot;callbackRoute&quot;:&quot;/vscode/stable-abc/callback&quot;,&quot;resourceUrlTemplate&quot;:&quot;http://127.0.0.1:18080/vscode/stable-abc/res/{path}&quot;}">',
    '<meta id="vscode-workbench-web-base-url" data-settings="/vscode/stable-abc/static">',
    '<link rel="stylesheet" href="/vscode/stable-abc/static/workbench.css">',
    '<script type="module" src="/vscode/stable-abc/static/workbench.js"></script>',
  ].join("\n");
  const out = rewriteWorkbench(html, options);
  assert.ok(out.includes('&quot;remoteAuthority&quot;:&quot;127.0.0.1:49153&quot;'));
  assert.ok(out.includes('&quot;serverBasePath&quot;:&quot;/mcode-plugin-vscode/vscode&quot;'));
  assert.ok(out.includes('&quot;callbackRoute&quot;:&quot;/mcode-plugin-vscode/vscode/stable-abc/callback&quot;'));
  assert.ok(
    out.includes('&quot;resourceUrlTemplate&quot;:&quot;http://127.0.0.1:49153/mcode-plugin-vscode/vscode/stable-abc/res/{path}&quot;'),
  );
  assert.ok(out.includes('data-settings="http://127.0.0.1:49153/mcode-plugin-vscode/vscode/stable-abc/static"'));
  assert.ok(out.includes('href="http://127.0.0.1:49153/mcode-plugin-vscode/vscode/stable-abc/static/workbench.css"'));
  assert.ok(out.includes('src="http://127.0.0.1:49153/mcode-plugin-vscode/vscode/stable-abc/static/workbench.js"'));
  assert.ok(!out.includes('"/vscode/'));
});

test("proxy forwards HTTP, injects the token, and rewrites the workbench", async (t) => {
  const upstreamSeen = [];
  let upstreamPort = 0;
  const upstream = createServer((req, res) => {
    upstreamSeen.push({ url: req.url, headers: req.headers });
    if (req.url === "/vscode/moved") {
      res.writeHead(302, { location: "http://127.0.0.1:" + upstreamPort + "/vscode/next" });
      res.end();
      return;
    }
    if (req.url === "/vscode/asset.js") {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end("asset");
      return;
    }
    const html =
      "<!doctype html><html><head><script src=\"http://127.0.0.1:" +
      upstreamPort +
      "/vscode/asset.js\"></script></head><body>http://127.0.0.1:" +
      upstreamPort +
      "/x</body></html>";
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'self' http://127.0.0.1:" + upstreamPort,
      "x-frame-options": "DENY",
      "set-cookie": ["vscode-tkn=from-upstream; Path=/vscode", "theme=dark; Path=/"],
    });
    res.end(html);
  });
  upstreamPort = await listen(upstream);
  const proxy = createProxy({
    mountPath: "/vscode",
    token: "secret-token",
    getUpstream: () => ({ host: "127.0.0.1", port: upstreamPort }),
    getPublicBase: () => "http://app.localhost:49152",
  });
  const proxyServer = createServer((req, res) => proxy.handler(req, res));
  const proxyPort = await listen(proxyServer);
  t.after(async () => {
    await new Promise((resolve) => proxyServer.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  });

  const response = await fetch("http://127.0.0.1:" + proxyPort + "/vscode/?folder=%2Fwork");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-frame-options"), null);
  const csp = String(response.headers.get("content-security-policy"));
  assert.ok(csp.includes("http://app.localhost:49152"));
  assert.ok(!csp.includes("127.0.0.1"));
  const cookies = response.headers.getSetCookie().join(";");
  assert.ok(cookies.includes("vscode-tkn=from-upstream"));
  assert.ok(cookies.includes("theme=dark"));
  const body = await response.text();
  assert.ok(body.includes("http://app.localhost:49152/vscode/asset.js"));
  assert.ok(!body.includes("http://127.0.0.1:" + upstreamPort));
  assert.equal(upstreamSeen[0].url, "/vscode/?folder=%2Fwork");
  assert.equal(upstreamSeen[0].headers.cookie, "vscode-tkn=secret-token");
  assert.equal(upstreamSeen[0].headers.host, "127.0.0.1:" + upstreamPort);

  const redirect = await fetch("http://127.0.0.1:" + proxyPort + "/vscode/moved", { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "http://app.localhost:49152/vscode/next");

  const asset = await fetch("http://127.0.0.1:" + proxyPort + "/vscode/asset.js");
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), "asset");
});

test("proxy rewrites shared-path workbench URLs and redirects", async (t) => {
  const upstream = createServer((req, res) => {
    if (req.url === "/vscode/next") {
      res.writeHead(302, { location: "/vscode/after-prefix" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      '<meta id="vscode-workbench-web-configuration" data-settings="{&quot;serverBasePath&quot;:&quot;/vscode&quot;,&quot;callbackRoute&quot;:&quot;/vscode/stable-abc/callback&quot;}">' +
        '<meta id="vscode-workbench-web-base-url" data-settings="/vscode/stable-abc/static">' +
        '<script src="/vscode/stable-abc/static/workbench.js"></script>',
    );
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxy({
    mountPath: "/vscode",
    token: "t",
    getUpstream: () => ({ host: "127.0.0.1", port: upstreamPort }),
    getPublicBase: () => "http://host.test:49153/mcode-plugin-vscode",
  });
  const server = createServer((req, res) => proxy.handler(req, res));
  const port = await listen(server);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  });
  const page = await fetch("http://127.0.0.1:" + port + "/vscode/");
  const body = await page.text();
  assert.ok(body.includes("&quot;serverBasePath&quot;:&quot;/mcode-plugin-vscode/vscode&quot;"));
  assert.ok(
    body.includes("&quot;callbackRoute&quot;:&quot;/mcode-plugin-vscode/vscode/stable-abc/callback&quot;"),
  );
  assert.ok(
    body.includes('data-settings="http://host.test:49153/mcode-plugin-vscode/vscode/stable-abc/static"'),
  );
  assert.ok(
    body.includes('src="http://host.test:49153/mcode-plugin-vscode/vscode/stable-abc/static/workbench.js"'),
  );
  const moved = await fetch("http://127.0.0.1:" + port + "/vscode/next", { redirect: "manual" });
  assert.equal(moved.status, 302);
  assert.equal(
    moved.headers.get("location"),
    "http://host.test:49153/mcode-plugin-vscode/vscode/after-prefix",
  );
});

test("proxy answers 503 when no server is running", async (t) => {
  const proxy = createProxy({
    mountPath: "/vscode",
    token: "t",
    getUpstream: () => undefined,
    getPublicBase: () => "",
  });
  const server = createServer((req, res) => proxy.handler(req, res));
  const port = await listen(server);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch("http://127.0.0.1:" + port + "/vscode/");
  assert.equal(response.status, 503);
});

test("proxy carries websocket upgrades with the token cookie", async (t) => {
  const upgrades = [];
  const upstreamSockets = new Set();
  const upstream = createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  upstream.on("upgrade", (req, socket) => {
    upgrades.push({ url: req.url, cookie: req.headers.cookie, host: req.headers.host });
    upstreamSockets.add(socket);
    socket.on("close", () => upstreamSockets.delete(socket));
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
    socket.on("data", (chunk) => socket.write(chunk));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createProxy({
    mountPath: "/vscode",
    token: "ws-token",
    getUpstream: () => ({ host: "127.0.0.1", port: upstreamPort }),
    getPublicBase: () => "http://app.localhost:49152",
  });
  const proxySockets = new Set();
  const proxyServer = createServer((req, res) => proxy.handler(req, res));
  proxyServer.on("connection", (socket) => {
    proxySockets.add(socket);
    socket.on("close", () => proxySockets.delete(socket));
  });
  proxyServer.on("upgrade", proxy.upgrade);
  const proxyPort = await listen(proxyServer);
  t.after(async () => {
    for (const socket of proxySockets) socket.destroy();
    for (const socket of upstreamSockets) socket.destroy();
    await new Promise((resolve) => proxyServer.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  });

  const client = connect(proxyPort, "127.0.0.1");
  let received = "";
  const waiters = new Set();
  const waitForText = (text) =>
    new Promise((resolve, reject) => {
      if (received.includes(text)) return resolve();
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error("timed out waiting for " + text));
      }, 2000);
      const check = () => {
        if (received.includes(text)) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        }
      };
      waiters.add(check);
    });
  client.on("data", (chunk) => {
    received += chunk.toString("utf8");
    for (const check of Array.from(waiters)) check();
  });
  client.write(
    "GET /vscode/socket HTTP/1.1\r\n" +
      "Host: 127.0.0.1:" + proxyPort + "\r\n" +
      "Connection: Upgrade\r\n" +
      "Upgrade: websocket\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );
  await waitForText("101 Switching Protocols");
  assert.equal(upgrades.length, 1);
  assert.equal(upgrades[0].url, "/vscode/socket");
  assert.equal(upgrades[0].cookie, "vscode-tkn=ws-token");
  assert.equal(upgrades[0].host, "127.0.0.1:" + upstreamPort);
  client.write("ping");
  await waitForText("ping");
  client.destroy();
});
