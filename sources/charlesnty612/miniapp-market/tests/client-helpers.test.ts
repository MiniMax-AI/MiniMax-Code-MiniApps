/**
 * Unit tests for permission normalization, bilingual copy and marketplace presentation rules.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { normalizePermissions } from '../miniapp/node/catalog-service.mjs';
import {
  hasPermissions,
  highestRisk,
  permissionEntries,
  permissionInfo,
  permissionList,
} from '../src/client/permissions.js';
import { DICT, LANGUAGES, createTranslator, dictionaryKeyDiff, formatMessage } from '../src/client/i18n.js';

import { marketplaceItems, matchesPermissions, matchesQuery, previewInput } from '../src/client/model.js';
import type {
  CatalogItem, InstalledPlugin, InstalledSnapshot, LocalContext, ResourceState, SourceRevision, TargetRevision,
} from '../src/client/types.js';

describe('client permissions helper', () => {
  it('parses backend normalizePermissions() objects without Object.keys corruption', () => {
    const normalized = normalizePermissions({
      permissions: {
        agent: ['run'],
        session: ['read'],
        device: ['microphone', 'camera', 'notifications'],
        host: ['navigation.read'],
        connector: ['github'],
      },
    });

    const ids = permissionList(normalized);
    assert.deepEqual(ids, [
      'agent:run',
      'session:read',
      'device:microphone',
      'device:camera',
      'device:notifications',
      'host:navigation.read',
      'connector:github',
    ]);

    const entries = permissionEntries(normalized);
    assert.equal(entries.length, normalized.length);
    for (const entry of entries) {
      const info = permissionInfo(entry.id, entry.risk);
      const expected = normalized.find((item) => item.id === entry.id);
      assert.ok(expected);
      assert.equal(info.risk, expected.risk, `risk mismatch for ${entry.id}`);
    }
  });

  it('aligns fallback risk levels with catalog-service.mjs', () => {
    assert.equal(permissionInfo('device:microphone').risk, 'high');
    assert.equal(permissionInfo('device:camera').risk, 'high');
    assert.equal(permissionInfo('device:notifications').risk, 'medium');
    assert.equal(permissionInfo('host:navigation.read').risk, 'low');
    assert.equal(highestRisk(['host:navigation.read', 'device:notifications']), 'medium');
    assert.equal(highestRisk([{ id: 'device:camera', risk: 'high' }]), 'high');
  });

  it('keeps the first explicit risk for a permission declared more than once', () => {
    const entries = permissionEntries([
      '  device:camera  ',
      { domain: 'device', item: 'camera', risk: 'medium' },
      { id: 'device:camera', risk: 'high' },
      { id: 'plugin:future.access', risk: 'unrecognized' },
    ]);
    assert.deepEqual(entries, [
      { id: 'device:camera', risk: 'medium' },
      { id: 'plugin:future.access', risk: null },
    ]);
    assert.equal(permissionInfo(entries[0]).risk, 'medium');
    assert.equal(permissionInfo(entries[0], 'low').risk, 'low');
  });

  it('handles legacy object and string permission formats', () => {
    assert.deepEqual(
      permissionList({ device: ['microphone'], host: { 'navigation.read': true } }),
      ['device:microphone', 'host:navigation.read'],
    );
    assert.equal(hasPermissions({ permissions: [{ id: 'agent:run', risk: 'high' }] }), true);
    assert.equal(hasPermissions({ permissions: [] }), false);
  });
});

describe('client i18n dictionaries', () => {
  it('switches normalized Host languages and keeps missing interpolation values visible', () => {
    const translator = createTranslator('ZH-cn');
    assert.equal(translator.getLanguage(), 'zh-Hans');
    assert.equal(translator.t('card.permissionCount', { count: 0 }), '0 项权限');
    translator.setLanguage('fr');
    assert.equal(translator.getLanguage(), 'en');
    assert.equal(translator.t('toast.installed', { name: 'Clock' }), 'Clock v{version} installed');
    assert.equal(translator.t('unknown.key'), 'unknown.key');
    assert.equal(translator.t('constructor'), 'constructor');
    assert.equal(translator.has('constructor'), false);
    assert.equal(formatMessage('{count} {state}', { count: 0, state: false }), '0 false');
  });

  it('shows the supported minimum in both languages for browse-only devices', () => {
    for (const lang of LANGUAGES) {
      for (const key of ['drawer.browseOnly', 'error.HOST_UNSUPPORTED'] as const) {
        assert.ok(DICT[lang][key].includes('3.1.20'), `${lang} ${key}`);
      }
    }
  });

  it('keeps en and zh-Hans dictionaries in complete key parity', () => {
    const diff = dictionaryKeyDiff();
    assert.deepEqual(diff.missingInZh, []);
    assert.deepEqual(diff.missingInEn, []);
  });

  it('contains localized copy for backend conflicts, independent reads and sync actions', () => {
    const requiredKeys = [
      'btn.sync',
      'btn.syncTitle',
      'error.MUTATION_BUSY',
      'error.CONFIRMATION_REQUIRED',
      'error.INVALID_ARGUMENTS',
      'error.INVALID_PLUGIN_ID',
      'error.INSTALL_FAILED',
      'error.REQUEST_CANCELLED',
      'error.CATALOG_UNAVAILABLE',
      'error.BACKUP_NOT_FOUND',
      'error.HOST_UNSUPPORTED',
      'error.HOST_PLUGIN_DIR_UNAVAILABLE',
      'error.BACKUPS_UNAVAILABLE',
      'error.CLIENT_UPGRADE_REQUIRED',
      'error.INSTALLED_UNAVAILABLE',
      'error.INTENT_CHANGED',
      'error.SOURCE_CHANGED',
      'error.TARGET_CHANGED',
    ];
    for (const lang of LANGUAGES) {
      for (const key of requiredKeys) {
        assert.equal(typeof DICT[lang][key], 'string', `missing ${key} in ${lang}`);
        assert.ok(DICT[lang][key].trim().length > 0, `empty ${key} in ${lang}`);
      }
    }
  });

  it('does not leak Chinese text into the English drawer.readmeMissingZh string', () => {
    const enTranslator = createTranslator('en');
    const text = enTranslator.t('drawer.readmeMissingZh');
    assert.equal(/[\u4e00-\u9fff]/.test(text), false, `unexpected Chinese characters in: ${text}`);
  });

  it('directs users to the MiniApps page without falsely requiring a restart', () => {
    assert.match(DICT['zh-Hans']['btn.openPlugins'], /侧栏.*轻应用/);
    assert.match(DICT['zh-Hans']['banner.noHostNav'], /左侧.*轻应用/);
    assert.match(DICT['zh-Hans']['banner.body'], /无需重启/);
    assert.match(DICT['zh-Hans']['banner.body'], /运行管理.*停止/);
    assert.doesNotMatch(DICT['zh-Hans']['banner.title'], /需要重启/);
    assert.match(DICT.en['btn.openPlugins'], /MiniApps.*Sidebar/);
    assert.match(DICT.en['banner.noHostNav'], /MiniApps.*sidebar/);
    assert.match(DICT.en['banner.body'], /without restarting/i);
    assert.match(DICT.en['banner.body'], /stop that app.*Runtime management/i);
    assert.doesNotMatch(DICT.en['banner.title'], /Restart required/i);
    assert.equal(Object.hasOwn(DICT.en, 'toast.restartNeeded'), false);
    assert.equal(Object.hasOwn(DICT['zh-Hans'], 'toast.restartNeeded'), false);
  });
});


describe('marketplace model', () => {
  const pluginId = 'calendar';
  const installedPlugin: InstalledPlugin = {
    kind: 'installed',
    pluginId,
    displayName: 'Personal Calendar',
    description: 'Organize local events.',
    author: 'MiniApp author',
    category: 'Productivity',
    version: 'v0.0.0',
    minHostVersion: '3.2.0',
    minHostVersionKnown: true,
    permissions: [],
    permissionsKnown: true,
    permissionsValid: true,
    permissionsDeclaration: {},
    unknownPermissions: [],
    capabilities: null,
    capabilitiesKnown: false,
    keywords: ['organizer'],
    path: '/profile/plugins/calendar',
    hasMiniApp: true,
    validManifest: true,
    isSelf: false,
    marketManaged: true,
    targetRevision: 'target-revision' as TargetRevision,
  };
  const catalogPlugin: CatalogItem = {
    kind: 'catalog',
    pluginId,
    displayName: 'Community Calendar',
    description: 'Organize shared events.',
    author: 'MiniApp author',
    category: 'Productivity',
    version: '0.0.1-beta.1',
    minHostVersion: '3.1.20',
    minHostVersionKnown: true,
    permissions: [{ id: 'agent:run', domain: 'agent', item: 'run', risk: 'high' }],
    permissionsKnown: true,
    permissionsValid: true,
    permissionsDeclaration: { agent: ['run'] },
    unknownPermissions: [],
    capabilities: null,
    capabilitiesKnown: false,
    keywords: [],
    repoPath: 'plugins/author/calendar',
    zhTitle: '',
    enTitle: '',
    zhDescription: '',
    enDescription: '',
    zhCredit: '',
    enCredit: '',
    zhReadme: null,
    enReadme: null,
    authorDisplay: '',
    exampleQueries: [],
    iconPath: null,
    darkIconPath: null,
    versionKnown: true,
    stale: false,
    fetchedAt: null,
    permissionsProof: 'branch',
  };
  const context: LocalContext = {
    selfPluginId: 'miniapp-market',
    platformSupportsChanges: true,
    pluginsDir: '/profile/plugins',
    pluginsDirSource: 'hostProfile',
    pluginsDirExists: true,
  };
  const sourceRevision = 'source-revision' as SourceRevision;

  it('lists and searches local-only plugins without a catalog and keeps metadata of each version', () => {
    const onlyLocal: InstalledPlugin = { ...installedPlugin, pluginId: 'local-only' };
    const allLocal = [installedPlugin, onlyLocal];
    const offline = marketplaceItems('installed', allLocal, []);
    const online = marketplaceItems('installed', allLocal, [catalogPlugin]);
    assert.deepEqual(offline, online);
    assert.deepEqual(offline.map(listing => listing.item.pluginId), [pluginId, 'local-only']);
    assert.ok(matchesQuery(offline[0].item, '  LOCAL events  '));
    assert.ok(matchesQuery(offline[0].item, 'organizer'));
    assert.equal(offline[0].item.minHostVersion, '3.2.0');

    const updates = marketplaceItems('updates', allLocal, [catalogPlugin]);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].kind, 'update');
    assert.equal(updates[0].item.minHostVersion, '3.1.20');
    assert.equal(updates[0].installed?.minHostVersion, '3.2.0');
    assert.deepEqual(marketplaceItems('updates', [{ ...installedPlugin, marketManaged: false }], [catalogPlugin]), []);
  });

  it('includes branch permission declarations and treats unknown permissions as their own filter', () => {
    const unknown = { ...catalogPlugin, pluginId: 'unverified', permissions: [], permissionsKnown: false };
    const candidates = [installedPlugin, catalogPlugin, unknown];
    assert.deepEqual(candidates.filter(item => matchesPermissions(item, 'zero')), [installedPlugin]);
    assert.deepEqual(candidates.filter(item => matchesPermissions(item, 'has')), [catalogPlugin]);
    assert.deepEqual(candidates.filter(item => matchesPermissions(item, 'unknown')), [unknown]);
  });

  it('requires known local state, a writable profile and market ownership before generating an intent', () => {
    const ready: ResourceState<InstalledSnapshot> = {
      phase: 'ready', requestId: 1, error: null, data: { context, items: [installedPlugin] },
    };
    assert.equal(previewInput(catalogPlugin, { phase: 'idle', requestId: 0, error: null, data: null }, sourceRevision), null);
    assert.deepEqual(previewInput(catalogPlugin, ready, sourceRevision), {
      pluginId, intent: 'update', sourceRevision, targetRevision: installedPlugin.targetRevision,
    });
    assert.equal(previewInput(catalogPlugin, {
      ...ready, data: { context: { ...context, platformSupportsChanges: false }, items: [] },
    }, sourceRevision), null);
    assert.equal(previewInput(catalogPlugin, {
      ...ready, data: { context, items: [{ ...installedPlugin, marketManaged: false }] },
    }, sourceRevision), null);
    assert.deepEqual(previewInput(catalogPlugin, {
      ...ready, data: { context, items: [] },
    }, sourceRevision), {
      pluginId, intent: 'install', sourceRevision, targetRevision: 'absent',
    });
  });
});
