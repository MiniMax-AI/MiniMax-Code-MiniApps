/**
 * Unit tests for the host-facing pieces of the MiniApp Market runtime:
 * `http-utils.mjs` (URL validation, JSON body reading, `AppError`), `config.mjs`
 * (`resolvePluginsDir`, `createConfigStore`), and `local-plugins.mjs` (version comparison, the
 * installed plugin scan, backups).
 *
 * Only `node:test` and `node:assert/strict` are used. Every filesystem test builds its own tree
 * under `os.tmpdir()` via `mkdtemp` and removes it in the top-level `after` hook, so the real
 * `~/.minimax` directory is never read from or written to.
 */

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  AppError,
  DEFAULT_API_BASE,
  DEFAULT_GIT_CLONE_URL,
  DEFAULT_RAW_BASE,
  fetchText,
  readJsonBody,
  validateHttpsUrl,
} from '../miniapp/node/http-utils.mjs';

import {
  SELF_PLUGIN_ID,
  atomicWriteFile,
  createConfigStore,
  isValidPluginId,
  resolvePluginsDir,
} from '../miniapp/node/config.mjs';

import {
  BACKUP_ID_RE,
  compareSemver,
  countDirectoryFiles,
  createBackup,
  deleteBackup,
  inspectBackup,
  isValidVersion,
  listBackups,
  pruneOldBackups,
  settleMutationBackup,
  scanInstalledPlugins,
  stampMarketOwnership,
} from '../miniapp/node/local-plugins.mjs';

/* ------------------------------------------------------------------------------------------- */
/* Test scaffolding                                                                              */
/* ------------------------------------------------------------------------------------------- */

const TEMP_DIRS = [];

async function makeTempDir(prefix = 'minimax-config-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(TEMP_DIRS.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeTextFile(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
}

async function writeJsonFile(filePath, value) {
  await writeTextFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function requestFrom(chunks) {
  return Readable.from(chunks.map((chunk) => Buffer.from(chunk, 'utf8')));
}

function expectAppError({ code, status, field }) {
  return (error) => {
    assert.equal(error.name, 'AppError');
    assert.ok(error instanceof Error);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    if (field !== undefined) assert.equal(error.detail?.field, field);
    return true;
  };
}

/* ------------------------------------------------------------------------------------------- */
/* validateHttpsUrl                                                                              */
/* ------------------------------------------------------------------------------------------- */

describe('validateHttpsUrl', () => {
  it('accepts https URLs and strips trailing slashes', () => {
    assert.equal(validateHttpsUrl('https://api.github.com'), 'https://api.github.com');
    assert.equal(validateHttpsUrl('https://api.github.com/'), 'https://api.github.com');
    assert.equal(
      validateHttpsUrl('https://raw.githubusercontent.com///'),
      'https://raw.githubusercontent.com',
    );
    assert.equal(validateHttpsUrl('  https://example.com/base/  '), 'https://example.com/base');
    assert.equal(validateHttpsUrl('https://example.com:8443/a'), 'https://example.com:8443/a');
    assert.equal(validateHttpsUrl(DEFAULT_RAW_BASE), 'https://raw.githubusercontent.com');
  });

  it('accepts loopback http only when allowLocalHttp is set', () => {
    assert.equal(
      validateHttpsUrl('http://127.0.0.1:8787', { allowLocalHttp: true }),
      'http://127.0.0.1:8787',
    );
    assert.equal(
      validateHttpsUrl('http://localhost:3000/api/', { allowLocalHttp: true }),
      'http://localhost:3000/api',
    );
    assert.equal(
      validateHttpsUrl('http://LOCALHOST:9000', { allowLocalHttp: true }),
      'http://localhost:9000',
    );
    assert.equal(
      validateHttpsUrl('http://[::1]:9000', { allowLocalHttp: true }),
      'http://[::1]:9000',
    );

    for (const input of ['http://127.0.0.1:8787', 'http://localhost:3000']) {
      assert.throws(
        () => validateHttpsUrl(input),
        (error) => {
          assert.equal(error.detail?.reason, 'unsupported-protocol');
          return true;
        },
        `${input} must be rejected without allowLocalHttp`,
      );
    }

    for (const input of ['http://example.com', 'http://192.168.1.5:8080', 'http://localhost.evil.com']) {
      assert.throws(
        () => validateHttpsUrl(input, { allowLocalHttp: true }),
        (error) => {
          assert.equal(error.detail?.reason, 'unsupported-protocol');
          return true;
        },
        `${input} is not a loopback host`,
      );
    }
  });

  it('rejects credentials, query strings and fragments', () => {
    const cases = [
      ['https://user:pass@example.com/base', 'credentials-not-allowed'],
      ['https://user@example.com', 'credentials-not-allowed'],
      ['https://example.com/base?token=1', 'query-not-allowed'],
      ['https://example.com/base#section', 'fragment-not-allowed'],
      ['https://example.com/base/?q=1#h', 'query-not-allowed'],
    ];

    for (const [input, reason] of cases) {
      assert.throws(
        () => validateHttpsUrl(input),
        (error) => {
          assert.equal(error.name, 'AppError');
          assert.equal(error.code, 'INVALID_ARGUMENTS');
          assert.equal(error.status, 400);
          assert.equal(error.detail.field, 'url');
          assert.equal(error.detail.reason, reason);
          return true;
        },
        input,
      );
    }
  });

  it('rejects unsupported protocols and unparsable input', () => {
    for (const input of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)']) {
      assert.throws(
        () => validateHttpsUrl(input),
        (error) => {
          assert.equal(error.detail?.reason, 'unsupported-protocol');
          return true;
        },
        input,
      );
    }

    for (const input of ['not a url', 'https://', 'https://exa mple.com', 42, null, undefined]) {
      assert.throws(
        () => validateHttpsUrl(input),
        (error) => {
          assert.equal(error.code, 'INVALID_ARGUMENTS');
          assert.equal(error.status, 400);
          assert.ok(['empty', 'unparsable'].includes(error.detail?.reason));
          return true;
        },
        String(input),
      );
    }
  });

  it('honours allowEmpty', () => {
    assert.equal(validateHttpsUrl('', { allowEmpty: true }), '');
    assert.equal(validateHttpsUrl('   ', { allowEmpty: true }), '');

    assert.throws(
      () => validateHttpsUrl(''),
      (error) => {
        assert.equal(error.detail?.reason, 'empty');
        return true;
      },
    );
  });
});

/* ------------------------------------------------------------------------------------------- */
/* AppError                                                                                      */
/* ------------------------------------------------------------------------------------------- */

describe('AppError', () => {
  it('carries a stable code plus the HTTP status and optional detail', () => {
    const plain = new AppError('BOOM', 'kaboom');
    assert.ok(plain instanceof Error);
    assert.equal(plain.name, 'AppError');
    assert.equal(plain.message, 'kaboom');
    assert.equal(plain.code, 'BOOM');
    assert.equal(plain.status, 400);
    assert.equal(plain.detail, undefined);

    const detailed = new AppError('NOPE', 'nope', { status: 404, detail: { field: 'pluginId' } });
    assert.equal(detailed.status, 404);
    assert.deepEqual(detailed.detail, { field: 'pluginId' });
  });
});

/* ------------------------------------------------------------------------------------------- */
/* readJsonBody                                                                                  */
/* ------------------------------------------------------------------------------------------- */

describe('readJsonBody', () => {
  it('parses a JSON object body, including one split across chunks', async () => {
    assert.deepEqual(await readJsonBody(requestFrom(['{"pluginId":"weekly-planner"}'])), {
      pluginId: 'weekly-planner',
    });
    assert.deepEqual(await readJsonBody(requestFrom(['{"a":', '1,', '"b":[2]}'])), { a: 1, b: [2] });
  });

  it('returns an empty object for an empty body', async () => {
    assert.deepEqual(await readJsonBody(requestFrom([])), {});
    assert.deepEqual(await readJsonBody(requestFrom(['', '   ', '\n'])), {});
  });

  it('rejects malformed JSON', async () => {
    await assert.rejects(
      readJsonBody(requestFrom(['{oops'])),
      expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
    );
  });

  it('rejects arrays, primitives and null payloads', async () => {
    for (const body of ['[1,2,3]', '"text"', '42', 'true', 'null']) {
      await assert.rejects(
        readJsonBody(requestFrom([body])),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
        body,
      );
    }
  });

  it('rejects a body larger than maxBytes and accepts one exactly at the limit', async () => {
    const body = '{"key":"value"}';
    const size = Buffer.byteLength(body);

    await assert.rejects(readJsonBody(requestFrom([body]), size - 1), (error) => {
      assert.equal(error.code, 'INVALID_ARGUMENTS');
      assert.equal(error.status, 413);
      assert.equal(error.detail.maxBytes, size - 1);
      return true;
    });

    assert.deepEqual(await readJsonBody(requestFrom([body]), size), { key: 'value' });
  });
});

/* ------------------------------------------------------------------------------------------- */
/* resolvePluginsDir                                                                             */
/* ------------------------------------------------------------------------------------------- */

describe('resolvePluginsDir', () => {
  async function makeProfile() {
    const profile = await makeTempDir('minimax-resolve-');
    const dataDir = path.join(profile, 'v2', 'plugin-data', 'liveboards', SELF_PLUGIN_ID);
    await mkdir(dataDir, { recursive: true });
    return { profile, dataDir, plugins: path.join(profile, 'plugins') };
  }

  it('uses only the active profile, not the official cache or a source checkout', async () => {
    const { profile, dataDir, plugins } = await makeProfile();
    await mkdir(plugins);
    const otherProfile = await makeTempDir('minimax-other-profile-');
    const pluginRoot = path.join(otherProfile, 'plugins', SELF_PLUGIN_ID);
    await mkdir(pluginRoot, { recursive: true });
    await writeTextFile(path.join(otherProfile, 'config.yaml'), 'mode: dev');

    assert.deepEqual(resolvePluginsDir({ pluginRoot, dataDir, pluginId: SELF_PLUGIN_ID }), {
      path: plugins, source: 'hostProfile', exists: true,
    });
    assert.deepEqual(resolvePluginsDir({
      dataDir, pluginRoot: path.join(profile, 'v2', 'plugin-cache', 'official', 'package'),
    }), { path: plugins, source: 'hostProfile', exists: true });
  });

  it('resolves a fresh profile before its plugins directory exists', async () => {
    const { dataDir, plugins } = await makeProfile();
    const fakeHome = await makeTempDir('minimax-home-');
    const pluginRoot = path.join(fakeHome, '.minimax', 'plugins', SELF_PLUGIN_ID);
    const marker = path.join(pluginRoot, 'README.md');
    await writeTextFile(marker, 'Default profile copy');

    assert.deepEqual(resolvePluginsDir({ dataDir, pluginRoot, pluginId: SELF_PLUGIN_ID }), {
      path: plugins, source: 'hostProfile', exists: false,
    });
    assert.equal(existsSync(plugins), false);
    assert.equal(await readFile(marker, 'utf8'), 'Default profile copy');
  });

  it('fails closed without matching runtime data rather than guessing the default profile', async () => {
    const { profile, dataDir, plugins } = await makeProfile();
    const expected = { path: '', source: 'unresolved', exists: false };
    await mkdir(plugins);
    assert.deepEqual(resolvePluginsDir({}), expected);
    assert.deepEqual(resolvePluginsDir({ pluginRoot: path.join(plugins, SELF_PLUGIN_ID) }), expected);
    assert.deepEqual(resolvePluginsDir({ dataDir: path.join(profile, 'v2', 'data', SELF_PLUGIN_ID) }), expected);
    assert.deepEqual(resolvePluginsDir({ dataDir, pluginId: 'other-plugin' }), expected);
  });

  it('rejects a regular file or a redirected or dangling plugins directory', async () => {
    const { profile, dataDir, plugins } = await makeProfile();
    const expected = { path: '', source: 'unresolved', exists: false };
    await writeFile(plugins, '');
    assert.deepEqual(resolvePluginsDir({ dataDir }), expected);
    await rm(plugins);
    await symlink(path.join(profile, 'v2'), plugins, 'junction');
    assert.deepEqual(resolvePluginsDir({ dataDir }), expected);
    await rm(plugins);
    await symlink(path.join(profile, 'missing'), plugins, 'junction');
    assert.deepEqual(resolvePluginsDir({ dataDir }), expected);
  });

  it('rejects a data path redirected at a runtime directory component', async () => {
    const { profile, dataDir } = await makeProfile();
    const sibling = await makeTempDir('minimax-sibling-');
    const liveboards = path.dirname(dataDir);
    await mkdir(path.join(sibling, SELF_PLUGIN_ID));
    await rm(liveboards, { recursive: true });
    await symlink(sibling, liveboards, 'junction');
    assert.deepEqual(resolvePluginsDir({ dataDir }), {
      path: '', source: 'unresolved', exists: false,
    });
    assert.equal(existsSync(path.join(profile, 'plugins')), false);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* atomicWriteFile                                                                               */
/* ------------------------------------------------------------------------------------------- */

describe('atomicWriteFile', () => {
  it('creates missing directories, overwrites and leaves no temporary file behind', async () => {
    const root = await makeTempDir('minimax-atomic-');
    const target = path.join(root, 'deep', 'nested', 'settings.json');

    await atomicWriteFile(target, '{"a":1}\n');
    assert.equal(await readFile(target, 'utf8'), '{"a":1}\n');

    await atomicWriteFile(target, '{"a":2}\n');
    assert.equal(await readFile(target, 'utf8'), '{"a":2}\n');

    const entries = await readdir(path.dirname(target));
    assert.deepEqual(entries, ['settings.json']);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createConfigStore                                                                             */
/* ------------------------------------------------------------------------------------------- */

async function makeConfigStore() {
  const dataDir = await makeTempDir('minimax-settings-');
  const warnings = [];
  const store = createConfigStore({
    dataDir,
    logger: { warn: (...args) => warnings.push(args) },
  });
  return { dataDir, store, warnings, settingsPath: path.join(dataDir, 'settings.json') };
}

describe('createConfigStore', () => {
  it('requires a data directory', () => {
    for (const options of [undefined, {}, { dataDir: '' }, { dataDir: '   ' }]) {
      assert.throws(
        () => createConfigStore(options),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 500 }),
      );
    }
  });

  it('persists settings.json atomically and reloads them', async () => {
    const { dataDir, store, settingsPath } = await makeConfigStore();

    const saved = await store.saveSettings({ maxBackupsPerPlugin: 3, downloadMethod: 'git' });
    assert.equal(saved.maxBackupsPerPlugin, 3);
    assert.equal(saved.downloadMethod, 'git');
    assert.equal(saved.hasGithubToken, false);

    const raw = await readFile(settingsPath, 'utf8');
    assert.ok(raw.endsWith('\n'));
    const parsed = JSON.parse(raw);
    assert.equal(parsed.maxBackupsPerPlugin, 3);
    assert.equal(parsed.downloadMethod, 'git');
    assert.equal(parsed.githubToken, '');

    const entries = await readdir(dataDir);
    assert.deepEqual([...entries].sort(), ['settings.json']);
    assert.ok(!entries.some((name) => name.startsWith('.tmp-')));

    const reloaded = await store.getSanitizedSettings();
    assert.equal(reloaded.maxBackupsPerPlugin, 3);
    assert.equal(reloaded.downloadMethod, 'git');
  });

  it('applies defaults when nothing has been stored yet', async () => {
    const { store } = await makeConfigStore();

    assert.deepEqual(await store.getSanitizedSettings(), {
      rawBaseUrl: DEFAULT_RAW_BASE,
      gitCloneUrl: DEFAULT_GIT_CLONE_URL,
      apiBaseUrl: DEFAULT_API_BASE,
      downloadMethod: 'auto',
      maxBackupsPerPlugin: 5,
      hasGithubToken: false,
    });
  });

  it('repairs the old repository API examples on load and save without rewriting custom gateways', async () => {
    const { store, settingsPath } = await makeConfigStore();
    for (const path of ['repos/MiniMax-AI/MiniMax-Code-MiniApps/', 'repos/owner/repo']) {
      const apiBaseUrl = `${DEFAULT_API_BASE}/${path}`;
      await writeJsonFile(settingsPath, { apiBaseUrl });
      assert.equal((await store.loadSettings()).apiBaseUrl, DEFAULT_API_BASE);
      assert.equal((await store.saveSettings({ apiBaseUrl })).apiBaseUrl, DEFAULT_API_BASE);
      assert.equal(JSON.parse(await readFile(settingsPath, 'utf8')).apiBaseUrl, DEFAULT_API_BASE);
    }
    const gateway = 'https://mirror.example/api/v3/repos/owner/repo';
    assert.equal((await store.saveSettings({ apiBaseUrl: gateway })).apiBaseUrl, gateway);
    assert.equal((await store.loadSettings()).apiBaseUrl, gateway);
  });

  it('exposes only hasGithubToken and never the raw token', async () => {
    const { store, settingsPath } = await makeConfigStore();

    const sanitized = await store.saveSettings({ githubToken: '  ghp_verysecret  ' });
    assert.equal(sanitized.hasGithubToken, true);
    assert.equal(Object.hasOwn(sanitized, 'githubToken'), false);
    assert.ok(!JSON.stringify(sanitized).includes('ghp_verysecret'));

    const raw = await readFile(settingsPath, 'utf8');
    assert.equal(JSON.parse(raw).githubToken, 'ghp_verysecret', 'the token is kept for downloads');

    const afterBlankPatch = await store.saveSettings({ githubToken: '   ' });
    assert.equal(afterBlankPatch.hasGithubToken, true, 'a blank token must not wipe the stored one');
    assert.equal((await store.loadSettings()).githubToken, 'ghp_verysecret');
  });

  it('clears the GitHub token on request', async () => {
    const { store, settingsPath } = await makeConfigStore();
    await store.saveSettings({ githubToken: 'ghp_secret' });

    const cleared = await store.saveSettings({ clearGithubToken: true });

    assert.equal(cleared.hasGithubToken, false);
    assert.equal(JSON.parse(await readFile(settingsPath, 'utf8')).githubToken, '');
    assert.equal(cleared.clearGithubToken, undefined);
  });

  it('rejects invalid urls, download methods and backup counts with a 400', async () => {
    const { store, settingsPath } = await makeConfigStore();

    const cases = [
      [{ rawBaseUrl: 'http://example.com' }, 'rawBaseUrl'],
      [{ apiBaseUrl: 'ftp://example.com' }, 'apiBaseUrl'],
      [{ gitCloneUrl: 'https://user:pass@example.com/repo.git' }, 'gitCloneUrl'],
      [{ gitCloneUrl: 'not a url' }, 'gitCloneUrl'],
      [{ downloadMethod: 'ftp' }, 'downloadMethod'],
      [{ downloadMethod: 42 }, 'downloadMethod'],
      [{ maxBackupsPerPlugin: 0 }, 'maxBackupsPerPlugin'],
      [{ maxBackupsPerPlugin: 21 }, 'maxBackupsPerPlugin'],
      [{ maxBackupsPerPlugin: 2.5 }, 'maxBackupsPerPlugin'],
      [{ maxBackupsPerPlugin: 'many' }, 'maxBackupsPerPlugin'],
    ];

    for (const [patch, field] of cases) {
      await assert.rejects(
        store.saveSettings(patch),
        (error) => {
          assert.equal(error.name, 'AppError');
          assert.equal(error.code, 'INVALID_ARGUMENTS');
          assert.equal(error.status, 400);
          assert.equal(error.detail.field, field);
          return true;
        },
        JSON.stringify(patch),
      );
    }

    for (const payload of [null, 'settings', ['maxBackupsPerPlugin']]) {
      await assert.rejects(
        store.saveSettings(payload),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
      );
    }

    assert.equal(existsSync(settingsPath), false, 'a rejected patch must not be persisted');
  });

  it('accepts loopback http urls, numeric strings and absolute directories', async () => {
    const { store } = await makeConfigStore();

    const saved = await store.saveSettings({
      rawBaseUrl: 'http://127.0.0.1:8787/',
      apiBaseUrl: 'http://localhost:9000/api/',
      maxBackupsPerPlugin: '3',
    });
    assert.equal(saved.rawBaseUrl, 'http://127.0.0.1:8787');
    assert.equal(saved.apiBaseUrl, 'http://localhost:9000/api');
    assert.equal(saved.maxBackupsPerPlugin, 3);


  });

  it('ignores a corrupt settings file and falls back to the defaults', async () => {
    const { store, settingsPath, warnings } = await makeConfigStore();
    await writeTextFile(settingsPath, '{ this is not json');

    const settings = await store.getSanitizedSettings();

    assert.equal(settings.rawBaseUrl, DEFAULT_RAW_BASE);
    assert.equal(settings.downloadMethod, 'auto');
    assert.equal(settings.maxBackupsPerPlugin, 5);
    assert.equal(warnings.length, 1);
  });

  it('drops unknown or invalid stored values on read', async () => {
    const { store, settingsPath } = await makeConfigStore();
    await writeJsonFile(settingsPath, {
      downloadMethod: 'wget',
      maxBackupsPerPlugin: 99,
      githubToken: 42,
      customPluginsDir: 'relative/path',
      unknownField: 'ignored',
    });

    const settings = await store.getSanitizedSettings();

    assert.equal(settings.downloadMethod, 'auto');
    assert.equal(settings.maxBackupsPerPlugin, 5);
    assert.equal(settings.hasGithubToken, false);
    assert.equal(Object.hasOwn(settings, 'customPluginsDir'), false);
    assert.equal(Object.hasOwn(settings, 'unknownField'), false);
  });

  it('records, loads and clears pending change actions', async () => {
    const { store, dataDir } = await makeConfigStore();
    assert.deepEqual(await store.loadPendingRestart(), { restartRequired: false, actions: [] });

    const state = await store.recordPendingAction({
      type: 'install',
      pluginId: 'weekly-planner',
      version: '1.4.0',
    });

    assert.equal(state.restartRequired, false);
    assert.equal(state.actions.length, 1);
    const [action] = state.actions;
    assert.equal(action.type, 'install');
    assert.equal(action.pluginId, 'weekly-planner');
    assert.equal(action.version, '1.4.0');
    assert.ok(Number.isFinite(Date.parse(action.at)));

    const reloaded = await store.loadPendingRestart();
    assert.equal(reloaded.restartRequired, false);
    assert.deepEqual(reloaded.actions, state.actions);

    const raw = JSON.parse(await readFile(path.join(dataDir, 'pending-restart.json'), 'utf8'));
    assert.equal(raw.restartRequired, false);
    assert.equal(raw.actions.length, 1);

    const cleared = await store.clearPendingRestart();
    assert.deepEqual(cleared, { restartRequired: false, actions: [] });
    assert.deepEqual(await store.loadPendingRestart(), { restartRequired: false, actions: [] });
  });

  it('keeps only the newest fifty pending actions', async () => {
    const { store } = await makeConfigStore();

    for (let index = 1; index <= 52; index += 1) {
      await store.recordPendingAction({ type: 'install', pluginId: `plugin-${index}` });
    }

    const state = await store.loadPendingRestart();
    assert.equal(state.actions.length, 50);
    assert.equal(state.actions[0].pluginId, 'plugin-3');
    assert.equal(state.actions.at(-1).pluginId, 'plugin-52');
  });

  it('rejects a pending action without a type', async () => {
    const { store } = await makeConfigStore();

    for (const payload of [null, {}, { type: '' }, { type: '   ' }, 'install', ['install']]) {
      await assert.rejects(
        store.recordPendingAction(payload),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
        JSON.stringify(payload),
      );
    }
  });

  it('ignores an unreadable pending-restart file and bad action entries', async () => {
    const { store, dataDir, warnings } = await makeConfigStore();
    const pendingPath = path.join(dataDir, 'pending-restart.json');

    await writeTextFile(pendingPath, 'not json at all');
    assert.deepEqual(await store.loadPendingRestart(), { restartRequired: false, actions: [] });
    assert.equal(warnings.length, 1);

    await writeJsonFile(pendingPath, {
      restartRequired: true,
      actions: [null, 'install', { type: '   ' }, { type: 'update', pluginId: 'weekly-planner' }],
    });

    const state = await store.loadPendingRestart();
    assert.equal(state.restartRequired, false);
    assert.equal(state.actions.length, 1);
    assert.equal(state.actions[0].type, 'update');
  });

  it('reports restartRequired false when the action list is empty', async () => {
    const { store, dataDir } = await makeConfigStore();
    await writeJsonFile(path.join(dataDir, 'pending-restart.json'), {
      restartRequired: true,
      actions: [],
    });

    assert.deepEqual(await store.loadPendingRestart(), { restartRequired: false, actions: [] });
  });

  it('ignores a legacy directory override and rejects attempts to set a new one', async () => {
    const host = await makeTempDir('minimax-effective-');
    const dataDir = path.join(host, 'v2', 'plugin-data', 'liveboards', 'miniapp-market');
    const plugins = path.join(host, 'plugins');
    const legacyDir = path.join(host, 'v2', 'plugin-cache', 'official');
    await mkdir(dataDir, { recursive: true });
    await mkdir(plugins, { recursive: true });
    await mkdir(legacyDir, { recursive: true });
    const settingsPath = path.join(dataDir, 'settings.json');
    await writeJsonFile(settingsPath, { customPluginsDir: legacyDir });
    const store = createConfigStore({ dataDir });

    assert.deepEqual(await store.getEffectivePluginsDir(), {
      path: plugins, source: 'hostProfile', exists: true,
    });
    await assert.rejects(store.saveSettings({ customPluginsDir: legacyDir }),
      expectAppError({ code: 'INVALID_ARGUMENTS', status: 400, field: 'customPluginsDir' }));
    await store.saveSettings({ maxBackupsPerPlugin: 3 });
    assert.equal(Object.hasOwn(JSON.parse(await readFile(settingsPath, 'utf8')), 'customPluginsDir'), false);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* compareSemver                                                                                 */
/* ------------------------------------------------------------------------------------------- */

describe('compareSemver', () => {
  const cases = [
    ['1.0.0', '1.0.1', -1],
    ['1.0.1', '1.0.0', 1],
    ['1.2.0', '1.10.0', -1],
    ['1.10.0', '1.2.0', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0', '1.0.0', 0],
    ['1.0', '1.0.0', 0],
    ['1.0.0-alpha', '1.0.0', -1],
    ['1.0.0', '1.0.0-alpha', 1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1],
    ['1.0.0-alpha.1', '1.0.0-alpha.2', -1],
    ['1.0.0-beta.11', '1.0.0-beta.2', 1],
    ['v1.2.3', '1.2.3', 0],
    ['1.2.3+build.9', '1.2.3', 0],
    ['1.2.3+build.9', '1.2.4', -1],
    ['9007199254740992.0.0', '9007199254740993.0.0', -1],
    ['1.2.3-9007199254740992', '1.2.3-9007199254740993', -1],
  ];

  for (const [left, right, expected] of cases) {
    it(`compares ${left} with ${right} as ${String(expected)}`, () => {
      assert.equal(compareSemver(left, right), expected);
      assert.equal(compareSemver(right, left), expected === 0 ? 0 : -expected);
    });
  }

  it('is not confused by a leading v on either side', () => {
    assert.equal(compareSemver('v1.4.0', '1.4.0'), 0);
    assert.equal(compareSemver('V1.10.0', '1.2.0'), 1);
    assert.equal(compareSemver('v2.0.0', '1.99.99'), 1);
  });

  it('distinguishes valid SemVer (including real 0.0.0) from missing or malformed values', () => {
    for (const version of ['0.0.0', ' v1.2.3 ', 'V1.2.3-alpha.1+build.001', '1.2.3-0']) {
      assert.equal(isValidVersion(version), true, version);
    }
    for (const version of [null, '', 1, '1.0', '1.2.3.4', '01.2.3', '1.2.3-01', '1.2.3-rc..1', '1.2.3+', '1.2.3 garbage']) {
      assert.equal(isValidVersion(version), false, String(version));
    }
  });
});

/* ------------------------------------------------------------------------------------------- */
/* scanInstalledPlugins                                                                          */
/* ------------------------------------------------------------------------------------------- */

async function buildPluginsTree(root) {
  const pluginsDir = path.join(root, 'plugins');

  // Staging and swap directories created by the installer start with a dot.
  await writeJsonFile(
    path.join(pluginsDir, '.miniapp-market-stage-abc123', '.minimax-plugin', 'plugin.json'),
    { schemaVersion: 1, version: '9.9.9' },
  );
  await writeJsonFile(
    path.join(pluginsDir, '.miniapp-market-old-def456', '.minimax-plugin', 'plugin.json'),
    { schemaVersion: 1, version: '9.9.9' },
  );

  await writeJsonFile(path.join(pluginsDir, SELF_PLUGIN_ID, '.minimax-plugin', 'plugin.json'), {
    schemaVersion: 1,
    version: '1.0.0',
    displayName: '小程序市场',
    description: '浏览并安装社区插件',
    author: 'MiniMax',
    category: 'developer',
  });
  await writeJsonFile(path.join(pluginsDir, SELF_PLUGIN_ID, 'miniapp', 'miniapp.json'), {
    schemaVersion: 2,
  });

  await writeTextFile(
    path.join(pluginsDir, 'weekly-planner', '.minimax-plugin', 'plugin.json'),
    `\ufeff${JSON.stringify({
      schemaVersion: 1,
      version: '1.4.0',
      displayName: '每周计划',
      description: '以周为单位的任务计划',
      author: 'Alan',
      category: 'productivity',
    })}`,
  );

  await writeJsonFile(
    path.join(pluginsDir, 'future-plugin', '.minimax-plugin', 'plugin.json'),
    { schemaVersion: 2, version: '2.0.0', displayName: '未来插件' },
  );

  await writeTextFile(
    path.join(pluginsDir, 'broken-plugin', '.minimax-plugin', 'plugin.json'),
    '{ not json',
  );

  await mkdir(path.join(pluginsDir, 'no-manifest'), { recursive: true });
  await writeTextFile(path.join(pluginsDir, 'notes.txt'), 'not a plugin\n');

  return pluginsDir;
}

describe('scanInstalledPlugins', () => {
  it('skips hidden staging directories and stray files, and sorts by plugin id', async () => {
    const root = await makeTempDir('minimax-scan-');
    const pluginsDir = await buildPluginsTree(root);

    const installed = scanInstalledPlugins(pluginsDir);

    assert.deepEqual(
      installed.map((entry) => entry.pluginId),
      ['broken-plugin', 'future-plugin', SELF_PLUGIN_ID, 'no-manifest', 'weekly-planner'],
    );
    assert.ok(
      installed.every((entry) => !entry.pluginId.startsWith('.')),
      'dot directories must never be listed',
    );
    assert.ok(installed.every((entry) => !entry.pluginId.endsWith('.txt')));
    assert.ok(installed.every((entry) => entry.path === path.join(pluginsDir, entry.pluginId)));
  });

  it('reads metadata from a manifest, including one with a BOM', async () => {
    const root = await makeTempDir('minimax-scan-');
    const installed = scanInstalledPlugins(await buildPluginsTree(root));
    const planner = installed.find((entry) => entry.pluginId === 'weekly-planner');

    assert.equal(planner.version, '1.4.0');
    assert.equal(planner.displayName, '每周计划');
    assert.equal(planner.description, '以周为单位的任务计划');
    assert.equal(planner.author, 'Alan');
    assert.equal(planner.category, 'productivity');
    assert.equal(planner.validManifest, true);
    assert.equal(planner.hasMiniApp, false);
    assert.equal(planner.isSelf, false);
  });

  it('marks the market itself with isSelf and detects its Mini App manifest', async () => {
    const root = await makeTempDir('minimax-scan-');
    const installed = scanInstalledPlugins(await buildPluginsTree(root));
    const self = installed.find((entry) => entry.pluginId === SELF_PLUGIN_ID);

    assert.equal(self.isSelf, true);
    assert.equal(self.hasMiniApp, true);
    assert.equal(self.validManifest, true);
    assert.equal(self.displayName, '小程序市场');
    assert.equal(isValidPluginId(SELF_PLUGIN_ID), true);

    const otherSelf = scanInstalledPlugins(path.join(root, 'plugins'), 'weekly-planner');
    assert.equal(otherSelf.filter((entry) => entry.isSelf).length, 1);
    assert.equal(otherSelf.find((entry) => entry.pluginId === 'weekly-planner').isSelf, true);
  });

  it('degrades instead of throwing for broken, missing or future manifests', async () => {
    const root = await makeTempDir('minimax-scan-');
    const installed = scanInstalledPlugins(await buildPluginsTree(root));
    const byId = new Map(installed.map((entry) => [entry.pluginId, entry]));

    for (const pluginId of ['broken-plugin', 'no-manifest']) {
      const entry = byId.get(pluginId);
      assert.equal(entry.validManifest, false, pluginId);
      assert.equal(entry.version, null, pluginId);
      assert.equal(entry.versionKnown, false, pluginId);
      assert.equal(entry.permissionsKnown, false, pluginId);
      assert.equal(entry.capabilities.skillsCount, null, pluginId);
      assert.equal(entry.displayName, pluginId, 'the directory name is the fallback label');
      assert.equal(entry.description, '', pluginId);
      assert.equal(entry.author, '', pluginId);
      assert.equal(entry.category, '', pluginId);
      assert.equal(entry.hasMiniApp, false, pluginId);
    }

    const future = byId.get('future-plugin');
    assert.equal(future.version, null);
    assert.equal(future.displayName, '未来插件');
    assert.equal(future.validManifest, false, 'only schemaVersion 1 counts as valid');
  });

  it('projects both local manifests and preserves known, malformed and future declarations', async () => {
    const root = await makeTempDir('minimax-scan-metadata-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    const writeManifests = async (pluginId, plugin, miniapp) => {
      const pluginDir = path.join(pluginsDir, pluginId);
      await writeJsonFile(path.join(pluginDir, '.minimax-plugin', 'plugin.json'), { name: pluginId, schemaVersion: 1, ...plugin });
      await writeJsonFile(path.join(pluginDir, 'miniapp', 'miniapp.json'), { schemaVersion: 1, ...miniapp });
      return pluginDir;
    };
    const known = await writeManifests('known', { version: '0.0.0', keywords: ['local'], skills: ['skills/one'] }, {
      engines: { mcode: '>=3.2.0' }, permissions: { agent: ['run'] },
    });
    await stampMarketOwnership(dataDir, known, known, 'known');
    await writeManifests('empty', { version: 'v1.2.3' }, {});
    await writeManifests('malformed', { version: '1.2', skills: 'skills/one' }, { permissions: [] });
    await writeManifests('future_permissions', { version: '1.2.3' }, { permissions: { future: ['approve'] } });

    const installed = new Map(scanInstalledPlugins(pluginsDir, SELF_PLUGIN_ID, dataDir).map(entry => [entry.pluginId, entry]));
    const entry = installed.get('known');
    assert.equal(entry.marketManaged, true);
    assert.equal(entry.version, '0.0.0');
    assert.equal(entry.versionKnown, true);
    assert.deepEqual(entry.keywords, ['local']);
    assert.equal(entry.minHostVersion, '3.2.0');
    assert.equal(entry.permissionsKnown, true);
    assert.deepEqual(entry.permissions.map(permission => permission.id), ['agent:run']);
    assert.equal(entry.capabilities.skillsCount, 1);

    const empty = installed.get('empty');
    assert.equal(empty.marketManaged, false);
    assert.equal(empty.version, 'v1.2.3');
    assert.equal(empty.permissionsKnown, true);
    assert.deepEqual(empty.permissions, []);
    assert.equal(empty.capabilities.skillsCount, 0);

    const malformed = installed.get('malformed');
    assert.equal(malformed.version, null);
    assert.equal(malformed.permissionsKnown, false);
    assert.equal(malformed.permissionsValid, false);
    assert.equal(malformed.capabilities.skillsCount, null);

    const future = installed.get('future_permissions');
    assert.equal(future.marketManaged, false);
    assert.equal(future.permissionsKnown, false);
    assert.equal(future.permissionsValid, true);
    assert.deepEqual(future.unknownPermissions, ['future:approve']);
    assert.deepEqual(future.permissionsDeclaration, { permissions: { future: ['approve'] } });
  });

  it('does not treat an invalid or unexpectedly missing plugin directory as empty', async () => {
    const root = await makeTempDir('minimax-scan-invalid-');
    const file = path.join(root, 'plugins');
    await writeTextFile(file, 'unexpected file');
    assert.throws(() => scanInstalledPlugins(file), expectAppError({ code: 'PLUGIN_DIRECTORY_UNAVAILABLE', status: 409 }));
    const expected = path.join(root, 'moved');
    assert.throws(() => scanInstalledPlugins(expected, SELF_PLUGIN_ID, null, { requireExisting: true }), { code: 'ENOENT' });
  });

  it('returns an empty list for a missing plugins directory', async () => {
    const root = await makeTempDir('minimax-scan-');
    assert.deepEqual(scanInstalledPlugins(path.join(root, 'nope')), []);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* countDirectoryFiles                                                                           */
/* ------------------------------------------------------------------------------------------- */

describe('countDirectoryFiles', () => {
  it('counts regular files while skipping node_modules', async () => {
    const root = await makeTempDir('minimax-count-');
    const target = path.join(root, 'plugin');
    await writeTextFile(path.join(target, 'README.md'), 'x');
    await writeTextFile(path.join(target, 'index.mjs'), 'x');
    await writeTextFile(path.join(target, 'skills', 'plan.md'), 'x');
    await writeTextFile(path.join(target, 'node_modules', 'dep', 'index.js'), 'x');
    await writeTextFile(path.join(target, 'node_modules', 'dep', 'package.json'), 'x');

    assert.equal(countDirectoryFiles(target), 3);
    assert.equal(countDirectoryFiles(path.join(root, 'missing')), 0);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createBackup / listBackups / deleteBackup                                                     */
/* ------------------------------------------------------------------------------------------- */

async function makeInstalledPlugin(pluginsDir, pluginId, files) {
  for (const [relative, content] of Object.entries(files)) {
    await writeTextFile(path.join(pluginsDir, pluginId, relative), content);
  }
}

const PLUGIN_FILES = {
  'README.md': '# Weekly Planner\n',
  'index.mjs': 'export const x = 1;\n',
  'node_modules/dep/index.js': 'module.exports = 1;\n',
  'node_modules/dep/package.json': '{}\n',
};

describe('backups', () => {
  it('copies the plugin without node_modules and writes meta.json', async () => {
    const root = await makeTempDir('minimax-backup-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    await makeInstalledPlugin(pluginsDir, 'weekly-planner', PLUGIN_FILES);

    const backup = await createBackup(dataDir, pluginsDir, 'weekly-planner', {
      version: '1.4.0',
      reason: 'update',
    });

    assert.equal(backup.pluginId, 'weekly-planner');
    assert.match(backup.backupId, BACKUP_ID_RE);
    assert.equal(backup.version, '1.4.0');
    assert.equal(backup.reason, 'update');
    assert.equal(backup.fileCount, 2, 'node_modules must not be counted');
    assert.ok(Number.isFinite(Date.parse(backup.createdAt)));

    const backupDir = path.join(dataDir, 'backups', 'weekly-planner', backup.backupId);
    assert.equal(backup.path, backupDir);
    assert.ok(existsSync(path.join(backupDir, 'payload', 'README.md')));
    assert.ok(existsSync(path.join(backupDir, 'payload', 'index.mjs')));
    assert.equal(existsSync(path.join(backupDir, 'payload', 'node_modules')), false);

    const meta = JSON.parse(await readFile(path.join(backupDir, 'meta.json'), 'utf8'));
    assert.equal(meta.pluginId, 'weekly-planner');
    assert.equal(meta.backupId, backup.backupId);
    assert.equal(meta.version, '1.4.0');
    assert.equal(meta.reason, 'update');
    assert.equal(meta.fileCount, 2);
  });

  it('falls back to the default reason and version', async () => {
    const root = await makeTempDir('minimax-backup-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    await makeInstalledPlugin(pluginsDir, 'weekly-planner', PLUGIN_FILES);

    const backup = await createBackup(dataDir, pluginsDir, 'weekly-planner', {
      reason: '   ',
      version: 42,
    });

    assert.equal(backup.reason, 'update');
    assert.equal(backup.version, '0.0.0');
  });

  it('prunes the oldest backups beyond maxBackupsPerPlugin', async () => {
    const root = await makeTempDir('minimax-backup-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    await makeInstalledPlugin(pluginsDir, 'weekly-planner', PLUGIN_FILES);

    const created = [];
    for (let index = 0; index < 3; index += 1) {
      created.push(
        await createBackup(dataDir, pluginsDir, 'weekly-planner', { maxBackupsPerPlugin: 2 }),
      );
    }

    const stored = (await listBackups(dataDir)).filter(
      (record) => record.pluginId === 'weekly-planner',
    );
    assert.equal(stored.length, 2);
    assert.ok(
      stored.some((record) => record.backupId === created.at(-1).backupId),
      'the newest backup must survive pruning',
    );
  });

  it('prunes same-second backups by creation milliseconds, not their random suffix', async () => {
    const dataDir = await makeTempDir('minimax-backup-prune-');
    const pluginId = 'weekly-planner';
    const older = '20240101T000000Z-ffffff';
    const newer = '20240101T000000Z-000000';
    for (const [backupId, createdAt] of [
      [older, '2024-01-01T00:00:00.010Z'],
      [newer, '2024-01-01T00:00:00.020Z'],
    ]) {
      const dir = path.join(dataDir, 'backups', pluginId, backupId);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ pluginId, backupId, createdAt }));
    }
    await pruneOldBackups(dataDir, pluginId, 1, null);
    assert.deepEqual((await listBackups(dataDir)).map(record => record.backupId), [newer]);
  });

  it('preserves pending rescue copies outside the history limit until a mutation commits', async () => {
    const root = await makeTempDir('minimax-backup-pending-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    const pluginId = 'weekly-planner';
    await makeInstalledPlugin(pluginsDir, pluginId, PLUGIN_FILES);
    const history = await createBackup(dataDir, pluginsDir, pluginId, { version: '1.0.0' });
    const rescue = await createBackup(dataDir, pluginsDir, pluginId, {
      version: '2.0.0', mutationId: 'attempt', deferPruning: true,
    });
    const pending = { pluginId, backupId: rescue.backupId, mutationId: 'attempt' };

    await settleMutationBackup(dataDir, { ...pending, mutationId: 'stale-attempt', discard: true });
    await pruneOldBackups(dataDir, pluginId, 1, rescue.backupId);
    assert.deepEqual((await listBackups(dataDir)).map(({ version }) => version).sort(), ['1.0.0', '2.0.0']);

    await settleMutationBackup(dataDir, pending);
    await pruneOldBackups(dataDir, pluginId, 1, rescue.backupId);
    assert.deepEqual((await listBackups(dataDir)).map(({ backupId }) => backupId), [rescue.backupId]);
    assert.equal(existsSync(history.path), false);
  });

  it('lists backups newest first and skips directories without metadata', async () => {
    const dataDir = await makeTempDir('minimax-backup-list-');
    const meta = (pluginId, backupId, createdAt) => ({
      pluginId,
      backupId,
      version: '1.0.0',
      reason: 'update',
      createdAt,
      fileCount: 3,
    });

    await writeJsonFile(
      path.join(dataDir, 'backups', 'alpha', '20240101T000000Z-aaaaaa', 'meta.json'),
      meta('alpha', '20240101T000000Z-aaaaaa', '2024-01-01T00:00:00.000Z'),
    );
    await writeJsonFile(
      path.join(dataDir, 'backups', 'alpha', '20250101T000000Z-bbbbbb', 'meta.json'),
      meta('alpha', '20250101T000000Z-bbbbbb', '2025-01-01T00:00:00.000Z'),
    );
    await writeJsonFile(
      path.join(dataDir, 'backups', 'beta', '20250101T000000Z-cccccc', 'meta.json'),
      meta('beta', '20250101T000000Z-cccccc', '2025-01-01T00:00:00.000Z'),
    );
    await mkdir(path.join(dataDir, 'backups', 'gamma', 'not-a-backup'), { recursive: true });

    const records = await listBackups(dataDir);

    assert.deepEqual(
      records.map((record) => record.backupId),
      ['20250101T000000Z-cccccc', '20250101T000000Z-bbbbbb', '20240101T000000Z-aaaaaa'],
    );
    assert.equal(records[0].pluginId, 'beta');
    assert.equal(records[2].fileCount, 3);
    assert.equal(records[2].createdAt, '2024-01-01T00:00:00.000Z');

    const empty = await makeTempDir('minimax-backup-empty-');
    assert.deepEqual(await listBackups(empty), []);
  });

  it('identifies managed history, protected rescue and legacy backups without modifying them', async () => {
    const root = await makeTempDir('minimax-backup-ownership-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    const pluginId = 'weekly-planner';
    const targetDir = path.join(pluginsDir, pluginId);
    const pluginJson = { schemaVersion: 1, name: pluginId, displayName: 'Planner', version: '0.0.0' };
    await makeInstalledPlugin(pluginsDir, pluginId, { ...PLUGIN_FILES, '.minimax-plugin/plugin.json': JSON.stringify(pluginJson) });
    const legacy = await createBackup(dataDir, pluginsDir, pluginId, { version: '0.0.0', deferPruning: true });
    await stampMarketOwnership(dataDir, targetDir, targetDir, pluginId);
    const history = await createBackup(dataDir, pluginsDir, pluginId, { version: '0.0.0', deferPruning: true });
    const rescue = await createBackup(dataDir, pluginsDir, pluginId, { version: '0.0.0', mutationId: 'attempt', deferPruning: true });
    await rm(targetDir, { recursive: true });

    const byId = new Map((await listBackups(dataDir, { pluginsDir })).map(entry => [entry.backupId, entry]));
    const legacyEntry = byId.get(legacy.backupId);
    assert.equal(legacyEntry.managed, false);
    assert.equal(legacyEntry.protected, false);
    assert.equal(legacyEntry.displayName, 'Planner');
    assert.equal(legacyEntry.version, '0.0.0');
    assert.equal(byId.get(history.backupId).managed, true);
    assert.equal(byId.get(history.backupId).protected, false);
    assert.equal(byId.get(rescue.backupId).managed, true);
    assert.equal(byId.get(rescue.backupId).protected, true);
    assert.ok((await listBackups(dataDir, { pluginsDir: path.join(root, 'other-profile', 'plugins') })).every(entry => !entry.managed));

    await writeTextFile(path.join(history.path, 'payload', 'index.mjs'), 'edited');
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, history.backupId)).managed, true);
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, history.backupId, { verifyFiles: true })).managed, false);
    await settleMutationBackup(dataDir, { pluginId, backupId: rescue.backupId, mutationId: 'attempt' });
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, rescue.backupId, { verifyFiles: true })).protected, false);
    assert.ok(existsSync(legacy.path));
  });

  it('protects a committed backup until its swap record is retired', async () => {
    const root = await makeTempDir('minimax-backup-cleanup-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    const pluginId = 'weekly-planner';
    const targetDir = path.join(pluginsDir, pluginId);
    const mutationId = '1234abcd';
    await makeInstalledPlugin(pluginsDir, pluginId, PLUGIN_FILES);
    await stampMarketOwnership(dataDir, targetDir, targetDir, pluginId);
    const history = await createBackup(dataDir, pluginsDir, pluginId, { deferPruning: true });
    const recent = await createBackup(dataDir, pluginsDir, pluginId, { mutationId, deferPruning: true });
    await settleMutationBackup(dataDir, { pluginId, backupId: recent.backupId, mutationId });
    const recordDir = path.join(dataDir, `install-swap-${pluginId}`);
    await writeJsonFile(path.join(recordDir, 'record.json'), { pluginsDir, suffix: mutationId, backupId: recent.backupId });

    const records = new Map((await listBackups(dataDir, { pluginsDir })).map(entry => [entry.backupId, entry]));
    assert.equal(records.get(history.backupId).protected, false);
    assert.equal(records.get(recent.backupId).protected, true);
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, recent.backupId, { verifyFiles: true })).protected, true);

    await rm(recordDir, { recursive: true });
    assert.equal((await inspectBackup(dataDir, pluginsDir, pluginId, recent.backupId, { verifyFiles: true })).protected, false);
  });

  it('uses directory IDs, marks historical placeholder versions unknown and rejects an invalid backup root', async () => {
    const dataDir = await makeTempDir('minimax-backup-record-');
    const backupId = '20240101T000000Z-aaaaaa';
    await writeJsonFile(path.join(dataDir, 'backups', 'stored', backupId, 'meta.json'), {
      pluginId: 'other', backupId: 'different', version: '0.0.0',
    });
    const [record] = await listBackups(dataDir);
    assert.equal(record.pluginId, 'stored');
    assert.equal(record.backupId, backupId);
    assert.equal(record.displayName, 'stored');
    assert.equal(record.version, null);
    assert.equal(record.managed, false);

    await rm(path.join(dataDir, 'backups'), { recursive: true });
    await writeTextFile(path.join(dataDir, 'backups'), 'unexpected file');
    await assert.rejects(listBackups(dataDir), expectAppError({ code: 'BACKUP_DIRECTORY_UNAVAILABLE', status: 409 }));
  });

  it('deletes a single backup and validates both ids', async () => {
    const dataDir = await makeTempDir('minimax-backup-delete-');
    const backupId = '20240101T000000Z-aaaaaa';
    const backupDir = path.join(dataDir, 'backups', 'alpha', backupId);
    await writeJsonFile(path.join(backupDir, 'meta.json'), {
      pluginId: 'alpha',
      backupId,
      version: '1.0.0',
      reason: 'update',
      createdAt: '2024-01-01T00:00:00.000Z',
      fileCount: 1,
    });

    await deleteBackup(dataDir, 'alpha', backupId);
    assert.equal(existsSync(backupDir), false);

    await deleteBackup(dataDir, 'alpha', backupId);
    assert.equal(existsSync(backupDir), false, 'deleting twice is a no-op');

    for (const badBackupId of ['not-a-backup', '20240101T000000Z', `${backupId}-extra`, '../etc']) {
      await assert.rejects(
        deleteBackup(dataDir, 'alpha', badBackupId),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
        badBackupId,
      );
    }

    for (const badPluginId of ['Alpha', '../etc', '']) {
      await assert.rejects(
        deleteBackup(dataDir, badPluginId, backupId),
        expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
        badPluginId,
      );
    }
  });

  it('refuses to back up an invalid or missing plugin', async () => {
    const root = await makeTempDir('minimax-backup-');
    const pluginsDir = path.join(root, 'plugins');
    const dataDir = path.join(root, 'data');
    await mkdir(pluginsDir, { recursive: true });

    await assert.rejects(
      createBackup(dataDir, pluginsDir, 'Ghost-Plugin'),
      expectAppError({ code: 'INVALID_ARGUMENTS', status: 400 }),
    );
    await assert.rejects(
      createBackup(dataDir, pluginsDir, 'ghost-plugin'),
      expectAppError({ code: 'PLUGIN_NOT_FOUND', status: 404 }),
    );
    assert.equal(existsSync(path.join(dataDir, 'backups')), false);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* fetchText                                                                                    */
/* ------------------------------------------------------------------------------------------- */

describe('fetchText', () => {
  it('rejects responses that exceed maxBytes by content-length or actual byte length', async () => {
    const headerOversizeFetch = async () =>
      new Response('short', {
        status: 200,
        headers: { 'content-length': '2048' },
      });

    await assert.rejects(
      () => fetchText('https://example.com/huge.md', { maxBytes: 16, fetchImpl: headerOversizeFetch }),
      expectAppError({ code: 'DOWNLOAD_FAILED', status: 502 }),
    );

    const bodyOversizeFetch = async () =>
      new Response('0123456789abcdef0123456789', {
        status: 200,
      });

    await assert.rejects(
      () => fetchText('https://example.com/huge-body.md', { maxBytes: 16, fetchImpl: bodyOversizeFetch }),
      expectAppError({ code: 'DOWNLOAD_FAILED', status: 502 }),
    );

    const okFetch = async () => new Response('hello', { status: 200 });
    const okResult = await fetchText('https://example.com/ok.md', { maxBytes: 16, fetchImpl: okFetch });
    assert.equal(okResult.ok, true);
    assert.equal(okResult.text, 'hello');
  });

  it('strips a leading UTF-8 BOM when enforcing maxBytes', async () => {
    const bomPayload = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"ok":true}', 'utf8')]);
    const bomFetch = async () => new Response(bomPayload, { status: 200 });

    const result = await fetchText('https://example.com/bom.json', { maxBytes: 64, fetchImpl: bomFetch });
    assert.equal(result.ok, true);
    assert.equal(result.text, '{"ok":true}');
    assert.deepEqual(JSON.parse(result.text), { ok: true });
  });
});

describe('package host requirement', () => {
  it('requires MiniMax Code 3.1.26 or newer for the Mini App', async () => {
    const manifest = JSON.parse(await readFile(new URL('../miniapp/miniapp.json', import.meta.url), 'utf8'));
    const match = /^>=\s*(\d+\.\d+\.\d+)$/u.exec(manifest.engines?.mcode ?? '');
    assert.ok(match, 'engines.mcode must be a >=MAJOR.MINOR.PATCH requirement');
    assert.ok(
      compareSemver(match[1], '3.1.26') >= 0,
      `engines.mcode floor ${match[1]} is below the verified 3.1.26 host`,
    );
  });
});
