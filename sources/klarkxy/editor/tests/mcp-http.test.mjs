import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createEditorServer } from '../../../../plugins/klarkxy/editor/miniapp/node/server.mjs';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function boot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-http-'));
  const client = path.join(root, 'miniapp', 'client');
  await fs.mkdir(client, { recursive: true });
  await fs.writeFile(path.join(client, 'index.html'), '<!doctype html><title>editor-test</title>');
  const app = createEditorServer({ pluginRoot: root, dataDir: path.join(root, 'data'), logger });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  return { root, app, base: 'http://127.0.0.1:' + address.port };
}

async function rpc(base, body) {
  const response = await fetch(base + '/mcp/editor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

test('serves the page, answers MCP lifecycle and lists eight tools', async () => {
  const { root, app, base } = await boot();
  try {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /editor-test/);

    const init = await rpc(base, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(init.json.result.protocolVersion, '2025-03-26');
    assert.equal(init.json.result.serverInfo.name, 'editor');

    const note = await rpc(base, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(note.status, 202);
    assert.equal(note.json, null);

    const list = await rpc(base, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = list.json.result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['doc_edit_text', 'doc_find', 'doc_insert', 'doc_open', 'doc_read', 'doc_replace', 'doc_status', 'doc_undo']);
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('tool calls report NO_DOCUMENT and EDITOR_CLOSED without a page', async () => {
  const { root, app, base } = await boot();
  try {
    const status = await rpc(base, {
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'doc_status', arguments: {} },
    });
    const statusBody = JSON.parse(status.json.result.content[0].text);
    assert.equal(statusBody.status, 'NO_DOCUMENT');
    assert.equal(statusBody.editorConnected, false);

    const read = await rpc(base, {
      jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'doc_read', arguments: {} },
    });
    assert.equal(JSON.parse(read.json.result.content[0].text).status, 'NO_DOCUMENT');

    const insert = await rpc(base, {
      jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'doc_insert', arguments: { markdown: '新段落' } },
    });
    assert.equal(JSON.parse(insert.json.result.content[0].text).status, 'EDITOR_CLOSED');

    const unknown = await rpc(base, {
      jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'doc_missing', arguments: {} },
    });
    assert.equal(unknown.json.error.code, -32602);
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('doc_find searches recursively and doc_status lists nested markdown', async () => {
  const { root, app, base } = await boot();
  try {
    await fs.mkdir(path.join(root, 'sub'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.md'), '# A\n');
    await fs.writeFile(path.join(root, 'sub', 'b.md'), '# B\nhello needle\n');

    const find = await rpc(base, {
      jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'doc_find', arguments: { query: 'needle', workspaceDir: root } },
    });
    const found = JSON.parse(find.json.result.content[0].text);
    assert.equal(found.status, 'OK');
    assert.deepEqual(found.matches.map((match) => match.rel), ['sub/b.md']);

    const status = await rpc(base, {
      jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'doc_status', arguments: { workspaceDir: root } },
    });
    const body = JSON.parse(status.json.result.content[0].text);
    assert.ok(body.workspaceFiles.includes('a.md'));
    assert.ok(body.workspaceFiles.includes('sub/b.md'));
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('cross-site and off-origin calls are refused, host calls are not', async () => {
  const { root, app, base } = await boot();
  try {
    const crossSite = await fetch(base + '/mcp/editor', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(crossSite.status, 403);

    const offOrigin = await fetch(base + '/api/doc/current', {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(offOrigin.status, 403);

    const badType = await fetch(base + '/api/doc/current', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(badType.status, 400);

    const host = await fetch(base + '/api/doc/current');
    assert.equal(host.status, 200);
  } finally {
    await app.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
