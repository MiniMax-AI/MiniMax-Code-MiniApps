/**
 * Unit tests for zero-DOM client helpers (`permissions.js` and `i18n.js`).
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
} from '../miniapp/client/assets/permissions.js';
import { DICT, createTranslator, dictionaryKeyDiff } from '../miniapp/client/assets/i18n.js';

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
  it('keeps en and zh-Hans dictionaries in complete key parity', () => {
    const diff = dictionaryKeyDiff();
    assert.deepEqual(diff.missingInZh, []);
    assert.deepEqual(diff.missingInEn, []);
  });

  it('contains localized copy for all backend error codes and sync actions', () => {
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
    ];
    for (const lang of ['en', 'zh-Hans']) {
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
    assert.match(DICT['zh-Hans']['btn.openPlugins'], /轻应用/);
    assert.match(DICT['zh-Hans']['banner.body'], /无需重启/);
    assert.doesNotMatch(DICT['zh-Hans']['banner.title'], /需要重启/);
    assert.match(DICT.en['btn.openPlugins'], /MiniApps/);
    assert.match(DICT.en['banner.body'], /without restarting/i);
    assert.doesNotMatch(DICT.en['banner.title'], /Restart required/i);
    assert.equal(Object.hasOwn(DICT.en, 'toast.restartNeeded'), false);
    assert.equal(Object.hasOwn(DICT['zh-Hans'], 'toast.restartNeeded'), false);
  });
});
