import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { start } from '../miniapp/node/server.mjs';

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
