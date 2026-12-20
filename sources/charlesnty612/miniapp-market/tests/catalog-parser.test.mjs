/**
 * Unit tests for `miniapp-market/miniapp/node/catalog-service.mjs`.
 *
 * Two halves:
 *   1. the pure helpers — table parsing, bilingual merge, permission normalisation, minimum host
 *      version and README section extraction — which need no I/O at all;
 *   2. `createCatalogService` driven by an in-memory `fetchImpl` stub and a `mkdtemp` data
 *      directory, covering cold sync, warm reads, forced refresh, offline fallback and the icon
 *      disk cache.
 *
 * Only `node:test` and `node:assert/strict` are used. Every temporary directory lives under
 * `os.tmpdir()` and is removed in the top-level `after` hook.
 */

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

import {
  CACHE_TTL_MS,
  computeMinHostVersion,
  createCatalogService,
  extractMarkdownSection,
  mergeBilingualCatalog,
  normalizePermissions,
  parseCatalogTable,
} from '../miniapp/node/catalog-service.mjs';
import { createCoordination } from '../miniapp/node/coordination.mjs';
import { DEFAULT_RAW_BASE } from '../miniapp/node/http-utils.mjs';
import { extractPluginMetadata, inspectPermissions } from '../miniapp/node/plugin-metadata.mjs';

/* ------------------------------------------------------------------------------------------- */
/* Test scaffolding                                                                              */
/* ------------------------------------------------------------------------------------------- */

const TEMP_DIRS = [];

async function makeTempDir(prefix = 'minimax-catalog-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(TEMP_DIRS.map((dir) => rm(dir, { recursive: true, force: true })));
});

const SILENT_LOGGER = { warn() {} };

function startMarker() {
  return '<!-- miniapps-catalog:start -->';
}

function endMarker() {
  return '<!-- miniapps-catalog:end -->';
}

/** One catalogue document with a single data row for `target`. */
function tableWithTarget(target, title = 'X') {
  return [
    '# 目录',
    '',
    startMarker(),
    '',
    '| 名称 | 描述 | 作者 |',
    '| --- | --- | --- |',
    `| [${title}](${target}) | 描述 | Someone |`,
    '',
    endMarker(),
  ].join('\n');
}

/* ------------------------------------------------------------------------------------------- */
/* parseCatalogTable                                                                             */
/* ------------------------------------------------------------------------------------------- */

const SAMPLE_CATALOG = String.raw`# 小程序目录

这里有一段开头的说明文字。

| 名称 | 描述 | 作者 |
| --- | --- | --- |
| [标记之外](plugins/outside/marker-table/) | 这张表在标记之外 | Nobody |

<!-- miniapps-catalog:start -->

| 名称 | 描述 | 作者 |
| :--- | :---: | ---: |
| [周计划 \[测试\] \| 版本](plugins/Alanhean/weekly-planner/) | 带 \| 竖线的描述 | Alan \| Bob |
| [专注计时](plugins/bob/focus-timer/README_ZH.md) | 一个番茄钟 | Bob |
| [便签助手](plugins/carol/note-helper/README.zh-CN.md) | 快速记事 | Carol |
| [裸目录链接](plugins/dave/en-only-plugin/) | 没有 README | Dave |
| [目录穿越](../evil/leaked/) | 应被忽略 | Mallory |
| [外站链接](https://evil.com/plugins/bad/thing/) | 应被忽略 | Mallory |
| [绝对路径](/etc/passwd) | 应被忽略 | Mallory |
| [大写插件 ID](plugins/Alanhean/Weekly-Planner/) | 应被忽略 | Alan |
| [缺少插件 ID](plugins/Alanhean) | 应被忽略 | Alan |
| [点段](plugins/../evil/things/) | 应被忽略 | Mallory |

<!-- miniapps-catalog:end -->

| 名称 | 描述 |
| --- | --- |
| [尾部表格](plugins/tail/leaked-tail/) | 这张表在标记之后 |
`;

describe('parseCatalogTable', () => {
  it('returns an empty array when the markers or the input are unusable', () => {
    assert.deepEqual(parseCatalogTable(''), []);
    assert.deepEqual(parseCatalogTable(null), []);
    assert.deepEqual(parseCatalogTable(undefined), []);
    assert.deepEqual(parseCatalogTable(42), []);
    assert.deepEqual(parseCatalogTable('| [x](plugins/a/b/) | c |'), []);
    assert.deepEqual(
      parseCatalogTable(`${startMarker()}\n| [x](plugins/a/b/) | c |\n`),
      [],
      'a start marker without an end marker yields nothing',
    );
    assert.deepEqual(
      parseCatalogTable(`| [x](plugins/a/b/) | c |\n${endMarker()}`),
      [],
      'an end marker without a start marker yields nothing',
    );
  });

  it('parses only the rows strictly between the markers', () => {
    const entries = parseCatalogTable(SAMPLE_CATALOG);
    assert.equal(entries.length, 4);
    assert.deepEqual(
      entries.map((entry) => entry.pluginId),
      ['weekly-planner', 'focus-timer', 'note-helper', 'en-only-plugin'],
    );
    assert.ok(
      entries.every((entry) => entry.pluginId !== 'marker-table'),
      'a table before the start marker must be ignored',
    );
    assert.ok(
      entries.every((entry) => entry.pluginId !== 'leaked-tail'),
      'a table after the end marker must be ignored',
    );
  });

  it('unescapes pipes inside cells and brackets inside titles', () => {
    const [entry] = parseCatalogTable(SAMPLE_CATALOG);
    assert.equal(entry.title, '周计划 [测试] | 版本');
    assert.equal(entry.description, '带 | 竖线的描述');
    assert.equal(entry.credit, 'Alan | Bob');
  });

  it('unescapes link labels and plain cells only once, preserving unrelated text', () => {
    const [entry] = parseCatalogTable(
      [
        startMarker(),
        '| Name | Description | Credit |',
        '| --- | --- | --- |',
        String.raw`| [Path C:\\example \\* \\?](plugins/example/path-tool/) | Path C:\\example \[note\] \| more | Plain *text* \? |`,
        endMarker(),
      ].join('\n'),
    );
    assert.equal(entry.title, String.raw`Path C:\example \* \?`);
    assert.equal(entry.description, String.raw`Path C:\example [note] | more`);
    assert.equal(entry.credit, String.raw`Plain *text* \?`);
  });

  it('keeps the published author directory casing while validating the plugin id', () => {
    const [entry] = parseCatalogTable(SAMPLE_CATALOG);
    assert.equal(entry.author, 'Alanhean');
    assert.equal(entry.repoPath, 'plugins/Alanhean/weekly-planner');
    assert.equal(entry.pluginId, 'weekly-planner');
  });

  it('picks up custom README filenames and bare directory links', () => {
    const entries = parseCatalogTable(SAMPLE_CATALOG);
    const byId = new Map(entries.map((entry) => [entry.pluginId, entry]));

    assert.equal(byId.get('weekly-planner').readmeFile, null);
    assert.equal(byId.get('focus-timer').readmeFile, 'README_ZH.md');
    assert.equal(byId.get('note-helper').readmeFile, 'README.zh-CN.md');
    assert.equal(byId.get('en-only-plugin').readmeFile, null);
    assert.equal(byId.get('en-only-plugin').repoPath, 'plugins/dave/en-only-plugin');
  });

  it('decodes percent-encoded and relative targets', () => {
    const [decoded] = parseCatalogTable(tableWithTarget('plugins/Alanhean/weekly%2Dplanner/'));
    assert.equal(decoded.pluginId, 'weekly-planner');
    assert.equal(decoded.author, 'Alanhean');

    const [relative] = parseCatalogTable(tableWithTarget('./plugins/Alanhean/weekly-planner/'));
    assert.equal(relative.pluginId, 'weekly-planner');
    assert.equal(relative.repoPath, 'plugins/Alanhean/weekly-planner');
  });

  it('rejects unsafe or invalid link targets', () => {
    const rejected = [
      '../evil',
      'plugins/../evil/things/',
      'plugins/alan/../../etc/passwd',
      'https://evil.com/plugins/bad/thing/',
      '/etc/passwd',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'plugins/alan/Weekly-Planner/',
      'plugins/alan/9bad-id/',
      'plugins/alan/',
      'plugins/alan',
      'plugins/',
      'plugins/alan/%2E%2E/',
      '',
    ];

    for (const target of rejected) {
      assert.deepEqual(
        parseCatalogTable(tableWithTarget(target)),
        [],
        `target ${JSON.stringify(target)} must be rejected`,
      );
    }
  });

  it('ignores rows whose first cell carries no link and rows without a separator', () => {
    const noLink = [
      startMarker(),
      '| 名称 | 描述 |',
      '| --- | --- |',
      '| 没有链接 | 描述 |',
      '| [有效](plugins/alan/weekly-planner/) | 描述 |',
      endMarker(),
    ].join('\n');
    const entries = parseCatalogTable(noLink);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].pluginId, 'weekly-planner');
  });
});

/* ------------------------------------------------------------------------------------------- */
/* mergeBilingualCatalog                                                                         */
/* ------------------------------------------------------------------------------------------- */

const ZH_CATALOG = String.raw`# 小程序目录

<!-- miniapps-catalog:start -->

| 名称 | 描述 | 作者 |
| :--- | :--- | :--- |
| [周计划 \[测试\] \| 版本](plugins/Alanhean/weekly-planner/) | 带 \| 竖线的描述 | Alan |
| [专注计时](plugins/bob/focus-timer/README_ZH.md) | 一个番茄钟 | Bob |
| [便签助手](plugins/carol/note-helper/README.zh-CN.md) | 快速记事 | Carol |
| [仅中文插件](plugins/erin/zh-only-plugin/) | 只有中文条目 | Erin |
| [目录穿越](../evil/leaked/) | 应被忽略 | Mallory |
| [外站链接](https://evil.com/plugins/bad/thing/) | 应被忽略 | Mallory |
| [大写 ID](plugins/erin/Zh-Only-Bad/) | 应被忽略 | Erin |

<!-- miniapps-catalog:end -->
`;

const EN_CATALOG = String.raw`# Mini Apps

<!-- miniapps-catalog:start -->

| Name | Description | Credit |
| --- | --- | --- |
| [Weekly Planner](plugins/Alanhean/weekly-planner/) | Plan your week | Alan |
| [Focus Timer](plugins/bob/focus-timer/) | Pomodoro timer | Bob |
| [Note Helper](plugins/carol/note-helper/README.md) | Quick notes | Carol |
| [English Only](plugins/dave/en-only-plugin/README.md) | Ships in English only | Dave |

<!-- miniapps-catalog:end -->
`;

describe('mergeBilingualCatalog', () => {
  it('keeps Chinese order first and appends English-only entries', () => {
    const merged = mergeBilingualCatalog(ZH_CATALOG, EN_CATALOG);
    assert.deepEqual(
      merged.map((entry) => entry.pluginId),
      ['weekly-planner', 'focus-timer', 'note-helper', 'zh-only-plugin', 'en-only-plugin'],
    );
  });

  it('fills each side from the matching plugin id', () => {
    const merged = mergeBilingualCatalog(ZH_CATALOG, EN_CATALOG);
    const byId = new Map(merged.map((entry) => [entry.pluginId, entry]));

    const planner = byId.get('weekly-planner');
    assert.equal(planner.zhTitle, '周计划 [测试] | 版本');
    assert.equal(planner.enTitle, 'Weekly Planner');
    assert.equal(planner.zhDescription, '带 | 竖线的描述');
    assert.equal(planner.enDescription, 'Plan your week');
    assert.equal(planner.zhCredit, 'Alan');
    assert.equal(planner.enCredit, 'Alan');
    assert.equal(planner.author, 'Alanhean');
    assert.equal(planner.repoPath, 'plugins/Alanhean/weekly-planner');
    assert.equal(planner.zhReadme, 'README.zh-CN.md');
    assert.equal(planner.enReadme, 'README.md');
  });

  it('prefers explicit README filenames and falls back to the language defaults', () => {
    const merged = mergeBilingualCatalog(ZH_CATALOG, EN_CATALOG);
    const byId = new Map(merged.map((entry) => [entry.pluginId, entry]));

    assert.equal(byId.get('focus-timer').zhReadme, 'README_ZH.md');
    assert.equal(byId.get('focus-timer').enReadme, 'README.md');
    assert.equal(byId.get('note-helper').zhReadme, 'README.zh-CN.md');
    assert.equal(byId.get('note-helper').enReadme, 'README.md');
  });

  it('handles entries that exist on one side only', () => {
    const merged = mergeBilingualCatalog(ZH_CATALOG, EN_CATALOG);
    const byId = new Map(merged.map((entry) => [entry.pluginId, entry]));

    const zhOnly = byId.get('zh-only-plugin');
    assert.equal(zhOnly.enTitle, '');
    assert.equal(zhOnly.enDescription, '');
    assert.equal(zhOnly.zhReadme, 'README.zh-CN.md');
    assert.equal(zhOnly.enReadme, null);

    const enOnly = byId.get('en-only-plugin');
    assert.equal(enOnly.zhTitle, '');
    assert.equal(enOnly.zhCredit, '');
    assert.equal(enOnly.zhReadme, null);
    assert.equal(enOnly.enReadme, 'README.md');
    assert.equal(enOnly.author, 'dave');
  });

  it('deduplicates repeated plugin ids, keeping the first Chinese row', () => {
    const zh = [
      startMarker(),
      '| 名称 | 描述 |',
      '| --- | --- |',
      '| [第一个](plugins/alan/weekly-planner/) | 先出现 |',
      '| [第二个](plugins/alan/weekly-planner/) | 后出现 |',
      endMarker(),
    ].join('\n');
    const en = [
      startMarker(),
      '| Name | Description |',
      '| --- | --- |',
      '| [First](plugins/alan/weekly-planner/) | first |',
      endMarker(),
    ].join('\n');

    const merged = mergeBilingualCatalog(zh, en);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].zhTitle, '第一个');
    assert.equal(merged[0].zhDescription, '先出现');
  });

  it('degrades gracefully when one side is empty or missing markers', () => {
    const onlyZh = mergeBilingualCatalog(ZH_CATALOG, '');
    assert.equal(onlyZh.length, 4);
    assert.ok(onlyZh.every((entry) => entry.enTitle === ''));

    const onlyEn = mergeBilingualCatalog('not a table', EN_CATALOG);
    assert.deepEqual(
      onlyEn.map((entry) => entry.pluginId),
      ['weekly-planner', 'focus-timer', 'note-helper', 'en-only-plugin'],
    );
    assert.ok(onlyEn.every((entry) => entry.zhReadme === null));

    assert.deepEqual(mergeBilingualCatalog('', ''), []);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* normalizePermissions                                                                          */
/* ------------------------------------------------------------------------------------------- */

describe('normalizePermissions', () => {
  it('normalises the 3.1.20 permissions object with exact risk tags', () => {
    const permissions = normalizePermissions({
      permissions: {
        agent: ['run'],
        session: ['read'],
        tool: ['call'],
        device: ['camera', 'notifications', 'microphone'],
        host: ['navigation.read', 'navigation.open'],
        connector: ['github', 'slack'],
      },
    });

    assert.deepEqual(
      permissions.map((entry) => entry.id),
      [
        'agent:run',
        'session:read',
        'tool:call',
        'device:camera',
        'device:notifications',
        'device:microphone',
        'host:navigation.read',
        'host:navigation.open',
        'connector:github',
        'connector:slack',
      ],
    );

    const riskById = new Map(permissions.map((entry) => [entry.id, entry.risk]));
    assert.equal(riskById.get('agent:run'), 'high');
    assert.equal(riskById.get('session:read'), 'high');
    assert.equal(riskById.get('tool:call'), 'high');
    assert.equal(riskById.get('device:camera'), 'high');
    assert.equal(riskById.get('device:microphone'), 'high');
    assert.equal(riskById.get('device:notifications'), 'medium');
    assert.equal(riskById.get('host:navigation.read'), 'low');
    assert.equal(riskById.get('host:navigation.open'), 'low');
    assert.equal(riskById.get('connector:github'), 'medium');

    for (const entry of permissions) {
      assert.equal(entry.id, `${entry.domain}:${entry.item}`);
      assert.equal(typeof entry.domain, 'string');
    }
  });

  it('normalises the legacy *Access fields of releases before 3.1.20', () => {
    const permissions = normalizePermissions({
      agentAccess: ['session.read', 'session.run'],
      toolAccess: ['call'],
      deviceAccess: ['camera', 'microphone'],
      hostAccess: ['navigation.read'],
      hostConnectorAccess: { providers: ['github'] },
    });

    assert.deepEqual(
      permissions.map((entry) => entry.id),
      [
        'agent:run',
        'session:read',
        'tool:call',
        'device:camera',
        'device:microphone',
        'host:navigation.read',
        'connector:github',
      ],
    );
    assert.equal(permissions.find((entry) => entry.id === 'agent:run').risk, 'high');
    assert.equal(permissions.find((entry) => entry.id === 'connector:github').risk, 'medium');
  });

  it('reads legacy connector providers from a bare array as well', () => {
    const permissions = normalizePermissions({ hostConnectorAccess: ['github', 'notion'] });
    assert.deepEqual(
      permissions.map((entry) => entry.id),
      ['connector:github', 'connector:notion'],
    );
  });

  it('lets the 3.1.20 object win over the legacy fields per domain', () => {
    const permissions = normalizePermissions({
      permissions: { device: ['notifications'], host: ['navigation.open'] },
      deviceAccess: ['camera'],
      hostAccess: ['navigation.read'],
    });
    assert.deepEqual(
      permissions.map((entry) => entry.id),
      ['device:notifications', 'host:navigation.open'],
    );
  });

  it('deduplicates repeated entries within and across declarations', () => {
    const duplicates = normalizePermissions({
      permissions: { device: ['camera', 'camera', 'camera'], tool: ['call'] },
      toolAccess: ['call'],
      deviceAccess: ['camera'],
    });
    assert.deepEqual(
      duplicates.map((entry) => entry.id),
      ['tool:call', 'device:camera'],
    );

    const spaced = normalizePermissions({
      permissions: { device: [' camera ', '', '   ', 'microphone'] },
    });
    assert.deepEqual(
      spaced.map((entry) => entry.id),
      ['device:camera', 'device:microphone'],
    );
  });

  it('returns an empty array when nothing is declared', () => {
    assert.deepEqual(normalizePermissions({}), []);
    assert.deepEqual(normalizePermissions(null), []);
    assert.deepEqual(normalizePermissions(undefined), []);
    assert.deepEqual(normalizePermissions('nope'), []);
    assert.deepEqual(normalizePermissions({ permissions: null }), []);
    assert.deepEqual(normalizePermissions({ permissions: [] }), []);
    assert.deepEqual(normalizePermissions({ agentAccess: [], deviceAccess: [] }), []);
    assert.deepEqual(normalizePermissions({ permissions: { tool: [] } }), []);
  });
});

describe('manifest metadata provenance', () => {
  it('distinguishes absent, malformed and unknown permission declarations', () => {
    assert.equal(inspectPermissions(null).permissionsKnown, false);
    assert.equal(inspectPermissions({ schemaVersion: 1 }).permissionsKnown, true);
    const malformed = inspectPermissions({ permissions: { agent: 'run' } });
    assert.equal(malformed.permissionsValid, false);
    assert.deepEqual(malformed.permissions, []);
    const unknown = inspectPermissions({ permissions: { agent: ['run', 'future'], offline: [] } });
    assert.equal(unknown.permissionsValid, true);
    assert.equal(unknown.permissionsKnown, false);
    assert.deepEqual(unknown.unknownPermissions, ['agent:future', 'offline']);
    assert.deepEqual(unknown.permissionsDeclaration, { permissions: { agent: ['run', 'future'], offline: [] } });
    assert.deepEqual(unknown.permissions.map(({ id }) => id), ['agent:run']);
  });

  it('keeps real zero versions and known empty declarations distinct from unknown metadata', () => {
    const valid = extractPluginMetadata({ version: '0.0.0' }, {});
    assert.equal(valid.version, '0.0.0');
    assert.equal(valid.capabilities.agentsCount, 0);
    assert.equal(valid.capabilitiesKnown, true);
    assert.equal(valid.minHostVersionKnown, true);
    assert.equal(valid.minHostVersion, null);
    const ambiguous = extractPluginMetadata({ version: 'invalid', agents: {} }, {}, { coherent: false });
    assert.equal(ambiguous.version, null);
    assert.equal(ambiguous.capabilities.agentsCount, null);
    assert.equal(ambiguous.capabilitiesKnown, false);
    assert.equal(ambiguous.minHostVersionKnown, false);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* computeMinHostVersion                                                                         */
/* ------------------------------------------------------------------------------------------- */

describe('computeMinHostVersion', () => {
  const cases = [
    ['nothing declared', { miniapp: {}, plugin: {}, expected: null }],
    ['non-object input', { miniapp: null, plugin: undefined, expected: null }],
    ['empty permissions object', { miniapp: { permissions: {} }, expected: '3.1.20' }],
    ['permissions list is not an object', { miniapp: { permissions: [] }, expected: null }],
    ['fileHandlers', { miniapp: { fileHandlers: [{ glob: '*.md' }] }, expected: '3.1.18' }],
    ['empty fileHandlers', { miniapp: { fileHandlers: [] }, expected: null }],
    ['surface.widget', { miniapp: { surface: { widget: {} } }, expected: '3.1.15' }],
    ['surface.widget null', { miniapp: { surface: { widget: null } }, expected: null }],
    ['hostAccess', { miniapp: { hostAccess: ['navigation.read'] }, expected: '3.1.11' }],
    ['deviceAccess camera', { miniapp: { deviceAccess: ['camera'] }, expected: '3.1.9' }],
    [
      'deviceAccess notifications',
      { miniapp: { deviceAccess: ['notifications'] }, expected: '3.1.9' },
    ],
    [
      'deviceAccess microphone',
      { miniapp: { deviceAccess: ['microphone'] }, expected: '3.1.6' },
    ],
    ['deviceAccess files', { miniapp: { deviceAccess: ['files'] }, expected: '3.1.6' }],
    ['toolAccess', { miniapp: { toolAccess: ['call'] }, expected: '3.1.6' }],
    ['engines only', { miniapp: { engines: {} }, expected: '3.1.6' }],
    [
      'engines.mcode below the floor still needs engines support',
      { miniapp: { engines: { mcode: '3.1.0' } }, expected: '3.1.6' },
    ],
    ['agentAccess session.read', { miniapp: { agentAccess: ['session.read'] }, expected: '3.1.6' }],
    ['agentAccess session.run', { miniapp: { agentAccess: ['session.run'] }, expected: '3.1.2' }],
    ['surface.window', { miniapp: { surface: { window: {} } }, expected: '3.1.2' }],
    ['agentConcurrency', { miniapp: { agentConcurrency: 2 }, expected: '3.1.2' }],
    [
      'hostConnectorAccess object',
      { miniapp: { hostConnectorAccess: { providers: ['github'] } }, expected: '3.1.2' },
    ],
    [
      'hostConnectorAccess empty array',
      { miniapp: { hostConnectorAccess: [] }, expected: '3.1.2' },
    ],
    ['plugin agents', { miniapp: {}, plugin: { agents: ['review'] }, expected: '3.1.2' }],
    [
      'higher engines.mcode bound wins',
      { miniapp: { permissions: {}, engines: { mcode: '>=3.4.0' } }, expected: '3.4.0' },
    ],
    [
      'caret bound is stripped',
      { miniapp: { hostAccess: ['navigation.read'], engines: { mcode: '^3.1.20' } }, expected: '3.1.20' },
    ],
    [
      'v-prefixed bound',
      { miniapp: { engines: { mcode: 'v3.3.0' } }, expected: '3.3.0' },
    ],
    [
      'prerelease bound ranks below the release it precedes',
      {
        miniapp: { hostAccess: ['navigation.read'], engines: { mcode: '>=3.1.2-beta.1' } },
        expected: '3.1.11',
      },
    ],
    [
      'prerelease bound above the floor is kept',
      { miniapp: { engines: { mcode: '3.2.0-beta.1' } }, expected: '3.2.0-beta.1' },
    ],
    [
      'unparsable bound falls back to the engines floor',
      { miniapp: { engines: { mcode: 'not-a-version' } }, expected: '3.1.6' },
    ],
    [
      'everything at once resolves to the highest',
      {
        miniapp: {
          permissions: {},
          fileHandlers: [{ glob: '*.md' }],
          surface: { widget: {}, window: {} },
          hostAccess: ['navigation.read'],
          deviceAccess: ['camera'],
          toolAccess: ['call'],
        },
        plugin: { agents: ['review'] },
        expected: '3.1.20',
      },
    ],
  ];

  for (const [name, { miniapp, plugin, expected }] of cases) {
    it(`computes ${String(expected)} for ${name}`, () => {
      assert.equal(computeMinHostVersion(miniapp, plugin), expected);
    });
  }
});

/* ------------------------------------------------------------------------------------------- */
/* extractMarkdownSection                                                                        */
/* ------------------------------------------------------------------------------------------- */

const SECTION_MARKDOWN = String.raw`# Weekly Planner

## Overview

Plan your week.

## Data & access

Reads local task files only.

## Tested environment

- macOS 15
- Windows 11

### Nested detail

Ignored sub heading.

## Changelog

Nothing yet.

## 数据与权限

只读取本地任务文件。
`;

describe('extractMarkdownSection', () => {
  it('extracts a level-2 section and stops at the next heading', () => {
    assert.equal(
      extractMarkdownSection(SECTION_MARKDOWN, 'Data & access'),
      'Reads local task files only.',
    );
    assert.equal(
      extractMarkdownSection(SECTION_MARKDOWN, 'Tested environment'),
      '- macOS 15\n- Windows 11\n\n### Nested detail\n\nIgnored sub heading.',
    );
  });

  it('matches headings case-insensitively and ignores surrounding whitespace', () => {
    assert.equal(
      extractMarkdownSection(SECTION_MARKDOWN, 'data & ACCESS'),
      'Reads local task files only.',
    );
    assert.equal(
      extractMarkdownSection(SECTION_MARKDOWN, '  TESTED ENVIRONMENT  '),
      '- macOS 15\n- Windows 11\n\n### Nested detail\n\nIgnored sub heading.',
    );
  });

  it('extracts non-ASCII headings and trailing heading marks', () => {
    assert.equal(extractMarkdownSection(SECTION_MARKDOWN, '数据与权限'), '只读取本地任务文件。');
    assert.equal(
      extractMarkdownSection('## Data & access ##\n\nbody\n\n## Next\n', 'Data & access'),
      'body',
    );
  });

  it('runs to the end of the document when no heading follows', () => {
    assert.equal(extractMarkdownSection(SECTION_MARKDOWN, '数据与权限'), '只读取本地任务文件。');
    assert.equal(extractMarkdownSection('## Last\n\ntail text', 'Last'), 'tail text');
  });

  it('handles CRLF input', () => {
    assert.equal(extractMarkdownSection('## A\r\n\r\nbody\r\n\r\n## B\r\n', 'A'), 'body');
  });

  it('ignores level-2 headings inside fenced code blocks', () => {
    const fenced = [
      '## 数据与访问',
      '',
      '前文说明。',
      '',
      '```markdown',
      '## Fake heading inside fence',
      '```',
      '',
      '后文继续。',
      '',
      '## 已知限制',
      '',
      '其他内容。',
    ].join('\n');
    assert.equal(
      extractMarkdownSection(fenced, '数据与访问'),
      '前文说明。\n\n```markdown\n## Fake heading inside fence\n```\n\n后文继续。',
    );
    assert.equal(extractMarkdownSection(fenced, 'Fake heading inside fence'), null);
  });

  it('does not treat inline triple-backtick spans as unclosed fences and handles tilde fences', () => {
    const inlineAndTilde = [
      '## 数据与访问',
      '',
      '```inline```',
      '',
      '~~~text',
      '## Fake tilde heading',
      '~~~',
      '',
      '正常收尾。',
      '',
      '## 已知限制',
      '',
      '其他内容。',
    ].join('\n');
    assert.equal(
      extractMarkdownSection(inlineAndTilde, '数据与访问'),
      '```inline```\n\n~~~text\n## Fake tilde heading\n~~~\n\n正常收尾。',
    );
    assert.equal(extractMarkdownSection(inlineAndTilde, '已知限制'), '其他内容。');
    assert.equal(extractMarkdownSection(inlineAndTilde, 'Fake tilde heading'), null);
  });

  it('returns null when the section is absent or the input is unusable', () => {
    assert.equal(extractMarkdownSection(SECTION_MARKDOWN, 'Missing section'), null);
    assert.equal(extractMarkdownSection(SECTION_MARKDOWN, ''), null);
    assert.equal(extractMarkdownSection(SECTION_MARKDOWN, null), null);
    assert.equal(extractMarkdownSection(null, 'Data & access'), null);
    assert.equal(extractMarkdownSection('', 'Data & access'), null);
    assert.equal(extractMarkdownSection('### Data & access\n\nbody', 'Data & access'), null);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* createCatalogService                                                                          */
/* ------------------------------------------------------------------------------------------- */

const RAW_BASE = 'https://raw.example.test';
const REPO_BASE = `${RAW_BASE}/MiniMax-AI/MiniMax-Code-MiniApps/main`;
const PLUGIN_URL = `${REPO_BASE}/plugins/Alanhean/weekly-planner`;

const ICON_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const PLUGIN_README_ZH = String.raw`# 每周计划

## 功能

- 收集任务
- 拖拽排序

## 数据与权限

只读取本地任务文件。

## 已知限制

暂不支持多设备同步。
`;

const PLUGIN_README_EN = String.raw`# Weekly Planner

## Overview

Plan your week.

## Data & access

Reads local task files only.

## Tested environment

- macOS 15
- Windows 11

## Changelog

### 1.4.0

Nothing special.
`;

const PLUGIN_MANIFEST = {
  schemaVersion: 1,
  displayName: '每周计划',
  version: '1.4.0',
  description: '以周为单位的任务计划工具',
  author: 'Alan He',
  category: 'productivity',
  icon: 'icon.png',
  skills: ['skills/plan-week.md'],
  exampleQueries: ['帮我规划这周', '这周还有什么没做完'],
};

const MINIAPP_MANIFEST = {
  schemaVersion: 1,
  permissions: { device: ['notifications'], host: ['navigation.read'] },
  surface: { window: { width: 960 } },
  engines: { mcode: '>=3.1.16' },
};

function textResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/markdown' } });
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function bufferResponse(bytes, contentType = 'image/png', status = 200) {
  return new Response(bytes, { status, headers: { 'content-type': contentType } });
}

function notFoundResponse() {
  return new Response('not found', { status: 404 });
}

function defaultRoutes() {
  return new Map([
    [`${REPO_BASE}/README.zh-CN.md`, () => textResponse(ZH_CATALOG)],
    [`${REPO_BASE}/README.md`, () => textResponse(EN_CATALOG)],
    [`${PLUGIN_URL}/.minimax-plugin/plugin.json`, () => jsonResponse(PLUGIN_MANIFEST)],
    [`${PLUGIN_URL}/miniapp/miniapp.json`, () => jsonResponse(MINIAPP_MANIFEST)],
    [`${PLUGIN_URL}/README.zh-CN.md`, () => textResponse(PLUGIN_README_ZH)],
    [`${PLUGIN_URL}/README.md`, () => textResponse(PLUGIN_README_EN)],
    [`${PLUGIN_URL}/icon.png`, () => bufferResponse(ICON_BYTES)],
  ]);
}

/** Records every requested URL and answers from `routes` (404 for anything unlisted). */
function createRemote(routes = defaultRoutes()) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push(href);
    const handler = routes.get(href);
    return handler ? handler(options) : notFoundResponse();
  };
  return { fetchImpl, calls, routes };
}

function createConfigStoreStub() {
  return { loadSettings: async () => ({ rawBaseUrl: RAW_BASE }) };
}

async function setupService({ routes, serviceOptions = {} } = {}) {
  const dataDir = await makeTempDir();
  const remote = createRemote(routes);
  const service = createCatalogService({
    dataDir,
    configStore: createConfigStoreStub(),
    logger: SILENT_LOGGER,
    fetchImpl: remote.fetchImpl,
    ...serviceOptions,
  });
  return { dataDir, remote, service };
}

function offlineService(dataDir) {
  return createCatalogService({
    dataDir,
    configStore: createConfigStoreStub(),
    logger: SILENT_LOGGER,
    fetchImpl: async () => {
      throw new Error('network unreachable');
    },
  });
}

describe('createCatalogService', () => {
  it('requires a data directory', () => {
    assert.throws(() => createCatalogService({}), (error) => {
      assert.equal(error.name, 'AppError');
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.equal(error.status, 500);
      return true;
    });
  });

  it('returns an explicit cache-only miss with zero network requests', async () => {
    const { service, remote } = await setupService();
    const result = await service.getCatalog({ cacheOnly: true, refresh: true });
    assert.deepEqual(result, {
      items: [], sourceRevision: result.sourceRevision, snapshotRevision: null, lastSyncAt: null,
      fromCache: true, staleWarning: null, cacheMiss: true,
    });
    assert.equal(typeof result.sourceRevision, 'string');
    assert.deepEqual(remote.calls, []);
  });

  it('shares cold work until its final subscriber cancels, then starts a fresh request', { timeout: 2000 }, async () => {
    const { service, remote } = await setupService();
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: released, resolve: release } = Promise.withResolvers();
    const url = `${REPO_BASE}/README.md`;
    remote.routes.set(url, ({ signal }) => {
      start(signal);
      return released.then(() => textResponse(EN_CATALOG));
    });
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = assert.rejects(service.getCatalog({ signal: firstController.signal }), { name: 'AbortError' });
    const second = assert.rejects(service.getCatalog({ signal: secondController.signal }), { name: 'AbortError' });
    try {
      const transport = await started;
      await setImmediate();
      firstController.abort();
      await first;
      assert.equal(transport.aborted, false);
      assert.equal(remote.calls.filter((call) => call === url).length, 1);
      secondController.abort();
      await second;
      assert.equal(transport.aborted, true);
      remote.routes.set(url, () => textResponse(EN_CATALOG));
      const next = await service.getCatalog();
      assert.equal(next.fromCache, false);
      assert.equal(remote.calls.filter((call) => call === url).length, 2);
    } finally {
      release();
    }
  });

  it('replaces a shared pending refresh and prevents its late write even when upstream ignores abort', { timeout: 2000 }, async () => {
    const { service, remote, dataDir } = await setupService();
    const current = await service.getCatalog();
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: gate, resolve: release } = Promise.withResolvers();
    const url = `${REPO_BASE}/README.md`;
    remote.routes.set(url, ({ signal }) => {
      start(signal);
      return gate.then(() => textResponse(EN_CATALOG));
    });
    const old = assert.rejects(service.getCatalog({ refresh: true }), { code: 'STALE_CATALOG', status: 409 });
    const transport = await started;
    try {
      const cached = await service.getCatalog({ cacheOnly: true });
      assert.equal(cached.snapshotRevision, current.snapshotRevision);
      remote.routes.set(url, () => textResponse(EN_CATALOG));
      remote.routes.set(`${PLUGIN_URL}/.minimax-plugin/plugin.json`, () => jsonResponse({ ...PLUGIN_MANIFEST, version: '2.0.0' }));
      const replacement = await service.getCatalog({ refresh: true });
      assert.notEqual(replacement.snapshotRevision, current.snapshotRevision);
      assert.equal(replacement.sourceRevision, current.sourceRevision);
      assert.equal(replacement.items[0].version, '2.0.0');
      assert.equal(transport.aborted, true);
      await old;
      release();
      await setImmediate();
      const diskCache = JSON.parse(await readFile(path.join(dataDir, 'cache', 'catalog.json'), 'utf8'));
      assert.equal(diskCache.snapshotRevision, replacement.snapshotRevision);
      assert.equal(diskCache.items[0].version, '2.0.0');
    } finally {
      release();
    }
  });

  it('serves cached detail and icons while catalog refresh is pending', { timeout: 2000 }, async () => {
    const { service, remote } = await setupService();
    const catalog = await service.getCatalog();
    const options = { sourceRevision: catalog.sourceRevision, snapshotRevision: catalog.snapshotRevision };
    const detailOnly = await service.getPluginDetail('weekly-planner', { ...options, cacheOnly: true });
    assert.equal(detailOnly.readmeLoaded, false);
    assert.equal(detailOnly.item.version, '1.4.0');
    const detail = await service.getPluginDetail('weekly-planner', options);
    await service.getPluginIcon('weekly-planner', options);
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: gate, resolve: release } = Promise.withResolvers();
    remote.routes.set(`${REPO_BASE}/README.md`, () => {
      start();
      return gate.then(() => textResponse(EN_CATALOG));
    });
    const pending = service.getCatalog({ refresh: true });
    try {
      await started;
      const calls = remote.calls.length;
      assert.deepEqual(await service.getPluginDetail('weekly-planner', options), detail);
      assert.deepEqual((await service.getPluginIcon('weekly-planner', options)).buffer, ICON_BYTES);
      assert.equal(remote.calls.length, calls);
    } finally {
      release();
      await pending;
    }
  });

  it('cancels obsolete detail and refetches same-path same-version icons after refresh', { timeout: 2000 }, async () => {
    const { service, remote } = await setupService();
    const catalog = await service.getCatalog();
    const initial = { sourceRevision: catalog.sourceRevision, snapshotRevision: catalog.snapshotRevision };
    await service.getPluginIcon('weekly-planner', initial);
    const { promise: started, resolve: start } = Promise.withResolvers();
    const { promise: gate, resolve: release } = Promise.withResolvers();
    const readmeUrl = `${PLUGIN_URL}/README.md`;
    remote.routes.set(readmeUrl, () => {
      start();
      return gate.then(() => textResponse('old text'));
    });
    const old = assert.rejects(service.getPluginDetail('weekly-planner', initial), { code: 'STALE_CATALOG' });
    try {
      await started;
      remote.routes.set(readmeUrl, () => textResponse('new text'));
      remote.routes.set(`${PLUGIN_URL}/icon.png`, () => bufferResponse('new icon'));
      const next = await service.getCatalog({ refresh: true });
      const options = { sourceRevision: next.sourceRevision, snapshotRevision: next.snapshotRevision };
      await old;
      assert.equal((await service.getPluginDetail('weekly-planner', options)).readme.en, 'new text');
      assert.equal((await service.getPluginIcon('weekly-planner', options)).buffer.toString(), 'new icon');
      await assert.rejects(service.getPluginIcon('weekly-planner', initial), { code: 'STALE_CATALOG' });
    } finally {
      release();
    }
  });

  it('does not let an A → B → A settings change revive an earlier reference', async () => {
    const coordination = createCoordination();
    const { service } = await setupService({ serviceOptions: { coordination } });
    const old = await service.getCatalog();
    coordination.invalidateSource();
    coordination.invalidateSource();
    await assert.rejects(service.getPluginDetail('weekly-planner', {
      sourceRevision: old.sourceRevision, snapshotRevision: old.snapshotRevision,
    }), { code: 'SOURCE_CHANGED', status: 409 });
    const current = await service.getCatalog({ cacheOnly: true });
    assert.notEqual(current.sourceRevision, old.sourceRevision);
    assert.equal(current.snapshotRevision, old.snapshotRevision);
  });

  it('cold sync fetches both READMEs plus every manifest and writes the cache', async () => {
    const { dataDir, remote, service } = await setupService();

    const catalog = await service.getCatalog();

    assert.equal(catalog.fromCache, false);
    assert.equal(typeof catalog.lastSyncAt, 'string');
    assert.ok(Number.isFinite(Date.parse(catalog.lastSyncAt)));
    assert.deepEqual(
      catalog.items.map((item) => item.pluginId),
      ['weekly-planner', 'focus-timer', 'note-helper', 'zh-only-plugin', 'en-only-plugin'],
    );

    assert.ok(remote.calls.includes(`${REPO_BASE}/README.zh-CN.md`));
    assert.ok(remote.calls.includes(`${REPO_BASE}/README.md`));
    assert.ok(remote.calls.includes(`${PLUGIN_URL}/.minimax-plugin/plugin.json`));
    assert.ok(remote.calls.includes(`${PLUGIN_URL}/miniapp/miniapp.json`));

    const cachePath = path.join(dataDir, 'cache', 'catalog.json');
    assert.ok(existsSync(cachePath));
    const cached = JSON.parse(await readFile(cachePath, 'utf8'));
    assert.equal(cached.items.length, 5);
    assert.equal(cached.lastSyncAt, catalog.lastSyncAt);

    const planner = catalog.items[0];
    assert.equal(planner.displayName, '每周计划');
    assert.equal(planner.version, '1.4.0');
    assert.equal(planner.iconPath, 'icon.png');
    assert.equal(planner.minHostVersion, null);
    assert.equal(planner.permissionsProof, 'branch');
    assert.equal(planner.hasPermissions, true);
    assert.equal(planner.authorDisplay, 'Alan He');
    assert.equal(planner.capabilities.skillsCount, 1);
    assert.equal(planner.exampleQueries.length, 2);
    assert.deepEqual(
      planner.permissions.map((entry) => [entry.id, entry.risk]),
      [
        ['device:notifications', 'medium'],
        ['host:navigation.read', 'low'],
      ],
    );

    const missing = catalog.items.find((item) => item.pluginId === 'focus-timer');
    assert.equal(missing.manifest, null);
    assert.equal(missing.iconPath, null);
    assert.equal(missing.version, null);
    assert.equal(missing.zhReadme, 'README_ZH.md');
  });

  it('keeps detail pinned to the catalog snapshot until refresh publishes a replacement', async () => {
    const routes = defaultRoutes();
    const manifestUrl = `${PLUGIN_URL}/miniapp/miniapp.json`;
    routes.delete(manifestUrl);
    const { service } = await setupService({ routes });
    const catalog = await service.getCatalog();
    assert.equal(catalog.items[0].miniappManifest, null);
    routes.set(manifestUrl, () => jsonResponse(MINIAPP_MANIFEST));

    const pinnedDetail = await service.getPluginDetail('weekly-planner', {
      sourceRevision: catalog.sourceRevision, snapshotRevision: catalog.snapshotRevision,
    });
    assert.equal(pinnedDetail.item.permissionsKnown, false);
    assert.equal(pinnedDetail.snapshotRevision, catalog.snapshotRevision);

    const refreshed = await service.getCatalog({ refresh: true });
    const detail = await service.getPluginDetail('weekly-planner', {
      sourceRevision: refreshed.sourceRevision, snapshotRevision: refreshed.snapshotRevision,
    });
    assert.ok(detail.miniappManifest);
    assert.deepEqual(detail.permissions.map((permission) => permission.id), [
      'device:notifications', 'host:navigation.read',
    ]);
    assert.equal(detail.item.permissionsKnown, true);
    assert.equal(detail.item.permissionsProof, 'branch');
    assert.deepEqual(detail.item.permissions, detail.permissions);
    await assert.rejects(service.getPluginDetail('weekly-planner', {
      sourceRevision: catalog.sourceRevision, snapshotRevision: catalog.snapshotRevision,
    }), { code: 'STALE_CATALOG' });
  });

  it('does not interpret a JSON error page as a manifest with zero permissions', async () => {
    const { service, remote } = await setupService();
    remote.routes.set(`${PLUGIN_URL}/miniapp/miniapp.json`, () => jsonResponse({ error: 'unavailable' }));
    assert.equal((await service.getCatalog()).items[0].permissionsKnown, false);
    assert.equal((await service.getPluginDetail('weekly-planner')).item.permissionsKnown, false);
  });

  it('keeps permissions unknown when the Mini App manifest uses a future schema', async () => {
    const { service, remote } = await setupService();
    remote.routes.set(`${PLUGIN_URL}/miniapp/miniapp.json`, () => jsonResponse({ schemaVersion: 2 }));
    const item = (await service.getCatalog()).items[0];
    assert.equal(item.version, '1.4.0');
    assert.equal(item.permissionsKnown, false);
    assert.equal(item.permissionsProof, 'unknown');
    assert.equal(item.stale, true);
  });

  it('retains a failed item timestamp, and independently attributes new branch permissions', async () => {
    const { service, remote } = await setupService();
    const pluginUrl = `${PLUGIN_URL}/.minimax-plugin/plugin.json`;
    const miniappUrl = `${PLUGIN_URL}/miniapp/miniapp.json`;
    const cameraManifest = { ...MINIAPP_MANIFEST, permissions: { device: ['camera'] } };
    const unavailable = () => textResponse('', 503);
    const original = (await service.getCatalog()).items[0];
    assert.ok(original.fetchedAt);
    assert.equal(original.stale, false);

    remote.routes.set(pluginUrl, unavailable);
    remote.routes.set(miniappUrl, unavailable);
    const partial = await service.getCatalog({ refresh: true });
    assert.equal(partial.staleWarning, 'partial_manifest_fetch');
    assert.deepEqual(partial.items[0], { ...original, stale: true });

    remote.routes.set(miniappUrl, () => jsonResponse(cameraManifest));
    const branchOnly = (await service.getCatalog({ refresh: true })).items[0];
    assert.equal(branchOnly.version, original.version);
    assert.equal(branchOnly.fetchedAt, original.fetchedAt);
    assert.equal(branchOnly.stale, true);
    assert.equal(branchOnly.permissionsProof, 'branch');
    assert.deepEqual(branchOnly.permissions.map(({ id }) => id), ['device:camera']);
    assert.equal(branchOnly.minHostVersion, null);

    remote.routes.set(pluginUrl, () => jsonResponse({ ...PLUGIN_MANIFEST, version: '2.0.0' }));
    remote.routes.set(miniappUrl, unavailable);
    const pluginOnly = (await service.getCatalog({ refresh: true })).items[0];
    assert.equal(pluginOnly.version, '2.0.0');
    assert.equal(pluginOnly.permissionsProof, 'unknown');
    assert.equal(pluginOnly.permissionsKnown, false);
    assert.equal(pluginOnly.stale, true);
    assert.equal(pluginOnly.fetchedAt, original.fetchedAt);

    remote.routes.set(pluginUrl, () => jsonResponse({ ...PLUGIN_MANIFEST, version: undefined }));
    remote.routes.set(miniappUrl, () => jsonResponse(cameraManifest));
    const absentVersion = (await service.getCatalog({ refresh: true })).items[0];
    assert.equal(absentVersion.version, null);
    assert.equal(absentVersion.versionKnown, false);
    assert.equal(absentVersion.permissionsProof, 'branch');
  });

  it('does not carry forward manifest metadata when a plugin moves repositories', async () => {
    const { service, remote } = await setupService();
    const first = (await service.getCatalog()).items[0];
    assert.equal(first.version, '1.4.0');
    assert.equal(first.permissionsKnown, true);

    for (const [file, body] of [['README.md', EN_CATALOG], ['README.zh-CN.md', ZH_CATALOG]]) {
      remote.routes.set(`${REPO_BASE}/${file}`, () =>
        textResponse(body.replaceAll('plugins/Alanhean/weekly-planner', 'plugins/other/weekly-planner')));
    }
    const moved = (await service.getCatalog({ refresh: true })).items[0];
    assert.equal(moved.repoPath, 'plugins/other/weekly-planner');
    assert.equal(moved.version, null);
    assert.equal(moved.iconPath, null);
    assert.equal(moved.manifest, null);
    assert.equal(moved.permissionsKnown, false);
  });

  it('does not promote permissions already stored by the old cache schema', async () => {
    const { dataDir, service } = await setupService();
    const live = await service.getCatalog();
    const cachePath = path.join(dataDir, 'cache', 'catalog.json');
    const oldCache = JSON.parse(await readFile(cachePath, 'utf8'));
    delete oldCache.schemaVersion;
    await writeFile(cachePath, JSON.stringify(oldCache), 'utf8');

    const offline = await offlineService(dataDir).getCatalog();
    assert.equal(offline.fromCache, true);
    assert.equal(offline.staleWarning, 'remote_fetch_failed');
    assert.equal(offline.lastSyncAt, oldCache.lastSyncAt);
    assert.equal(offline.items[0].version, live.items[0].version);
    assert.equal(offline.items[0].permissionsKnown, false);
    assert.equal(offline.items[0].miniappManifest, null);
    assert.deepEqual(offline.items[0].permissions, []);

    const online = await createCatalogService({
      dataDir, configStore: createConfigStoreStub(), fetchImpl: createRemote().fetchImpl,
    }).getCatalog();
    assert.equal(online.fromCache, false);
    assert.deepEqual(online.items[0].permissions, live.items[0].permissions);
  });

  it('derives a package floor only when both manifests are read at the same commit', async () => {
    const commit = '02fd'.repeat(10);
    const commitBase = `${DEFAULT_RAW_BASE}/MiniMax-AI/MiniMax-Code-MiniApps/${commit}`;
    const routes = new Map([...defaultRoutes()].map(([url, handler]) => [url.replace(REPO_BASE, commitBase), handler]));
    routes.set('https://api.github.com/repos/MiniMax-AI/MiniMax-Code-MiniApps/commits/main', () => jsonResponse({ sha: commit }));
    const { service, remote } = await setupService({
      routes,
      serviceOptions: { configStore: { loadSettings: async () => ({ rawBaseUrl: DEFAULT_RAW_BASE }) } },
    });
    const catalog = await service.getCatalog();
    const detail = await service.getPluginDetail('weekly-planner');
    assert.equal(catalog.items[0].permissionsProof, 'commit');
    assert.equal(detail.item.permissionsProof, 'commit');
    assert.equal(detail.minHostVersion, '3.1.20');
    assert.equal(detail.item.minHostVersionKnown, true);
    assert.ok(remote.calls.filter((url) => url.startsWith(DEFAULT_RAW_BASE)).every((url) => url.startsWith(commitBase)));
  });

  it('falls back to unverified branch metadata when the pinned files are unavailable', async () => {
    const base = `${DEFAULT_RAW_BASE}/MiniMax-AI/MiniMax-Code-MiniApps/main`;
    const routes = new Map([...defaultRoutes()].map(([url, handler]) => [url.replace(REPO_BASE, base), handler]));
    const commit = 'a'.repeat(40);
    routes.set('https://api.github.com/repos/MiniMax-AI/MiniMax-Code-MiniApps/commits/main', () => jsonResponse({ sha: commit }));
    const { service, remote } = await setupService({
      routes,
      serviceOptions: { configStore: { loadSettings: async () => ({ rawBaseUrl: DEFAULT_RAW_BASE }) } },
    });
    const catalog = await service.getCatalog();
    assert.ok(remote.calls.includes(base.replace('main', commit) + '/README.md'));
    assert.equal(catalog.items[0].permissionsProof, 'branch');
    assert.equal(catalog.items[0].minHostVersion, null);
  });

  it('refreshes a new source independently and rejects old source cache writes', { timeout: 2_000 }, async () => {
    const dataDir = await makeTempDir();
    const nextRawBase = 'https://next-raw.example.test';
    let rawBaseUrl = RAW_BASE;
    let releaseOld;
    const oldGate = new Promise((resolve) => { releaseOld = resolve; });
    let startOld;
    const oldStarted = new Promise((resolve) => { startOld = resolve; });
    const routes = defaultRoutes();
    for (const [url, route] of defaultRoutes()) {
      routes.set(url.replace(RAW_BASE, nextRawBase), route);
    }
    routes.set(`${REPO_BASE}/README.md`, () => {
      startOld();
      return oldGate.then(() => textResponse(EN_CATALOG.replaceAll('weekly-planner', 'old-only')));
    });
    routes.set(`${REPO_BASE}/README.zh-CN.md`, () => textResponse(ZH_CATALOG.replaceAll('weekly-planner', 'old-only')));

    const service = createCatalogService({
      dataDir,
      configStore: { loadSettings: async () => ({ rawBaseUrl }) },
      logger: SILENT_LOGGER,
      fetchImpl: createRemote(routes).fetchImpl,
    });
    const old = assert.rejects(service.getCatalog({ refresh: true }), { code: 'SOURCE_CHANGED', status: 409 });
    try {
      await oldStarted;
      rawBaseUrl = nextRawBase;
      const next = await service.getCatalog({ refresh: true });
      assert.ok(next.items.some(({ pluginId }) => pluginId === 'weekly-planner'));
      assert.ok(!next.items.some(({ pluginId }) => pluginId === 'old-only'));
    } finally {
      releaseOld();
    }

    await old;
    const warm = await service.getCatalog();
    assert.equal(warm.fromCache, true);
    assert.ok(warm.items.some(({ pluginId }) => pluginId === 'weekly-planner'));
    assert.ok(!warm.items.some(({ pluginId }) => pluginId === 'old-only'));
  });

  it('serves a warm cache within the TTL without touching the network', async () => {
    const { dataDir, remote, service } = await setupService();
    const cold = await service.getCatalog();
    assert.equal(cold.fromCache, false);
    const callsAfterCold = remote.calls.length;

    const warm = await service.getCatalog();
    assert.equal(warm.fromCache, true);
    assert.equal(warm.lastSyncAt, cold.lastSyncAt);
    assert.equal(warm.items.length, cold.items.length);
    assert.equal(remote.calls.length, callsAfterCold);

    const isolated = offlineService(dataDir);
    const warmWithoutFetch = await isolated.getCatalog();
    assert.equal(warmWithoutFetch.fromCache, true);
    assert.equal(warmWithoutFetch.items.length, cold.items.length);
    assert.equal(warmWithoutFetch.staleWarning, 'partial_manifest_fetch');
  });

  it('bypasses the cache when refresh is requested', async () => {
    const { remote, service } = await setupService();
    await service.getCatalog();
    const callsAfterCold = remote.calls.length;

    const refreshed = await service.getCatalog({ refresh: true });
    assert.equal(refreshed.fromCache, false);
    assert.ok(remote.calls.length > callsAfterCold);
    assert.equal(refreshed.items.length, 5);
  });

  it('re-syncs when the cached catalog is older than the TTL', async () => {
    const { dataDir, remote, service } = await setupService();
    await service.getCatalog();

    const cachePath = path.join(dataDir, 'cache', 'catalog.json');
    const cached = JSON.parse(await readFile(cachePath, 'utf8'));
    cached.lastSyncAt = new Date(Date.now() - CACHE_TTL_MS - 60_000).toISOString();
    await writeFile(cachePath, `${JSON.stringify(cached, null, 2)}\n`, 'utf8');

    const callsBefore = remote.calls.length;
    const restarted = createCatalogService({
      dataDir, configStore: createConfigStoreStub(), fetchImpl: remote.fetchImpl,
    });
    const cachedOnly = await restarted.getCatalog({ cacheOnly: true });
    assert.equal(cachedOnly.staleWarning, 'cache_expired');
    assert.equal(remote.calls.length, callsBefore);
    const catalog = await restarted.getCatalog();
    assert.equal(catalog.fromCache, false);
    assert.ok(remote.calls.length > callsBefore);
  });

  it('falls back to the stale cache when the remote fetch fails', async () => {
    const { dataDir, service } = await setupService();
    const cold = await service.getCatalog();
    assert.ok(cold.items.length > 0);

    const cachePath = path.join(dataDir, 'cache', 'catalog.json');
    const cached = JSON.parse(await readFile(cachePath, 'utf8'));
    cached.lastSyncAt = new Date(Date.now() - CACHE_TTL_MS - 60_000).toISOString();
    await writeFile(cachePath, `${JSON.stringify(cached, null, 2)}\n`, 'utf8');

    const stale = await offlineService(dataDir).getCatalog();
    assert.equal(stale.fromCache, true);
    assert.equal(stale.staleWarning, 'remote_fetch_failed');
    assert.equal(stale.lastSyncAt, cached.lastSyncAt);
    assert.equal(stale.items.length, cold.items.length);
  });

  for (const [file, body] of [['README.md', EN_CATALOG], ['README.zh-CN.md', ZH_CATALOG]]) {
    it(`preserves the complete cache when ${file} alone fails`, async () => {
      const { dataDir, remote, service } = await setupService();
      const complete = await service.getCatalog();
      const cachePath = path.join(dataDir, 'cache', 'catalog.json');
      const before = await readFile(cachePath, 'utf8');
      const url = `${REPO_BASE}/${file}`;
      remote.routes.set(url, () => textResponse('', 503));

      const stale = await service.getCatalog({ refresh: true });
      assert.equal(stale.fromCache, true);
      assert.equal(stale.staleWarning, 'remote_fetch_failed');
      assert.equal((await service.getCatalog({ cacheOnly: true })).staleWarning, 'remote_fetch_failed');
      assert.equal(stale.lastSyncAt, complete.lastSyncAt);
      assert.deepEqual(stale.items, complete.items);
      assert.equal(await readFile(cachePath, 'utf8'), before);

      remote.routes.set(url, () => textResponse(body));
      assert.equal((await service.getCatalog({ refresh: true })).fromCache, false);
    });
  }

  it('preserves the cache when either catalog README returns an invalid HTTP 200 payload', async () => {
    const { dataDir, remote, service } = await setupService();
    const complete = await service.getCatalog();
    const cachePath = path.join(dataDir, 'cache', 'catalog.json');
    const before = await readFile(cachePath, 'utf8');
    const cases = [
      ['README.md', EN_CATALOG, () => new Response('<!doctype html><h1>Mirror unavailable</h1>', {
        headers: { 'content-type': 'text/html' },
      })],
      ['README.zh-CN.md', ZH_CATALOG, () => textResponse(ZH_CATALOG.replace(endMarker(), ''))],
      ['README.md', EN_CATALOG, () => textResponse(EN_CATALOG.replace('| --- | --- | --- |', '| --- | --- |'))],
      ['README.zh-CN.md', ZH_CATALOG, () => textResponse(ZH_CATALOG.replaceAll(/^\| \[.+\n/gm, '| No valid link | Text | Author |\n'))],
    ];
    for (const [file, body, invalidResponse] of cases) {
      const url = `${REPO_BASE}/${file}`;
      remote.routes.set(url, invalidResponse);

      const stale = await service.getCatalog({ refresh: true });
      assert.equal(stale.fromCache, true);
      assert.equal(stale.staleWarning, 'remote_fetch_failed');
      assert.equal(stale.lastSyncAt, complete.lastSyncAt);
      assert.deepEqual(stale.items, complete.items);
      assert.equal(await readFile(cachePath, 'utf8'), before);

      remote.routes.set(url, () => textResponse(body));
    }
  });

  it('allows an explicit empty table in each language to replace a populated catalog', async () => {
    const { service, remote } = await setupService();
    assert.ok((await service.getCatalog()).items.length > 0);
    for (const [file, body] of [['README.md', EN_CATALOG], ['README.zh-CN.md', ZH_CATALOG]]) {
      remote.routes.set(`${REPO_BASE}/${file}`, () => textResponse(body.replaceAll(/^\| \[.+\n/gm, '')));
    }
    const empty = await service.getCatalog({ refresh: true });
    assert.equal(empty.fromCache, false);
    assert.deepEqual(empty.items, []);
    assert.deepEqual((await service.getCatalog()).items, []);
  });

  it('does not publish or cache a partial cold catalog and allows a retry', async () => {
    const { dataDir, remote, service } = await setupService();
    const url = `${REPO_BASE}/README.md`;
    remote.routes.delete(url);
    await assert.rejects(service.getCatalog(), { code: 'DOWNLOAD_FAILED', status: 502 });
    assert.equal(existsSync(path.join(dataDir, 'cache', 'catalog.json')), false);

    remote.routes.set(url, () => textResponse(''));
    await assert.rejects(service.getCatalog(), { code: 'DOWNLOAD_FAILED', status: 502 });
    assert.equal(existsSync(path.join(dataDir, 'cache', 'catalog.json')), false);

    remote.routes.set(url, () => textResponse(EN_CATALOG.replaceAll(/^\| \[.+\n/gm, '')));
    const recovered = await service.getCatalog({ refresh: true });
    assert.equal(recovered.fromCache, false);
    assert.ok(recovered.items.length > 0);
  });

  it('throws DOWNLOAD_FAILED when the remote fails and no cache exists', async () => {
    const dataDir = await makeTempDir();
    await assert.rejects(offlineService(dataDir).getCatalog(), (error) => {
      assert.equal(error.name, 'AppError');
      assert.equal(error.code, 'DOWNLOAD_FAILED');
      assert.equal(error.status, 502);
      return true;
    });

    const { service } = await setupService({ routes: new Map() });
    await assert.rejects(service.getCatalog(), (error) => {
      assert.equal(error.code, 'DOWNLOAD_FAILED');
      assert.equal(error.status, 502);
      return true;
    });
  });

  it('README failure keeps the other language usable and retries only the failed download', async () => {
    const { service, remote } = await setupService();
    await service.getCatalog();
    const url = `${PLUGIN_URL}/README.md`;
    remote.routes.set(url, () => textResponse('temporary failure', 502));
    const partial = await service.getPluginDetail('weekly-planner');
    assert.equal(partial.readmeLoaded, false);
    assert.equal(partial.readme.zh, PLUGIN_README_ZH);
    assert.equal(partial.readme.en, null);
    const before = remote.calls.length;
    assert.deepEqual(await service.getPluginDetail('weekly-planner', { cacheOnly: true }), partial);
    assert.equal(remote.calls.length, before);
    remote.routes.set(url, () => textResponse(PLUGIN_README_EN));
    const recovered = await service.getPluginDetail('weekly-planner');
    assert.equal(recovered.readmeLoaded, true);
    assert.equal(recovered.readme.en, PLUGIN_README_EN);
    assert.equal(recovered.readme.zh, PLUGIN_README_ZH);
    assert.deepEqual(await service.getPluginDetail('weekly-planner'), recovered);
    assert.deepEqual(remote.calls.slice(before), [url]);
  });

  it('README retrieval stays retryable after two failures, including a timeout', async () => {
    const { service, remote } = await setupService();
    await service.getCatalog();
    remote.routes.set(`${PLUGIN_URL}/README.md`, () => textResponse('down', 503));
    remote.routes.set(`${PLUGIN_URL}/README.zh-CN.md`, () => { throw new DOMException('timeout', 'TimeoutError'); });
    const failed = await service.getPluginDetail('weekly-planner');
    assert.equal(failed.readmeLoaded, false);
    assert.equal(failed.readme.zh, null);
    assert.equal(failed.readme.en, null);
    remote.routes.set(`${PLUGIN_URL}/README.md`, () => textResponse(PLUGIN_README_EN));
    remote.routes.set(`${PLUGIN_URL}/README.zh-CN.md`, () => textResponse(PLUGIN_README_ZH));
    assert.equal((await service.getPluginDetail('weekly-planner')).readmeLoaded, true);
  });

  it('README absence confirmed by 404 is a completed lookup', async () => {
    const { service, remote } = await setupService();
    await service.getCatalog();
    remote.routes.delete(`${PLUGIN_URL}/README.zh-CN.md`);
    const detail = await service.getPluginDetail('weekly-planner');
    assert.equal(detail.readmeLoaded, true);
    assert.equal(detail.readme.zh, null);
    assert.equal(detail.readme.en, PLUGIN_README_EN);
    const before = remote.calls.length;
    assert.deepEqual(await service.getPluginDetail('weekly-planner'), detail);
    assert.equal(remote.calls.length, before);
  });

  it('getPluginDetail extracts both READMEs and the data/tested sections', async () => {
    const { service } = await setupService();
    await service.getCatalog();

    const detail = await service.getPluginDetail('weekly-planner');

    assert.equal(detail.item.pluginId, 'weekly-planner');
    assert.equal(detail.manifest.version, '1.4.0');
    assert.equal(detail.miniappManifest.schemaVersion, 1);
    assert.equal(detail.minHostVersion, null);
    assert.deepEqual(detail.capabilities.skills, ['skills/plan-week.md']);
    assert.deepEqual(detail.capabilities.mcpServers, []);

    assert.equal(detail.readme.zh, PLUGIN_README_ZH);
    assert.equal(detail.readme.en, PLUGIN_README_EN);
    assert.equal(detail.readme.dataAndAccessSection, '只读取本地任务文件。');
    assert.equal(detail.readme.testedEnvSection, '- macOS 15\n- Windows 11');
    assert.deepEqual(detail.readme.sections, {
      zh: { dataAndAccess: '只读取本地任务文件。', testedEnv: null },
      en: { dataAndAccess: 'Reads local task files only.', testedEnv: '- macOS 15\n- Windows 11' },
    });

    assert.deepEqual(
      detail.permissions.map((entry) => entry.id),
      ['device:notifications', 'host:navigation.read'],
    );
  });

  it('getPluginDetail matches 数据与访问 / 测试环境 headings and exposes per-language sections', async () => {
    const zhReadme = [
      '# 抖音直播控制台',
      '',
      '## 测试环境',
      '',
      '- Windows 11（x64）',
      '',
      '## 数据与访问',
      '',
      '### 文件',
      '',
      '仅写入插件数据目录。',
    ].join('\n');
    const enReadme = [
      '# Douyin Live Control',
      '',
      '## Tested environment',
      '',
      '- Windows 11 (x64)',
      '',
      '## Data & access',
      '',
      '### Files',
      '',
      'Writes to plugin data directory only.',
    ].join('\n');

    const routes = defaultRoutes();
    routes.set(`${PLUGIN_URL}/README.zh-CN.md`, () => textResponse(zhReadme));
    routes.set(`${PLUGIN_URL}/README.md`, () => textResponse(enReadme));
    const { service } = await setupService({ routes });
    await service.getCatalog();

    const detail = await service.getPluginDetail('weekly-planner');
    assert.equal(detail.readme.dataAndAccessSection, '### 文件\n\n仅写入插件数据目录。');
    assert.equal(detail.readme.testedEnvSection, '- Windows 11（x64）');
    assert.deepEqual(detail.readme.sections, {
      zh: {
        dataAndAccess: '### 文件\n\n仅写入插件数据目录。',
        testedEnv: '- Windows 11（x64）',
      },
      en: {
        dataAndAccess: '### Files\n\nWrites to plugin data directory only.',
        testedEnv: '- Windows 11 (x64)',
      },
    });
  });

  it('getPluginDetail matches English plural Tested environments and Data and access headings', async () => {
    const enReadme = [
      '# Demo App',
      '',
      '## Tested environments',
      '',
      '- macOS 15',
      '',
      '## Data and access',
      '',
      'Local only.',
    ].join('\n');

    const routes = defaultRoutes();
    routes.set(`${PLUGIN_URL}/README.zh-CN.md`, () => textResponse('', { status: 404 }));
    routes.set(`${PLUGIN_URL}/README.md`, () => textResponse(enReadme));
    const { service } = await setupService({ routes });
    await service.getCatalog();

    const detail = await service.getPluginDetail('weekly-planner');
    assert.equal(detail.readme.dataAndAccessSection, 'Local only.');
    assert.equal(detail.readme.testedEnvSection, '- macOS 15');
    assert.deepEqual(detail.readme.sections, {
      zh: { dataAndAccess: null, testedEnv: null },
      en: { dataAndAccess: 'Local only.', testedEnv: '- macOS 15' },
    });
  });

  it('getPluginDetail rejects unknown ids and ungated plugin ids', async () => {
    const { service } = await setupService();
    await service.getCatalog();

    await assert.rejects(service.getPluginDetail('does-not-exist'), (error) => {
      assert.equal(error.code, 'PLUGIN_NOT_FOUND');
      assert.equal(error.status, 404);
      return true;
    });

    await assert.rejects(service.getPluginDetail('../etc'), (error) => {
      assert.equal(error.code, 'INVALID_PLUGIN_ID');
      assert.equal(error.status, 400);
      return true;
    });
  });

  it('getPluginIcon downloads once, then serves the disk cache', async () => {
    const { dataDir, remote, service } = await setupService();
    await service.getCatalog();

    const iconsDir = path.join(dataDir, 'cache', 'icons');
    await mkdir(iconsDir, { recursive: true });
    await writeFile(path.join(iconsDir, 'weekly-planner.png'), Buffer.from('unattributed legacy icon'));

    const iconUrl = `${PLUGIN_URL}/icon.png`;
    const iconCalls = () => remote.calls.filter((url) => url === iconUrl).length;

    const first = await service.getPluginIcon('weekly-planner');
    assert.ok(first);
    assert.equal(first.contentType, 'image/png');
    assert.deepEqual(first.buffer, ICON_BYTES);
    assert.equal(iconCalls(), 1);

    const cacheFiles = (await readdir(iconsDir)).filter((file) => file !== 'weekly-planner.png');
    assert.equal(cacheFiles.length, 1);
    assert.deepEqual(await readFile(path.join(iconsDir, cacheFiles[0])), ICON_BYTES);

    const second = await service.getPluginIcon('weekly-planner');
    assert.equal(second.contentType, 'image/png');
    assert.deepEqual(second.buffer, ICON_BYTES);
    assert.equal(iconCalls(), 1, 'the second read must not hit the network');

    const fresh = await offlineService(dataDir);
    const fromDisk = await fresh.getPluginIcon('weekly-planner');
    assert.deepEqual(fromDisk.buffer, ICON_BYTES);
  });

  it('keys cached icons by source, repository path, icon path and package version', async () => {
    let rawBaseUrl = RAW_BASE;
    const { service, remote } = await setupService({
      serviceOptions: { configStore: { loadSettings: async () => ({ rawBaseUrl }) } },
    });
    assert.deepEqual((await service.getPluginIcon('weekly-planner')).buffer, ICON_BYTES);

    const manifestUrl = `${PLUGIN_URL}/.minimax-plugin/plugin.json`;
    const readIcon = async () => (await service.getPluginIcon('weekly-planner')).buffer.toString();
    const versionTwo = { ...PLUGIN_MANIFEST, version: '2.0.0' };
    remote.routes.set(manifestUrl, () => jsonResponse(versionTwo));
    remote.routes.set(`${PLUGIN_URL}/icon.png`, () => bufferResponse('version two'));
    await service.getCatalog({ refresh: true });
    assert.equal(await readIcon(), 'version two');

    remote.routes.set(manifestUrl, () => jsonResponse({ ...versionTwo, icon: 'new.png' }));
    remote.routes.set(`${PLUGIN_URL}/new.png`, () => bufferResponse('new icon path'));
    await service.getCatalog({ refresh: true });
    assert.equal(await readIcon(), 'new icon path');

    const moved = 'plugins/Other/weekly-planner';
    for (const [file, body] of [['README.md', EN_CATALOG], ['README.zh-CN.md', ZH_CATALOG]]) {
      remote.routes.set(`${REPO_BASE}/${file}`, () =>
        textResponse(body.replaceAll('plugins/Alanhean/weekly-planner', moved)));
    }
    const movedUrl = `${REPO_BASE}/${moved}`;
    remote.routes.set(`${movedUrl}/.minimax-plugin/plugin.json`, () => jsonResponse({ ...versionTwo, icon: 'new.png' }));
    remote.routes.set(`${movedUrl}/new.png`, () => bufferResponse('new repository path'));
    await service.getCatalog({ refresh: true });
    assert.equal(await readIcon(), 'new repository path');

    rawBaseUrl = 'https://mirror.example.test';
    for (const [url, route] of [...remote.routes]) {
      remote.routes.set(url.replace(RAW_BASE, rawBaseUrl), route);
    }
    remote.routes.set(`${movedUrl.replace(RAW_BASE, rawBaseUrl)}/new.png`, () => bufferResponse('new source'));
    assert.equal(await readIcon(), 'new source');
  });

  for (const invalidation of ['clear', 'source switch', 'settings write']) {
    it(`does not cache an in-flight icon after a ${invalidation}`, { timeout: 2_000 }, async () => {
      let rawBaseUrl = RAW_BASE;
      const { dataDir, remote, service } = await setupService({
        serviceOptions: { configStore: { loadSettings: async () => ({ rawBaseUrl }) } },
      });
      const nextRawBase = 'https://mirror.example.test';
      for (const [url, route] of [...remote.routes]) {
        remote.routes.set(url.replace(RAW_BASE, nextRawBase), route);
      }

      const { promise: started, resolve: start } = Promise.withResolvers();
      const { promise: gate, resolve: release } = Promise.withResolvers();
      remote.routes.set(`${PLUGIN_URL}/icon.png`, () => {
        start();
        return gate.then(() => bufferResponse(ICON_BYTES));
      });

      const icon = assert.rejects(service.getPluginIcon('weekly-planner'), { code: 'SOURCE_CHANGED', status: 409 });
      try {
        await started;
        if (invalidation === 'clear') {
          await service.clearCache();
        } else {
          rawBaseUrl = nextRawBase;
          if (invalidation === 'source switch') await service.getCatalog();
        }
      } finally {
        release();
      }
      await icon;
      assert.equal(existsSync(path.join(dataDir, 'cache', 'icons')), false);
    });
  }

  it('getPluginIcon returns null for a 404 and when no icon is declared', async () => {
    const routes = defaultRoutes();
    routes.set(`${PLUGIN_URL}/icon.png`, () => notFoundResponse());
    const { dataDir, service } = await setupService({ routes });
    await service.getCatalog();

    assert.equal(await service.getPluginIcon('weekly-planner'), null);
    assert.equal(existsSync(path.join(dataDir, 'cache', 'icons')), false);

    assert.equal(await service.getPluginIcon('focus-timer'), null, 'no manifest means no icon');
  });

  it('getPluginIcon refuses traversal, absolute and non-image icon paths', async () => {
    const dataDir = await makeTempDir();
    await mkdir(path.join(dataDir, 'cache'), { recursive: true });

    const hostileIconPaths = [
      '../leak.png',
      '/etc/passwd.png',
      'icons/../../escape.png',
      'icon.svg',
    ];
    const seeded = hostileIconPaths.map((iconPath, index) => ({
      pluginId: `leaky-plugin-${index}`,
      repoPath: `plugins/alan/leaky-plugin-${index}`,
      iconPath,
    }));

    await writeFile(
      path.join(dataDir, 'cache', 'catalog.json'),
      `${JSON.stringify({
        schemaVersion: 1, source: REPO_BASE, lastSyncAt: new Date().toISOString(), items: seeded,
      }, null, 2)}\n`,
      'utf8',
    );

    const remote = createRemote();
    const service = createCatalogService({
      dataDir,
      configStore: createConfigStoreStub(),
      logger: SILENT_LOGGER,
      fetchImpl: remote.fetchImpl,
    });

    for (const { pluginId } of seeded) {
      assert.equal(await service.getPluginIcon(pluginId), null, `${pluginId} must not resolve`);
    }
    assert.deepEqual(remote.calls, [], 'no icon bytes may be fetched');
    assert.equal(existsSync(path.join(dataDir, 'cache', 'icons')), false);
  });

  it('getPluginIcon rejects an invalid plugin id', async () => {
    const { service } = await setupService();
    await assert.rejects(service.getPluginIcon('Not Valid'), (error) => {
      assert.equal(error.code, 'INVALID_PLUGIN_ID');
      assert.equal(error.status, 400);
      return true;
    });
  });

  it('clearCache removes the cached catalog and the cached icons', async () => {
    const { dataDir, service } = await setupService();
    await service.getCatalog();
    await service.getPluginIcon('weekly-planner');

    assert.ok(existsSync(path.join(dataDir, 'cache', 'catalog.json')));
    assert.equal((await readdir(path.join(dataDir, 'cache', 'icons'))).length, 1);

    await service.clearCache();

    assert.equal(existsSync(path.join(dataDir, 'cache')), false);
  });

  it('tolerates an unreadable cache file by re-syncing', async () => {
    const { dataDir, remote, service } = await setupService();
    await mkdir(path.join(dataDir, 'cache'), { recursive: true });
    await writeFile(path.join(dataDir, 'cache', 'catalog.json'), '{not json', 'utf8');

    const catalog = await service.getCatalog();
    assert.equal(catalog.fromCache, false);
    assert.equal(catalog.items.length, 5);
    assert.ok(remote.calls.length > 0);
  });

  it('treats a settings lookup failure as a configuration error', async () => {
    const dataDir = await makeTempDir();
    const remote = createRemote();
    const service = createCatalogService({
      dataDir,
      configStore: {
        loadSettings: async () => {
          throw new Error('settings unreadable');
        },
      },
      logger: SILENT_LOGGER,
      fetchImpl: remote.fetchImpl,
    });

    await assert.rejects(service.getCatalog(), (error) => {
      assert.equal(error.code, 'CONFIG_INVALID');
      assert.equal(error.status, 500);
      return true;
    });
  });
});
