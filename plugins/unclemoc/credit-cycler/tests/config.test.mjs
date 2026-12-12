import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG_SCHEMA_VERSION,
  DEFAULT_CONFIG,
  DEFAULT_RESUME_PROMPT,
  RESET_MODES,
  RESET_WINDOWS,
  WRITABLE_KEYS,
  normalizeConfig,
  normalizeWindowName,
  withOverrides,
} from '../miniapp/node/lib/config.mjs';

test('默认配置：演练模式开启、刷卡由人确认、续跑默认开', () => {
  assert.equal(DEFAULT_CONFIG.schemaVersion, CONFIG_SCHEMA_VERSION);
  assert.equal(DEFAULT_CONFIG.dryRun, true);
  assert.equal(DEFAULT_CONFIG.resetMode, 'manual');
  assert.equal(DEFAULT_CONFIG.autoResume, true);
  assert.equal(DEFAULT_CONFIG.resumePrompt, DEFAULT_RESUME_PROMPT);
  assert.equal('resetCommand' in DEFAULT_CONFIG.executor, false);
  assert.equal(DEFAULT_CONFIG.executor.resumeCommand, null);
  assert.deepEqual(RESET_MODES, ['manual', 'auto']);
  assert.deepEqual(RESET_WINDOWS, ['weekly', 'fiveHour']);
});

test('白名单里没有 executor：执行器命令只能手改配置文件', () => {
  assert.equal(WRITABLE_KEYS.includes('executor'), false);
  for (const key of ['dryRun', 'resetMode', 'autoResume', 'nightWindow', 'pollSeconds']) {
    assert.equal(WRITABLE_KEYS.includes(key), true, key);
  }
});

test('没有配置文件：回落默认并给一条提示，不算错误', () => {
  const { config, errors, notices } = normalizeConfig(null);
  assert.deepEqual(errors, []);
  assert.equal(notices.length, 1);
  assert.equal(config.dryRun, true);
  assert.equal(config.resetMode, 'manual');
});

test('字段缺失只提示；非法值报错并回落默认', () => {
  const missing = normalizeConfig({});
  assert.deepEqual(missing.errors, []);
  assert.ok(missing.notices.length >= 10);

  const broken = normalizeConfig({
    dryRun: 'yes',
    pollSeconds: 5,
    resetMode: 'sometimes',
    resetWindow: 'monthly',
    resumePrompt: '   ',
    dispatchModel: 'no-slash',
    maxResumeAttempts: 0,
    resumeQuotaThresholdPercent: 120,
    nightWindow: { enabled: 'x', start: '25:00' },
    executor: { resetCommand: 'node x', resumeCommand: 'node -e x' },
  });
  assert.ok(broken.errors.length >= 10);
  assert.equal(broken.config.dryRun, true);
  assert.equal(broken.config.pollSeconds, DEFAULT_CONFIG.pollSeconds);
  assert.equal(broken.config.resetMode, 'manual');
  assert.equal(broken.config.resetWindow, 'weekly');
  assert.equal(broken.config.resumePrompt, DEFAULT_RESUME_PROMPT);
  assert.equal(broken.config.dispatchModel, DEFAULT_CONFIG.dispatchModel);
  assert.equal(broken.config.nightWindow.start, DEFAULT_CONFIG.nightWindow.start);
  assert.equal('resetCommand' in broken.config.executor, false);
  assert.equal(broken.config.executor.resumeCommand, null);
});

test('授权时长：默认 8 小时，1~24 小时，超范围报错回落', () => {
  assert.equal(DEFAULT_CONFIG.autoSpendGrantHours, 8);
  assert.equal(WRITABLE_KEYS.includes('autoSpendGrantHours'), true);

  const missing = normalizeConfig({});
  assert.equal(missing.errors.length, 0);
  assert.equal(missing.config.autoSpendGrantHours, 8);
  assert.ok(missing.notices.some((message) => /autoSpendGrantHours/u.test(message)));

  const ok = normalizeConfig({ ...DEFAULT_CONFIG, autoSpendGrantHours: 24 });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.config.autoSpendGrantHours, 24);

  const tooBig = normalizeConfig({ ...DEFAULT_CONFIG, autoSpendGrantHours: 25 });
  assert.equal(tooBig.errors.length, 1);
  assert.equal(tooBig.config.autoSpendGrantHours, 8, '超过上限要落回默认 8 小时');

  const tooSmall = normalizeConfig({ ...DEFAULT_CONFIG, autoSpendGrantHours: 0 });
  assert.equal(tooSmall.errors.length, 1);
  assert.equal(tooSmall.config.autoSpendGrantHours, 8);

  const fraction = normalizeConfig({ ...DEFAULT_CONFIG, autoSpendGrantHours: 8.5 });
  assert.equal(fraction.errors.length, 1, '只接受整数小时');
});

test('配置根节点不是对象：全部回落默认并报错', () => {
  const { config, errors } = normalizeConfig([1, 2, 3]);
  assert.equal(errors.length, 1);
  assert.equal(config.dryRun, true);
});

test('执行器命令：非空字符串数组才接受', () => {
  const ok = normalizeConfig({
    ...DEFAULT_CONFIG,
    executor: { resetCommand: [' node ', '-e', 'x'], resumeCommand: [' node ', '-e', 'y'] },
  });
  assert.deepEqual(ok.config.executor.resumeCommand, ['node', '-e', 'y']);
  assert.equal('resetCommand' in ok.config.executor, false);
  assert.deepEqual(ok.errors, []);

  const bad = normalizeConfig({
    ...DEFAULT_CONFIG,
    executor: { resumeCommand: 'node -e x' },
  });
  assert.equal(bad.config.executor.resumeCommand, null);
  assert.equal(bad.errors.length, 1);
});

test('旧配置里的 executor.resetCommand：只提示废弃，不算错误', () => {
  const { config, errors, notices } = normalizeConfig({
    ...DEFAULT_CONFIG,
    executor: { resetCommand: ['node', '-e', 'reset'], resumeCommand: ['node', '-e', 'resume'] },
  });
  assert.deepEqual(errors, []);
  assert.equal('resetCommand' in config.executor, false);
  assert.deepEqual(config.executor.resumeCommand, ['node', '-e', 'resume']);
  assert.ok(notices.some((message) => /废弃/u.test(message) && /executor\.resetCommand/u.test(message)));
});

test('normalizeWindowName：别名收敛，未知值抛错', () => {
  assert.equal(normalizeWindowName('5h'), 'fiveHour');
  assert.equal(normalizeWindowName('five_hour'), 'fiveHour');
  assert.equal(normalizeWindowName('week'), 'weekly');
  assert.equal(normalizeWindowName('7d'), 'weekly');
  assert.throws(() => normalizeWindowName('monthly'), /未知额度窗口/u);
});

test('withOverrides：合法改动合并，undefined 跳过', () => {
  const next = withOverrides(DEFAULT_CONFIG, { dryRun: false, resetMode: 'auto', pollSeconds: undefined });
  assert.equal(next.dryRun, false);
  assert.equal(next.resetMode, 'auto');
  assert.equal(next.pollSeconds, DEFAULT_CONFIG.pollSeconds);
  assert.equal(DEFAULT_CONFIG.dryRun, true, '默认配置不能被改写');
});

test('withOverrides：未知键与非法值都抛错，绝不静默回落', () => {
  assert.throws(
    () => withOverrides(DEFAULT_CONFIG, { executor: { resetCommand: ['node'] } }),
    (error) => error.code === 'CONFIG_KEY_REJECTED',
  );
  assert.throws(
    () => withOverrides(DEFAULT_CONFIG, { whatever: 1 }),
    (error) => error.code === 'CONFIG_KEY_REJECTED',
  );
  assert.throws(
    () => withOverrides(DEFAULT_CONFIG, { pollSeconds: 3 }),
    (error) => error.code === 'CONFIG_INVALID',
  );
  assert.throws(
    () => withOverrides(DEFAULT_CONFIG, { dryRun: 'no' }),
    (error) => error.code === 'CONFIG_INVALID',
  );
});
