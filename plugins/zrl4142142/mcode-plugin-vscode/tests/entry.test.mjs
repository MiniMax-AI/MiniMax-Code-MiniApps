import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { start } from "../miniapp/node/server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function makeLogger(logs) {
  return {
    debug() {},
    info(message) {
      logs.push(message);
    },
    warn() {},
    error() {},
  };
}

test("Node entry serves the page and API, then disposes cleanly", async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-entry-"));
  const port = await freePort();
  const logs = [];
  const controller = new AbortController();
  const lifecycle = await start({
    pluginId: "mcode-plugin-vscode",
    pluginRoot: ROOT,
    dataDir,
    listen: { host: "127.0.0.1", port },
    signal: controller.signal,
    logger: makeLogger(logs),
  });
  try {
    assert.ok(logs.includes("vscode-web.listening"));
    const index = await fetch("http://127.0.0.1:" + port + "/");
    assert.equal(index.status, 200);
    assert.ok((await index.text()).includes("VS Code Web"));

    const status = await (await fetch("http://127.0.0.1:" + port + "/api/status")).json();
    assert.equal(status.status, "needs-license");
    assert.equal(status.settings.autoDownload, true);

    const saved = await fetch("http://127.0.0.1:" + port + "/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { autoDownload: false } }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.restartRequired, false);
    assert.equal(savedBody.settings.autoDownload, false);
  } finally {
    await lifecycle.dispose();
    await lifecycle.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
  await assert.rejects(fetch("http://127.0.0.1:" + port + "/api/status"));
});

test("aborting the Host signal disposes the entry", async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-abort-"));
  const port = await freePort();
  const controller = new AbortController();
  const lifecycle = await start({
    pluginId: "mcode-plugin-vscode",
    pluginRoot: ROOT,
    dataDir,
    listen: { host: "127.0.0.1", port },
    signal: controller.signal,
    logger: makeLogger([]),
  });
  controller.abort();
  const deadline = Date.now() + 1500;
  let closed = false;
  while (Date.now() < deadline) {
    try {
      await fetch("http://127.0.0.1:" + port + "/api/status");
    } catch {
      closed = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await lifecycle.dispose();
  rmSync(dataDir, { recursive: true, force: true });
  assert.equal(closed, true);
});
