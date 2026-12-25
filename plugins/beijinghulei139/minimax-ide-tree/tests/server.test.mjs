import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

import { start } from '../miniapp/node/server.mjs';

const execFileAsync = promisify(execFile);
const packageRoot = fileURLToPath(new URL('..', import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function mcpCall(base, method, params = {}) {
  const response = await fetch(`${base}/mcp/idetree`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      origin: base,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.jsonrpc, '2.0');
  return body;
}

async function mcpTool(base, name, args = {}) {
  const body = await mcpCall(base, 'tools/call', { name, arguments: args });
  assert.equal(body.error, undefined);
  assert.equal(body.result.isError, undefined);
  return JSON.parse(body.result.content[0].text);
}

async function mcpToolError(base, name, args = {}) {
  const body = await mcpCall(base, 'tools/call', { name, arguments: args });
  assert.equal(body.error, undefined);
  assert.equal(body.result.isError, true);
  return JSON.parse(body.result.content[0].text);
}

test('default read-only mode rejects file writes and script execution with HTTP 403', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const otherDir = join(baseDir, 'outside');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(join(workspaceDir, 'sub'), { recursive: true });
  await mkdir(otherDir, { recursive: true });
  const targetFile = join(workspaceDir, 'note.txt');
  await writeFile(targetFile, 'before\n', 'utf8');
  await writeFile(join(workspaceDir, 'run.bat'), '@echo off\r\n', 'utf8');
  await writeFile(join(workspaceDir, 'run.sh'), '#!/bin/sh\necho hi\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') {
          return {
            sessionId: 'session-1',
            workspaceDir,
            isDefaultWorkspace: false,
          };
        }
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const jsonHeaders = { 'content-type': 'application/json', origin: base };
  const postJson = (path, body, headers = jsonHeaders) =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

  try {
    assert.deepEqual(await (await fetch(`${base}/api/preferences`)).json(), {
      allowFileWrites: false,
      allowScriptExecution: false,
      allowCustomRoot: false,
      allowExportSave: false,
    });

    // 默认只允许打开当前会话的项目目录（由服务端通过会话 API 校验）
    const sessionRoot = await postJson('/api/root', { path: workspaceDir, sessionId: 'session-1' });
    assert.equal(sessionRoot.status, 200);
    const unverifiedRoot = await postJson('/api/root', { path: workspaceDir });
    assert.equal(unverifiedRoot.status, 403);
    assert.equal((await unverifiedRoot.json()).error, 'custom_root_disabled');
    const arbitraryRoot = await postJson('/api/root', { path: otherDir });
    assert.equal(arbitraryRoot.status, 403);
    assert.equal((await arbitraryRoot.json()).error, 'custom_root_disabled');

    // 默认只读模式：文件写入被拒绝，磁盘内容保持不变
    const writeRes = await postJson('/api/file', { path: 'note.txt', content: 'after\n' });
    assert.equal(writeRes.status, 403);
    assert.equal((await writeRes.json()).error, 'writes_disabled');
    assert.equal(await readFile(targetFile, 'utf8'), 'before\n');

    // 默认只读模式：目录选择器接口被拒绝
    const dirsDisabled = await fetch(`${base}/api/dirs?path=${encodeURIComponent(workspaceDir)}`);
    assert.equal(dirsDisabled.status, 403);
    assert.equal((await dirsDisabled.json()).error, 'custom_root_disabled');

    /* 修改备注：2026-12-24，Mavis，默认只读模式下导出保存接口同样被拒绝 */
    const exportDisabled = await postJson('/api/export-save', {
      name: 'note.md',
      format: 'pdf',
      data: Buffer.from('pdf-bytes').toString('base64'),
    });
    assert.equal(exportDisabled.status, 403);
    assert.equal((await exportDisabled.json()).error, 'export_save_disabled');

    // 默认只读模式：本地脚本执行被拒绝
    const batRes = await postJson('/api/run-bat', { path: 'run.bat' });
    assert.equal(batRes.status, 403);
    assert.equal((await batRes.json()).error, 'script_execution_disabled');
    const shellRes = await postJson('/api/run-shell', { path: 'run.sh' });
    assert.equal(shellRes.status, 403);
    assert.equal((await shellRes.json()).error, 'script_execution_disabled');
    /* 修改备注：2026-12-19，Mavis，一键运行项目接口同样受「允许运行本地脚本」开关保护 */
    const runProjectRes = await postJson('/api/run-project', {});
    assert.equal(runProjectRes.status, 403);
    assert.equal((await runProjectRes.json()).error, 'script_execution_disabled');

    // Host / Origin 防御性校验
    const foreignOrigin = await postJson(
      '/api/file',
      { path: 'note.txt', content: 'after\n' },
      { 'content-type': 'application/json', origin: 'http://attacker.example' },
    );
    assert.equal(foreignOrigin.status, 403);
    assert.equal((await foreignOrigin.json()).error, 'forbidden_origin');

    // 显式开启对应开关后，文件写入才被允许
    const enabled = await postJson('/api/preferences', { allowFileWrites: true });
    assert.equal(enabled.status, 200);
    assert.equal((await enabled.json()).allowFileWrites, true);
    const allowedWrite = await postJson('/api/file', { path: 'note.txt', content: 'after\n' });
    assert.equal(allowedWrite.status, 200);
    assert.equal(await readFile(targetFile, 'utf8'), 'after\n');

    // 开启「允许打开任意目录」后，目录选择器接口与切换到其他目录才可用
    const allowedCustomRoot = await postJson('/api/preferences', { allowCustomRoot: true });
    assert.equal(allowedCustomRoot.status, 200);
    assert.equal((await allowedCustomRoot.json()).allowCustomRoot, true);
    const dirsRes = await fetch(`${base}/api/dirs?path=${encodeURIComponent(workspaceDir)}`);
    assert.equal(dirsRes.status, 200);
    const dirsBody = await dirsRes.json();
    assert.equal(dirsBody.dirs.some((entry) => entry.name === 'sub' && typeof entry.path === 'string'), true);
    assert.equal(typeof dirsBody.parent, 'string');
    const switchedRoot = await postJson('/api/root', { path: otherDir });
    assert.equal(switchedRoot.status, 200);
    const switchedBody = await switchedRoot.json();
    assert.equal(switchedBody.root.endsWith('outside'), true);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

/* 修改备注：2026-12-24，Mavis，
   测试导出保存开关（allowExportSave，默认关闭）与下载目录不可用时的错误返回（不回退用户主目录） */
test('export save requires the opt-in switch and never falls back to the home directory', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-export-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const homeDir = join(baseDir, 'home');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(join(homeDir, 'Downloads'), { recursive: true });

  /* 修改备注：2026-12-24，Mavis，POSIX 读 HOME、Windows 读 USERPROFILE，两处都指向临时主目录，避免真实写入用户的下载目录 */
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') {
          return { sessionId: 'session-1', workspaceDir, isDefaultWorkspace: false };
        }
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const jsonHeaders = { 'content-type': 'application/json', origin: base };
  const postJson = (path, body) =>
    fetch(`${base}${path}`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(body) });
  const exportBody = (name) => ({
    name,
    format: 'pdf',
    data: Buffer.from(`%PDF-1.4 ${name}`).toString('base64'),
  });

  try {
    // 默认关闭：导出保存返回 403 export_save_disabled，且不落盘
    const disabled = await postJson('/api/export-save', exportBody('README.md'));
    assert.equal(disabled.status, 403);
    assert.equal((await disabled.json()).error, 'export_save_disabled');
    await assert.rejects(readFile(join(homeDir, 'Downloads', 'README.pdf')));

    // 显式开启开关后才能保存到 ~/Downloads
    const enabled = await postJson('/api/preferences', { allowExportSave: true });
    assert.equal(enabled.status, 200);
    assert.equal((await enabled.json()).allowExportSave, true);
    const saved = await postJson('/api/export-save', exportBody('README.md'));
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.path, join(homeDir, 'Downloads', 'README.pdf'));
    assert.equal(await readFile(savedBody.path, 'utf8'), '%PDF-1.4 README.md');
    // 同名文件不覆盖，追加序号
    const savedAgain = await postJson('/api/export-save', exportBody('README.md'));
    assert.equal(savedAgain.status, 200);
    assert.equal((await savedAgain.json()).name, 'README (1).pdf');

    // ~/Downloads 不可用（这里是普通文件）时返回错误，不再回退到用户主目录
    await rm(join(homeDir, 'Downloads'), { recursive: true, force: true });
    await writeFile(join(homeDir, 'Downloads'), 'not a directory\n', 'utf8');
    const unavailable = await postJson('/api/export-save', exportBody('README.md'));
    assert.equal(unavailable.status, 500);
    assert.equal((await unavailable.json()).error, 'downloads_unavailable');
    await assert.rejects(readFile(join(homeDir, 'README.pdf')));
  } finally {
    process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

/* 修改备注：2026-12-19，Mavis，测试项目类型自动识别（GET /api/run-project）与默认拒绝启动（POST /api/run-project） */
test('project run detection identifies Node, Python, Java, Go and script projects', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-run-test-'));
  const dataDir = join(baseDir, 'data');
  const fixtures = {
    'session-node': 'node-app',
    'session-python': 'python-app',
    'session-java': 'java-app',
    'session-gradle': 'gradle-app',
    'session-go': 'go-app',
    'session-script': 'script-app',
    'session-unknown': 'unknown-app',
  };
  await mkdir(dataDir, { recursive: true });
  for (const dir of Object.values(fixtures)) {
    await mkdir(join(baseDir, dir), { recursive: true });
  }
  const nodeDir = join(baseDir, fixtures['session-node']);
  await writeFile(join(nodeDir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }), 'utf8');
  await writeFile(join(nodeDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8');
  const pythonDir = join(baseDir, fixtures['session-python']);
  await writeFile(join(pythonDir, 'app.py'), 'print("hi")\n', 'utf8');
  await mkdir(join(pythonDir, '.venv', 'bin'), { recursive: true });
  await mkdir(join(pythonDir, '.venv', 'Scripts'), { recursive: true });
  await writeFile(join(pythonDir, '.venv', 'bin', 'python'), '', 'utf8');
  await writeFile(join(pythonDir, '.venv', 'Scripts', 'python.exe'), '', 'utf8');
  const javaDir = join(baseDir, fixtures['session-java']);
  await writeFile(
    join(javaDir, 'pom.xml'),
    '<project><artifactId>demo</artifactId><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>\n',
    'utf8',
  );
  const gradleDir = join(baseDir, fixtures['session-gradle']);
  await writeFile(
    join(gradleDir, 'build.gradle.kts'),
    'plugins { id("org.springframework.boot") version "3.3.0" }\n',
    'utf8',
  );
  const goDir = join(baseDir, fixtures['session-go']);
  await writeFile(join(goDir, 'go.mod'), 'module example.com/demo\n\ngo 1.22\n', 'utf8');
  const scriptDir = join(baseDir, fixtures['session-script']);
  await writeFile(join(scriptDir, 'run.sh'), '#!/bin/sh\necho hi\n', 'utf8');
  await writeFile(join(scriptDir, 'run.bat'), '@echo off\r\n', 'utf8');
  const unknownDir = join(baseDir, fixtures['session-unknown']);
  await writeFile(join(unknownDir, 'note.txt'), 'hello\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (fixtures[sessionId]) {
          return {
            sessionId,
            workspaceDir: join(baseDir, fixtures[sessionId]),
            isDefaultWorkspace: false,
          };
        }
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const jsonHeaders = { 'content-type': 'application/json', origin: base };
  const postJson = (path, body) =>
    fetch(`${base}${path}`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(body) });
  const openProject = async (sessionId) => {
    const res = await postJson('/api/root', {
      path: join(baseDir, fixtures[sessionId]),
      sessionId,
    });
    assert.equal(res.status, 200);
    const detected = await (await fetch(`${base}/api/run-project`)).json();
    return detected;
  };

  try {
    const noRoot = await (await fetch(`${base}/api/run-project`)).json();
    assert.equal(noRoot.runnable, false);
    assert.equal(noRoot.reason, 'no_root');

    const node = await openProject('session-node');
    assert.equal(node.runnable, true);
    assert.equal(node.kind, 'node');
    assert.equal(node.command, 'pnpm run dev');

    const python = await openProject('session-python');
    assert.equal(python.runnable, true);
    assert.equal(python.kind, 'python');
    const pythonExe = process.platform === 'win32' ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
    assert.equal(python.command, `${pythonExe} app.py`);

    const java = await openProject('session-java');
    assert.equal(java.runnable, true);
    assert.equal(java.kind, 'java');
    assert.equal(java.command, 'mvn spring-boot:run');

    const gradle = await openProject('session-gradle');
    assert.equal(gradle.runnable, true);
    assert.equal(gradle.kind, 'java');
    assert.equal(gradle.command, 'gradle bootRun');

    const go = await openProject('session-go');
    assert.equal(go.runnable, true);
    assert.equal(go.kind, 'go');
    assert.equal(go.command, 'go run .');

    const script = await openProject('session-script');
    assert.equal(script.runnable, true);
    assert.equal(script.kind, 'script');
    assert.equal(script.command, process.platform === 'win32' ? 'run.bat' : 'run.sh');

    const unknown = await openProject('session-unknown');
    assert.equal(unknown.runnable, false);
    assert.equal(unknown.reason, 'unrecognized');

    // 开启脚本执行开关前，POST 始终被拒绝且不会启动终端
    const disabled = await openProject('session-node');
    assert.equal(disabled.runnable, true);
    const denied = await postJson('/api/run-project', {});
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, 'script_execution_disabled');
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP endpoint initializes and lists read-only idetree tools', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, 'app.js'), 'export function greet() { return 1; }\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') {
          return { sessionId, workspaceDir, isDefaultWorkspace: false };
        }
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const mcpPost = (body) =>
    fetch(`${base}/mcp/idetree`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: base,
      },
      body: JSON.stringify(body),
    });

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const initRes = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    });
    assert.equal(initRes.status, 200);
    const init = await initRes.json();
    assert.equal(init.result.serverInfo.name, 'minimax-ide-tree');
    assert.equal(init.result.protocolVersion, '2025-06-18');

    const listRes = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    const names = list.result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'idetree.call_graph',
      'idetree.git_diff',
      'idetree.git_status',
      'idetree.imports',
      'idetree.outline',
      'idetree.read_lines',
      'idetree.search',
      'idetree.tree',
    ]);
    assert.equal(list.result.tools.every((tool) => tool.inputSchema && tool.inputSchema.type === 'object'), true);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP idetree.search returns file and line matches scoped to the current project', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-search-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(join(workspaceDir, 'src'), { recursive: true });
  await mkdir(join(workspaceDir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(workspaceDir, 'src', 'app.js'), 'export function greet() { return 42; }\n// marker\n', 'utf8');
  await writeFile(join(workspaceDir, 'src', 'util.js'), 'export const marker = 1;\n', 'utf8');
  await writeFile(join(workspaceDir, 'node_modules', 'pkg', 'index.js'), 'marker\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const result = await mcpTool(base, 'idetree.search', { query: 'marker' });
    assert.equal(result.query, 'marker');
    assert.deepEqual(result.files, []);
    assert.deepEqual([...new Set(result.matches.map((item) => item.path))].sort(), ['src/app.js', 'src/util.js']);
    const appMatch = result.matches.find((item) => item.path === 'src/app.js');
    assert.equal(appMatch.line, 2);
    assert.equal(appMatch.text, '// marker');
    assert.equal(result.matches.some((item) => item.path.startsWith('node_modules/')), false);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP idetree.read_lines returns the requested 1-based inclusive line range', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-lines-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(join(workspaceDir, 'note.txt'), 'alpha\nbeta\ngamma', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const result = await mcpTool(base, 'idetree.read_lines', { path: 'note.txt', start: 1, end: 2 });
    assert.equal(result.path, 'note.txt');
    assert.equal(result.totalLines, 3);
    assert.deepEqual(result.range, { start: 1, end: 2 });
    assert.deepEqual(result.lines, [
      { line: 1, text: 'alpha' },
      { line: 2, text: 'beta' },
    ]);
    assert.equal(result.hasMore, true);
    assert.equal(typeof result.contentHash, 'string');
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP idetree.tree lists one directory level and can include hidden entries', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minax-ide-tree-mcp-tree-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(join(workspaceDir, 'src'), { recursive: true });
  await writeFile(join(workspaceDir, 'README.md'), '# Demo\n', 'utf8');
  await writeFile(join(workspaceDir, '.secret'), 'hidden\n', 'utf8');
  await writeFile(join(workspaceDir, 'src', 'app.js'), 'export const x = 1;\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const root = await mcpTool(base, 'idetree.tree', { dir: '' });
    assert.equal(root.root, await realpath(workspaceDir));
    assert.equal(root.dir, '');
    const names = root.entries.map((entry) => entry.name);
    assert.deepEqual(names, ['src', 'README.md']);
    assert.equal(root.entries.find((entry) => entry.name === 'src').type, 'dir');

    const withHidden = await mcpTool(base, 'idetree.tree', { dir: '', showHidden: true });
    assert.equal(withHidden.entries.some((entry) => entry.name === '.secret'), true);

    const src = await mcpTool(base, 'idetree.tree', { dir: 'src' });
    assert.deepEqual(src.entries.map((entry) => entry.path), ['src/app.js']);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP idetree.outline and idetree.imports reuse the workbench code analysis', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-analysis-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(join(workspaceDir, 'src'), { recursive: true });
  await writeFile(
    join(workspaceDir, 'src', 'app.js'),
    "import { helper } from './util.js';\nexport function greet() { return helper(); }\n",
    'utf8',
  );
  await writeFile(join(workspaceDir, 'src', 'util.js'), 'export function helper() { return 1; }\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const outline = await mcpTool(base, 'idetree.outline', { path: 'src/app.js' });
    assert.equal(outline.path, 'src/app.js');
    assert.deepEqual(outline.symbols, [{ name: 'greet', kind: 'function', line: 2, depth: 0 }]);

    const imports = await mcpTool(base, 'idetree.imports', { path: 'src/app.js' });
    assert.deepEqual(imports.imports, [{ spec: './util.js', line: 1, target: 'src/util.js' }]);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP git tools expose read-only status and diffs for the current project', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-git-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  const git = (args) => execFileAsync('git', ['-C', workspaceDir, ...args]);
  await git(['init', '-q']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'Test']);
  await writeFile(join(workspaceDir, 'note.txt'), 'before\n', 'utf8');
  await git(['add', 'note.txt']);
  await git(['commit', '-q', '-m', 'initial']);
  await writeFile(join(workspaceDir, 'note.txt'), 'before\nafter\n', 'utf8');
  await writeFile(join(workspaceDir, 'untracked.txt'), 'new\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const status = await mcpTool(base, 'idetree.git_status', {});
    assert.equal(status.available, true);
    assert.equal(typeof status.branch, 'string');
    const note = status.files.find((file) => file.path === 'note.txt');
    assert.equal(note.status, 'modified');
    assert.equal(note.unstaged, true);
    assert.equal(status.files.some((file) => file.path === 'untracked.txt' && file.status === 'untracked'), true);

    const diff = await mcpTool(base, 'idetree.git_diff', { path: 'note.txt' });
    assert.equal(diff.available, true);
    assert.equal(diff.path, 'note.txt');
    assert.equal(diff.diff.includes('+after'), true);
    assert.equal(diff.additions >= 1, true);

    const untracked = await mcpTool(base, 'idetree.git_diff', { path: 'untracked.txt', untracked: true });
    assert.equal(untracked.untracked, true);
    assert.equal(untracked.diff.includes('+new'), true);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('MCP tools reject missing root, traversal and symlink escapes with stable error codes', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-mcp-boundary-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const outsideDir = join(baseDir, 'outside');
  await mkdir(join(baseDir, 'data'), { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(outsideDir, 'secret.txt'), 'secret\n', 'utf8');
  await symlink(join(outsideDir, 'secret.txt'), join(workspaceDir, 'leak.txt'));

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir: join(baseDir, 'data'),
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const noRoot = await mcpToolError(base, 'idetree.read_lines', { path: 'secret.txt' });
    assert.equal(noRoot.error.code, 'no_root');

    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const traversal = await mcpToolError(base, 'idetree.read_lines', { path: '../outside/secret.txt' });
    assert.equal(traversal.error.code, 'invalid_path');

    const escaped = await mcpToolError(base, 'idetree.read_lines', { path: 'leak.txt' });
    assert.equal(escaped.error.code, 'outside_root');

    const empty = await mcpToolError(base, 'idetree.search', { query: '' });
    assert.equal(empty.error.code, 'empty_query');
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('state route stores and clamps the persisted UI zoom scale', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-scale-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const dataDir = join(baseDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const postJson = (path, body) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify(body),
    });

  try {
    const rootRes = await postJson('/api/root', { path: workspaceDir, sessionId: 'session-1' });
    assert.equal(rootRes.status, 200);

    const setRes = await postJson('/api/state', { uiScale: 1.25 });
    assert.equal(setRes.status, 200);
    assert.equal((await setRes.json()).uiScale, 1.25);
    assert.equal((await (await fetch(`${base}/api/state`)).json()).uiScale, 1.25);

    const high = await postJson('/api/state', { uiScale: 9 });
    assert.equal((await high.json()).uiScale, 2);
    const low = await postJson('/api/state', { uiScale: 0.1 });
    assert.equal((await low.json()).uiScale, 0.6);
    const invalid = await postJson('/api/state', { uiScale: 'bad' });
    assert.equal((await invalid.json()).uiScale, 0.6);

    const saved = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    assert.equal(saved.uiScale, 0.6);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('call graph route analyzes the project and caches the result', async () => {
  /* 修改备注：2026-12-19，Mavis，新增调用图路由测试：覆盖只读扫描、node_modules 跳过与进程内缓存 */
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-call-graph-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const dataDir = join(baseDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(workspaceDir, 'src'), { recursive: true });
  await mkdir(join(workspaceDir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(
    join(workspaceDir, 'src', 'app.js'),
    'export function main() {\n  loadConfig();\n}\nexport function loadConfig() {\n  return 1;\n}\n',
    'utf8',
  );
  await writeFile(join(workspaceDir, 'node_modules', 'pkg', 'index.js'), 'export function skipped() {}\n', 'utf8');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    const rootRes = await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });
    assert.equal(rootRes.status, 200);

    const res = await fetch(`${base}/api/call-graph`);
    assert.equal(res.status, 200);
    const body = await res.json();
    const ids = body.nodes.map((node) => node.id);
    assert.equal(ids.includes('src/app.js::main'), true);
    assert.equal(ids.includes('src/app.js::loadConfig'), true);
    assert.equal(ids.includes('node_modules/pkg/index.js::skipped'), false);
    assert.equal(body.edges.some((edge) => edge.from === 'src/app.js::main'), true);
    assert.equal(body.stats.scannedFiles >= 1, true);

    const cached = await (await fetch(`${base}/api/call-graph`)).json();
    assert.equal(cached.generatedAt, body.generatedAt);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('state route persists open tabs and recent files with limits', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-tabs-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const otherWorkspaceDir = join(baseDir, 'workspace-2');
  const dataDir = join(baseDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(otherWorkspaceDir, { recursive: true });

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        if (sessionId === 'session-2') return { sessionId, workspaceDir: otherWorkspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;
  const postJson = (path, body) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify(body),
    });

  try {
    assert.equal((await postJson('/api/root', { path: workspaceDir, sessionId: 'session-1' })).status, 200);

    const setRes = await postJson('/api/state', {
      openTabs: ['src/a.js', 'src/a.js', '../escape.js', 'src/b.js'],
      recentFiles: ['src/b.js', 'src/a.js', 42],
    });
    assert.equal(setRes.status, 200);
    const body = await setRes.json();
    assert.deepEqual(body.openTabs, ['src/a.js', 'src/b.js']);
    assert.deepEqual(body.recentFiles, ['src/b.js', 'src/a.js']);

    const many = await postJson('/api/state', {
      openTabs: Array.from({ length: 30 }, (_, i) => `src/f${i}.js`),
      recentFiles: Array.from({ length: 80 }, (_, i) => `src/r${i}.js`),
    });
    const capped = await many.json();
    assert.equal(capped.openTabs.length, 12);
    assert.equal(capped.recentFiles.length, 50);

    const saved = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    assert.equal(saved.openTabs.length, 12);
    assert.equal(saved.recentFiles.length, 50);

    // 切换项目目录后清空标签与最近文件
    const switched = await postJson('/api/root', { path: otherWorkspaceDir, sessionId: 'session-2' });
    assert.equal(switched.status, 200);
    const switchedBody = await switched.json();
    assert.deepEqual(switchedBody.openTabs, []);
    assert.deepEqual(switchedBody.recentFiles, []);
    const afterSwitch = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8'));
    assert.deepEqual(afterSwitch.openTabs, []);
    assert.deepEqual(afterSwitch.recentFiles, []);
    assert.deepEqual((await (await fetch(`${base}/api/state`)).json()).openTabs, []);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('files route lists project files and honours hidden flag', async () => {
  const baseDir = await mkdtemp(join(tmpdir(), 'minimax-ide-tree-files-test-'));
  const workspaceDir = join(baseDir, 'workspace');
  const dataDir = join(baseDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(workspaceDir, 'src'), { recursive: true });
  await writeFile(join(workspaceDir, 'src', 'app.js'), 'export const a = 1;\n');
  await writeFile(join(workspaceDir, '.env'), 'A=1\n');

  const port = await freePort();
  const controller = new AbortController();
  const context = {
    pluginId: 'minimax-ide-tree',
    pluginRoot: packageRoot,
    dataDir,
    listen: { host: '127.0.0.1', port },
    signal: controller.signal,
    session: {
      async get(sessionId) {
        if (sessionId === 'session-1') return { sessionId, workspaceDir, isDefaultWorkspace: false };
        const error = new Error('session_not_found');
        error.code = 'SESSION_NOT_FOUND';
        throw error;
      },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const lifecycle = await start(context);
  const base = `http://127.0.0.1:${port}`;

  try {
    await fetch(`${base}/api/root`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ path: workspaceDir, sessionId: 'session-1' }),
    });

    const visible = await (await fetch(`${base}/api/files`)).json();
    assert.deepEqual(visible.files.map((f) => f.path), ['src/app.js']);

    const hidden = await (await fetch(`${base}/api/files?hidden=1`)).json();
    assert.deepEqual(hidden.files.map((f) => f.path), ['.env', 'src/app.js']);
  } finally {
    await lifecycle.dispose();
    controller.abort();
    await rm(baseDir, { recursive: true, force: true });
  }
});
