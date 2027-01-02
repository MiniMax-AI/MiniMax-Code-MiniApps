// store.mjs — 万能提醒：数据目录（可在 data-root.txt 配置，默认 文档\万能提醒）、JSON 原子读写、加密照片文件、备份、工具同步
import { readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadOrCreateKey } from './crypto.mjs';
import { resolveNodePath, writeRunPs1, writeRunHiddenVbs } from './scheduler.mjs';
import { isValidTime } from './engine.mjs';

// 数据目录默认值（不受 data-root.txt 影响）：Windows 为 文档\万能提醒，其它平台为 ~/万能提醒
export function defaultDataRootDir() {
  const home = os.homedir();
  return process.platform === 'win32' ? path.join(home, 'Documents', '万能提醒') : path.join(home, '万能提醒');
}

// data-root.txt 配置文件位置（<LOCALAPPDATA>\万能提醒\data-root.txt，与 appDataDir 同一份解析逻辑）
export function dataRootConfigFile(env = process.env) {
  return path.join(appDataDir(env), 'data-root.txt');
}

// 读取 data-root.txt：返回 { configFile, configured }（读不到/空 → configured 为空串）
export function readDataRootConfig(env = process.env) {
  const configFile = dataRootConfigFile(env);
  let configured = '';
  try {
    configured = readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '').trim();
  } catch {
    /* 无配置文件或读取失败 → 视为未配置 */
  }
  return { configFile, configured };
}

// 写入 data-root.txt（目录不存在则创建；内容为规范化后的绝对路径 + 换行）
export async function writeDataRootConfig(dir, env = process.env) {
  const normalized = normalizeDataDirPath(dir);
  await fsp.mkdir(appDataDir(env), { recursive: true });
  await atomicWriteFile(dataRootConfigFile(env), normalized + '\n');
}

// 清除 data-root.txt（恢复默认目录用；文件不存在忽略）
export async function clearDataRootConfig(env = process.env) {
  try {
    await fsp.unlink(dataRootConfigFile(env));
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
}

// 校验并规范化用户填写的「数据目录」路径（同步纯函数）：
// 非空、不超过 500 字、不含控制字符、必须是绝对路径；返回 path.resolve 规范化后的路径。
export function normalizeDataDirPath(input) {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) throw new Error('请填写数据目录路径');
  if (trimmed.length > 500) throw new Error('路径过长（最多 500 个字符）');
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('路径不能包含换行或控制字符');
  const isAbs =
    process.platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(trimmed) || /^\\\\[^\\]/.test(trimmed) : /^\//.test(trimmed);
  if (!isAbs) throw new Error('请填写完整路径（例如 D:\\万能提醒）');
  return path.resolve(trimmed);
}

// 数据目录解析（与 notify.mjs 保持同一份逻辑）：
// 1. 配置文件 <LOCALAPPDATA>/万能提醒/data-root.txt 存在且非空 → 用其中路径（可指向网盘等自定义位置）；
// 2. 否则用默认目录：Windows 为 文档\万能提醒，其它平台为 ~/万能提醒。
export function defaultDataRoot(env = process.env) {
  const { configured } = readDataRootConfig(env);
  if (configured) return configured;
  return defaultDataRootDir();
}

export const TOOL_FILES = ['engine.mjs', 'health.mjs', 'crypto.mjs', 'feishu.mjs', 'notify.mjs', 'table.mjs'];
// 备份包含的数据文件；settings.json 不在内（设置文件保存在本机密钥目录，不进同步盘）
export const DATA_FILES = ['reminders.json', 'holidays.json', 'deliveries.json', 'checkins.json', 'completions.json'];

// 本机非同步配置目录：{LOCALAPPDATA}\万能提醒（密钥、设置文件 settings.json 与云端连接信息 remote.json 都放这里，不进同步盘）。
// Mini App 运行时进程可能没有 LOCALAPPDATA 环境变量，此时按 Windows 默认结构用 ~/AppData/Local，
// 保证运行时与计划任务（自带 LOCALAPPDATA）解析到同一路径。
export function appDataDir(env = process.env) {
  const localAppData = String((env && env.LOCALAPPDATA) || '').trim();
  const home = os.homedir();
  const base =
    localAppData ||
    (process.platform === 'win32' ? path.join(home, 'AppData', 'Local') : path.join(home, '.wanneng-tixing'));
  return path.join(base, '万能提醒');
}

// 密钥固定放在 %LOCALAPPDATA%\万能提醒\master.key（与 appDataDir 同一份解析逻辑）
export function defaultKeyFile() {
  return path.join(appDataDir(), 'master.key');
}

export const DEFAULT_DOC_CATEGORIES = ['身份证', '护照', '港澳通行证', '台湾通行证', '驾照', '行驶证', '居住证', '签证', '保险单', '其他'];
export const DEFAULT_GEN_CATEGORIES = ['年检', '续保', '会员到期', '合同', '考试', '还款', '其他'];
// 记录 #2：健康提醒独立分类集合（就这七个）
export const DEFAULT_HEALTH_CATEGORIES = ['喝水', '久坐', '跑步', '睡眠', '护眼', '冥想', '其他'];
export const CATEGORY_MAX_COUNT = 50;
export const CATEGORY_MAX_LEN = 30;

// 分类列表规范化：非数组回退默认；数组内去空、trim、截到 30 字、去重（保序）、最多 50 个；空数组保留为空
export function normalizeCategoryList(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const s = item.trim().slice(0, CATEGORY_MAX_LEN);
    if (!s || out.includes(s)) continue;
    out.push(s);
    if (out.length >= CATEGORY_MAX_COUNT) break;
  }
  return out;
}

export function defaultSettings() {
  return {
    version: 1,
    defaultTime: '09:00',
    defaultPolicy: 'advance',
    defaultWeekendPolicy: 'advance',
    defaultHolidayPolicy: 'advance',
    // 批次 C24：周末日（0=周日 … 6=周六）；默认周六 + 周日
    weekendDays: DEFAULT_WEEKEND_DAYS.slice(),
    // 批次 C26：界面语言（默认 en；zh 为可选）
    uiLang: 'en',
    docCategories: DEFAULT_DOC_CATEGORIES.slice(),
    genCategories: DEFAULT_GEN_CATEGORIES.slice(),
    healthCategories: DEFAULT_HEALTH_CATEGORIES.slice(),
    annualPromptDates: ['12-31'],
    annualPromptTime: '09:00',
    catchupDays: 0,
    // 记录 #6：每周健康执行情况汇总（day 0=周日 … 6=周六；默认周日晚 20:00）
    weeklySummary: { enabled: true, day: 0, time: '20:00' },
    // 记录 #16：部署形态与端口（只留不敏感项；云端 host/user 只存本机 remote.json）
    deployment: { mode: 'cloud', localPort: 8787, remotePort: 8787, sshPort: 22 },
    lastBackupAt: '',
  };
}

// 记录 #16：部署设置归一化（读入/写入时兜底，非法值回落默认）
function pickDeployPort(value, fallback) {
  if (typeof value !== 'number' && typeof value !== 'string') return fallback;
  if (typeof value === 'string' && !value.trim()) return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

export function normalizeDeploymentSettings(value) {
  const d = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    mode: d.mode === 'local' || d.mode === 'cloud' ? d.mode : 'cloud',
    localPort: pickDeployPort(d.localPort, 8787),
    remotePort: pickDeployPort(d.remotePort, 8787),
    sshPort: pickDeployPort(d.sshPort, 22),
  };
}

// 批次 C24：周末日（0=周日 … 6=周六）；默认 [0,6]（周六 + 周日）
export const DEFAULT_WEEKEND_DAYS = [0, 6];

// 批次 C24：周末日设置归一化（读入内存时兜底，非法值回落默认；空数组保留 = 没有固定周末）
export function normalizeWeekendDays(value) {
  if (!Array.isArray(value)) return DEFAULT_WEEKEND_DAYS.slice();
  const out = [];
  for (const item of value) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    if (!out.includes(n)) out.push(n);
  }
  out.sort((a, b) => a - b);
  if (out.length >= 7) return DEFAULT_WEEKEND_DAYS.slice();
  return out;
}

// 记录 #6：每周健康汇总设置归一化（读入内存时兜底，非法值回落默认）
export function normalizeWeeklySummarySettings(value) {
  const ws = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const enabled = typeof ws.enabled === 'boolean' ? ws.enabled : true;
  const dayNum = Number(ws.day);
  const day = Number.isInteger(dayNum) && dayNum >= 0 && dayNum <= 6 ? dayNum : 0;
  const time = isValidTime(ws.time) ? ws.time : '20:00';
  return { enabled, day, time };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(file) {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

export async function atomicWriteFile(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, data);
  for (let i = 0; i < 4; i++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (err) {
      if (i === 3) {
        try {
          await fsp.unlink(tmp);
        } catch {
          /* ignore */
        }
        throw err;
      }
      await sleep(70 * (i + 1));
    }
  }
}

export class Store {
  constructor({ pluginRoot, dataRoot, keyFile } = {}) {
    this.pluginRoot = pluginRoot;
    // 数据目录来源：runtime（运行环境注入）/ env（环境变量 WANNENG_DATA_DIR）/ file（data-root.txt 自定义）/ default（默认位置）
    if (dataRoot) {
      this.dataRoot = dataRoot;
      this.dataRootSource = 'runtime';
    } else if (process.env.WANNENG_DATA_DIR) {
      this.dataRoot = process.env.WANNENG_DATA_DIR;
      this.dataRootSource = 'env';
    } else {
      const { configured } = readDataRootConfig();
      if (configured) {
        this.dataRoot = configured;
        this.dataRootSource = 'file';
      } else {
        this.dataRoot = defaultDataRootDir();
        this.dataRootSource = 'default';
      }
    }
    this.dataDir = path.join(this.dataRoot, 'data');
    this.photoDir = path.join(this.dataDir, 'photos');
    this.fileDir = path.join(this.dataDir, 'files');
    this.toolsDir = path.join(this.dataRoot, 'tools');
    this.backupDir = path.join(this.dataRoot, 'backups');
    this.keyFile = keyFile || process.env.WANNENG_KEY_FILE || defaultKeyFile();
    // 设置文件与 master.key 同目录（默认 %LOCALAPPDATA%\万能提醒），随密钥留在本机，不进同步盘
    this.appDataDir = path.dirname(this.keyFile);
    this.settingsFile = path.join(this.appDataDir, 'settings.json');
    this.key = null;
    this.toolSyncError = '';
    this.migrationError = '';
  }

  async init() {
    await fsp.mkdir(this.appDataDir, { recursive: true });
    await fsp.mkdir(this.dataDir, { recursive: true });
    await fsp.mkdir(this.photoDir, { recursive: true });
    await fsp.mkdir(this.fileDir, { recursive: true });
    await fsp.mkdir(this.toolsDir, { recursive: true });
    await fsp.mkdir(this.backupDir, { recursive: true });
    this.key = loadOrCreateKey(this.keyFile);
    await this.migrateSettings();
    await this.ensureDefault('reminders.json', { version: 1, reminders: [] });
    await this.ensureDefault('holidays.json', { version: 1, years: {} });
    await this.ensureDefault('deliveries.json', { version: 1, records: [] });
    await this.ensureDefault('checkins.json', { version: 1, records: [] });
    await this.ensureDefault('completions.json', { version: 1, items: [] });
    await this.syncTools();
  }

  // 文件实际路径：settings.json 在密钥目录（本机），其余数据文件在数据目录（可同步）
  filePath(name) {
    return name === 'settings.json' ? this.settingsFile : path.join(this.dataDir, name);
  }

  // 设置文件迁移到密钥同目录（幂等，init 时调用）：
  // - 新位置已有 settings.json → 以新位置为准，数据目录里的旧文件（如有）删除；
  // - 新位置没有、数据目录里有旧文件 → 旧文件是 JSON 对象则原样搬到新位置并删除旧文件；
  //   旧文件损坏/不是对象 → 不动旧文件（保留现场），新位置写默认设置并记录 migrationError；
  // - 两处都没有 → 新位置写默认设置。
  // 删除失败不阻塞启动，只记录 migrationError。
  async migrateSettings() {
    const legacy = path.join(this.dataDir, 'settings.json');
    const newExists = await fileExists(this.settingsFile);
    const legacyExists = await fileExists(legacy);
    let legacyObj = null;
    let legacyErr = '';
    if (!newExists && legacyExists) {
      try {
        const parsed = JSON.parse((await fsp.readFile(legacy, 'utf8')).replace(/^\uFEFF/, ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) legacyObj = parsed;
        else legacyErr = '旧设置文件不是 JSON 对象，未迁移';
      } catch (err) {
        legacyErr = `旧设置文件解析失败，未迁移：${String(err?.message || err).slice(0, 120)}`;
      }
    }
    if (!newExists) {
      await atomicWriteFile(this.settingsFile, JSON.stringify(legacyObj || defaultSettings(), null, 2) + '\n');
    }
    if (legacyErr) this.migrationError = legacyErr;
    // 新位置就绪后清掉数据目录里的旧 settings.json（已迁移成功，或新位置已有设置时以新位置为准）；
    // 只清理这一个文件，不动数据目录其它文件；损坏的旧文件保留原样。
    if (legacyExists && (newExists || legacyObj)) {
      try {
        await fsp.unlink(legacy);
      } catch (err) {
        this.migrationError =
          this.migrationError || `旧设置文件删除失败：${String(err?.message || err).slice(0, 120)}`;
      }
    }
  }

  async ensureDefault(name, def) {
    const file = this.filePath(name);
    try {
      await fsp.access(file);
    } catch {
      await atomicWriteFile(file, JSON.stringify(def, null, 2) + '\n');
    }
  }

  async readJson(name, fallback) {
    try {
      const text = await fsp.readFile(this.filePath(name), 'utf8');
      return JSON.parse(text);
    } catch {
      return fallback;
    }
  }

  async writeJson(name, obj) {
    await atomicWriteFile(this.filePath(name), JSON.stringify(obj, null, 2) + '\n');
  }

  async loadAll() {
    const [reminders, holidays, settings, deliveries] = await Promise.all([
      this.readJson('reminders.json', { version: 1, reminders: [] }),
      this.readJson('holidays.json', { version: 1, years: {} }),
      this.readJson('settings.json', defaultSettings()),
      this.readJson('deliveries.json', { version: 1, records: [] }),
    ]);
    const rawSettings = settings && typeof settings === 'object' ? settings : {};
    const mergedSettings = { ...defaultSettings(), ...rawSettings };
    // 旧设置文件缺少新字段时，回退沿用旧的 defaultPolicy
    if (rawSettings.defaultWeekendPolicy === undefined && rawSettings.defaultPolicy !== undefined) {
      mergedSettings.defaultWeekendPolicy = rawSettings.defaultPolicy;
    }
    if (rawSettings.defaultHolidayPolicy === undefined && rawSettings.defaultPolicy !== undefined) {
      mergedSettings.defaultHolidayPolicy = rawSettings.defaultPolicy;
    }
    // 分类列表：缺失/非数组回退默认；数组存在（含空数组）则按规则清洗后保留
    mergedSettings.docCategories = normalizeCategoryList(rawSettings.docCategories, DEFAULT_DOC_CATEGORIES);
    mergedSettings.genCategories = normalizeCategoryList(rawSettings.genCategories, DEFAULT_GEN_CATEGORIES);
    mergedSettings.healthCategories = normalizeCategoryList(rawSettings.healthCategories, DEFAULT_HEALTH_CATEGORIES);
    // 每周健康汇总：缺省/非对象回退默认；非法字段回落默认（只合并进内存，不改写磁盘）
    mergedSettings.weeklySummary = normalizeWeeklySummarySettings(rawSettings.weeklySummary);
    // 批次 C24：周末日（老数据没有该字段 → 补默认 [0,6]，不是空数组）
    mergedSettings.weekendDays = normalizeWeekendDays(rawSettings.weekendDays);
    // 批次 C26：界面语言（只接受 zh / en，其余回落 en）
    mergedSettings.uiLang = rawSettings.uiLang === 'zh' ? 'zh' : 'en';
    // 记录 #16：部署设置归一化（同样只合并进内存，不改写磁盘）
    mergedSettings.deployment = normalizeDeploymentSettings(rawSettings.deployment);
    return {
      reminders: Array.isArray(reminders.reminders) ? reminders.reminders : [],
      holidays: holidays && typeof holidays === 'object' && holidays.years ? holidays : { version: 1, years: {} },
      settings: mergedSettings,
      deliveries: deliveries && Array.isArray(deliveries.records) ? deliveries : { version: 1, records: [] },
    };
  }

  // 把通知引擎/发送器同步到数据目录 tools/，计划任务只依赖数据目录，不依赖会话工作区
  async syncTools() {
    if (!this.pluginRoot) return;
    const srcDir = path.join(this.pluginRoot, 'miniapp', 'node');
    try {
      for (const name of TOOL_FILES) {
        const src = await fsp.readFile(path.join(srcDir, name), 'utf8');
        let cur = null;
        try {
          cur = await fsp.readFile(path.join(this.toolsDir, name), 'utf8');
        } catch {
          cur = null;
        }
        if (cur !== src) await atomicWriteFile(path.join(this.toolsDir, name), src);
      }
      const nodePath = resolveNodePath();
      if (nodePath) {
        writeRunPs1(this.toolsDir, nodePath);
        writeRunHiddenVbs(this.toolsDir);
      }
      this.toolSyncError = '';
    } catch (err) {
      this.toolSyncError = String(err?.message || err);
    }
  }

  photoFile(reminderId, photoId) {
    if (!/^[A-Za-z0-9_-]+$/.test(reminderId) || !/^[A-Za-z0-9_-]+$/.test(photoId)) {
      throw new Error('非法的文件标识');
    }
    return path.join(this.photoDir, reminderId, `${photoId}.bin`);
  }

  async writePhotoFile(reminderId, photoId, buffer) {
    const dir = path.join(this.photoDir, reminderId);
    await fsp.mkdir(dir, { recursive: true });
    const file = this.photoFile(reminderId, photoId);
    await atomicWriteFile(file, buffer);
  }

  async readPhotoFile(reminderId, photoId) {
    return fsp.readFile(this.photoFile(reminderId, photoId));
  }

  async deleteReminderPhotos(reminderId) {
    if (!/^[A-Za-z0-9_-]+$/.test(reminderId)) return;
    await fsp.rm(path.join(this.photoDir, reminderId), { recursive: true, force: true });
  }

  async deletePhotoFile(reminderId, photoId) {
    try {
      await fsp.unlink(this.photoFile(reminderId, photoId));
    } catch {
      /* ignore */
    }
  }

  dataFilePath(reminderId, fileId) {
    if (!/^[A-Za-z0-9_-]+$/.test(reminderId) || !/^[A-Za-z0-9_-]+$/.test(fileId)) {
      throw new Error('非法的文件标识');
    }
    return path.join(this.fileDir, reminderId, `${fileId}.bin`);
  }

  async writeDataFile(reminderId, fileId, buffer) {
    const dir = path.join(this.fileDir, reminderId);
    await fsp.mkdir(dir, { recursive: true });
    const file = this.dataFilePath(reminderId, fileId);
    await atomicWriteFile(file, buffer);
  }

  async readDataFile(reminderId, fileId) {
    return fsp.readFile(this.dataFilePath(reminderId, fileId));
  }

  async deleteDataFile(reminderId, fileId) {
    try {
      await fsp.unlink(this.dataFilePath(reminderId, fileId));
    } catch {
      /* ignore */
    }
  }

  async deleteReminderFiles(reminderId) {
    if (!/^[A-Za-z0-9_-]+$/.test(reminderId)) return;
    await fsp.rm(path.join(this.fileDir, reminderId), { recursive: true, force: true });
  }

  async backup() {
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(
      now.getMinutes(),
    )}${pad2(now.getSeconds())}`;
    const dest = path.join(this.backupDir, stamp);
    await fsp.mkdir(dest, { recursive: true });
    for (const name of DATA_FILES) {
      try {
        await fsp.copyFile(path.join(this.dataDir, name), path.join(dest, name));
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
    }
    try {
      await fsp.cp(path.join(this.dataDir, 'photos'), path.join(dest, 'photos'), { recursive: true });
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    try {
      await fsp.cp(path.join(this.dataDir, 'files'), path.join(dest, 'files'), { recursive: true });
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    await fsp.writeFile(
      path.join(dest, 'backup-meta.json'),
      JSON.stringify({ createdAt: now.toISOString(), note: '数据目录加密快照；密钥与设置文件不在备份内，保存在本机' }, null, 2) + '\n',
    );
    await this.rotateBackups(10);
    return { name: stamp, at: now.toISOString() };
  }

  async rotateBackups(keep) {
    const entries = (await fsp.readdir(this.backupDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const remove = entries.slice(0, Math.max(0, entries.length - keep));
    for (const name of remove) {
      await fsp.rm(path.join(this.backupDir, name), { recursive: true, force: true });
    }
  }

  async lastBackupName() {
    try {
      const entries = (await fsp.readdir(this.backupDir, { withFileTypes: true }))
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
      return entries[entries.length - 1] || '';
    } catch {
      return '';
    }
  }
}
