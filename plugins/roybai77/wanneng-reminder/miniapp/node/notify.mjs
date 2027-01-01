// notify.mjs — 万能提醒：独立后台发送器（由 Windows 计划任务每 10 分钟 / 登录时调用）
// 读取数据目录与密钥 → 计算到点未发实例 → 去重/重试 → 发送飞书群机器人 Webhook → 写入发送记录
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { tryLoadKey, decryptString, decryptBuffer } from './crypto.mjs';
import { parseTableBuffer } from './table.mjs';
import * as engine from './engine.mjs';
import { postWebhook, buildReminderCard, buildAnnualCard } from './feishu.mjs';

// 数据目录解析（与 store.mjs 保持同一份逻辑）：
// 1. 配置文件 <LOCALAPPDATA>/万能提醒/data-root.txt 存在且非空 → 用其中路径（可指向网盘等自定义位置）；
// 2. 否则用默认目录：Windows 为 文档\万能提醒，其它平台为 ~/万能提醒。
export function defaultDataRoot(env = process.env) {
  const localAppData = String((env && env.LOCALAPPDATA) || '').trim();
  const home = os.homedir();
  const base =
    localAppData ||
    (process.platform === 'win32' ? path.join(home, 'AppData', 'Local') : path.join(home, '.wanneng-tixing'));
  const cfgFile = path.join(base, '万能提醒', 'data-root.txt');
  try {
    const configured = fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '').trim();
    if (configured) return configured;
  } catch {
    /* 无配置文件或读取失败 → 回退默认 */
  }
  return process.platform === 'win32' ? path.join(home, 'Documents', '万能提醒') : path.join(home, '万能提醒');
}

// 与 store.mjs 的 defaultKeyFile 保持一致：固定 %LOCALAPPDATA%\万能提醒\master.key，
// 缺失 LOCALAPPDATA 时在 Windows 上按 ~/AppData/Local 解析，避免运行时与计划任务各用一把密钥。
export function defaultKeyFile() {
  const env = String(process.env.LOCALAPPDATA || '').trim();
  const home = os.homedir();
  const base =
    env ||
    (process.platform === 'win32' ? path.join(home, 'AppData', 'Local') : path.join(home, '.wanneng-tixing'));
  return path.join(base, '万能提醒', 'master.key');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* ignore */
  }
}

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  for (let i = 0; i < 4; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (i === 3) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        throw err;
      }
      sleepMs(60 * (i + 1));
    }
  }
}

function appendLog(toolsDir, line) {
  try {
    fs.mkdirSync(toolsDir, { recursive: true });
    const file = path.join(toolsDir, 'notify.log');
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
    const st = fs.statSync(file);
    if (st.size > 200000) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      fs.writeFileSync(file, lines.slice(-200).join('\n') + '\n', 'utf8');
    }
  } catch {
    /* 日志失败不影响发送 */
  }
}

// 记录 #6：每周健康执行情况汇总卡片（与 feishu.mjs 的 card 结构一致；正文由 engine 生成，原样发送）
function buildWeeklySummaryCard(summaryText) {
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: 'blue',
        title: { tag: 'plain_text', content: '万能提醒 · 本周健康执行情况汇总' },
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: String(summaryText || '') } },
        { tag: 'note', elements: [{ tag: 'plain_text', content: '来自「万能提醒」· 本机推送' }] },
      ],
    },
  };
}

function acquireLock(toolsDir) {
  try {
    fs.mkdirSync(toolsDir, { recursive: true });
    const lock = path.join(toolsDir, 'notify.lock');
    try {
      const st = fs.statSync(lock);
      if (Date.now() - st.mtimeMs > 5 * 60 * 1000) fs.unlinkSync(lock);
    } catch {
      /* 无锁文件 */
    }
    const fd = fs.openSync(lock, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return lock;
  } catch {
    return null;
  }
}

/**
 * 执行一次检查并发送。
 * 选项（测试用）：now, dataRoot, keyFile, fetchImpl, dryRun
 */
export async function runNotifier(opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const dataRoot = opts.dataRoot || process.env.WANNENG_DATA_DIR || defaultDataRoot();
  const keyFile = opts.keyFile || process.env.WANNENG_KEY_FILE || defaultKeyFile();
  const fetchImpl = opts.fetchImpl || fetch;
  const dryRun = !!opts.dryRun;
  const dataDir = path.join(dataRoot, 'data');
  const toolsDir = path.join(dataRoot, 'tools');
  const summary = {
    ok: true,
    ranAt: now.toISOString(),
    sent: 0,
    failed: 0,
    due: 0,
    skipped: 0,
    sentItems: [],
    errors: [],
  };

  let lock = null;
  if (!dryRun) {
    lock = acquireLock(toolsDir);
    if (!lock) return { ...summary, skipped: -1, reason: 'already_running' };
  }

  try {
    const remindersFile = path.join(dataDir, 'reminders.json');
    const holidaysFile = path.join(dataDir, 'holidays.json');
    // 设置文件与 master.key 同目录（默认 %LOCALAPPDATA%\万能提醒，随密钥留在本机，不进同步盘）
    const settingsFile = path.join(path.dirname(keyFile), 'settings.json');
    // 兼容尚未迁移的旧位置（数据目录）：新位置缺失或损坏时回退读取
    const legacySettingsFile = path.join(dataDir, 'settings.json');
    const deliveriesFile = path.join(dataDir, 'deliveries.json');
    const checkinsFile = path.join(dataDir, 'checkins.json');

    const reminders = readJson(remindersFile, { reminders: [] }).reminders || [];
    const holidays = readJson(holidaysFile, { years: {} });
    let settings = readJson(settingsFile, null);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      const legacySettings = readJson(legacySettingsFile, null);
      settings =
        legacySettings && typeof legacySettings === 'object' && !Array.isArray(legacySettings) ? legacySettings : {};
    }
    const deliveries = readJson(deliveriesFile, { records: [] });
    const records = Array.isArray(deliveries.records) ? deliveries.records : [];
    // 记录 #6：每周健康汇总要读打卡记录（缺文件/坏文件按空记录处理）
    const checkinsData = readJson(checkinsFile, { version: 1, records: [] });
    const checkins = Array.isArray(checkinsData?.records) ? checkinsData.records : [];

    const key = tryLoadKey(keyFile);
    let url = '';
    let secret = '';
    if (key && settings.webhookEnc) {
      try {
        url = decryptString(key, settings.webhookEnc).trim();
      } catch {
        url = '';
      }
    }
    if (key && settings.webhookSecretEnc) {
      try {
        secret = decryptString(key, settings.webhookSecretEnc).trim();
      } catch {
        secret = '';
      }
    }
    if (!key && (settings.webhookEnc || settings.webhookSecretEnc)) {
      summary.ok = false;
      summary.errors.push('本机密钥文件缺失或无效，无法解密飞书配置');
      return summary;
    }
    if (!url) {
      return { ...summary, webhookConfigured: false, reason: 'webhook_not_configured' };
    }

    const today = engine.localToday(now);
    const all = engine.buildAllInstances({ reminders, holidays, settings, today, checkins });
    const catchupDays = Math.max(0, Math.min(7, Number(settings.catchupDays) || 0));
    const due = all.filter((inst) => engine.isInstanceDue(inst, now, catchupDays));
    due.sort((a, b) => {
      const ta = engine.localDateTime(a.finalDate, a.time).getTime();
      const tb = engine.localDateTime(b.finalDate, b.time).getTime();
      return ta - tb;
    });
    summary.due = due.length;

    const remMap = new Map(reminders.map((r) => [r.id, r]));
    const recMap = new Map(records.map((r) => [r.key, r]));
    let dirty = false;

    // 数据表格备注：按 (提醒 id | 文件 id | sheet) 缓存快照解析结果；有 dataSource 时由 engine 实时读盘（失败回退快照并提示）
    const tableCache = new Map();
    function noteForReminder(reminder, inst) {
      if (!reminder || (!reminder.dataFile && !reminder.dataSource)) return null;
      const df = reminder.dataFile;
      let snapshot = null;
      try {
        if (df) {
          if (!/^[A-Za-z0-9_-]+$/.test(reminder.id) || !/^[A-Za-z0-9_-]+$/.test(String(df.id || ''))) {
            throw new Error('文件标识无效');
          }
          const cacheKey = reminder.id + '|' + df.id + '|' + df.sheet;
          let t = tableCache.get(cacheKey);
          if (!t) {
            const file = path.join(dataDir, 'files', reminder.id, `${df.id}.bin`);
            const enc = fs.readFileSync(file);
            if (!key) throw new Error('本机密钥缺失');
            const buf = decryptBuffer(key, enc);
            const parsed = parseTableBuffer(buf, {
              ext: df.ext,
              sheet: df.sheet,
              jsonPath: df.jsonPath || (reminder.dataSource && reminder.dataSource.jsonPath) || undefined,
            });
            t = { columns: parsed.columns, rows: parsed.rows };
            tableCache.set(cacheKey, t);
          }
          snapshot = t;
        }
      } catch (err) {
        // 快照读取失败：没有实时数据源时保持原有提示；有 dataSource 时交给 engine 决定实时读取/不可用提示
        if (!reminder.dataSource) {
          return `⚠️ 数据文件读取失败，请重新上传数据文件（${String(err?.message || err).slice(0, 80)}）`;
        }
        snapshot = null;
      }
      try {
        return engine.renderReminderNote(reminder, inst, snapshot);
      } catch (err) {
        return `⚠️ 数据文件读取失败，请重新上传数据文件（${String(err?.message || err).slice(0, 80)}）`;
      }
    }

    for (const inst of due) {
      const existing = recMap.get(inst.key);
      if (existing && existing.status === 'sent') {
        summary.skipped++;
        continue;
      }
      if (existing && existing.status === 'failed' && (Number(existing.attempts) || 0) >= 3) {
        summary.skipped++;
        continue;
      }

      let title = '';
      let summaryText = '';
      let body = null;
      if (inst.kind === 'annual') {
        title = `请填写 ${inst.targetYear} 年节假日安排`;
        summaryText = title;
        body = buildAnnualCard(inst.targetYear);
      } else if (inst.kind === 'healthSummary') {
        // 记录 #6：每周健康执行情况汇总（正文原样发送，不由 agent 临场生成）
        title = '本周健康执行情况汇总';
        summaryText = title;
        body = buildWeeklySummaryCard(inst.summaryText || '');
      } else {
        const reminder = remMap.get(inst.reminderId);
        if (!reminder || reminder.status === 'archived') {
          summary.skipped++;
          continue;
        }
        const desc = engine.describeInstance(inst);
        const noteText = noteForReminder(reminder, inst);
        title = reminder.name;
        summaryText = `${reminder.name} · ${desc}`;
        body = buildReminderCard(reminder, inst, today, desc, noteText);
      }

      if (dryRun) {
        summary.sentItems.push({ key: inst.key, title, summary: summaryText, dryRun: true });
        continue;
      }

      const attempts = (Number(existing?.attempts) || 0) + 1;
      const base = {
        key: inst.key,
        kind: inst.kind,
        reminderId: inst.reminderId,
        title,
        summary: summaryText,
        finalDate: inst.finalDate,
        time: inst.time,
        attempts,
        lastAttemptAt: now.toISOString(),
      };
      try {
        await postWebhook({ url, secret, body, fetchImpl, now });
        recMap.set(inst.key, { ...base, status: 'sent', sentAt: now.toISOString(), error: null });
        summary.sent++;
        summary.sentItems.push({ key: inst.key, title, summary: summaryText });
      } catch (err) {
        const message = String(err?.message || err).slice(0, 300);
        recMap.set(inst.key, { ...base, status: 'failed', sentAt: existing?.sentAt || null, error: message });
        summary.failed++;
        summary.ok = false;
        summary.errors.push(message);
      }
      dirty = true;
    }

    if (dirty) {
      const nextRecords = Array.from(recMap.values())
        .sort((a, b) => String(b.lastAttemptAt || '').localeCompare(String(a.lastAttemptAt || '')))
        .slice(0, 1000);
      writeJsonAtomic(deliveriesFile, { records: nextRecords });
    }

    if (summary.sent > 0 || summary.failed > 0) {
      const detail = summary.sentItems.map((s) => s.title).join(' | ');
      appendLog(
        toolsDir,
        `sent=${summary.sent} failed=${summary.failed} due=${summary.due}${detail ? ' items=' + detail : ''}${
          summary.errors.length ? ' errors=' + summary.errors.join(' ; ') : ''
        }`,
      );
    }
    return summary;
  } catch (err) {
    summary.ok = false;
    summary.errors.push(String(err?.message || err).slice(0, 300));
    if (!dryRun) appendLog(toolsDir, `run error: ${String(err?.stack || err)}`);
    return summary;
  } finally {
    if (lock) {
      try {
        fs.unlinkSync(lock);
      } catch {
        /* ignore */
      }
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runNotifier()
    .then((s) => {
      process.stdout.write(JSON.stringify(s) + '\n');
      if (!s.ok) process.exitCode = 1;
    })
    .catch((err) => {
      process.stderr.write(String(err?.stack || err) + '\n');
      process.exitCode = 1;
    });
}
