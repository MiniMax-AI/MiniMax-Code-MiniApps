import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../miniapp/node/lib/config.mjs';
import { dataFiles } from '../miniapp/node/lib/paths.mjs';
import { createService } from '../miniapp/node/lib/service.mjs';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

export function usableCard(nowMs = NOW, patch = {}) {
  return {
    cardId: 'card_a',
    label: 'A',
    sourceType: 'RESET_CARD',
    outBizNo: 'BIZ-A',
    expireTimeMs: nowMs + 7 * DAY,
    usedAtMs: null,
    ...patch,
  };
}

/** 默认账本：一张可用卡、没有赠送额度。额度水位不在账本里。 */
export function makeLedger(nowMs = NOW, patch = {}) {
  return {
    schemaVersion: 1,
    updatedAtMs: nowMs,
    cards: patch.cards ?? [usableCard(nowMs)],
    credits: patch.credits ?? [],
    ...(patch.extra ?? {}),
  };
}

/** 默认配置：演练模式开启、人工确认刷卡、执行器命令已配置。 */
export function makeConfig(patch = {}) {
  const { executor, ...rest } = patch;
  return {
    ...JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
    ...rest,
    executor: {
      resumeCommand: ['node', '-e', 'resume'],
      ...(executor ?? {}),
    },
  };
}

/** 官方账号里的一张卡（cardapi 用例的默认上游卡）。 */
export const UPSTREAM_CARD = Object.freeze({
  cardId: '732126',
  label: '',
  sourceType: 'mcode_signin',
  outBizNo: '2129043014943785427:group:1',
  expireTimeMs: NOW + 2 * DAY,
  createTimeMs: NOW - DAY,
  usable: true,
});

/** 与账本里 card_a 对应的上游卡：核销后能断言那张卡被标成已用。 */
export const LEDGER_CARD_UPSTREAM = Object.freeze({
  cardId: 'card_a',
  label: 'A',
  sourceType: 'RESET_CARD',
  outBizNo: 'BIZ-A',
  expireTimeMs: NOW + 7 * DAY,
  createTimeMs: NOW - DAY,
  usable: true,
});

/** 假的重置卡通道：记录列卡与核销调用，可以替换上游的答复。 */
export function fakeCardClient({ cards = [UPSTREAM_CARD], list = null, use = null } = {}) {
  const calls = { list: 0, use: [] };
  return {
    calls,
    async listCards() {
      calls.list += 1;
      return list ?? { ok: true, region: 'cn', cards, total: cards.length };
    },
    async useCard({ card, region }) {
      calls.use.push({ card, region });
      return use ?? { ok: true, code: 'OK', status: 'spent', outcome: 'SUCCESS', region };
    },
  };
}

/** mmx quota show --output json 的返回形状。 */
export function quotaPayload({
  five = 80,
  weekly = 5,
  fiveStatus = 1,
  weeklyStatus = 1,
  fiveEndMs = NOW + 3 * HOUR,
  weeklyEndMs = NOW + 3 * DAY,
  model = 'general',
} = {}) {
  return {
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: model,
        current_interval_status: fiveStatus,
        current_interval_remaining_percent: five,
        start_time: NOW,
        end_time: fiveEndMs,
        current_weekly_status: weeklyStatus,
        current_weekly_remaining_percent: weekly,
        weekly_start_time: NOW - 4 * DAY,
        weekly_end_time: weeklyEndMs,
      },
    ],
  };
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * 一个隔离的数据目录 + 可控时钟 + 记账的假额度读取器 / 执行器 / 投递器。
 * ledger / config 传 null 表示不写该文件。
 */
export function makeWorkspace({ nowMs = NOW, ledger, config, quota, cardClient = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'credit-cycler-test-'));
  const files = dataFiles(dir);
  const clock = { now: nowMs };
  const calls = [];
  const dispatched = [];
  const behavior = {
    result: { ok: true, code: 'OK', detail: '执行成功', payload: null },
    dispatch: { ok: true, code: 'OK', detail: '已送达' },
    sessions: {
      sessions: [{ sessionId: 'mvs_1', title: '会话一', status: 'idle', updatedAtMs: nowMs }],
    },
  };
  // 默认额度的窗口结束时间跟着工作区时钟走：宿主入口用的是真实时间，测试里两者必须一致
  const quotaState = {
    result: null,
    payload: quota ?? quotaPayload({ fiveEndMs: nowMs + 3 * HOUR, weeklyEndMs: nowMs + 3 * DAY }),
  };
  const quotaReader = {
    read: async () => quotaState.result ?? { ok: true, payload: quotaState.payload },
    dispose() {},
  };
  const runner = async (command, payload) => {
    calls.push({ command, payload });
    // 与 executor.runCommand 的守卫保持一致：没配命令就是 NOT_CONFIGURED
    if (!Array.isArray(command) || command.length === 0) {
      return { ok: false, code: 'NOT_CONFIGURED', detail: '未配置执行命令', payload: null };
    }
    return behavior.result;
  };
  const dispatcher = async (task, options) => {
    dispatched.push({ task, options });
    return behavior.dispatch;
  };
  const sessions = async () => behavior.sessions;

  if (ledger !== null) writeFileSync(files.ledger, JSON.stringify(ledger ?? makeLedger(nowMs), null, 2), 'utf8');
  if (config !== null) writeFileSync(files.config, JSON.stringify(config ?? makeConfig(), null, 2), 'utf8');

  const service = createService({
    files,
    clock: () => clock.now,
    quotaReader,
    runner,
    dispatcher,
    sessions,
    cardClient,
    source: 'test',
  });

  return {
    dir,
    files,
    clock,
    calls,
    dispatched,
    behavior,
    quota: quotaState,
    quotaReader,
    runner,
    dispatcher,
    sessions,
    service,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
