import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { discoverPackages, inspectCatalog, validateRepository } from '../scripts/lib/repo.mjs';
import { githubSlug, hasBilingualConcatenatedTitle, refreshCatalog, renderCatalog, renderShowcase, summarizeDescription } from '../scripts/lib/catalog.mjs';
import { mergeBilingualCatalog, parseCatalogTable } from '../plugins/charlesnty612/miniapp-market/miniapp/node/catalog-service.mjs';
import { REPO_ROOT, codes, copyExample, editJson, makeTmpRoot } from './helpers.mjs';

const preview = '\n<details><summary>Curated preview</summary>Keep me.</details>\n';
const empty = '# Repo\n\n<!-- miniapps-catalog:start -->\nOld table\n<!-- miniapps-catalog:end -->\n' + preview;
const rootReadmes = ['README.md', 'README.zh-CN.md'];

async function addCatalog(dir, title, options = {}) {
  const en = { title, description: options.description ?? 'A plugin', credit: '[Alice](https://github.com/alice)' };
  const zh = { title: '插件 ' + title, description: '一个插件', credit: 'Alice' };
  const base = options.omitSection ? { en, 'zh-CN': zh } : { section: 'life', en, 'zh-CN': zh };
  await writeFile(path.join(dir, 'catalog.json'), JSON.stringify({ ...base, ...options.entry }));
}

test('repo: discoverPackages lists plugins by author and examples, sorted', async () => {
  const root = await makeTmpRoot();
  await copyExample(root, { author: 'bob', dirName: 'hello-miniapp' });
  await copyExample(root, { author: 'alice', dirName: 'hello-miniapp' });
  await cp(path.join(root, 'plugins', 'bob', 'hello-miniapp'), path.join(root, 'examples', 'hello-miniapp'), { recursive: true });
  const packages = await discoverPackages(root);
  assert.deepEqual(packages.map((p) => [p.kind, p.label]), [
    ['plugin', 'plugins/alice/hello-miniapp'],
    ['plugin', 'plugins/bob/hello-miniapp'],
    ['example', 'examples/hello-miniapp'],
  ]);
});

test('repo: duplicate plugin names across packages are an error', async () => {
  const root = await makeTmpRoot();
  const alice = await copyExample(root, { author: 'alice' });
  const bob = await copyExample(root, { author: 'bob' });
  await addCatalog(alice.dir, 'Alice');
  await addCatalog(bob.dir, 'Bob');
  const diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.deepEqual(codes(diagnostics), ['REPO_DUPLICATE_NAME']);
});

test('repo: a plugin needs both localized catalog entries; examples are exempt', async () => {
  const root = await makeTmpRoot();
  const { dir } = await copyExample(root, { author: 'alice', dirName: 'alpha' });
  await editJson(path.join(dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'alpha' }));
  await cp(dir, path.join(root, 'examples', 'hello-miniapp'), { recursive: true });
  await editJson(path.join(root, 'examples', 'hello-miniapp', '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'hello-miniapp' }));
  let diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.deepEqual(codes(diagnostics), ['REPO_CATALOG_ENTRY_INVALID']);
  await addCatalog(dir, 'Alpha', { entry: { 'zh-CN': null } });
  diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.match(diagnostics[0].message, /zh-CN/);
  await addCatalog(dir, 'Alpha', { entry: { 'zh-CN': { title: '甲', description: '介绍', credit: 'Alice', readme: '../README.md' } } });
  diagnostics = await validateRepository(root, await discoverPackages(root));
  assert.match(diagnostics[0].message, /README filename/);
  await addCatalog(dir, 'Alpha');
  assert.deepEqual(await validateRepository(root, await discoverPackages(root)), []);
});

test('catalog: two new packages need no root changes, then render together deterministically', async () => {
  const root = await makeTmpRoot();
  for (const name of rootReadmes) await writeFile(path.join(root, name), empty);
  for (const [author, id] of [['zoe', 'beta'], ['alice', 'alpha']]) {
    const { dir } = await copyExample(root, { author, dirName: id });
    await editJson(path.join(dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: id }));
    await addCatalog(dir, 'Same title', { description: 'A | B' });
  }
  const packages = await discoverPackages(root);
  assert.deepEqual(await validateRepository(root, packages), []);
  const { entries } = await inspectCatalog(packages);
  assert.deepEqual(await refreshCatalog(root, entries, { check: true }), rootReadmes);
  for (const name of rootReadmes) assert.equal(await readFile(path.join(root, name), 'utf8'), empty);

  assert.deepEqual(await refreshCatalog(root, [...entries].reverse()), rootReadmes);
  for (const name of rootReadmes) {
    const output = await readFile(path.join(root, name), 'utf8');
    assert.ok(output.includes(preview));
    assert.match(output, /plugins\/alice\/alpha[^\n]+\n[^\n]*plugins\/zoe\/beta/);
    assert.equal((output.match(/Same title/g) || []).length, 2);
  }
  const rendered = await readFile(path.join(root, 'README.md'), 'utf8');
  assert.ok(rendered.includes(String.raw`A \| B`));
  assert.deepEqual(await refreshCatalog(root, entries, { check: true }), []);
});

test('catalog: a malformed marker pair leaves both root files unchanged', async () => {
  const root = await makeTmpRoot();
  await writeFile(path.join(root, 'README.md'), empty);
  await writeFile(path.join(root, 'README.zh-CN.md'), 'no markers');
  await assert.rejects(refreshCatalog(root, []), /one generated catalog marker pair/);
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), empty);

  await writeFile(path.join(root, 'README.zh-CN.md'), '<!-- miniapps-showcase:start -->\n' + empty);
  await assert.rejects(refreshCatalog(root, []), /one generated showcase marker pair/);
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), empty);
});

test('repo: catalog validates section and featured fields and rejects duplicate featured ranks', async () => {
  const root = await makeTmpRoot();
  const a = await copyExample(root, { author: 'alice', dirName: 'alpha' });
  const b = await copyExample(root, { author: 'bob', dirName: 'beta' });
  await editJson(path.join(a.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'alpha' }));
  await editJson(path.join(b.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'beta' }));

  await addCatalog(a.dir, 'Alpha', { entry: { section: 'unknown' } });
  await addCatalog(b.dir, 'Beta');
  let { diagnostics } = await inspectCatalog(await discoverPackages(root));
  assert.deepEqual(codes(diagnostics), ['REPO_CATALOG_ENTRY_INVALID']);
  assert.match(diagnostics[0].message, /section/);

  await addCatalog(a.dir, 'Alpha', { entry: { section: 'code', featured: 0 } });
  ({ diagnostics } = await inspectCatalog(await discoverPackages(root)));
  assert.deepEqual(codes(diagnostics), ['REPO_CATALOG_ENTRY_INVALID']);
  assert.match(diagnostics[0].message, /featured/);

  await addCatalog(a.dir, 'Alpha', { entry: { section: 'code', featured: 1 } });
  await addCatalog(b.dir, 'Beta', { entry: { section: 'agents', featured: 1 } });
  ({ diagnostics } = await inspectCatalog(await discoverPackages(root)));
  assert.deepEqual(codes(diagnostics), ['REPO_CATALOG_ENTRY_INVALID']);
  assert.match(diagnostics[0].message, /duplicate featured/);

  await addCatalog(b.dir, 'Beta', { entry: { section: 'agents', featured: 2, legacyOrder: 1 } });
  ({ diagnostics } = await inspectCatalog(await discoverPackages(root)));
  assert.deepEqual(diagnostics, []);
});

test('catalog: omitting section emits a warning without errors, falls back to plugin.json category, and tolerates missing plugin.json', async () => {
  const root = await makeTmpRoot();
  const coded = await copyExample(root, { author: 'alice', dirName: 'coded' });
  const broken = await copyExample(root, { author: 'bob', dirName: 'broken' });
  await editJson(path.join(coded.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'coded', category: 'Code' }));
  await rm(path.join(broken.dir, '.minimax-plugin', 'plugin.json'));
  await addCatalog(coded.dir, 'Coded', { omitSection: true });
  await addCatalog(broken.dir, 'Broken', { omitSection: true });

  const { entries, diagnostics } = await inspectCatalog(await discoverPackages(root));
  assert.deepEqual(codes(diagnostics, 'error'), []);
  assert.deepEqual(codes(diagnostics, 'warning'), ['REPO_CATALOG_SECTION_MISSING', 'REPO_CATALOG_SECTION_MISSING']);
  const byLabel = new Map(entries.map((e) => [e.label, e]));
  assert.equal(byLabel.get('plugins/alice/coded').section, 'code');
  assert.equal(byLabel.get('plugins/bob/broken').section, 'life');
});

test('catalog: renders featured showcase with regular-file icons, jump bar slugs, and deterministic sections', async () => {
  const root = await makeTmpRoot();
  const dualMarkers = '# Repo\n\n<!-- miniapps-showcase:start -->\nOld showcase\n<!-- miniapps-showcase:end -->\n\n<details>\n<summary>All</summary>\n\n<!-- miniapps-catalog:start -->\nOld table\n<!-- miniapps-catalog:end -->\n\n</details>\n' + preview;
  for (const name of rootReadmes) await writeFile(path.join(root, name), dualMarkers);
  const zeta = await copyExample(root, { author: 'zoe', dirName: 'zeta' });
  const beta = await copyExample(root, { author: 'bob', dirName: 'beta' });
  const alpha = await copyExample(root, { author: 'alice', dirName: 'alpha' });
  await editJson(path.join(zeta.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'zeta' }));
  await editJson(path.join(beta.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'beta' }));
  await editJson(path.join(alpha.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'alpha' }));

  // Replace beta's icon with a symlink so featured row omits <img> instead of trusting symlinks.
  await rm(path.join(beta.dir, 'icon.png'));
  await symlink(path.join(alpha.dir, 'icon.png'), path.join(beta.dir, 'icon.png'));

  await addCatalog(zeta.dir, 'alpha tool', { entry: { section: 'code' } });
  await addCatalog(beta.dir, 'Beta Flow', { entry: { section: 'agents', featured: 2 } });
  await addCatalog(alpha.dir, 'Zeta Inspect', { entry: { section: 'code', featured: 1 } });

  const { entries, diagnostics } = await inspectCatalog(await discoverPackages(root));
  assert.deepEqual(diagnostics, []);
  await refreshCatalog(root, entries);

  const en = await readFile(path.join(root, 'README.md'), 'utf8');
  const zh = await readFile(path.join(root, 'README.zh-CN.md'), 'utf8');

  assert.ok(en.includes('**3 MiniApps** — [Official & Featured](#official--featured) · [Agent Collaboration & Workflows](#agent-collaboration--workflows) (1) · [Code, Git & DevOps](#code-git--devops) (2)'));
  assert.ok(zh.includes('**共收录 3 款 MiniApp** — [官方与精选](#官方与精选) · [Agent 协作与工作流](#agent-协作与工作流)（1） · [开发、Git 与终端运维](#开发git-与终端运维)（2）'));

  // Every jump-bar anchor matches a rendered ### heading's GitHub slug.
  for (const doc of [en, zh]) {
    const headings = new Set([...doc.matchAll(/^### (.+)$/gm)].map((m) => githubSlug(m[1])));
    const targets = [...doc.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
    assert.equal(targets.length, 3);
    for (const t of targets) assert.ok(headings.has(t), `missing heading for #${t}`);
  }

  // Featured ordering: featured 1 (Zeta Inspect, with linked icon) before featured 2 (Beta Flow, symlink icon omitted) in one 2-col row.
  const featuredBlock = en.split('### Agent Collaboration & Workflows')[0];
  assert.match(featuredBlock, /<table width="100%">/);
  assert.match(
    featuredBlock,
    /<a href="plugins\/alice\/alpha\/"><img src="plugins\/alice\/alpha\/icon\.png" width="20" height="20" alt="" align="absmiddle"><\/a> <a href="plugins\/alice\/alpha\/"><strong>Zeta Inspect<\/strong><\/a> · <sub><a href="https:\/\/github\.com\/alice">Alice<\/a><\/sub><br>A plugin/,
  );
  assert.doesNotMatch(featuredBlock, /plugins\/bob\/beta\/icon\.png/);
  assert.ok(featuredBlock.indexOf('Zeta Inspect') < featuredBlock.indexOf('Beta Flow'));

  // Odd-count section (1 item in Agent Collaboration) emits a trailing empty <td width="50%" valign="top"></td>.
  const agentBlock = en.split('### Agent Collaboration & Workflows')[1].split('### Code, Git & DevOps')[0];
  assert.match(agentBlock, /<td width="50%" valign="top"><\/td>/);

  // Code section sorts case-insensitively ('alpha tool' before 'Zeta Inspect') in a 2-col grid and shows regular-file icons too.
  const codeBlock = en.split('### Code, Git & DevOps')[1].split('<!-- miniapps-showcase:end -->')[0];
  assert.match(codeBlock, /<table width="100%">/);
  assert.match(codeBlock, /<img src="plugins\/zoe\/zeta\/icon\.png" width="20" height="20" alt="" align="absmiddle">/);
  assert.match(codeBlock, /<img src="plugins\/alice\/alpha\/icon\.png" width="20" height="20" alt="" align="absmiddle">/);
  assert.ok(codeBlock.indexOf('alpha tool') < codeBlock.indexOf('Zeta Inspect'));

  // Agent section contains beta (whose icon.png is a symlink), so <img> is still omitted there.
  assert.doesNotMatch(agentBlock, /<img /);

  // And MiniApp Market still parses all 3 unique entries from the compatibility catalog markers,
  // with featured items (featured 1: alpha, featured 2: beta) leading before unfeatured zeta.
  assert.equal(parseCatalogTable(en).length, 3);
  assert.equal(parseCatalogTable(zh).length, 3);
  assert.deepEqual(mergeBilingualCatalog(zh, en).map((m) => m.pluginId), ['alpha', 'beta', 'zeta']);
});

test('catalog: empty entries render a bare header table for catalog and an empty showcase', () => {
  assert.equal(renderCatalog('en', []), '| MiniApp | What it does | Author |\n| --- | --- | --- |');
  assert.equal(renderShowcase('en', []), '');
});

test('catalog: showcase grid summarizes long descriptions cleanly, escapes raw HTML outside code spans, and keeps full text in Market table', () => {
  const longEn = 'Opened in a conversation, lists the STL / STEP models in that conversation folder (STEP keeps assembly part names, colours, and real CAD edges and way more detail than fits on a two-line card). Requires MiniMax Code 3.1.6 or later';
  const longZh = '从 Git 历史看懂一个代码仓库：可逐层下钻的代码地图、热点与 Bug 磁铁、高风险文件、负责人与知识流失、提交节奏与救火记录、技术栈；全部在本机分析。需要 MiniMax Code 3.1.2 或更高版本';
  const enShort = summarizeDescription(longEn, 'en');
  const zhShort = summarizeDescription(longZh, 'zh-CN');
  assert.ok(enShort.length <= 150, `enShort too long: ${enShort.length}`);
  assert.ok(zhShort.length <= 70, `zhShort too long: ${zhShort.length}`);
  assert.equal((enShort.match(/\(/g) || []).length, (enShort.match(/\)/g) || []).length, 'unbalanced parens in enShort');
  assert.doesNotMatch(enShort, /Requires MiniMax Code/);

  const trickyEntry = {
    label: 'plugins/alice/tricky',
    section: 'code',
    en: {
      title: 'Tricky <App> [v1]',
      description: '- **Official** keeps `<dataDir>` safe from </td></table> and unmatched `<td> tags.',
      credit: '</td>[Alice](https://github.com/alice)',
    },
    'zh-CN': {
      title: '安全测试',
      description: '保护 `<dataDir>` 与 </table> 标签。',
      credit: 'Alice',
    },
  };
  const grid = renderShowcase('en', [trickyEntry]);
  assert.ok(grid.includes('<a href="plugins/alice/tricky/"><strong>Tricky &lt;App&gt; [v1]</strong></a>'));
  assert.ok(grid.includes('<sub>&lt;/td&gt;<a href="https://github.com/alice">Alice</a></sub><br>- <strong>Official</strong> keeps <code>&lt;dataDir&gt;</code> safe from &lt;/td&gt;&lt;/table&gt; and unmatched `&lt;td&gt; tags.'));
  // Meanwhile the Market table keeps the full untruncated description.
  const fullEntry = {
    label: 'plugins/alice/full',
    section: 'code',
    en: { title: 'Full', description: longEn, credit: 'Alice' },
    'zh-CN': { title: '完整', description: longZh, credit: 'Alice' },
  };
  assert.ok(renderCatalog('en', [fullEntry]).includes(longEn));
  assert.ok(!renderShowcase('en', [fullEntry]).includes('Requires MiniMax Code'));

  // 1. Escaped backticks, backticks inside link destinations, and cross-field unmatched backticks (credit -> description)
  // can never expose raw closing table tags because card cells emit pure escaped HTML with no CommonMark re-parsing.
  for (const [slug, credit, attack] of [
    ['escaped-single', 'Alice', String.raw`Use \`</td></tr></table>` + '` here.'],
    ['escaped-double', 'Alice', String.raw`Use \`` + '`code`</td></tr></table>` here.'],
    ['link-dest-tick', 'Alice', 'Read [docs](abc`) then </td></tr></table>` fine.'],
    ['cross-field-tick', 'Alice `', 'Use `</td></tr></table>` here.'],
  ]) {
    const attackGrid = renderShowcase('en', [{
      label: `plugins/alice/${slug}`,
      section: 'code',
      en: { title: 'Attack', description: attack, credit },
      'zh-CN': { title: '攻击', description: '安全', credit: 'Alice' },
    }]);
    assert.equal((attackGrid.match(/<\/td>/g) || []).length, 2, `unexpected </td> count for ${slug}: ${attackGrid}`);
    assert.equal((attackGrid.match(/<\/tr>/g) || []).length, 1, `unexpected </tr> count for ${slug}: ${attackGrid}`);
    assert.equal((attackGrid.match(/<\/table>/g) || []).length, 1, `unexpected </table> count for ${slug}: ${attackGrid}`);
    assert.ok(attackGrid.includes('&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;'));
  }

  // 2. Multi-backtick unclosed code spans and nested-paren unclosed links crossing the cutoff are cleanly stripped.
  const unclosedMultiTick = 'Run the command ``echo hello ' + 'world '.repeat(30);
  assert.ok(!summarizeDescription(unclosedMultiTick, 'en').includes('``'));
  // Note: (v1) closes at index 81 (after '[' at 46 and before the 135 cutoff), while the outer link '(' stays open past 135.
  const unclosedNestedLink = 'Browse the local files and check the guide at [Docs](https://example.com/path_(v1)_with_a_very_long_segment_that_crosses_the_card_cutoff_limit_cleanly_now)';
  assert.equal(summarizeDescription(unclosedNestedLink, 'en'), 'Browse the local files and check the guide at…');

  // 3. Chinese fallback never splits an ASCII identifier starting before index 25 or a UTF-16 surrogate pair.
  const earlyIdentZh = '请检查' + 'LongIdentifier'.repeat(8);
  assert.equal(summarizeDescription(earlyIdentZh, 'zh-CN'), '请检查…');
  const emojiBoundaryZh = '甲'.repeat(61) + '🐙' + '乙'.repeat(20);
  const emojiShort = summarizeDescription(emojiBoundaryZh, 'zh-CN');
  assert.equal(emojiShort.isWellFormed(), true, 'unpaired surrogate left in truncated zh-CN summary');

  // 4. Linear-time behavior: 16,000 spaces before Requirement suffix + 250 distinct-length unmatched backtick runs in untruncated credit.
  const spacedPrefix = 'Start of a substantive forty-five char description';
  const spacedDesc = spacedPrefix + ' '.repeat(16000) + '; Requires MiniMax Code 3.1.20 or later';
  const unmatchedTicksCredit = Array.from({ length: 250 }, (_, i) => '`'.repeat(i + 1) + 'x').join(' ') + ' <td>';
  const t0 = performance.now();
  for (let i = 0; i < 10; i += 1) {
    assert.equal(summarizeDescription(spacedDesc, 'en'), spacedPrefix);
    const out = renderShowcase('en', [{
      label: 'plugins/alice/perf',
      section: 'code',
      en: { title: 'Perf', description: spacedDesc, credit: unmatchedTicksCredit },
      'zh-CN': { title: '性能', description: '测试', credit: 'Alice' },
    }]);
    assert.ok(out.includes('&lt;td&gt;'));
  }
  assert.ok(performance.now() - t0 < 200, 'pathological whitespace/backticks exceeded linear-time budget');
});

test('catalog: inherited Object.prototype category names fall back cleanly to life and invalid locales throw', async () => {
  const root = await makeTmpRoot();
  for (const [author, id, rawCat] of [['alice', 'ctor', 'constructor'], ['bob', 'tostr', 'toString'], ['carol', 'proto', '__proto__']]) {
    const pkg = await copyExample(root, { author, dirName: id });
    const manifestPath = path.join(pkg.dir, '.minimax-plugin', 'plugin.json');
    const raw = await readFile(manifestPath, 'utf8');
    await writeFile(manifestPath, raw.replace('"hello-miniapp"', `"${id}"`).replace('"Other"', `"${rawCat}"`));
    await addCatalog(pkg.dir, id, { omitSection: true });
  }
  const { entries, diagnostics } = await inspectCatalog(await discoverPackages(root));
  assert.deepEqual(codes(diagnostics, 'error'), []);
  assert.equal(codes(diagnostics, 'warning').length, 3);
  for (const entry of entries) {
    assert.equal(entry.section, 'life', `${entry.label} got non-life section`);
  }
  assert.throws(() => renderCatalog('__proto__', []), /unknown locale/);
  assert.throws(() => renderShowcase('constructor', []), /unknown locale/);
});

test('catalog: warns on bilingual-concatenated titles while allowing single-language and proper-noun titles', async () => {
  const root = await makeTmpRoot();
  const cases = [
    ['bilingual-slash', 'World Clock / 世界时钟', '世界时钟 / World Clock', true],
    ['bilingual-embedded-slash', 'A/时差保安 / Timezone Guard', 'A/时差保安', true],
    ['bilingual-zh-only-slash', 'World Clock', '世界时钟 / World Clock', true],
    ['bilingual-dot', '抖音原视频提取 · Douyin Extractor', '抖音原视频提取', true],
    ['bilingual-zh-only-dot', 'Expiry Guardian', '蹬王之王 · Expiry Guardian', true],
    ['bilingual-paren', 'Skill Inspector', '技能检查器（Skill Inspector）', true],
    ['bilingual-same-slash', 'World Clock / 世界时钟', 'World Clock / 世界时钟', true],
    ['bilingual-same-paren', '世界时钟（World Clock）', '世界时钟（World Clock）', true],
    ['single-en', 'Cutline', 'Cutline', false],
    ['single-zh', '天气 · 新闻看板', '天气 · 新闻看板', false],
    ['diff-zh-only', '天气看板', '天气 · 新闻看板', false],
    ['brand-in-zh', 'Super Kanban', 'Super Kanban · 个人工作台', false],
    ['same-mixed-brand', 'Super Kanban · 个人工作台', 'Super Kanban · 个人工作台', false],
    ['same-acronym-paren', '天气（API）', '天气（API）', false],
    ['proper-noun-zh', 'Timezone Guard', 'A/时差保安', false],
  ];
  for (const [id, enTitle, zhTitle] of cases) {
    const pkg = await copyExample(root, { author: 'alice', dirName: id });
    await editJson(path.join(pkg.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: id }));
    await addCatalog(pkg.dir, enTitle, {
      entry: { 'zh-CN': { title: zhTitle, description: '一个插件', credit: 'Alice' } },
    });
  }
  const { diagnostics } = await inspectCatalog(await discoverPackages(root));
  assert.deepEqual(codes(diagnostics, 'error'), []);
  const warnedPaths = diagnostics
    .filter((d) => d.code === 'REPO_CATALOG_BILINGUAL_TITLE')
    .map((d) => d.path)
    .sort();
  assert.deepEqual(
    warnedPaths,
    cases.filter(([, , , warn]) => warn).map(([id]) => `plugins/alice/${id}/catalog.json`).sort(),
  );

  // Linear-time bound on pathological internal whitespace runs.
  const longSpaces = 'Alpha' + ' '.repeat(8000) + 'Beta';
  const start = performance.now();
  for (let i = 0; i < 50; i += 1) {
    assert.equal(hasBilingualConcatenatedTitle(longSpaces, longSpaces), false);
  }
  assert.ok(performance.now() - start < 50);
});

test('catalog: root READMEs remain parseable by MiniApp Market without blocking unrefreshed contributor PRs', async () => {
  // Committed root READMEs must always be parseable by MiniApp Market, even before main's refresh job runs.
  const committedEn = await readFile(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const committedZh = await readFile(path.join(REPO_ROOT, 'README.zh-CN.md'), 'utf8');
  const committedEnRows = parseCatalogTable(committedEn);
  const committedZhRows = parseCatalogTable(committedZh);
  const committedMerged = mergeBilingualCatalog(committedZh, committedEn);
  assert.ok(committedMerged.length > 0);
  assert.equal(committedEnRows.length, committedMerged.length);
  assert.equal(committedZhRows.length, committedMerged.length);

  // Refreshing into a temp copy with all discovered plugins + an unrefreshed PR plugin (even without section) must yield every entry.
  const tmp = await makeTmpRoot();
  await writeFile(path.join(tmp, 'README.md'), committedEn);
  await writeFile(path.join(tmp, 'README.zh-CN.md'), committedZh);
  const prPkg = await copyExample(tmp, { author: 'newcontributor', dirName: 'pr-only-miniapp' });
  await editJson(path.join(prPkg.dir, '.minimax-plugin', 'plugin.json'), (m) => ({ ...m, name: 'pr-only-miniapp' }));
  await addCatalog(prPkg.dir, 'PR Only MiniApp', { omitSection: true });

  const repoPlugins = (await discoverPackages(REPO_ROOT)).filter((p) => p.kind === 'plugin');
  const prPlugins = (await discoverPackages(tmp)).filter((p) => p.kind === 'plugin');
  const allPlugins = [...repoPlugins, ...prPlugins];
  const { entries, diagnostics } = await inspectCatalog(allPlugins);
  assert.deepEqual(codes(diagnostics, 'error'), []);

  await refreshCatalog(tmp, entries);
  const en = await readFile(path.join(tmp, 'README.md'), 'utf8');
  const zh = await readFile(path.join(tmp, 'README.zh-CN.md'), 'utf8');
  const enRows = parseCatalogTable(en);
  const zhRows = parseCatalogTable(zh);
  const merged = mergeBilingualCatalog(zh, en);
  assert.equal(enRows.length, allPlugins.length);
  assert.equal(zhRows.length, allPlugins.length);
  assert.equal(merged.length, allPlugins.length);
  assert.deepEqual(merged.map((m) => m.repoPath).sort(), allPlugins.map((p) => p.label).sort());
});
