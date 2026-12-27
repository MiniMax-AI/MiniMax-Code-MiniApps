import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { download } from "../miniapp/node/download.mjs";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

test("download writes the response body and reports progress", async (t) => {
  const payload = Buffer.alloc(4096, 7);
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-length": String(payload.length) });
    res.end(payload);
  });
  const port = await listen(server);
  const dir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-dl-"));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const dest = path.join(dir, "file.bin");
  const progress = [];
  const result = await download("http://127.0.0.1:" + port + "/file", dest, {
    onProgress: (value) => progress.push(value),
  });
  assert.equal(result.received, payload.length);
  assert.equal(result.total, payload.length);
  assert.deepEqual(readFileSync(dest), payload);
  assert.ok(progress.length > 0);
  assert.equal(progress[progress.length - 1].received, payload.length);
});

test("download fails on an HTTP error status", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("missing");
  });
  const port = await listen(server);
  const dir = mkdtempSync(path.join(tmpdir(), "mcode-vscode-dl-"));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(
    download("http://127.0.0.1:" + port + "/missing", path.join(dir, "x.bin")),
    /download failed: HTTP 404/,
  );
});
