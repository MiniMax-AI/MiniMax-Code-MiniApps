import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { start } from '../src/server/index';
import { mailFixture } from './fixture';

test(
  'HTTP and legacy MCP share the account and drafts, enforce request boundaries and never expose a send tool',
  { timeout: 30000 },
  async () => {
    const fixture = await mailFixture();
    const directory = await mkdtemp(join(tmpdir(), 'mail-http-test-'));
    const reservation = createServer();
    await new Promise<void>((done) => reservation.listen(0, '127.0.0.1', done));
    const port = (reservation.address() as AddressInfo).port;
    await new Promise<void>((done) => reservation.close(() => done()));
    const controller = new AbortController();
    const logs: string[] = [];
    const app = await start({
      pluginId: 'mail',
      pluginRoot: resolve('.'),
      dataDir: directory,
      listen: { host: '127.0.0.1', port },
      signal: controller.signal,
      logger: { info: (e) => logs.push(e), warn: (e) => logs.push(e), error: (e) => logs.push(e) },
    });
    const origin = `http://127.0.0.1:${port}`;
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const rpc = async (method: string, value: unknown = null) => {
      const response = await fetch(`${origin}/api/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mail-Request': '1' },
        body: JSON.stringify(value),
      });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    try {
      assert.equal(
        (
          await fetch(`${origin}/api/configure`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.test' },
            body: JSON.stringify(fixture.config),
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${origin}/api/state`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: 'null',
          })
        ).status,
        403,
      );
      assert.equal((await fetch(`${origin}/credentials.dpapi`)).status, 404);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp/mail`)));
      const tools = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(tools.includes('prepare_email'));
      assert.ok(tools.includes('read_mail'));
      assert.ok(!tools.some((name) => /send|configure|password|delete/.test(name)));
      const disconnected = await client.callTool({ name: 'mail_status', arguments: {} });
      assert.match(JSON.stringify(disconnected), /"account":null/);
      await rpc('configure', fixture.config);
      for (let attempt = 0; attempt < 200; attempt++) {
        const state = await rpc('state');
        if (state.sync.phase === 'idle') break;
        assert.notEqual(state.sync.phase, 'error', state.sync.error);
        await setTimeout(25);
      }
      const search = await client.callTool({
        name: 'search_mail',
        arguments: { query: 'Fixture' },
      });
      const payload = search.structuredContent as { messages: Array<{ id: number }> };
      assert.equal(payload.messages.length, 1);
      const read = await client.callTool({
        name: 'read_mail',
        arguments: { id: payload.messages[0]!.id },
      });
      assert.match(JSON.stringify(read), /邮件正文/);
      assert.ok(
        !fixture.commands.includes('UID STORE'),
        'MCP reading leaves unread state unchanged',
      );
      const prepared = await client.callTool({
        name: 'prepare_email',
        arguments: { to: ['friend@example.test'], subject: 'Agent draft', text: 'Please review' },
      });
      const draft = prepared.structuredContent as { draft: { id: string }; sent: boolean };
      assert.equal(draft.sent, false);
      assert.equal(fixture.sent.length, 0);
      assert.equal((await rpc('drafts', fixture.config.address))[0].id, draft.draft.id);
      assert.equal((await rpc('openDraft', draft.draft.id)).text, 'Please review');
      assert.ok(
        !JSON.stringify([search, read, prepared, await rpc('state'), logs]).includes(
          fixture.config.password,
        ),
      );
      await rpc('disconnect');
      const after = await client.callTool({
        name: 'read_mail',
        arguments: { id: payload.messages[0]!.id },
      });
      assert.equal(after.isError, true);
    } finally {
      await client.close();
      controller.abort();
      await app.dispose();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
