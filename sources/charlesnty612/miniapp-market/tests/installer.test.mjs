/**
 * Integration tests for the MiniApp install pipeline.
 *
 * The suite drives the real `createInstaller` against two kinds of local fixtures:
 *
 * 1. a real `git` bare repository reached through a `file://` clone URL, so the sparse-checkout
 *    download path genuinely runs `git clone --filter=blob:none --no-checkout --depth=1 --sparse`
 *    followed by `sparse-checkout set --cone`;
 * 2. a loopback `node:http` server that impersonates the GitHub trees + raw endpoints for the
 *    `api` and `auto` download methods, including rate-limit and unsafe-path branches.
 *
 * Everything runs inside `os.tmpdir()` sandboxes that are removed in `after`; nothing touches the
 * real `~/.minimax` plugins directory and no third-party package is used.
 */

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import fs, { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createCoordination } from '../miniapp/node/coordination.mjs';
import { checkGitAvailable, createInstaller, validateStagedPackage } from '../miniapp/node/installer.mjs';
import { BACKUP_ID_RE, createBackup, inspectBackup, isMarketOwned, listBackups, stampMarketOwnership } from '../miniapp/node/local-plugins.mjs';

const execFileAsync = promisify(execFile);
const SELF_PLUGIN_ID = 'miniapp-market';
const GIT = process.env.GIT_EXECUTABLE ?? 'git';

/* ------------------------------------------------------------------------------------------- */
/* Fixture helpers                                                                              */
/* ------------------------------------------------------------------------------------------- */

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function createTempDir(label) {
  return mkdtemp(path.join(os.tmpdir(), `miniapp-market-${label}-`));
}

/**
 * Removes a sandbox tree. On Windows a trailing-dot entry cannot be resolved without the
 * extended-length prefix, so the retry keeps a failed assertion from leaking a temp directory.
 */
async function removeTempTree(dirPath) {
  try {
    await rm(dirPath, { recursive: true, force: true });
    return;
  } catch (error) {
    if (process.platform !== 'win32') throw error;
  }
  try {
    await rm(`\\\\?\\${dirPath}`, { recursive: true, force: true });
  } catch {
    // Cleanup is best effort: a stuck sandbox must not mask the test result.
  }
}

/** Windows refuses reserved device names through the normal API; the extended prefix bypasses it. */
function rawFsPath(dirPath, name) {
  const joined = path.join(dirPath, name);
  return process.platform === 'win32' ? `\\\\?\\${joined}` : joined;
}

function buildPluginManifest(pluginId, version, overrides = {}) {
  return {
    schemaVersion: 1,
    name: pluginId,
    displayName: `${pluginId} display name`,
    version,
    description: `${pluginId} description`,
    author: 'alice',
    icon: 'icon.png',
    category: 'Productivity',
    ...overrides,
  };
}

function buildPackageManifest(pluginId, version, overrides = {}) {
  return {
    name: pluginId,
    version,
    private: true,
    type: 'module',
    mcode: { schemaVersion: 2, miniApp: './miniapp/miniapp.json' },
    ...overrides,
  };
}

function buildMiniappManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    surface: { path: '/demo-app' },
    runtime: { kind: 'process', entry: './miniapp/node/server.mjs' },
    ...overrides,
  };
}

async function writeJsonFile(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Materialises a package that satisfies the installer's staged-package contract.
 * `overrides` of `pluginManifest` / `packageManifest` / `miniappManifest` replace whole keys.
 */
async function writePluginPackage(rootDir, options = {}) {
  const {
    pluginId = 'demo-app',
    version = '1.0.0',
    files = {},
    pluginManifest = {},
    packageManifest = {},
    miniappManifest = {},
  } = options;

  await writeJsonFile(
    path.join(rootDir, '.minimax-plugin', 'plugin.json'),
    buildPluginManifest(pluginId, version, pluginManifest),
  );
  await writeJsonFile(
    path.join(rootDir, 'package.json'),
    buildPackageManifest(pluginId, version, packageManifest),
  );
  await writeJsonFile(
    path.join(rootDir, 'miniapp', 'miniapp.json'),
    buildMiniappManifest(miniappManifest),
  );

  for (const [relativePath, content] of Object.entries(files)) {
    const destination = path.join(rootDir, ...relativePath.split('/'));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content, 'utf8');
  }

  return rootDir;
}

function assertAppError(error, { code, status, message }) {
  assert.ok(error instanceof Error, `expected an Error, received ${String(error)}`);
  assert.equal(error.name, 'AppError');
  assert.equal(error.code, code);
  if (status !== undefined) assert.equal(error.status, status);
  if (message instanceof RegExp) {
    assert.match(error.message, message);
  } else if (typeof message === 'string') {
    assert.ok(
      error.message.includes(message),
      `expected message to include ${JSON.stringify(message)}, received ${JSON.stringify(error.message)}`,
    );
  }
  return true;
}

/**
 * A config store test double: `saveSettings` would reject a `file://` clone URL, and the installer
 * only ever needs to read settings, resolve the plugins directory and record pending actions.
 */
function createConfigStoreStub({ pluginsDir, settings = {} }) {
  const state = {
    actions: [],
    settings: { ...settings },
  };

  return {
    actions: state.actions,
    settings: state.settings,
    async loadSettings() {
      return { ...state.settings };
    },
    async getEffectivePluginsDir() {
      return { path: pluginsDir, source: 'custom', exists: true };
    },
    async recordPendingAction(action) {
      state.actions.push({ ...action, at: new Date().toISOString() });
      return state.actions.slice();
    },
  };
}

function createCatalogStub(entries) {
  return {
    async getCatalog() {
      return { lastSyncAt: new Date().toISOString(), fromCache: false, items: entries };
    },
  };
}

/** Wraps the real `execFile` so tests can assert on the exact git command lines. */
function createRecordingExec() {
  const calls = [];
  const impl = (command, args, options, callback) => {
    calls.push({ command, args: [...args] });
    return execFile(command, args, options, callback);
  };
  return { calls, impl, argsOf: (command) => calls.filter((call) => call.command === command).map((call) => call.args) };
}

/**
 * Impersonates the GitHub trees + raw endpoints. `files` is keyed by repository-relative path.
 */
async function confirmInstall(installer, pluginId) {
  const preview = await installer.previewInstall({ pluginId });
  return installer.installPlugin({ pluginId, previewToken: preview.previewToken });
}

async function assertExecutableModes(dir) {
  assert.equal((await stat(path.join(dir, 'tools/run.sh'))).mode & 0o111, 0o111 & ~process.umask());
  assert.equal((await stat(path.join(dir, 'README.md'))).mode & 0o111, 0);
}

async function startFakeGitHub({
  tree = { truncated: false, tree: [] },
  files = {},
  treeStatus = 200,
  treeHeaders = {},
  treeBody,
  rawStatus = 200,
  rawHeaders = {},
} = {}) {
  const requests = [];

  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push(`${requestUrl.pathname}${requestUrl.search}`);

    if (requestUrl.pathname.startsWith('/repos/')) {
      const payload = requestUrl.pathname.endsWith('/commits/main') && treeStatus === 200 && !treeBody
        ? JSON.stringify({ sha: 'a'.repeat(40) }) : treeBody ?? JSON.stringify(tree);
      const bytes = Buffer.from(payload, 'utf8');
      response.writeHead(treeStatus, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(bytes.byteLength),
        ...treeHeaders,
      });
      response.end(bytes);
      return;
    }

    const rawPrefix = '/MiniMax-AI/MiniMax-Code-MiniApps/' + 'a'.repeat(40) + '/';
    if (!requestUrl.pathname.startsWith(rawPrefix)) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }

    if (rawStatus !== 200) {
      const message = rawStatus === 403 ? 'forbidden or rate limited' : 'raw error';
      response.writeHead(rawStatus, {
        'content-type': 'text/plain',
        'content-length': String(Buffer.byteLength(message)),
        ...rawHeaders,
      });
      response.end(message);
      return;
    }

    let key;
    try {
      key = decodeURIComponent(requestUrl.pathname.slice(rawPrefix.length));
    } catch {
      response.writeHead(400, { 'content-type': 'text/plain' });
      response.end('bad request');
      return;
    }

    const entry = files[key];
    if (entry === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }

    const bytes = Buffer.isBuffer(entry) ? entry : Buffer.from(String(entry), 'utf8');
    response.writeHead(200, {
      'content-type': key.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream',
      'content-length': String(bytes.byteLength),
    });
    response.end(bytes);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function git(args, cwd) {
  const { stdout } = await execFileAsync(GIT, args, {
    cwd,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

/**
 * Creates a bare repository plus a worktree that publishes two packages per release:
 * `plugins/alice/demo-app` (the plugin under test) and `plugins/bob/other-app` (the sibling that
 * sparse checkout must never materialise).
 */
async function createGitFixture(rootDir) {
  await mkdir(rootDir, { recursive: true });
  const bareDir = path.join(rootDir, 'upstream.git');
  const workDir = path.join(rootDir, 'work');

  await git(['init', '--bare', '--initial-branch=main', bareDir], rootDir);
  await git(['config', 'uploadpack.allowFilter', 'true'], bareDir);
  await git(['config', 'uploadpack.allowAnySHA1InWant', 'true'], bareDir);

  await git(['init', '--initial-branch=main', workDir], rootDir);
  await git(['config', 'user.name', 'MiniApp Market Tests'], workDir);
  await git(['config', 'user.email', 'tests@example.invalid'], workDir);
  await git(['config', 'commit.gpgsign', 'false'], workDir);
  await git(['config', 'core.autocrlf', 'false'], workDir);
  await git(['remote', 'add', 'origin', bareDir], workDir);

  async function publish(version) {
    await writePluginPackage(path.join(workDir, 'plugins', 'alice', 'demo-app'), {
      pluginId: 'demo-app',
      version,
      files: {
        'README.md': `# demo-app ${version}\n`,
        'assets/logo.txt': `logo ${version}\n`,
        'tools/run.sh': '# executable fixture, never run',
        // Three manifests + README + logo + script + 1018 assets = 1024 files.
        ...Object.fromEntries(Array.from({ length: 1018 }, (_, index) => [`assets/cap-${index}.txt`, 'fixture'])),

      },
    });
    await writePluginPackage(path.join(workDir, 'plugins', 'bob', 'other-app'), {
      pluginId: 'other-app',
      version,
      files: { 'README.md': `# other-app ${version}\n` },
    });

    await git(['add', '--all'], workDir);
    await git(['update-index', '--chmod=+x', 'plugins/alice/demo-app/tools/run.sh'], workDir);
    await git(['commit', '-m', `demo-app ${version}`], workDir);
    await git(['push', 'origin', 'main'], workDir);
    return version;
  }

  return { bareDir, workDir, publish, cloneUrl: pathToFileURL(bareDir).href };
}

async function isCaseSensitiveDirectory(rootDir) {
  const probeDir = path.join(rootDir, 'case-probe');
  await mkdir(probeDir, { recursive: true });
  await writeFile(path.join(probeDir, 'Probe.txt'), 'probe', 'utf8');
  let caseSensitive = true;
  try {
    await stat(path.join(probeDir, 'probe.txt'));
    caseSensitive = false;
  } catch {
    caseSensitive = true;
  }
  await rm(probeDir, { recursive: true, force: true });
  return caseSensitive;
}

/* ------------------------------------------------------------------------------------------- */
/* validateStagedPackage                                                                        */
/* ------------------------------------------------------------------------------------------- */

describe('validateStagedPackage', () => {
  let rootDir;
  let caseSensitive;

  before(async () => {
    rootDir = await createTempDir('validate');
    caseSensitive = await isCaseSensitiveDirectory(rootDir);
  });

  after(async () => {
    await removeTempTree(rootDir);
  });

  it('accepts a well formed package and reports file statistics', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'valid'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      files: { 'README.md': '# demo-app\n', 'assets/icon.svg': '<svg/>\n' },
    });

    const validated = await validateStagedPackage(stageDir, 'demo-app');

    assert.equal(validated.pluginJson.name, 'demo-app');
    assert.equal(validated.pluginJson.version, '1.0.0');
    assert.equal(validated.pluginJson.schemaVersion, 1);
    assert.equal(validated.miniappJson.schemaVersion, 1);
    assert.equal(validated.fileCount, 5);
    assert.ok(validated.totalBytes > 0, 'totalBytes should account for every staged file');
  });

  it('accepts a UTF-8 BOM in the manifests', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'bom'), {
      pluginId: 'demo-app',
      version: '2.0.0',
    });

    const manifestPath = path.join(stageDir, '.minimax-plugin', 'plugin.json');
    const manifest = buildPluginManifest('demo-app', '2.0.0');
    await writeFile(manifestPath, `\ufeff${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const validated = await validateStagedPackage(stageDir, 'demo-app');
    assert.equal(validated.pluginJson.version, '2.0.0');
  });

  it('rejects a plugin manifest whose name does not match the requested plugin id', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'name-mismatch'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      pluginManifest: { name: 'other-app' },
    });

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Plugin manifest name does not match demo-app',
      }),
    );
  });

  it('rejects an unsupported plugin manifest schemaVersion', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'plugin-schema'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      pluginManifest: { schemaVersion: 2 },
    });

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Plugin manifest schemaVersion must be 1',
      }),
    );
  });

  it('rejects a plugin manifest without a usable version', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'no-version'), {
      pluginId: 'demo-app',
      version: '   ',
    });

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Plugin manifest version must be a non-empty string',
      }),
    );
  });

  it('rejects an invalid mcode block in package.json', async () => {
    const missing = await writePluginPackage(path.join(rootDir, 'mcode-missing'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      packageManifest: { mcode: { schemaVersion: 1, miniApp: './miniapp/miniapp.json' } },
    });

    await assert.rejects(
      validateStagedPackage(missing, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'package.json mcode.schemaVersion must be 2',
      }),
    );

    const noMiniApp = await writePluginPackage(path.join(rootDir, 'mcode-mini-app'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      packageManifest: { mcode: { schemaVersion: 2, miniApp: '' } },
    });

    await assert.rejects(
      validateStagedPackage(noMiniApp, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'package.json mcode.miniApp must reference ./miniapp/miniapp.json',
      }),
    );
  });

  it('rejects an unsupported miniapp manifest schemaVersion', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'miniapp-schema'), {
      pluginId: 'demo-app',
      version: '1.0.0',
      miniappManifest: { schemaVersion: 2 },
    });

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'miniapp/miniapp.json schemaVersion must be 1',
      }),
    );
  });

  it('rejects a missing or unparsable plugin manifest', async () => {
    const missing = await writePluginPackage(path.join(rootDir, 'manifest-missing'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await rm(path.join(missing, '.minimax-plugin'), { recursive: true, force: true });

    await assert.rejects(
      validateStagedPackage(missing, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: '.minimax-plugin/plugin.json is missing',
      }),
    );

    const broken = await writePluginPackage(path.join(rootDir, 'manifest-broken'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await writeFile(path.join(broken, '.minimax-plugin', 'plugin.json'), '{ "name": ', 'utf8');

    await assert.rejects(
      validateStagedPackage(broken, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: '.minimax-plugin/plugin.json is not valid JSON',
      }),
    );
  });

  it('rejects a staging directory that does not exist', async () => {
    await assert.rejects(
      validateStagedPackage(path.join(rootDir, 'not-there'), 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Staging directory does not exist',
      }),
    );
  });

  it('rejects filenames with non-portable characters', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'space-name'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await writeFile(path.join(stageDir, 'bad name.txt'), 'nope', 'utf8');

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Non-portable characters in path: bad name.txt',
      }),
    );

    const trailingDot = await writePluginPackage(path.join(rootDir, 'trailing-dot'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await writeFile(rawFsPath(trailingDot, 'notes.'), 'nope', 'utf8');

    try {
      await assert.rejects(
        validateStagedPackage(trailingDot, 'demo-app'),
        (error) => assertAppError(error, {
          code: 'VALIDATION_FAILED',
          status: 422,
          message: 'Path segment ends with a dot: notes.',
        }),
      );
    } finally {
      // Win32 strips the trailing dot when resolving the name, so the entry is only reachable
      // through the extended-length prefix.
      await rm(rawFsPath(trailingDot, 'notes.'), { force: true });
    }
  });

  it('rejects Windows reserved device names', async () => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'reserved'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await writeFile(rawFsPath(stageDir, 'con.txt'), 'reserved', 'utf8');

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Reserved Windows device name in path: con.txt',
      }),
    );

    const nested = await writePluginPackage(path.join(rootDir, 'reserved-nested'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    await mkdir(path.join(nested, 'assets'), { recursive: true });
    await writeFile(rawFsPath(path.join(nested, 'assets'), 'NUL.json'), 'reserved', 'utf8');

    await assert.rejects(
      validateStagedPackage(nested, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Reserved Windows device name in path: assets/NUL.json',
      }),
    );
  });

  it(
    'rejects paths that differ only by case',
    async (t) => {
      if (!caseSensitive) {
        t.skip('the temporary filesystem is case-insensitive, so the two names cannot coexist');
        return;
      }
      const stageDir = await writePluginPackage(path.join(rootDir, 'case-collision'), {
        pluginId: 'demo-app',
        version: '1.0.0',
      });
      await writeFile(path.join(stageDir, 'ReadMe.md'), 'lower', 'utf8');
      await writeFile(path.join(stageDir, 'readme.md'), 'upper', 'utf8');

      await assert.rejects(
        validateStagedPackage(stageDir, 'demo-app'),
        (error) => assertAppError(error, {
          code: 'VALIDATION_FAILED',
          status: 422,
          message: /Paths differ only by case: /,
        }),
      );
    },
  );

  it('rejects symbolic links anywhere in the package', async (t) => {
    const stageDir = await writePluginPackage(path.join(rootDir, 'symlink'), {
      pluginId: 'demo-app',
      version: '1.0.0',
    });
    const outsideDir = path.join(rootDir, 'symlink-target');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');

    try {
      // A junction is a reparse point that `lstat` reports as a symbolic link, and unlike a real
      // symlink it does not need Developer Mode or elevation on Windows.
      await symlink(outsideDir, path.join(stageDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EBADF', 'UNKNOWN'].includes(error?.code)) {
        t.skip(`the platform refuses to create links in a temporary directory (${error.code})`);
        return;
      }
      throw error;
    }

    await assert.rejects(
      validateStagedPackage(stageDir, 'demo-app'),
      (error) => assertAppError(error, {
        code: 'VALIDATION_FAILED',
        status: 422,
        message: 'Symbolic links are not allowed: linked',
      }),
    );
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createInstaller — git sparse checkout                                                        */
/* ------------------------------------------------------------------------------------------- */

describe('createInstaller over git sparse checkout', () => {
  let rootDir;
  let dataDir;
  let pluginsDir;
  let fixture;
  let recording;
  let configStore;
  let installer;

  before(async () => {
    rootDir = await createTempDir('git');
    dataDir = path.join(rootDir, 'data');
    pluginsDir = path.join(rootDir, 'plugins');
    await mkdir(dataDir, { recursive: true });
    await mkdir(pluginsDir, { recursive: true });

    fixture = await createGitFixture(path.join(rootDir, 'upstream'));
    await fixture.publish('1.0.0');

    recording = createRecordingExec();
    configStore = createConfigStoreStub({
      pluginsDir,
      settings: {
        downloadMethod: 'git',
        gitCloneUrl: fixture.cloneUrl,
        maxBackupsPerPlugin: 3,
      },
    });

    installer = createInstaller({
      dataDir,
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore,
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      execFileImpl: recording.impl,
      fetchImpl: async () => {
        throw new Error('the git download method must never reach the network');
      },
    });
  });

  after(async () => {
    await removeTempTree(rootDir);
  });

  it('installs only the requested repository path with a sparse, blobless clone', async () => {
    const preview = await installer.previewInstall({ pluginId: 'demo-app' });
    assert.equal(preview.version, '1.0.0');
    assert.match(preview.sourceCommit, /^[0-9a-f]{40}$/u);
    assert.equal(await pathExists(path.join(pluginsDir, 'demo-app')), false);
    const result = await installer.installPlugin({ pluginId: 'demo-app', previewToken: preview.previewToken });
    await assert.rejects(installer.installPlugin({ pluginId: 'demo-app', previewToken: preview.previewToken }), { code: 'CONFIRMATION_REQUIRED' });

    assert.equal(result.ok, true);
    assert.equal(result.action, 'installed');
    assert.equal(result.pluginId, 'demo-app');
    assert.equal(result.version, '1.0.0');
    assert.equal(result.previousVersion, null);
    assert.equal(result.backupId, null);
    assert.equal(result.method, 'git');
    assert.equal(result.restartRequired, false);
    assert.deepEqual(result.pendingActions.map((action) => action.type), ['installed']);

    const installedDir = path.join(pluginsDir, 'demo-app');
    assert.equal(await pathExists(path.join(installedDir, '.minimax-plugin', 'plugin.json')), true);
    assert.equal(
      (await readFile(path.join(installedDir, 'README.md'), 'utf8')).trim(),
      '# demo-app 1.0.0',
    );
    assert.equal(await pathExists(path.join(installedDir, 'assets', 'logo.txt')), true);

    if (process.platform !== 'win32') await assertExecutableModes(installedDir);

    // The sibling package and any staging leftovers must be absent from the plugins directory.
    assert.deepEqual(await readdir(pluginsDir), ['demo-app']);

    // Sparse checkout must keep the sibling author's tree out of the shared repository cache.
    const repoCache = path.join(dataDir, 'repo-cache');
    assert.equal(await pathExists(path.join(repoCache, 'plugins', 'alice', 'demo-app')), true);
    assert.equal(await pathExists(path.join(repoCache, 'plugins', 'bob')), false);

    const gitArgs = recording.argsOf(GIT);
    const cloneArgs = gitArgs.find((args) => args[0] === 'clone');
    assert.ok(cloneArgs, 'expected a git clone invocation');
    assert.deepEqual(cloneArgs, [
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--depth=1',
      '--sparse',
      fixture.cloneUrl,
      path.join(dataDir, 'repo-cache'),
    ]);

    const sparseArgs = gitArgs.find((args) => args.includes('sparse-checkout'));
    assert.ok(sparseArgs, 'expected a git sparse-checkout invocation');
    assert.deepEqual(sparseArgs, ['-C', repoCache, 'sparse-checkout', 'set', '--cone', 'plugins/alice/demo-app']);
  });

  it('does not manage a manually changed installation until original content is restored', async () => {
    const readme = path.join(pluginsDir, 'demo-app', 'README.md');
    const original = await readFile(readme);
    await writeFile(readme, '# manually replaced package');
    try {
      await assert.rejects(installer.previewInstall({ pluginId: 'demo-app' }), { code: 'PLUGIN_NOT_MARKET_MANAGED' });
      await assert.rejects(installer.uninstallPlugin({ pluginId: 'demo-app' }), { code: 'PLUGIN_NOT_MARKET_MANAGED' });
    } finally {
      await writeFile(readme, original);
    }
  });

  it('updates 1.0.0 to 1.1.0 and keeps the previous version as a backup', async () => {
    await fixture.publish('1.1.0');

    const result = await confirmInstall(installer, 'demo-app');

    assert.equal(result.action, 'updated');
    assert.equal(result.version, '1.1.0');
    assert.equal(result.previousVersion, '1.0.0');
    assert.equal(result.method, 'git');
    assert.match(result.backupId ?? '', BACKUP_ID_RE);

    const installedDir = path.join(pluginsDir, 'demo-app');
    assert.equal(
      (await readFile(path.join(installedDir, 'README.md'), 'utf8')).trim(),
      '# demo-app 1.1.0',
    );

    const backupManifestPath = path.join(
      dataDir,
      'backups',
      'demo-app',
      result.backupId,
      'payload',
      '.minimax-plugin',
      'plugin.json',
    );
    const backupManifest = JSON.parse(await readFile(backupManifestPath, 'utf8'));
    assert.equal(backupManifest.version, '1.0.0');

    const stored = await listBackups(dataDir);
    const updateBackup = stored.find((entry) => entry.backupId === result.backupId);
    assert.ok(updateBackup, 'the update backup should be listed');
    assert.equal(updateBackup.reason, 'update');
    assert.equal(updateBackup.version, '1.0.0');
  });

  it('rolls back a 1024-file package and records a safety backup of the live version', async () => {
    const backups = await listBackups(dataDir);
    const target = backups.find((entry) => entry.pluginId === 'demo-app' && entry.version === '1.0.0');
    assert.ok(target, 'a 1.0.0 backup should exist');

    const result = await installer.rollbackPlugin({ pluginId: 'demo-app', backupId: target.backupId });

    assert.equal(result.ok, true);
    assert.equal(result.restoredVersion, '1.0.0');
    assert.match(result.safetyBackupId ?? '', BACKUP_ID_RE);
    assert.equal(result.restartRequired, false);

    const manifestPath = path.join(pluginsDir, 'demo-app', '.minimax-plugin', 'plugin.json');
    assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).version, '1.0.0');
    assert.equal(
      (await readFile(path.join(pluginsDir, 'demo-app', 'README.md'), 'utf8')).trim(),
      '# demo-app 1.0.0',
    );

    const safetyBackup = (await listBackups(dataDir)).find(
      (entry) => entry.backupId === result.safetyBackupId,
    );
    assert.ok(safetyBackup, 'the rollback safety backup should be listed');
    assert.equal(safetyBackup.reason, 'rollback');
    assert.equal(safetyBackup.version, '1.1.0');
  });

  it('uninstalls the plugin and keeps an uninstall backup', async () => {
    const result = await installer.uninstallPlugin({ pluginId: 'demo-app' });

    assert.equal(result.ok, true);
    assert.equal(result.pluginId, 'demo-app');
    assert.match(result.backupId ?? '', BACKUP_ID_RE);
    assert.equal(result.restartRequired, false);
    assert.deepEqual(result.pendingActions.map((action) => action.type), ['installed', 'updated', 'rollback', 'uninstalled']);

    assert.deepEqual(await readdir(pluginsDir), []);

    const stored = await listBackups(dataDir);
    const uninstallBackup = stored.find((entry) => entry.backupId === result.backupId);
    assert.ok(uninstallBackup, 'the uninstall backup should be listed');
    assert.equal(uninstallBackup.reason, 'uninstall');
    assert.equal(uninstallBackup.version, '1.0.0');
  });

  it('cleans its pending preview on shutdown and dead-process previews on startup', async () => {
    const { stdout } = await execFileAsync(process.execPath, ['-p', 'process.pid']);
    const abandoned = `install-preview-${stdout.trim()}-dead01`;
    const live = `install-preview-${process.pid}-live01`;
    const unrelated = 'install-preview-legacy';
    for (const dir of [abandoned, live, unrelated]) {
      await mkdir(path.join(dataDir, dir));
    }
    await installer.cleanAbandonedPreviews();
    assert.equal(await pathExists(path.join(dataDir, abandoned)), false);
    assert.equal(await pathExists(path.join(dataDir, live)), true);
    assert.equal(await pathExists(path.join(dataDir, unrelated)), true);

    await installer.previewInstall({ pluginId: 'demo-app' });
    assert.equal((await readdir(dataDir)).filter(name => name.startsWith(`install-preview-${process.pid}-`)).length, 2);
    await installer.dispose();
    assert.deepEqual((await readdir(dataDir)).filter(name => name.startsWith(`install-preview-${process.pid}-`)), [live]);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createInstaller — GitHub API download                                                        */
/* ------------------------------------------------------------------------------------------- */

describe('GitHub response metadata', () => {
  const pluginId = 'demo-app';
  const repoPath = 'plugins/alice/demo-app';
  const sha = 'a'.repeat(40);

  async function setup(t, { response, sources, scriptMode = '100755', scriptType = 'blob' } = {}) {
    const root = await createTempDir('metadata');
    t.after(() => removeTempTree(root));
    const dataDir = path.join(root, 'data');
    const pluginsDir = path.join(root, 'plugins');
    const files = {
      '.minimax-plugin/plugin.json': JSON.stringify(buildPluginManifest(pluginId, '1.0.0')),
      'package.json': JSON.stringify(buildPackageManifest(pluginId, '1.0.0')),
      'miniapp/miniapp.json': JSON.stringify(buildMiniappManifest()),
      'tools/run.sh': '# executable fixture, never run',
      'README.md': 'plain text',
    };
    const tree = Object.keys(files).map(name => ({
      path: repoPath + '/' + name,
      type: name === 'tools/run.sh' ? scriptType : 'blob',
      mode: name === 'tools/run.sh' ? scriptMode : '100644',
    }));
    tree.push({ type: 'tree', mode: '040000', path: repoPath + '/tools' });
    const installer = createInstaller({
      dataDir,
      platform: 'darwin',
      configStore: createConfigStoreStub({ pluginsDir, settings: { downloadMethod: 'api', ...sources } }),
      catalogService: createCatalogStub([{ pluginId, repoPath }]),
      async fetchImpl(url, options) {
        const part = url.endsWith('/commits/main') ? 'commit' : url.includes('/git/trees/') ? 'tree' : 'raw';
        const opts = response?.(part, url, options) ?? {};
        if (opts.status >= 400) return Response.json({ message: 'Request failed' }, opts);
        if (part === 'commit') return Response.json({ sha }, opts);
        if (part === 'tree') return Response.json({ tree }, opts);
        const name = new URL(url).pathname.split('/' + repoPath + '/')[1];
        assert.ok(Object.hasOwn(files, name));
        return new Response(files[name], opts);
      },
    });
    t.after(() => installer.dispose());
    return { installer, dataDir, pluginsDir, target: path.join(pluginsDir, pluginId) };
  }

  it('preserves gateway prefixes and appends the community repository once per API and Raw request', async t => {
    const apiBaseUrl = 'https://gateway.example/api/v3';
    const rawBaseUrl = 'https://gateway.example/raw';
    const calls = [];
    const { installer } = await setup(t, {
      sources: { apiBaseUrl, rawBaseUrl, githubToken: 'fixture-token' },
      response(part, url, options) {
        assert.equal(new Headers(options.headers).has('authorization'), false);
        calls.push([part, url]);
      },
    });
    await installer.previewInstall({ pluginId });
    const repo = 'MiniMax-AI/MiniMax-Code-MiniApps';
    assert.deepEqual(calls.slice(0, 2), [
      ['commit', `${apiBaseUrl}/repos/${repo}/commits/main`],
      ['tree', `${apiBaseUrl}/repos/${repo}/git/trees/${sha}?recursive=1`],
    ]);
    assert.ok(calls.length > 2);
    for (const [part, url] of calls.slice(2)) {
      assert.equal(part, 'raw');
      assert.ok(url.startsWith(`${rawBaseUrl}/${repo}/${sha}/${repoPath}/`));
    }
  });

  for (const stage of ['commit', 'tree', 'raw']) {
    it(`accepts the last successful ${stage} response with zero quota remaining`, async t => {
      const { installer } = await setup(t, {
        response: part => part === stage ? { headers: { 'X-RateLimit-Remaining': '0' } } : {},
      });
      assert.equal((await confirmInstall(installer, pluginId)).version, '1.0.0');
    });
  }

  for (const stage of ['tree', 'raw']) {
    for (const status of [403, 429, 503]) {
      it(`classifies a ${status} ${stage} response by its status and quota hints`, async t => {
        const { installer } = await setup(t, {
          response: part => part === stage
            ? { status, headers: status === 429 ? {} : { 'x-ratelimit-remaining': '0' } }
            : {},
        });
        await assert.rejects(installer.previewInstall({ pluginId }), {
          code: status === 503 ? 'DOWNLOAD_FAILED' : 'GITHUB_RATE_LIMITED',
          status: status === 503 ? 502 : 429,
        });
      });
    }
  }

  for (const [scriptMode, scriptType] of [['120000', 'blob'], ['160000', 'commit'], ['100777', 'blob']]) {
    it(`refuses unsupported tree mode ${scriptMode} before fetching raw files`, async t => {
      let rawCalls = 0;
      const { installer } = await setup(t, {
        scriptMode, scriptType, response(part) { if (part === 'raw') rawCalls++; },
      });
      await assert.rejects(installer.previewInstall({ pluginId }), { code: 'VALIDATION_FAILED' });
      assert.equal(rawCalls, 0);
    });
  }

  it('preserves Git executable bits through API install, backup and restore', async t => {
    if (process.platform === 'win32') return t.skip('POSIX mode bits are unavailable');
    const { installer, dataDir, target } = await setup(t);
    await confirmInstall(installer, pluginId);
    await assertExecutableModes(target);
    const { backupId } = await installer.uninstallPlugin({ pluginId });
    await assertExecutableModes(path.join(dataDir, 'backups', pluginId, backupId, 'payload'));
    await installer.rollbackPlugin({ pluginId, backupId });
    await assertExecutableModes(target);
  });

  it('requires a new preview if only executable bits changed', async t => {
    if (process.platform === 'win32') return t.skip('POSIX mode bits are unavailable');
    const { installer, dataDir, target } = await setup(t);
    const preview = await installer.previewInstall({ pluginId });
    const stage = (await readdir(dataDir)).find(name => name.startsWith('install-preview-'));
    const text = path.join(dataDir, stage, 'README.md');
    await fs.chmod(text, 0o755);
    await assert.rejects(installer.installPlugin({ pluginId, previewToken: preview.previewToken }),
      { code: 'CONFIRMATION_REQUIRED', status: 409 });
    assert.equal(await pathExists(target), false);
  });
});

describe('createInstaller over the GitHub API', () => {
  let rootDir;
  let fake;
  let dataDir;
  let pluginsDir;
  let installer;

  const apiFiles = () => ({
    'plugins/alice/demo-app/.minimax-plugin/plugin.json': `${JSON.stringify(buildPluginManifest('demo-app', '1.0.0'), null, 2)}\n`,
    'plugins/alice/demo-app/package.json': `${JSON.stringify(buildPackageManifest('demo-app', '1.0.0'), null, 2)}\n`,
    'plugins/alice/demo-app/miniapp/miniapp.json': `${JSON.stringify(buildMiniappManifest(), null, 2)}\n`,
    'plugins/alice/demo-app/README.md': '# demo-app\n',
    'plugins/alice/demo-app/assets/logo.png': Buffer.from('89504e470d0a1a0a', 'hex'),
  });

  const apiTree = () => ({
    truncated: false,
    tree: [
      { path: 'plugins', type: 'tree', sha: '0'.repeat(40) },
      { path: 'plugins/alice', type: 'tree', sha: '1'.repeat(40) },
      ...Object.keys(apiFiles()).map((repositoryPath) => ({
        path: repositoryPath,
        type: 'blob',
        sha: '2'.repeat(40),
      })),
      { path: 'plugins/alice/demo-app/node_modules/left-pad/index.js', type: 'blob', sha: '3'.repeat(40) },
      { path: 'plugins/alice/demo-app/node_modules/.bin/left-pad', type: 'blob', sha: '4'.repeat(40) },
      { path: 'plugins/alice/demo-app/../evil.txt', type: 'blob', sha: '5'.repeat(40) },
      { path: 'plugins/alice/demo-app/nested/../../escape.txt', type: 'blob', sha: '6'.repeat(40) },
      { path: 'plugins/alice/demo-app/.git/config', type: 'blob', sha: '7'.repeat(40) },
      { path: 'plugins/bob/other-app/package.json', type: 'blob', sha: '8'.repeat(40) },
    ],
  });

  before(async () => {
    rootDir = await createTempDir('api');
    fake = await startFakeGitHub({ tree: apiTree(), files: apiFiles() });
  });

  after(async () => {
    if (fake !== undefined) await fake.close();
    await removeTempTree(rootDir);
  });

  it('downloads the tree and raw blobs, skipping node_modules and traversal paths', async () => {
    dataDir = path.join(rootDir, 'data-download');
    pluginsDir = path.join(rootDir, 'plugins-download');
    await mkdir(dataDir, { recursive: true });

    installer = createInstaller({
      dataDir,
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore: createConfigStoreStub({
        pluginsDir,
        settings: { downloadMethod: 'api', apiBaseUrl: fake.url, rawBaseUrl: fake.url, maxBackupsPerPlugin: 3, githubToken: 'test-token' },
      }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      fetchImpl: (url, options) => {
        assert.equal(new Headers(options.headers).has('authorization'), false, 'mirrors must never get the GitHub token');
        return globalThis.fetch(url, options);
      },
    });

    const preview = await installer.previewInstall({ pluginId: 'demo-app' });
    assert.equal(await pathExists(pluginsDir), false, 'preview must not create the host plugin directory');
    assert.equal(preview.permissionsKnown, true);
    const result = await installer.installPlugin({ pluginId: 'demo-app', previewToken: preview.previewToken });

    assert.equal(result.ok, true);
    assert.equal(result.action, 'installed');
    assert.equal(result.method, 'api');
    assert.equal(result.version, '1.0.0');

    const installedDir = path.join(pluginsDir, 'demo-app');
    assert.equal((await readFile(path.join(installedDir, 'README.md'), 'utf8')).trim(), '# demo-app');
    assert.deepEqual(
      (await readdir(installedDir)).sort(),
      ['.miniapp-market-owner', '.minimax-plugin', 'README.md', 'assets', 'miniapp', 'package.json'].sort(),
    );

    assert.equal(await pathExists(path.join(installedDir, 'node_modules')), false);
    assert.equal(await pathExists(path.join(installedDir, 'evil.txt')), false);
    assert.equal(await pathExists(path.join(pluginsDir, 'evil.txt')), false);
    assert.equal(await pathExists(path.join(rootDir, 'evil.txt')), false);
    assert.equal(await pathExists(path.join(pluginsDir, 'escape.txt')), false);
    assert.deepEqual(await readdir(pluginsDir), ['demo-app']);

    assert.ok(fake.requests.some((request) => request.endsWith(`/git/trees/${'a'.repeat(40)}?recursive=1`)));
    const downloaded = fake.requests.filter((request) => !request.startsWith('/repos/'));
    assert.ok(downloaded.length > 0, 'the API download should fetch raw blobs');
    for (const request of downloaded) {
      assert.equal(request.includes('node_modules'), false, `unsafe download: ${request}`);
      assert.equal(request.includes('evil'), false, `unsafe download: ${request}`);
      assert.equal(request.includes('escape'), false, `unsafe download: ${request}`);
      assert.equal(request.includes('/.git/'), false, `unsafe download: ${request}`);
      assert.equal(request.includes('bob'), false, `unexpected download: ${request}`);
    }

    const treeRequests = fake.requests.filter((request) => request.startsWith('/repos/'));
    assert.deepEqual(treeRequests, [
      '/repos/MiniMax-AI/MiniMax-Code-MiniApps/commits/main',
      '/repos/MiniMax-AI/MiniMax-Code-MiniApps/git/trees/' + 'a'.repeat(40) + '?recursive=1',
    ]);
  });

  it('falls back to the API when git fails in auto mode', async () => {
    const fallbackRoot = path.join(rootDir, 'data-auto');
    const fallbackPlugins = path.join(rootDir, 'plugins-auto');
    await mkdir(fallbackRoot, { recursive: true });

    const fallbackInstaller = createInstaller({
      dataDir: fallbackRoot,
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore: createConfigStoreStub({
        pluginsDir: fallbackPlugins,
        settings: {
          downloadMethod: 'auto',
          gitCloneUrl: pathToFileURL(path.join(rootDir, 'no-such-upstream.git')).href,
          apiBaseUrl: fake.url,
          rawBaseUrl: fake.url,
        },
      }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      fetchImpl: globalThis.fetch,
    });

    const result = await confirmInstall(fallbackInstaller, 'demo-app');

    assert.equal(result.method, 'api');
    assert.equal(result.action, 'installed');
    assert.equal(result.version, '1.0.0');
    assert.equal(await pathExists(path.join(fallbackPlugins, 'demo-app', 'README.md')), true);
    assert.deepEqual(await readdir(fallbackPlugins), ['demo-app']);
  });

  it('maps an HTTP 403 rate limit response to GITHUB_RATE_LIMITED with status 429', async () => {
    const limited = await startFakeGitHub({
      treeStatus: 403,
      treeHeaders: { 'x-ratelimit-remaining': '0' },
      treeBody: JSON.stringify({ message: 'API rate limit exceeded' }),
      files: apiFiles(),
    });

    try {
      const limitedData = path.join(rootDir, 'data-limited');
      await mkdir(limitedData, { recursive: true });
      const limitedInstaller = createInstaller({
        dataDir: limitedData,
        selfPluginId: SELF_PLUGIN_ID,
        platform: 'win32',
        configStore: createConfigStoreStub({
          pluginsDir: path.join(rootDir, 'plugins-limited'),
          settings: { downloadMethod: 'api', apiBaseUrl: limited.url, rawBaseUrl: limited.url },
        }),
        catalogService: createCatalogStub([
          { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
        ]),
        fetchImpl: globalThis.fetch,
      });

      await assert.rejects(
        limitedInstaller.previewInstall({ pluginId: 'demo-app' }),
        (error) => assertAppError(error, {
          code: 'GITHUB_RATE_LIMITED',
          status: 429,
          message: 'GitHub API rate limit exceeded',
        }),
      );
    } finally {
      await limited.close();
    }
  });

  it('maps a non-rate-limit HTTP 403 to DOWNLOAD_FAILED instead of GITHUB_RATE_LIMITED', async () => {
    const forbidden = await startFakeGitHub({
      treeStatus: 403,
      treeHeaders: { 'x-ratelimit-remaining': '59' },
      treeBody: JSON.stringify({ message: 'Repository access blocked' }),
    });

    try {
      const forbiddenData = path.join(rootDir, 'data-forbidden');
      await mkdir(forbiddenData, { recursive: true });
      const forbiddenInstaller = createInstaller({
        dataDir: forbiddenData,
        selfPluginId: SELF_PLUGIN_ID,
        platform: 'win32',
        configStore: createConfigStoreStub({
          pluginsDir: path.join(rootDir, 'plugins-forbidden'),
          settings: { downloadMethod: 'api', apiBaseUrl: forbidden.url, rawBaseUrl: forbidden.url },
        }),
        catalogService: createCatalogStub([
          { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
        ]),
        fetchImpl: globalThis.fetch,
      });

      await assert.rejects(
        forbiddenInstaller.previewInstall({ pluginId: 'demo-app' }),
        (error) => assertAppError(error, { code: 'DOWNLOAD_FAILED', status: 502 }),
      );
    } finally {
      await forbidden.close();
    }
  });

  it('ignores untrusted URL overrides on catalog entries', async () => {
    const trusted = await startFakeGitHub({
      tree: apiTree(),
      files: apiFiles(),
    });

    try {
      const trustedPlugins = path.join(rootDir, 'plugins-trusted');
      const trustedData = path.join(rootDir, 'data-trusted');
      await mkdir(trustedPlugins, { recursive: true });
      await mkdir(trustedData, { recursive: true });

      const trustedInstaller = createInstaller({
        dataDir: trustedData,
        selfPluginId: SELF_PLUGIN_ID,
        platform: 'win32',
        configStore: createConfigStoreStub({
          pluginsDir: trustedPlugins,
          settings: { downloadMethod: 'api', apiBaseUrl: trusted.url, rawBaseUrl: trusted.url },
        }),
        catalogService: createCatalogStub([
          {
            pluginId: 'demo-app',
            author: 'alice',
            repoPath: 'plugins/alice/demo-app',
            version: '1.0.0',
            apiBaseUrl: 'https://evil.example',
            rawBaseUrl: 'https://evil.example',
            gitCloneUrl: 'https://evil.example/repo.git',
          },
        ]),
        fetchImpl: globalThis.fetch,
      });

      const result = await confirmInstall(trustedInstaller, 'demo-app');
      assert.equal(result.ok, true);
      assert.equal(result.method, 'api');
    } finally {
      await trusted.close();
    }
  });

  it('maps a raw blob HTTP 403 with Retry-After to GITHUB_RATE_LIMITED', async () => {
    const rawLimited = await startFakeGitHub({
      tree: apiTree(),
      files: apiFiles(),
      rawStatus: 403,
      rawHeaders: { 'retry-after': '60' },
    });

    try {
      const limitedData = path.join(rootDir, 'data-raw-limited');
      await mkdir(limitedData, { recursive: true });
      const rawLimitedInstaller = createInstaller({
        dataDir: limitedData,
        selfPluginId: SELF_PLUGIN_ID,
        platform: 'win32',
        configStore: createConfigStoreStub({
          pluginsDir: path.join(rootDir, 'plugins-raw-limited'),
          settings: { downloadMethod: 'api', apiBaseUrl: rawLimited.url, rawBaseUrl: rawLimited.url },
        }),
        catalogService: createCatalogStub([
          { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
        ]),
        fetchImpl: globalThis.fetch,
      });

      await assert.rejects(
        rawLimitedInstaller.previewInstall({ pluginId: 'demo-app' }),
        (error) => assertAppError(error, { code: 'GITHUB_RATE_LIMITED', status: 429 }),
      );
    } finally {
      await rawLimited.close();
    }
  });

  it('maps a raw blob HTTP 403 without rate-limit headers to DOWNLOAD_FAILED', async () => {
    const rawForbidden = await startFakeGitHub({
      tree: apiTree(),
      files: apiFiles(),
      rawStatus: 403,
      rawHeaders: { 'x-ratelimit-remaining': '59' },
    });

    try {
      const forbiddenData = path.join(rootDir, 'data-raw-forbidden');
      await mkdir(forbiddenData, { recursive: true });
      const rawForbiddenInstaller = createInstaller({
        dataDir: forbiddenData,
        selfPluginId: SELF_PLUGIN_ID,
        platform: 'win32',
        configStore: createConfigStoreStub({
          pluginsDir: path.join(rootDir, 'plugins-raw-forbidden'),
          settings: { downloadMethod: 'api', apiBaseUrl: rawForbidden.url, rawBaseUrl: rawForbidden.url },
        }),
        catalogService: createCatalogStub([
          { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
        ]),
        fetchImpl: globalThis.fetch,
      });

      await assert.rejects(
        rawForbiddenInstaller.previewInstall({ pluginId: 'demo-app' }),
        (error) => assertAppError(error, { code: 'DOWNLOAD_FAILED', status: 502 }),
      );
    } finally {
      await rawForbidden.close();
    }
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createInstaller — argument and concurrency guards                                            */
/* ------------------------------------------------------------------------------------------- */

describe('createInstaller guards', () => {
  let rootDir;
  let installer;
  let pluginsDir;

  before(async () => {
    rootDir = await createTempDir('guards');
    pluginsDir = path.join(rootDir, 'plugins');
    await mkdir(pluginsDir, { recursive: true });

    installer = createInstaller({
      dataDir: path.join(rootDir, 'data'),
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore: createConfigStoreStub({ pluginsDir, settings: { downloadMethod: 'api' } }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      fetchImpl: async () => {
        throw new Error('the guards reject before any download happens');
      },
    });
  });

  after(async () => {
    await removeTempTree(rootDir);
  });

  it('requires a data directory', () => {
    assert.throws(
      () => createInstaller({}),
      (error) => assertAppError(error, { code: 'INVALID_ARGUMENTS', status: 400, message: 'dataDir is required' }),
    );
  });

  it('refuses to install, uninstall or roll back the market plugin itself', async () => {
    await assert.rejects(
      installer.previewInstall({ pluginId: SELF_PLUGIN_ID }),
      (error) => assertAppError(error, {
        code: 'SELF_PROTECTED',
        status: 403,
        message: 'Cannot overwrite miniapp-market itself',
      }),
    );

    await assert.rejects(
      installer.uninstallPlugin({ pluginId: SELF_PLUGIN_ID }),
      (error) => assertAppError(error, {
        code: 'SELF_PROTECTED',
        status: 403,
        message: 'Cannot uninstall miniapp-market itself',
      }),
    );

    await assert.rejects(
      installer.rollbackPlugin({ pluginId: SELF_PLUGIN_ID, backupId: '20240101T000000Z-abcdef' }),
      (error) => assertAppError(error, {
        code: 'SELF_PROTECTED',
        status: 403,
        message: 'Cannot roll back miniapp-market itself',
      }),
    );

    assert.deepEqual(await readdir(pluginsDir), []);
  });

  it('refuses plugin mutations on Linux', async () => {
    const unsupported = createInstaller({
      dataDir: path.join(rootDir, 'unsupported-data'),
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'linux',
      configStore: createConfigStoreStub({ pluginsDir, settings: { downloadMethod: 'api' } }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      fetchImpl: async () => {
        throw new Error('the platform guard rejects before any download happens');
      },
    });

    for (const operation of [
      () => unsupported.previewInstall({ pluginId: 'demo-app' }),
      () => unsupported.installPlugin({ pluginId: 'demo-app', previewToken: 'placeholder' }),
      () => unsupported.uninstallPlugin({ pluginId: 'demo-app' }),
      () => unsupported.rollbackPlugin({ pluginId: 'demo-app', backupId: '20240101T000000Z-abcdef' }),
    ]) {
      await assert.rejects(operation, (error) => {
        assertAppError(error, {
          code: 'HOST_UNSUPPORTED',
          status: 403,
          message: 'Plugin changes require MiniMax Code 3.1.20 or newer on Windows or macOS',
        });
        assert.deepEqual(error.detail, {
          platform: 'linux',
          supportedPlatforms: ['win32', 'darwin'],
          minHostVersion: '3.1.20',
        });
        return true;
      });
    }

    assert.deepEqual(await readdir(pluginsDir), []);
    assert.equal((await unsupported.clearRepoCache()).ok, true);
  });

  it('rejects malformed plugin ids and backup ids', async () => {
    for (const pluginId of ['', 'Demo-App', 'demo app', '-demo', 'demo/app']) {
      await assert.rejects(
        installer.previewInstall({ pluginId }),
        (error) => assertAppError(error, { code: 'INVALID_ARGUMENTS', status: 400 }),
      );
      await assert.rejects(
        installer.uninstallPlugin({ pluginId }),
        (error) => assertAppError(error, { code: 'INVALID_ARGUMENTS', status: 400 }),
      );
      await assert.rejects(
        installer.rollbackPlugin({ pluginId, backupId: '20240101T000000Z-abcdef' }),
        (error) => assertAppError(error, { code: 'INVALID_ARGUMENTS', status: 400 }),
      );
    }

    await assert.rejects(
      installer.rollbackPlugin({ pluginId: 'demo-app', backupId: '../../etc/passwd' }),
      (error) => assertAppError(error, { code: 'INVALID_ARGUMENTS', status: 400 }),
    );
  });

  it('reports PLUGIN_NOT_FOUND when uninstalling something that is not installed', async () => {
    await assert.rejects(
      installer.uninstallPlugin({ pluginId: 'demo-app' }),
      (error) => assertAppError(error, {
        code: 'PLUGIN_NOT_FOUND',
        status: 404,
        message: 'Plugin is not installed: demo-app',
      }),
    );
  });

  it('reports BACKUP_NOT_FOUND when rolling back to a missing backup', async () => {
    await assert.rejects(
      installer.rollbackPlugin({ pluginId: 'demo-app', backupId: '20240101T000000Z-abcdef' }),
      (error) => assertAppError(error, {
        code: 'BACKUP_NOT_FOUND',
        status: 404,
        message: 'Backup was not found: 20240101T000000Z-abcdef',
      }),
    );
  });

  it('rejects a concurrent mutation with MUTATION_BUSY', async () => {
    const busyPlugins = path.join(rootDir, 'busy-plugins');
    const busyData = path.join(rootDir, 'busy-data');
    await mkdir(busyPlugins, { recursive: true });
    await mkdir(busyData, { recursive: true });

    let releaseGit;
    const gitGate = new Promise((resolve) => {
      releaseGit = resolve;
    });

    const busyInstaller = createInstaller({
      dataDir: busyData,
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore: createConfigStoreStub({
        pluginsDir: busyPlugins,
        settings: { downloadMethod: 'git', gitCloneUrl: 'https://example.invalid/repo.git' },
      }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      execFileImpl: async () => {
        await gitGate;
        return { stdout: 'git version 2.55.0', stderr: '' };
      },
      fetchImpl: async () => {
        throw new Error('network disabled');
      },
    });

    // The first preview reserves preparation before awaiting any I/O.
    const first = busyInstaller.previewInstall({ pluginId: 'demo-app' });
    const second = busyInstaller.previewInstall({ pluginId: 'demo-app' });

    await assert.rejects(
      second,
      (error) => assertAppError(error, {
        code: 'MUTATION_BUSY',
        status: 409,
      }),
    );

    releaseGit();

    // The stubbed git never materialises files, so the download fails once the gate opens.
    await assert.rejects(
      first,
      (error) => assertAppError(error, { code: 'DOWNLOAD_FAILED', status: 502 }),
    );

    await delay(20);
    assert.deepEqual(await readdir(busyPlugins), []);
  });

  it('does not finish a cancelled Git probe before its child has closed', async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const probe = checkGitAvailable((_, __, options, callback) => {
      const child = execFile(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
      options.signal.addEventListener('abort', () => callback(options.signal.reason), { once: true });
      started.resolve(child);
      return child;
    }, { signal: controller.signal });
    const child = await started.promise;
    try {
      controller.abort();
      const race = await Promise.race([
        probe.catch(() => 'probe completed'),
        new Promise((resolve) => setImmediate(() => resolve('child is still running'))),
      ]);
      assert.equal(race, 'child is still running');
    } finally {
      child.kill();
      await assert.rejects(probe, { name: 'AbortError' });
    }
  });

  it('serializes clearRepoCache with active preparation and deletes repo-cache when idle', async () => {
    const cachePlugins = path.join(rootDir, 'cache-plugins');
    const cacheData = path.join(rootDir, 'cache-data');
    const repoCacheDir = path.join(cacheData, 'repo-cache');
    await mkdir(cachePlugins, { recursive: true });
    await mkdir(repoCacheDir, { recursive: true });
    await writeFile(path.join(repoCacheDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

    let releaseGit;
    const gitGate = new Promise((resolve) => {
      releaseGit = resolve;
    });

    const guardedInstaller = createInstaller({
      dataDir: cacheData,
      selfPluginId: SELF_PLUGIN_ID,
      platform: 'win32',
      configStore: createConfigStoreStub({
        pluginsDir: cachePlugins,
        settings: { downloadMethod: 'git', gitCloneUrl: 'https://example.invalid/repo.git' },
      }),
      catalogService: createCatalogStub([
        { pluginId: 'demo-app', author: 'alice', repoPath: 'plugins/alice/demo-app', version: '1.0.0' },
      ]),
      execFileImpl: async () => {
        await gitGate;
        return { stdout: 'git version 2.55.0', stderr: '' };
      },
      fetchImpl: async () => {
        throw new Error('network disabled');
      },
    });

    const activeInstall = guardedInstaller.previewInstall({ pluginId: 'demo-app' });
    await assert.rejects(
      guardedInstaller.clearRepoCache(),
      (error) => assertAppError(error, { code: 'MUTATION_BUSY', status: 409 }),
    );
    assert.equal(await pathExists(repoCacheDir), true);

    releaseGit();
    await assert.rejects(
      activeInstall,
      (error) => assertAppError(error, { code: 'DOWNLOAD_FAILED', status: 502 }),
    );

    const cleared = await guardedInstaller.clearRepoCache();
    assert.equal(cleared.ok, true);
    assert.equal(await pathExists(repoCacheDir), false);
  });
});

describe('portable installation on case-insensitive volumes', () => {
  for (const downloadMethod of ['api', 'git']) {
    for (const names of [['icon.png', 'Icon.png'], ['UI/a.js', 'ui/b.js']]) {
      it(`rejects ${names.join(' and ')} before ${downloadMethod} writes the files`, async (t) => {
        const root = await createTempDir('case');
        t.after(() => removeTempTree(root));
        const pluginId = 'demo-app';
        const repoPath = 'plugins/alice/demo-app';
        const files = names.map((name) => `${repoPath}/${name}`);
        const installer = createInstaller({
          dataDir: path.join(root, 'data'),
          platform: 'darwin',
          configStore: createConfigStoreStub({ pluginsDir: path.join(root, 'plugins'), settings: { downloadMethod } }),
          catalogService: createCatalogStub([{ pluginId, repoPath }]),
          async fetchImpl(url) {
            if (url.endsWith('/commits/main')) return Response.json({ sha: 'a'.repeat(40) });
            if (url.includes('/git/trees/')) return Response.json({ tree: files.map(path => ({ path, type: 'blob' })) });
            throw new Error('Unexpected blob download');
          },
          async execFileImpl(_, args) {
            if (args.includes('--version')) return { stdout: 'git version 2.50.1' };
            if (args.includes('clone') || args.includes('fetch')) return { stdout: '' };
            if (args.includes('ls-tree')) return { stdout: files.join('\0') + '\0' };
            throw new Error('Unexpected checkout');
          },
        });
        await assert.rejects(installer.previewInstall({ pluginId }), {
          code: 'VALIDATION_FAILED', message: /differ only by case/,
        });
      });
    }
  }

  it('ignores only regular Finder metadata and still detects content changes', async (t) => {
    const root = await createTempDir('finder');
    t.after(() => removeTempTree(root));
    const target = path.join(root, 'demo-app');
    const data = path.join(root, 'data');
    await writePluginPackage(target, { files: { 'README.md': 'original' } });
    await stampMarketOwnership(data, target, target, 'demo-app');
    const owned = () => isMarketOwned(data, target, target, 'demo-app');
    await writeFile(path.join(target, '.DS_Store'), 'Finder metadata');
    assert.equal(owned(), true);
    await writeFile(path.join(target, 'README.md'), 'edited');
    assert.equal(owned(), false);
    await writeFile(path.join(target, 'README.md'), 'original');
    assert.equal(owned(), true);
    await mkdir(path.join(target, 'miniapp', '.DS_Store'));
    assert.equal(owned(), false);
  });
});

describe('installer replacement failures and recovery', () => {
  const pluginId = 'demo-app';
  const repoPath = 'plugins/alice/demo-app';

  async function setup(t, platform = 'win32', { remoteVersion = '4.0.0', permissionFields = {}, beforeDownload } = {}) {
    const rootDir = await createTempDir('swap');
    t.after(() => removeTempTree(rootDir));
    const dataDir = path.join(rootDir, 'data');
    const pluginsDir = path.join(rootDir, 'plugins');
    const targetDir = path.join(pluginsDir, pluginId);
    const configStore = createConfigStoreStub({
      pluginsDir,
      settings: { downloadMethod: 'api', maxBackupsPerPlugin: 3 },
    });
    const coordination = createCoordination({ dataDir });
    const buildInstaller = (hostPlatform = platform) => createInstaller({
      coordination,
      dataDir,
      platform: hostPlatform,
      configStore,
      catalogService: createCatalogStub([{ pluginId, repoPath }]),
      async fetchImpl(input) {
        const sha = 'a'.repeat(40);
        const files = {
          '.minimax-plugin/plugin.json': buildPluginManifest(pluginId, remoteVersion),
          'package.json': buildPackageManifest(pluginId, remoteVersion),
          'miniapp/miniapp.json': buildMiniappManifest(permissionFields),
        };
        const { pathname } = new URL(input);
        if (pathname.endsWith('/commits/main')) {
          await beforeDownload?.();
          return Response.json({ sha });
        }
        if (pathname.endsWith('/git/trees/' + sha)) {
          return Response.json({
            tree: Object.keys(files).map((name) => ({ type: 'blob', path: repoPath + '/' + name })),
          });
        }
        const name = pathname.split('/' + repoPath + '/')[1];
        return Object.hasOwn(files, name) ? Response.json(files[name]) : new Response(null, { status: 404 });
      },
    });

    await mkdir(pluginsDir, { recursive: true });
    const originalBackups = [];
    for (const version of ['1.0.0', '2.0.0', '3.0.0']) {
      await writePluginPackage(targetDir, { version, files: { 'README.md': version } });
      await stampMarketOwnership(dataDir, targetDir, targetDir, pluginId);
      if (version === '3.0.0') break;
      originalBackups.push(await createBackup(dataDir, pluginsDir, pluginId, { version }));
      await rm(targetDir, { recursive: true });
    }

    const installer = buildInstaller();
    t.after(() => installer.dispose());
    return { rootDir, dataDir, pluginsDir, targetDir, platform, buildInstaller, installer, originalBackups, coordination };
  }

  async function failRenames(matches, operation) {
    const realRename = fs.rename;
    fs.rename = async (source, destination) => {
      if (matches(source, destination)) {
        throw Object.assign(new Error('simulated sharing violation'), { code: 'EPERM' });
      }
      return realRename(source, destination);
    };
    syncBuiltinESMExports();
    try {
      await operation();
    } finally {
      fs.rename = realRename;
      syncBuiltinESMExports();
    }
  }

  async function interruptRollback(fixture, phase = 'before-activation') {
    const { rootDir, dataDir, pluginsDir, targetDir, platform, originalBackups } = fixture;
    const script = path.join(rootDir, 'interrupt-rollback.mjs');
    await writeFile(script, `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      import { createInstaller } from ${JSON.stringify(new URL('../miniapp/node/installer.mjs', import.meta.url).href)};
      const destinationPath = ${JSON.stringify(targetDir)};
      const phase = ${JSON.stringify(phase)};
      const swapPath = ${JSON.stringify(path.join(dataDir, 'install-swap-' + pluginId))};
      const realRename = fs.rename;
      fs.rename = async (source, destination) => {
        if (phase === 'before-copy' && destination === swapPath) {
          await realRename(source, destination);
          process.exit(71);
        }
        if (phase === 'before-metadata' && destination.endsWith('meta.json')) process.exit(71);
        if (phase === 'before-move' && source === destinationPath) process.exit(71);
        if (destination === destinationPath && source.includes('.miniapp-market-stage-')) {
          if (phase === 'after-activation') await realRename(source, destination);
          process.exit(71);
        }
        return realRename(source, destination);
      };
      syncBuiltinESMExports();
      const installer = createInstaller({
        dataDir: ${JSON.stringify(dataDir)},
        platform: ${JSON.stringify(platform)},
        configStore: { async getEffectivePluginsDir() { return { path: ${JSON.stringify(pluginsDir)} }; } },
      });
      await installer.rollbackPlugin(${JSON.stringify({ pluginId, backupId: originalBackups[0].backupId })});
    `);
    await assert.rejects(execFileAsync(process.execPath, [script], { timeout: 10_000 }), { code: 71 });
  }

  function backupVersions(dataDir) {
    return listBackups(dataDir).then((backups) => backups.map(({ version }) => version).sort());
  }

  function requestPreview(fixture, intent = 'update', extra = {}) {
    const { coordination, installer, pluginsDir } = fixture;
    return installer.previewInstall({
      pluginId, intent,
      sourceRevision: coordination.sourceRevision(),
      targetRevision: coordination.targetRevision(pluginsDir, pluginId),
      ...extra,
    });
  }

  function gatedDownload(t) {
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    t.after(finish.resolve);
    return {
      started: started.promise,
      release: finish.resolve,
      async beforeDownload() {
        started.resolve();
        await finish.promise;
      },
    };
  }

  it('rejects stale local and source references before downloading', async (t) => {
    let downloads = 0;
    const fixture = await setup(t, 'darwin', { beforeDownload() { downloads += 1; } });
    await assert.rejects(requestPreview(fixture, 'install', { targetRevision: 'absent' }), {
      code: 'TARGET_CHANGED', status: 409,
    });
    await assert.rejects(requestPreview(fixture, 'install'), { code: 'INTENT_CHANGED', status: 409 });
    const oldSource = fixture.coordination.sourceRevision();
    fixture.coordination.invalidateSource();
    await assert.rejects(requestPreview(fixture, 'update', { sourceRevision: oldSource }), {
      code: 'SOURCE_CHANGED', status: 409,
    });
    assert.equal(downloads, 0);
    assert.deepEqual(await backupVersions(fixture.dataDir), ['1.0.0', '2.0.0']);
  });

  it('allows local changes during a blocked download and rejects the obsolete preview', async (t) => {
    const gate = gatedDownload(t);
    const fixture = await setup(t, 'darwin', gate);
    const { coordination, installer, pluginsDir, targetDir, originalBackups } = fixture;
    const preview = requestPreview(fixture);
    await gate.started;
    await assert.rejects(installer.clearRepoCache(), { code: 'MUTATION_BUSY', status: 409 });
    const targetRevision = coordination.targetRevision(pluginsDir, pluginId);
    const removed = await installer.uninstallPlugin({ pluginId, targetRevision });
    assert.equal(await pathExists(targetDir), false);
    assert.ok(removed.backupId);
    await assert.rejects(installer.rollbackPlugin({ pluginId, backupId: originalBackups[0].backupId, targetRevision }), {
      code: 'TARGET_CHANGED', status: 409,
    });
    gate.release();
    await assert.rejects(preview, { code: 'TARGET_CHANGED', status: 409 });
  });

  it('revokes a staged confirmation after same-version replacement and source changes', async (t) => {
    const fixture = await setup(t, 'darwin', { remoteVersion: '3.0.0' });
    const { installer, coordination, pluginsDir } = fixture;
    await assert.rejects(requestPreview(fixture), { code: 'INTENT_CHANGED', status: 409 });
    const seen = coordination.targetRevision(pluginsDir, pluginId);
    const first = await requestPreview(fixture, 'reinstall');
    assert.equal(first.installedVersion, '3.0.0');
    assert.equal(first.intent, 'reinstall');
    await installer.installPlugin({ pluginId, previewToken: first.previewToken });
    await assert.rejects(installer.uninstallPlugin({ pluginId, targetRevision: seen }), { code: 'TARGET_CHANGED' });

    const second = await requestPreview(fixture, 'reinstall');
    coordination.invalidateSource();
    coordination.invalidateSource();
    await assert.rejects(installer.installPlugin({ pluginId, previewToken: second.previewToken }), {
      code: 'SOURCE_CHANGED', status: 409,
    });
    await assert.rejects(installer.installPlugin({ pluginId, previewToken: second.previewToken }), {
      code: 'CONFIRMATION_REQUIRED', status: 409,
    });
  });

  it('does not publish a preview when the source switches during a download', async (t) => {
    const gate = gatedDownload(t);
    const fixture = await setup(t, 'darwin', gate);
    const preview = requestPreview(fixture);
    await gate.started;
    await fixture.coordination.write(() => fixture.coordination.invalidateSource());
    gate.release();
    await assert.rejects(preview, { code: 'SOURCE_CHANGED', status: 409 });
    assert.ok(!(await readdir(fixture.dataDir)).some((name) => name.startsWith('install-preview-')));
  });

  it('rejects a confirmed first install after a same-instance restore and uninstall returns the target to absent', async (t) => {
    const fixture = await setup(t, 'darwin');
    const { installer, originalBackups, targetDir } = fixture;
    await installer.uninstallPlugin({ pluginId });
    const preview = await requestPreview(fixture, 'install');
    assert.equal(preview.installedVersion, null);
    assert.equal(preview.intent, 'install');
    await installer.rollbackPlugin({ pluginId, backupId: originalBackups[0].backupId });
    await installer.uninstallPlugin({ pluginId });
    assert.equal(await pathExists(targetDir), false);
    await assert.rejects(installer.installPlugin({ pluginId, previewToken: preview.previewToken }), {
      code: 'TARGET_CHANGED', status: 409,
    });
    assert.equal(await pathExists(targetDir), false);
  });

  it('rejects downgrades even when the user confirms them as an update or reinstall', async (t) => {
    const fixture = await setup(t, 'win32', { remoteVersion: '3.0.0-rc.1' });
    for (const intent of ['update', 'reinstall']) {
      await assert.rejects(requestPreview(fixture, intent), { code: 'INTENT_CHANGED', status: 409 });
    }
    assert.deepEqual(await backupVersions(fixture.dataDir), ['1.0.0', '2.0.0']);
  });

  it('cleans late results after cancellation and does not release shared Git-cache preparation early', async (t) => {
    const gate = gatedDownload(t);
    const fixture = await setup(t, 'darwin', gate);
    const controller = new AbortController();
    const pending = requestPreview(fixture, 'update', { signal: controller.signal });
    await gate.started;
    controller.abort();
    await assert.rejects(fixture.installer.clearRepoCache(), { code: 'MUTATION_BUSY', status: 409 });
    gate.release();
    await assert.rejects(pending, { code: 'REQUEST_CANCELLED', status: 503 });
    assert.ok(!(await readdir(fixture.dataDir)).some((name) => name.startsWith('install-preview-')));
    assert.equal((await fixture.installer.clearRepoCache()).ok, true);
  });

  it('protects a claimed staging directory from preview expiration and shutdown', async (t) => {
    const fixture = await setup(t, 'darwin');
    const { installer } = fixture;
    let expire;
    const setPreviewTimer = setTimeout;
    const timer = t.mock.method(globalThis, 'setTimeout', (callback, timeout, ...args) => {
      if (timeout === 5 * 60_000) expire = callback;
      return setPreviewTimer(callback, timeout, ...args);
    });
    const preview = await requestPreview(fixture);
    timer.mock.restore();
    assert.equal(typeof expire, 'function');

    const copyStarted = Promise.withResolvers();
    const keepCopying = Promise.withResolvers();
    const realCopy = fs.cp;
    fs.cp = async (source, destination, options) => {
      if (path.basename(source).startsWith('install-preview-')) {
        copyStarted.resolve(source);
        await keepCopying.promise;
      }
      return realCopy(source, destination, options);
    };
    syncBuiltinESMExports();
    try {
      const install = installer.installPlugin({ pluginId, previewToken: preview.previewToken });
      const previewDir = await copyStarted.promise;
      expire();
      await installer.dispose();
      assert.equal(await pathExists(previewDir), true);
      keepCopying.resolve();
      assert.equal((await install).version, '4.0.0');
      assert.equal(await pathExists(previewDir), false);
    } finally {
      keepCopying.resolve();
      fs.cp = realCopy;
      syncBuiltinESMExports();
    }
  });

  it('retains unknown permission declarations and refuses malformed staged declarations', async (t) => {
    const unknown = { permissions: { futureNamespace: ['grant'] } };
    const fixture = await setup(t, 'darwin', { permissionFields: unknown });
    const preview = await requestPreview(fixture);
    assert.equal(preview.permissionsKnown, false);
    assert.deepEqual(preview.permissionsDeclaration, unknown);
    assert.ok(preview.unknownPermissions.length > 0);

    const malformed = await setup(t, 'darwin', { permissionFields: { permissions: { agent: 'run' } } });
    await assert.rejects(requestPreview(malformed), { code: 'VALIDATION_FAILED', status: 422 });
    assert.ok(!(await readdir(malformed.dataDir)).some((name) => name.startsWith('install-preview-')));
  });

  it('rejects backup deletion concurrently with a rollback and holds local readers until activation', async (t) => {
    const fixture = await setup(t, 'win32');
    const { installer, coordination, pluginsDir, targetDir, originalBackups } = fixture;
    const targetRevision = coordination.targetRevision(pluginsDir, pluginId);
    const backupId = originalBackups[0].backupId;
    const realRename = fs.rename;
    const directoryMoved = Promise.withResolvers();
    const allowActivation = Promise.withResolvers();
    fs.rename = async (source, destination) => {
      if (source !== targetDir) return realRename(source, destination);
      await realRename(source, destination);
      directoryMoved.resolve();
      await allowActivation.promise;
    };
    syncBuiltinESMExports();
    try {
      const rollback = installer.rollbackPlugin({ pluginId, backupId, targetRevision });
      await directoryMoved.promise;
      const read = coordination.read(() => readFile(path.join(targetDir, 'README.md'), 'utf8'));
      assert.equal(await pathExists(targetDir), false);
      await assert.rejects(installer.deletePluginBackup({ pluginId, backupId }), { code: 'MUTATION_BUSY', status: 409 });
      allowActivation.resolve();
      assert.equal((await rollback).restoredVersion, '1.0.0');
      assert.equal(await read, '1.0.0');
    } finally {
      allowActivation.resolve();
      fs.rename = realRename;
      syncBuiltinESMExports();
    }
  });

  it('keeps a successful uninstall recoverable after backup settlement fails and the service is recreated', async (t) => {
    const { installer, dataDir, pluginsDir, targetDir, originalBackups, buildInstaller } = await setup(t, 'darwin');
    const record = path.join(dataDir, 'install-swap-' + pluginId);
    let backupId;
    const realRename = fs.rename;
    fs.rename = async (source, destination) => {
      if (destination.endsWith('meta.json') && !await pathExists(targetDir)) {
        throw Object.assign(new Error('simulated settlement write failure'), { code: 'EPERM' });
      }
      return realRename(source, destination);
    };
    syncBuiltinESMExports();
    try {
      ({ backupId } = await installer.uninstallPlugin({ pluginId }));
      assert.equal(await pathExists(targetDir), false);
      assert.equal(await pathExists(record), true);
      assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, backupId)).protected, true);
      await assert.rejects(installer.deletePluginBackup({ pluginId, backupId }), {
        code: 'BACKUP_PROTECTED', status: 409,
      });
    } finally {
      fs.rename = realRename;
      syncBuiltinESMExports();
    }
    await installer.dispose();
    const replacement = buildInstaller();
    t.after(() => replacement.dispose());
    assert.equal((await replacement.deletePluginBackup({ pluginId, backupId: originalBackups[0].backupId })).ok, true);
    await replacement.recoverInterruptedSwaps();
    assert.equal(await pathExists(targetDir), false);
    assert.equal(await pathExists(record), false);
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, backupId)).protected, false);
    assert.deepEqual(await readdir(pluginsDir), []);
  });

  it('protects the active backup while an already settled swap is waiting to remove old files', async (t) => {
    const { installer, dataDir, pluginsDir } = await setup(t, 'darwin');
    const record = path.join(dataDir, 'install-swap-' + pluginId);
    const realRemove = fs.rm;
    fs.rm = async (filename, options) => {
      if (path.dirname(filename) === pluginsDir && path.basename(filename).startsWith('.miniapp-market-old-')) {
        throw Object.assign(new Error('simulated locked old directory'), { code: 'EPERM' });
      }
      return realRemove(filename, options);
    };
    syncBuiltinESMExports();
    let backupId;
    try {
      ({ backupId } = await installer.uninstallPlugin({ pluginId }));
      assert.equal(await pathExists(record), true);
      assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, backupId)).protected, true);
      await assert.rejects(installer.deletePluginBackup({ pluginId, backupId }), { code: 'BACKUP_PROTECTED' });
    } finally {
      fs.rm = realRemove;
      syncBuiltinESMExports();
    }
    await installer.recoverInterruptedSwaps();
    assert.equal(await pathExists(record), false);
    assert.equal((await installer.deletePluginBackup({ pluginId, backupId })).ok, true);
    assert.deepEqual(await readdir(pluginsDir), []);
  });

  it('keeps existing backup history across failed update, uninstall and rollback retries', async (t) => {
    const { dataDir, targetDir, installer, originalBackups } = await setup(t);
    const rollback = { pluginId, backupId: originalBackups[0].backupId };
    const installUpdate = async () => {
      const { previewToken } = await installer.previewInstall({ pluginId });
      return installer.installPlugin({ pluginId, previewToken });
    };

    await failRenames((source) => source === targetDir, async () => {
      await assert.rejects(installUpdate(), { code: 'PLUGIN_IN_USE' });
      await assert.rejects(installUpdate(), { code: 'PLUGIN_IN_USE' });
      await assert.rejects(installer.uninstallPlugin({ pluginId }), { code: 'PLUGIN_IN_USE' });
      await assert.rejects(installer.rollbackPlugin(rollback), { code: 'PLUGIN_IN_USE' });
    });
    await failRenames((source, destination) =>
      destination === targetDir && path.basename(source).startsWith('.miniapp-market-stage-'), async () => {
      await assert.rejects(installUpdate(), { code: 'PLUGIN_IN_USE' });
      await assert.rejects(installer.rollbackPlugin(rollback), { code: 'PLUGIN_IN_USE' });
    });
    assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '3.0.0');
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0']);

    assert.equal((await installUpdate()).version, '4.0.0');
    const backups = await listBackups(dataDir);
    assert.deepEqual(backups.map(({ version }) => version).sort(), ['1.0.0', '2.0.0', '3.0.0']);
    assert.ok(originalBackups.every(({ backupId }) => backups.some((backup) => backup.backupId === backupId)));
  });

  it('keeps the rescue backup and original directory when in-process restoration fails', async (t) => {
    const { dataDir, pluginsDir, targetDir, installer, originalBackups } = await setup(t);
    let rescueId;
    await failRenames((source, destination) => destination === targetDir && path.basename(source).startsWith('.miniapp-market-'), async () => {
      await assert.rejects(installer.rollbackPlugin({ pluginId, backupId: originalBackups[0].backupId }), (error) => {
        assert.equal(error.detail.pluginId, pluginId);
        rescueId = error.detail.backupId;
        assert.match(rescueId, BACKUP_ID_RE);
        return assertAppError(error, { code: 'PLUGIN_IN_USE', status: 409 });
      });
    });

    assert.equal(await pathExists(targetDir), false);
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0', '3.0.0']);
    const [oldName] = await readdir(pluginsDir);
    assert.match(oldName, /^\.miniapp-market-old-/u);
    assert.equal(await readFile(path.join(pluginsDir, oldName, 'README.md'), 'utf8'), '3.0.0');
    await assert.rejects(installer.deletePluginBackup({ pluginId, backupId: rescueId }), { code: 'BACKUP_PROTECTED' });
    const rescue = await installer.rollbackPlugin({ pluginId, backupId: rescueId, targetRevision: 'absent' });
    assert.equal(rescue.restoredVersion, '3.0.0');
    assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '3.0.0');
  });

  for (const platform of ['win32', 'darwin']) {
    it(`recovers an interrupted replacement once on ${platform} and skips recovery on Linux`, async (t) => {
      const fixture = await setup(t, platform);
      const { dataDir, pluginsDir, targetDir, installer, buildInstaller } = fixture;
      await interruptRollback(fixture);
      assert.equal(await pathExists(targetDir), false);
      assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0', '3.0.0']);
      await mkdir(path.join(pluginsDir, '.miniapp-market-old-unrelated'));

      await buildInstaller('linux').recoverInterruptedSwaps();
      assert.equal(await pathExists(targetDir), false);
      await installer.recoverInterruptedSwaps();
      await installer.recoverInterruptedSwaps();

      assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '3.0.0');
      assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0']);
      assert.deepEqual((await readdir(pluginsDir)).sort(), ['.miniapp-market-old-unrelated', pluginId]);
    });
  }

  it('retires recovery when another directory now occupies the target', async (t) => {
    const fixture = await setup(t);
    const { dataDir, pluginsDir, targetDir, buildInstaller } = fixture;
    await interruptRollback(fixture);
    await mkdir(targetDir);
    const userFile = path.join(targetDir, 'user.txt');
    await writeFile(userFile, 'user file');

    await buildInstaller().recoverInterruptedSwaps();
    assert.equal(await readFile(userFile, 'utf8'), 'user file');
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0', '3.0.0']);

    await rm(targetDir, { recursive: true });
    await buildInstaller().recoverInterruptedSwaps();
    assert.equal(await pathExists(targetDir), false);
    assert.ok((await readdir(pluginsDir)).some((name) => name.startsWith('.miniapp-market-old-')));
  });

  it('does not restore a previous directory whose contents changed after interruption', async (t) => {
    const fixture = await setup(t);
    const { dataDir, pluginsDir, targetDir, buildInstaller } = fixture;
    await interruptRollback(fixture);
    const oldName = (await readdir(pluginsDir)).find((name) => name.startsWith('.miniapp-market-old-'));
    const oldReadme = path.join(pluginsDir, oldName, 'README.md');
    await writeFile(oldReadme, 'edited after interruption');

    await buildInstaller().recoverInterruptedSwaps();
    assert.equal(await pathExists(targetDir), false);
    assert.equal(await readFile(oldReadme, 'utf8'), 'edited after interruption');
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0', '3.0.0']);
  });

  it('discards the duplicate when the process exits before moving the original', async (t) => {
    const fixture = await setup(t);
    const { dataDir, pluginsDir, targetDir, buildInstaller } = fixture;
    await interruptRollback(fixture, 'before-move');
    await buildInstaller().recoverInterruptedSwaps();
    assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '3.0.0');
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0']);
    assert.deepEqual(await readdir(pluginsDir), [pluginId]);
  });

  for (const phase of ['before-copy', 'before-metadata']) {
    it(`recovers with the original live and preserves unattributed backup data after ${phase}`, async (t) => {
      const fixture = await setup(t);
      const { dataDir, targetDir, installer } = fixture;
      const recordPath = path.join(dataDir, 'install-swap-' + pluginId);
      await interruptRollback(fixture, phase);
      const record = JSON.parse(await readFile(path.join(recordPath, 'record.json'), 'utf8'));
      const partialBackup = path.join(dataDir, 'backups', pluginId, record.backupId);
      const extraFile = path.join(partialBackup, 'unattributed.txt');
      await writeFile(extraFile, 'leave this file alone');
      assert.equal(await pathExists(path.join(partialBackup, 'meta.json')), false);

      await installer.recoverInterruptedSwaps();
      assert.equal(await pathExists(recordPath), false);
      assert.equal(await readFile(extraFile, 'utf8'), 'leave this file alone');
      assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '3.0.0');
      assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0']);
      assert.equal((await installer.uninstallPlugin({ pluginId })).ok, true);
    });
  }

  it('retains the active replacement and its backup after completed activation', async (t) => {
    const fixture = await setup(t);
    const { dataDir, pluginsDir, targetDir, buildInstaller } = fixture;
    await interruptRollback(fixture, 'after-activation');
    await buildInstaller().recoverInterruptedSwaps();
    assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '1.0.0');
    assert.deepEqual(await backupVersions(dataDir), ['1.0.0', '2.0.0', '3.0.0']);
    assert.deepEqual(await readdir(pluginsDir), [pluginId]);
  });

  it('keeps the verified previous directory when a backup is edited before settlement', async (t) => {
    const fixture = await setup(t);
    const { dataDir, pluginsDir, targetDir, buildInstaller } = fixture;
    await interruptRollback(fixture, 'after-activation');
    const recordPath = path.join(dataDir, 'install-swap-' + pluginId);
    const { backupId } = JSON.parse(await readFile(path.join(recordPath, 'record.json'), 'utf8'));
    const backupReadme = path.join(dataDir, 'backups', pluginId, backupId, 'payload', 'README.md');
    await writeFile(backupReadme, 'changed after the interruption');
    const restarted = buildInstaller();
    await restarted.recoverInterruptedSwaps();
    assert.equal(await readFile(path.join(targetDir, 'README.md'), 'utf8'), '1.0.0');
    const original = (await readdir(pluginsDir)).find((name) => name.startsWith('.miniapp-market-old-'));
    assert.ok(original);
    assert.equal(await readFile(path.join(pluginsDir, original, 'README.md'), 'utf8'), '3.0.0');
    assert.equal(await pathExists(recordPath), true);
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, backupId)).protected, true);

    await writeFile(backupReadme, '3.0.0');
    await restarted.recoverInterruptedSwaps();
    assert.equal(await pathExists(recordPath), false);
    assert.deepEqual(await readdir(pluginsDir), [pluginId]);
  });
});
