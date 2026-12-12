import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, realpath, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { mailFixture } from '../tests/fixture';
import type { MiniAppContext } from '../src/shared/miniapp';

const root = resolve(process.argv[2] ?? 'packages/mail');
const plugin = JSON.parse(await readFile(join(root, '.minimax-plugin/plugin.json'), 'utf8')) as {
  name: string;
  version: string;
  icon: string;
  mcpServers: string[];
  skills: string[];
};
const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
  version: string;
  license: string;
  mcode: unknown;
};
assert.equal(plugin.name, 'mail');
assert.equal(metadata.version, plugin.version);
assert.equal(metadata.license, 'GPL-3.0-only');
assert.deepEqual(metadata.mcode, { schemaVersion: 2, miniApp: './miniapp/miniapp.json' });
assert.deepEqual(plugin.mcpServers, ['servers.mcp.json']);
assert.deepEqual(plugin.skills, ['skills/mail/SKILL.md']);
assert.ok((await readFile(join(root, plugin.icon))).length > 0);
assert.match(await readFile(join(root, 'LICENSE'), 'utf8'), /GNU GENERAL PUBLIC LICENSE/);
assert.match(await readFile(join(root, 'NOTICE'), 'utf8'), /Dela-Agent-Project\/mail-miniapp/);
assert.ok((await readFile(join(root, 'THIRD_PARTY_NOTICES.txt'))).length > 1000);
await readFile(join(root, plugin.skills[0]!));
const files = await readdir(root, { recursive: true });
assert.ok(!files.some((f) => /node_modules|\.dpapi$|localhost-key|\.env/.test(f)));
const dataDir = await mkdtemp(join(tmpdir(), 'mail-package-test-'));
const reservation = createServer();
await new Promise<void>((done) => reservation.listen(0, '127.0.0.1', done));
const port = (reservation.address() as AddressInfo).port;
await new Promise<void>((done) => reservation.close(() => done()));
const module = (await import(pathToFileURL(join(root, 'miniapp/node/server.mjs')).href)) as {
  start(context: MiniAppContext): Promise<{ dispose(): Promise<void> }>;
};
const controller = new AbortController();
const lifecycle = await module.start({
  pluginId: 'mail',
  pluginRoot: root,
  dataDir,
  listen: { host: '127.0.0.1', port },
  signal: controller.signal,
  logger: { info() {}, warn() {}, error() {} },
});
const origin = `http://127.0.0.1:${port}`;
const client = new Client({ name: 'mail-package-check', version: '1.0.0' });
const fixture = await mailFixture();
try {
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /邮箱/);
  for (const asset of html.matchAll(/(?:src|href)="(\/assets\/[^"#]+)"/g))
    assert.equal((await fetch(origin + asset[1])).status, 200);
  const state = await fetch(`${origin}/api/state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mail-Request': '1' },
    body: 'null',
  });
  z.object({ account: z.null(), sync: z.object({ phase: z.literal('idle') }) }).parse(
    await state.json(),
  );
  assert.equal((await fetch(`${origin}/package.json`)).status, 404);
  assert.equal(
    (
      await fetch(`${origin}/api/state`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.test',
          'Content-Type': 'application/json',
          'X-Mail-Request': '1',
        },
        body: 'null',
      })
    ).status,
    403,
  );
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp/mail', origin)));
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    'list_mail_drafts',
    'list_mail_folders',
    'mail_status',
    'prepare_email',
    'read_mail',
    'search_mail',
    'sync_mail',
  ]);
  const status = await client.callTool({ name: 'mail_status', arguments: {} });
  z.object({ account: z.null(), sendRequiresUserReview: z.literal(true) }).parse(
    status.structuredContent,
  );
  const invalid = await client.callTool({
    name: 'prepare_email',
    arguments: { to: ['bad-address'], subject: 'test', text: 'test' },
  });
  assert.equal(invalid.isError, true);
  const rpc = async (method: string, input: unknown = null) => {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mail-Request': '1' },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  await rpc('configure', fixture.config);
  let synced = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = await rpc('state');
    if (state.sync.phase === 'idle') {
      synced = true;
      break;
    }
    assert.notEqual(state.sync.phase, 'error', state.sync.error);
    await setTimeout(25);
  }
  assert.ok(synced, 'bundled IMAP sync timed out');
  const found = await client.callTool({ name: 'search_mail', arguments: { query: 'Fixture' } });
  const data = z
    .object({ messages: z.array(z.object({ id: z.number() })).min(1) })
    .parse(found.structuredContent);
  const read = await client.callTool({
    name: 'read_mail',
    arguments: { id: data.messages[0]!.id },
  });
  assert.match(JSON.stringify(read), /邮件正文/);
  const sent = await rpc('send', {
    requestId: randomUUID(),
    to: ['fixture@example.test'],
    subject: 'Bundled SMTP test',
    text: 'fixture',
    html: '<p>fixture</p>',
    attachmentIds: [],
    inlineImageIds: [],
  });
  assert.equal(sent.ok, true);
  assert.equal(fixture.sent.length, 1);
  assert.equal(fixture.appended.length, 1);
  console.log('成品验证通过：页面、资源、MCP、输入边界，以及打包后的 TLS IMAP / SMTP 实际收发链路');
} finally {
  await client.close();
  controller.abort();
  await lifecycle.dispose();
  await fixture.close();
  assert.equal(dirname(await realpath(dataDir)), await realpath(tmpdir()));
  await rm(dataDir, { recursive: true, force: true });
}
