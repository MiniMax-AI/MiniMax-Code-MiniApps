// charge-limit 领域服务 — 所有本机数据访问集中在这里。
// Node 层负责取数与校验，Client 层只负责呈现。

import { open, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';

export const TARGET_FILE = '/Library/Application Support/charge-limit/target';
export const ACONLY_FILE = '/Library/Application Support/charge-limit/ac-only';
export const LOG_FILE = '/Library/Logs/charge-limit.log';

const SMC_BIN = '/usr/local/bin/smc';
const PMSET_BIN = '/usr/bin/pmset';
const IOREG_BIN = '/usr/sbin/ioreg';
const LAUNCHCTL_BIN = '/bin/launchctl';
const DAEMON_LABEL = 'com.local.chargelimit';

export const MIN_LIMIT = 50;
export const MAX_LIMIT = 100;

/** @type {Set<import('node:child_process').ChildProcess>} */
const activeChildren = new Set();

export class ValidationError extends Error {}

/**
 * 运行一个固定命令（无 shell、无变量插值）。
 * @param {string} command
 * @param {string[]} args
 * @param {{timeout?: number, maxBuffer?: number}} [options]
 */
export function run(command, args, options = {}) {
  const { timeout = 5000, maxBuffer = 512 * 1024 } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(command, args, { timeout, maxBuffer, encoding: 'utf8' }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
        });
      });
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
      return;
    }
    activeChildren.add(child);
    child.once('close', () => activeChildren.delete(child));
  });
}

/** 终止所有仍在运行的子进程。 */
export function killChildren() {
  for (const child of activeChildren) {
    try { child.kill('SIGTERM'); } catch { /* 进程可能已退出 */ }
  }
  activeChildren.clear();
}

/** @param {string} path */
export async function readTextFile(path) {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * 就地写入一个已存在且对当前用户可写的设置文件。
 *
 * 目标目录 `/Library/Application Support/charge-limit/` 归 root 所有、用户不可写，
 * 所以无法在其中创建临时文件，也就无法使用「临时文件 + rename」的原子写。
 * 这是有意为之：目录不可写意味着普通用户不能删除或替换这两个文件，
 * root 守护进程读取时也就不会跟随用户放置的符号链接。
 *
 * 折中做法：用 'r+' 打开（不截断），在偏移 0 处写入，文件因此永远不会变成空文件。
 * 新内容比旧内容长时，读取方可能看到部分内容（例如 "10"），
 * 但守护进程会校验取值范围，非法值一律跳过并保留上一轮的设置，不会写入错误的上限。
 *
 * Writes in place without truncating. The directory is root-owned on purpose, so a
 * temp+rename write is impossible; 'r+' keeps the file non-empty, and the daemon
 * rejects an out-of-range value instead of applying it.
 * @param {string} path
 * @param {string} content
 */
export async function writeSetting(path, content) {
  const handle = await open(path, 'r+');
  try {
    await handle.write(content, 0, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** @param {string} stdout */
export function parseBclm(stdout) {
  const match = /BCLM\s+\[[^\]]*\]\s+(\d+)/.exec(stdout);
  return match ? Number(match[1]) : null;
}

/** @param {string} text */
export function parseLowPowerMode(text) {
  /** @type {{battery: number|null, ac: number|null}} */
  const result = { battery: null, ac: null };
  let section = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === 'Battery Power:') { section = 'battery'; continue; }
    if (line === 'AC Power:') { section = 'ac'; continue; }
    if (!section) continue;
    const match = /^lowpowermode\s+(\d+)/.exec(line);
    if (match) result[section] = Number(match[1]);
  }
  return result;
}

/** @param {string} text */
export function parseBattery(text) {
  const lines = text.trim().split('\n').filter(Boolean);
  const line = lines[lines.length - 1] ?? '';
  const percent = /(\d+)%/.exec(line);
  const status = /;\s*(not charging|finishing charge|discharging|charging|charged)/.exec(line);
  const source = /drawing from '([^']+)'/.exec(text);
  return {
    percent: percent ? Number(percent[1]) : null,
    status: status ? status[1] : null,
    source: source ? source[1] : null,
    onAc: /AC attached/.test(line),
  };
}

/** @param {string} text */
export function parseIoreg(text) {
  const number = (re) => {
    const match = re.exec(text);
    return match ? Number(match[1]) : null;
  };
  const flag = (re) => {
    const match = re.exec(text);
    return match ? match[1] : null;
  };
  return {
    amperage: number(/\s"Amperage" = (-?\d+)/),
    systemLoad: number(/"SystemLoad"=(\d+)/),
    maxCapacity: number(/\s"MaxCapacity" = (\d+)/),
    currentCapacity: number(/\s"CurrentCapacity" = (\d+)/),
    designCapacity: number(/\s"DesignCapacity" = (\d+)/),
    cycleCount: number(/\s"CycleCount" = (\d+)/),
    adapterWatts: number(/"Watts"=(\d+)/),
    isCharging: flag(/\s"IsCharging" = (Yes|No)/),
    fullyCharged: flag(/\s"FullyCharged" = (Yes|No)/),
    externalConnected: flag(/\s"ExternalConnected" = (Yes|No)/),
  };
}

/** @param {string} text */
export function parseDaemon(text) {
  if (!text) return { loaded: false, state: null, runIntervalSeconds: null };
  const state = /^\s*state = (.+)$/m.exec(text);
  const interval = /run interval = (\d+) seconds/.exec(text);
  return {
    loaded: true,
    state: state ? state[1].trim() : null,
    runIntervalSeconds: interval ? Number(interval[1]) : null,
  };
}

/** @param {number} count */
export async function readLogLines(count) {
  try {
    const text = await readFile(LOG_FILE, 'utf8');
    return text.trim().split('\n').filter(Boolean).slice(-count);
  } catch {
    return [];
  }
}

/** 采集一次完整状态快照。 */
export async function collectStatus(logLines = 6) {
  const [bclmOut, targetRaw, acOnlyRaw, customOut, battOut, ioregOut, daemonOut, log] = await Promise.all([
    run(SMC_BIN, ['-k', 'BCLM', '-r']),
    readTextFile(TARGET_FILE),
    readTextFile(ACONLY_FILE),
    run(PMSET_BIN, ['-g', 'custom']),
    run(PMSET_BIN, ['-g', 'batt']),
    run(IOREG_BIN, ['-r', '-c', 'AppleSmartBattery']),
    run(LAUNCHCTL_BIN, ['print', `system/${DAEMON_LABEL}`]),
    readLogLines(logLines),
  ]);

  const firmwareLimit = bclmOut.ok ? parseBclm(bclmOut.stdout) : null;
  const targetMatch = /\d+/.exec(targetRaw);
  const target = targetMatch ? Number(targetMatch[0]) : null;
  const acOnly = acOnlyRaw === '1' ? 1 : acOnlyRaw === '0' ? 0 : null;
  const lowPowerMode = customOut.ok
    ? parseLowPowerMode(customOut.stdout)
    : { battery: null, ac: null };
  const battery = battOut.ok
    ? parseBattery(battOut.stdout)
    : { percent: null, status: null, source: null, onAc: false };
  const io = ioregOut.ok ? parseIoreg(ioregOut.stdout) : {};
  const daemon = daemonOut.ok
    ? parseDaemon(daemonOut.stdout)
    : { loaded: false, state: null, runIntervalSeconds: null };

  const systemLoadWatts =
    io.systemLoad !== null && io.systemLoad !== undefined ? Math.round(io.systemLoad / 1000) : null;
  const adapterWatts = io.adapterWatts ?? null;
  const headroomWatts =
    systemLoadWatts !== null && adapterWatts !== null ? adapterWatts - systemLoadWatts : null;

  return {
    firmwareLimit,
    displayLimit: firmwareLimit !== null ? firmwareLimit + 3 : null,
    target,
    acOnly,
    lowPowerMode,
    battery,
    amperage: io.amperage ?? null,
    power: { systemLoadWatts, adapterWatts, headroomWatts },
    batteryHealth: {
      cycleCount: io.cycleCount ?? null,
      maxCapacity: io.maxCapacity ?? null,
      designCapacity: io.designCapacity ?? null,
    },
    daemon,
    log,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 设置充电上限。页面只提交数字，这里校验后写入固定的目标文件。
 * @param {unknown} rawValue
 */
export async function setLimit(rawValue) {
  const value = typeof rawValue === 'number' ? rawValue : Number(rawValue);
  if (!Number.isInteger(value) || value < MIN_LIMIT || value > MAX_LIMIT) {
    throw new ValidationError(`上限必须是 ${MIN_LIMIT}-${MAX_LIMIT} 的整数`);
  }
  await writeSetting(TARGET_FILE, `${value}\n`);
  return { value };
}

/**
 * 开关「只用外接电源」。页面只提交布尔值。
 * @param {unknown} rawEnabled
 */
export async function setAcOnly(rawEnabled) {
  if (typeof rawEnabled !== 'boolean') {
    throw new ValidationError('enabled 必须是布尔值');
  }
  await writeSetting(ACONLY_FILE, rawEnabled ? '1\n' : '0\n');
  return { enabled: rawEnabled };
}
