import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createVscodeService } from "../miniapp/node/service.mjs";
import { createRequestHandler, createUpgradeHandler } from "../miniapp/node/http.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_DIR = path.join(ROOT, "miniapp", "client");
const FONTS_DIR = path.join(ROOT, "miniapp", "node", "fonts");
const PLATFORM = {
  key: "linux-x64",
  musl: false,
  build: "server-linux-x64-web",
  supported: true,
  archive: "tar.gz",
  nodeBin: "node",
  label: "linux-x64",
};
const SILENT = { debug() {}, info() {}, warn() {}, error() {} };

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("timed out waiting; last value: " + JSON.stringify(last));
}

function fakeServerFiles(serverDir) {
  mkdirSync(path.join(serverDir, "out"), { recursive: true });
  writeFileSync(path.join(serverDir, "out", "server-main.js"), "// fake server\n");
  writeFileSync(
    path.join(serverDir, "product.json"),
    JSON.stringify({ version: "1.151.1", quality: "stable", commit: "a".repeat(40) }),
  );
}

test("lifecycle: license, download, proxy, context, settings restart", async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-svc-"));
  const upstreamHits = [];
  let upstreamPort = 0;
  const upstream = createServer((req, res) => {
    upstreamHits.push({ url: req.url, cookie: req.headers.cookie, host: req.headers.host });
    if (req.url.startsWith("/vscode/static")) {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end("console.info('ok');");
      return;
    }
    const body =
      "<!doctype html><html><head><script src=\"http://127.0.0.1:" +
      upstreamPort +
      "/vscode/static/main.js\"></script></head><body>workbench</body></html>";
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "x-frame-options": "DENY",
    });
    res.end(body);
  });
  upstreamPort = await listen(upstream);

  const launches = [];
  const kills = [];
  const downloads = [];
  const extracts = [];
  const resolved = [];
  let nextPid = 50000;
  const deps = {
    platform: PLATFORM,
    download: async (url, dest, opts) => {
      downloads.push({ url, dest });
      opts.onProgress?.({ received: 25, total: 100 });
      opts.onProgress?.({ received: 100, total: 100 });
      await new Promise((resolve) => setTimeout(resolve, 15));
      return { received: 100, total: 100 };
    },
    extract: async (archivePath, archive, serverDir) => {
      extracts.push({ archivePath, archive, serverDir });
      fakeServerFiles(serverDir);
    },
    launchServer: (spec) => {
      const child = new EventEmitter();
      child.pid = nextPid++;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      launches.push({ spec, child });
      setImmediate(() => {
        child.stdout.write("Extension host agent listening on " + spec.port + "\n");
      });
      return child;
    },
    probeAdoptable: async () => false,
    pickFreePort: async () => upstreamPort,
    killTree: (pid, signal) => {
      kills.push({ pid, signal });
    },
    waitGone: async () => true,
    runningServerPid: () => undefined,
    rememberPid: () => {},
    forgetPid: () => {},
    resolveCommit: async (version) => {
      resolved.push(version);
      return "b".repeat(40);
    },
  };

  const service = createVscodeService({ dataDir, pluginRoot: ROOT, fontsDir: FONTS_DIR, logger: SILENT, deps });
  const handler = createRequestHandler(service, { clientDir: CLIENT_DIR, logger: SILENT });
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.on("upgrade", createUpgradeHandler(service));
  const port = await listen(server);
  const base = "http://127.0.0.1:" + port;
  t.after(async () => {
    service.dispose();
    await closeServer(server);
    await closeServer(upstream);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const status1 = await (await fetch(base + "/api/status")).json();
  assert.equal(status1.status, "needs-license");
  assert.equal(status1.mountPath, "/vscode");
  assert.equal(status1.platform.key, "linux-x64");
  assert.equal(status1.folder, path.resolve(process.env.HOME || "."));

  const ctxRes = await fetch(base + "/api/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: "http://mini.example.test:49152/", folder: "/workspace/demo" }),
  });
  assert.equal(ctxRes.status, 200);
  assert.deepEqual(await ctxRes.json(), { ok: true, folder: "/workspace/demo" });

  const invalidCtx = await fetch(base + "/api/context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: "file:///tmp/x" }),
  });
  assert.equal(invalidCtx.status, 400);
  assert.equal((await invalidCtx.json()).error, "invalid_base_url");

  const badJson = await fetch(base + "/api/context", { method: "POST", body: "{nope" });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, "invalid_json");

  const startRes = await fetch(base + "/api/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acceptLicense: true }),
  });
  assert.equal(startRes.status, 200);
  const startBody = await startRes.json();
  assert.equal(startBody.status, "downloading");
  assert.equal(startBody.received, 100);
  assert.equal(startBody.total, 100);

  const ready = await waitFor(async () => {
    const body = await (await fetch(base + "/api/status")).json();
    return body.status === "ready" ? body : undefined;
  });
  assert.equal(ready.version, "1.151.1");
  assert.equal(ready.folder, "/workspace/demo");
  assert.equal(ready.settings.folder, "");
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].url, "https://update.code.visualstudio.com/latest/server-linux-x64-web/stable");
  assert.equal(downloads[0].dest, path.join(dataDir, "download", "server-linux-x64-web.tar.gz"));
  assert.equal(extracts.length, 1);
  assert.equal(extracts[0].archive, "tar.gz");
  assert.equal(extracts[0].serverDir, path.join(dataDir, "server"));
  assert.equal(launches.length, 1);
  const spec = launches[0].spec;
  assert.equal(spec.port, upstreamPort);
  assert.equal(spec.host, "127.0.0.1");
  assert.equal(spec.basePath, "/vscode");
  assert.equal(spec.telemetryLevel, "off");
  assert.equal(spec.acceptLicenseTerms, true);
  assert.ok(existsSync(spec.tokenFile));
  const token = readFileSync(spec.tokenFile, "utf8").trim();
  assert.ok(token.length >= 16);

  const page = await fetch(base + "/vscode/?folder=" + encodeURIComponent("/workspace/demo"));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-frame-options"), null);
  const html = await page.text();
  assert.ok(html.includes("http://mini.example.test:49152/vscode/static/main.js"));
  assert.ok(!html.includes("http://127.0.0.1:" + upstreamPort));
  const proxyHit = upstreamHits[0];
  assert.equal(proxyHit.url, "/vscode/?folder=%2Fworkspace%2Fdemo");
  assert.equal(proxyHit.cookie, "vscode-tkn=" + token);
  assert.equal(proxyHit.host, "127.0.0.1:" + upstreamPort);

  const asset = await fetch(base + "/vscode/static/main.js");
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), "console.info('ok');");

  const index = await fetch(base + "/");
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  assert.match(index.headers.get("content-security-policy"), /frame-src 'self'/);
  assert.ok((await index.text()).includes("<title>VS Code Web</title>"));

  const script = await fetch(base + "/app.js");
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /text\/javascript/);

  const css = await fetch(base + "/app.css");
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /text\/css/);

  const favicon = await fetch(base + "/favicon.ico");
  assert.equal(favicon.status, 204);

  const missing = await fetch(base + "/missing");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not_found" });

  const wrongMethod = await fetch(base + "/api/status", { method: "POST" });
  assert.equal(wrongMethod.status, 405);

  const headStatus = await fetch(base + "/api/status", { method: "HEAD" });
  assert.equal(headStatus.status, 200);

  const folderSave = await fetch(base + "/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings: { folder: "/workspace/override" } }),
  });
  const folderBody = await folderSave.json();
  assert.equal(folderBody.restartRequired, false);
  assert.equal(folderBody.settings.folder, "/workspace/override");
  assert.equal(folderBody.status.status, "ready");
  assert.equal(folderBody.status.folder, "/workspace/override");
  const settingsGet = await (await fetch(base + "/api/settings")).json();
  assert.equal(settingsGet.settings.folder, "/workspace/override");

  const clearFolder = await fetch(base + "/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ folder: "" }),
  });
  const clearBody = await clearFolder.json();
  assert.equal(clearBody.settings.folder, "");
  assert.equal(clearBody.status.folder, "/workspace/demo");

  const restart = await fetch(base + "/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings: { telemetryLevel: "all", vscodeVersion: "1.151.1" } }),
  });
  const restartBody = await restart.json();
  assert.equal(restartBody.restartRequired, true);
  assert.ok(kills.length >= 1);

  const ready2 = await waitFor(async () => {
    const body = await (await fetch(base + "/api/status")).json();
    return body.status === "ready" && launches.length === 2 ? body : undefined;
  });
  assert.equal(ready2.status, "ready");
  assert.equal(launches.length, 2);
  assert.equal(launches[1].spec.telemetryLevel, "all");
  assert.deepEqual(resolved, ["1.151.1"]);
  assert.equal(downloads.length, 2);
  assert.equal(
    downloads[1].url,
    "https://update.code.visualstudio.com/commit:" + "b".repeat(40) + "/server-linux-x64-web/stable",
  );
  assert.equal(extracts[1].serverDir, path.join(dataDir, "server-1.151.1"));
});

test("autoDownload off reports missing and download starts on request", async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-missing-"));
  writeFileSync(
    path.join(dataDir, "settings.json"),
    JSON.stringify({ acceptLicenseTerms: true, autoDownload: false }),
  );
  const downloads = [];
  const launches = [];
  let nextPid = 51000;
  const service = createVscodeService({
    dataDir,
    pluginRoot: ROOT,
    fontsDir: FONTS_DIR,
    logger: SILENT,
    deps: {
      platform: PLATFORM,
      download: async (url) => {
        downloads.push(url);
        return { received: 10, total: 10 };
      },
      extract: async (archivePath, archive, serverDir) => fakeServerFiles(serverDir),
      launchServer: (spec) => {
        const child = new EventEmitter();
        child.pid = nextPid++;
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        launches.push(spec);
        setImmediate(() => child.stdout.write("Extension host agent listening on " + spec.port + "\n"));
        return child;
      },
      probeAdoptable: async () => false,
      pickFreePort: async () => 45999,
      killTree: () => {},
      waitGone: async () => true,
      runningServerPid: () => undefined,
      rememberPid: () => {},
      forgetPid: () => {},
      resolveCommit: async () => assert.fail("no pinned version expected"),
    },
  });
  t.after(() => {
    service.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await service.ensureStarted();
  assert.equal(service.getStatus().status, "missing");
  assert.equal(downloads.length, 0);
  await service.userAction({ download: true });
  await waitFor(() => service.getStatus().status === "ready");
  assert.equal(service.getStatus().status, "ready");
  assert.equal(downloads.length, 1);
  assert.equal(launches.length, 1);

  const badContext = service.setContext(null);
  assert.equal(badContext.ok, false);
  assert.equal(badContext.error, "invalid_context");
});

function stubDeps(overrides = {}) {
  let nextPid = 52000;
  return {
    platform: PLATFORM,
    download: async () => assert.fail("unexpected download"),
    extract: async () => assert.fail("unexpected extract"),
    launchServer: (spec) => {
      const child = new EventEmitter();
      child.pid = nextPid++;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      setImmediate(() => child.stdout.write("Extension host agent listening on " + spec.port + "\n"));
      return child;
    },
    probeAdoptable: async () => false,
    pickFreePort: async () => 46777,
    killTree: () => {},
    waitGone: async () => true,
    runningServerPid: () => undefined,
    rememberPid: () => {},
    forgetPid: () => {},
    resolveCommit: async () => assert.fail("unexpected commit lookup"),
    ...overrides,
  };
}

test("font injection leaves an external server directory untouched", async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-font-ext-"));
  const externalDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-external-"));
  fakeServerFiles(externalDir);
  const cssDir = path.join(externalDir, "out", "vs", "code", "browser", "workbench");
  mkdirSync(cssDir, { recursive: true });
  const cssFile = path.join(cssDir, "workbench.css");
  writeFileSync(cssFile, "/* external workbench */\n");
  writeFileSync(
    path.join(dataDir, "settings.json"),
    JSON.stringify({ acceptLicenseTerms: true, serverDir: externalDir }),
  );
  const service = createVscodeService({
    dataDir,
    pluginRoot: ROOT,
    fontsDir: FONTS_DIR,
    logger: SILENT,
    deps: stubDeps(),
  });
  t.after(() => {
    service.dispose();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(externalDir, { recursive: true, force: true });
  });
  await service.ensureStarted();
  await waitFor(() => service.getStatus().status === "ready");
  assert.equal(readFileSync(cssFile, "utf8"), "/* external workbench */\n");
  assert.deepEqual(readdirSync(cssDir), ["workbench.css"]);
  assert.equal(existsSync(path.join(dataDir, "vscode-data", "data", "User", "settings.json")), false);
});

test("font injection updates the managed server workbench", async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-font-managed-"));
  const serverDir = path.join(dataDir, "server");
  fakeServerFiles(serverDir);
  const cssDir = path.join(serverDir, "out", "vs", "code", "browser", "workbench");
  mkdirSync(cssDir, { recursive: true });
  const cssFile = path.join(cssDir, "workbench.css");
  writeFileSync(cssFile, "/* managed workbench */\n");
  writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ acceptLicenseTerms: true }));
  const service = createVscodeService({
    dataDir,
    pluginRoot: ROOT,
    fontsDir: FONTS_DIR,
    logger: SILENT,
    deps: stubDeps(),
  });
  t.after(() => {
    service.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await service.ensureStarted();
  await waitFor(() => service.getStatus().status === "ready");
  const css = readFileSync(cssFile, "utf8");
  assert.ok(css.includes("/* mcode-plugin-vscode: font jetbrains-mono */"));
  assert.ok(existsSync(path.join(cssDir, "mcode-plugin-vscode-jetbrains-mono-latin-400.woff2")));
  const userSettings = JSON.parse(
    readFileSync(path.join(dataDir, "vscode-data", "data", "User", "settings.json"), "utf8"),
  );
  assert.equal(userSettings["editor.fontFamily"], "'JetBrains Mono', 'Droid Sans Mono', monospace");
  assert.equal(userSettings["terminal.integrated.fontFamily"], "'JetBrains Mono', monospace");
});
