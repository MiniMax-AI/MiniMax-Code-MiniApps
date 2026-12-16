// @ts-check

/**
 * 系统托盘图标（**真的托盘图标**，不是画出来的假货）。
 *
 * ## 现状（2026-11-26 查实）
 *
 * Mini App 的 Node 运行时是**宿主拉起的普通 Node 子进程**：
 *   · 没有 Electron 的 Tray / nativeImage；
 *   · 宿主自己那个 electron.Tray（宿主安装包 里能搜到）只服务宿主自己的录屏控制台，
 *     **不暴露给插件**；
 *   · 宿主给 Mini App 的窗口能力里只有 update({visible:false})
 *     （能隐藏窗口、页面继续跑），**没有**托盘接口。
 *
 * ⇒ 插件没法「挂一个托盘图标到宿主身上」。
 *
 * ## 那就自己做一个真的
 *
 * Windows 本身就有托盘：System.Windows.Forms.NotifyIcon。
 * 本模块起一个**长期驻留的 PowerShell 进程**当托盘宿主：
 *   · 图标 = 插件自己的 Bunny 头像（运行时用 System.Drawing 把 PNG 转成 ICO）；
 *   · 右键菜单 = 原生菜单：显示悬浮球 / 退出；
 *   · 点菜单 ⇒ 往插件数据目录写一个**动作文件**。
 *
 * ## 为什么用文件而不是 HTTP
 *
 * 宿主给插件的 HTTP 端口带**回环鉴权**（每个进程一次性口令），
 * 插件代码**拿不到**那个口令（宿主明说插件代码永远看不到凭据），
 * 所以托盘进程**没法**直接调插件的 HTTP 接口。
 * 文件信箱（动作文件 + 心跳文件）是这条路上唯一不依赖凭据的通道。
 *
 * @module miniapp/node/tray
 */

import { spawn } from 'node:child_process';
import { readFile, writeFile, rename, unlink, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 托盘宿主脚本（跟本文件同目录）。 */
export const TRAY_SCRIPT_NAME = 'tray-agent.ps1';

/**
 * 这台机器能不能做托盘。
 *
 * ⚠️ 只有 Windows 有托盘这个概念。非 Windows ⇒ 直接说不行（不 spawn 进程）。
 *
 * @param {string} [platform]
 * @returns {boolean}
 */
export function traySupported(platform = process.platform) {
  return String(platform) === 'win32';
}

/**
 * 托盘动作文件（托盘进程 → 插件）。
 * @param {string} dataDir
 * @returns {string}
 */
export function trayActionFile(dataDir) {
  return join(String(dataDir || ''), 'tray-action.json');
}

/**
 * 插件心跳文件（插件 → 托盘进程）：托盘靠它判断「插件是不是还活着」。
 * @param {string} dataDir
 * @returns {string}
 */
export function trayHeartbeatFile(dataDir) {
  return join(String(dataDir || ''), 'tray-heartbeat.json');
}

/**
 * 托盘自己的心跳文件（托盘进程 → 插件）：插件靠它判断托盘在不在。
 * @param {string} dataDir
 * @returns {string}
 */
export function trayAliveFile(dataDir) {
  return join(String(dataDir || ''), 'tray-alive.json');
}

/**
 * 托盘宿主脚本的绝对路径。
 *
 * ⚠️ 用 import.meta.url 定位（不靠 pluginRoot）：
 *   发布出去的运行时包落在临时目录，靠「上两级」之类的相对推断会指错地方。
 *
 * @returns {string}
 */
export function trayScriptPath() {
  return join(dirname(fileURLToPath(import.meta.url)), TRAY_SCRIPT_NAME);
}

/**
 * 插件自己的图标（PNG）路径。
 * @returns {string}
 */
export function trayIconPath() {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'assets', 'bunny-avatar.png');
}

/**
 * 写一个 JSON 文件（先写临时文件再改名 ⇒ 读的人不会读到半截）。
 * @param {string} file
 * @param {Record<string, unknown>} payload
 */
async function writeJsonSafe(file, payload) {
  const tmp = file + '.tmp';
  await writeFile(tmp, JSON.stringify(payload), 'utf8');
  await rename(tmp, file);
}

/**
 * 读托盘动作（读走即清空 ⇒ 同一条动作不会被处理两次）。
 *
 * @param {string} dataDir
 * @returns {Promise<{action: string, at: number}>}
 */
export async function readTrayAction(dataDir) {
  const file = trayActionFile(dataDir);
  try {
    const raw = await readFile(file, 'utf8');
    await unlink(file).catch(() => {});
    // ⚠️⚠️ **BOM 要自己剥**（2026-11-26 实机踩出来的坑）：
    //   托盘那侧是 PowerShell 5.1，它写文件用 `Out-File -Encoding utf8` ⇒ **带 BOM**；
    //   而 JSON.parse('\uFEFF{...}') 直接抛异常 ⇒ 动作被**静默吞掉**
    //   （文件被删了，状态却一点没变 ⇒ 看起来像「点了没反应」）。
    //   这里把 BOM 和首尾空白都去掉再解析。
    const parsed = JSON.parse(String(raw).replace(/^\uFEFF/, '').trim());
    return {
      action: String(parsed?.action ?? ''),
      at: Number(parsed?.at ?? 0),
    };
  } catch {
    return { action: '', at: 0 };
  }
}

/**
 * 写插件心跳（托盘进程据此判断插件是不是还活着）。
 * @param {string} dataDir
 * @returns {Promise<void>}
 */
export async function writeTrayHeartbeat(dataDir) {
  try {
    await mkdir(String(dataDir || ''), { recursive: true });
    await writeJsonSafe(trayHeartbeatFile(dataDir), { at: Date.now() });
  } catch {
    /* 写不进去就算了 */
  }
}

/**
 * 托盘是不是还活着（读它的心跳）。
 * @param {string} dataDir
 * @param {{maxAgeMs?: number}} [options]
 * @returns {Promise<boolean>}
 */
export async function trayAlive(dataDir, options = {}) {
  const maxAgeMs = Number(options.maxAgeMs) > 0 ? Number(options.maxAgeMs) : 15000;
  try {
    const raw = await readFile(trayAliveFile(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    const at = Number(parsed?.at ?? 0);
    return !!at && Date.now() - at <= maxAgeMs;
  } catch {
    return false;
  }
}

/**
 * 起托盘。
 *
 * @param {{
 *   dataDir: string,
 *   title?: string,
 *   showText?: string,
 *   quitText?: string,
 *   logger?: {info?: Function, warn?: Function, error?: Function},
 *   spawnFn?: Function,
 *   platform?: string,
 * }} options
 * @returns {Promise<{ok: boolean, pid: number, reason: string, stop: () => void}>}
 */
export async function startTray(options) {
  const dataDir = String(options?.dataDir || '');
  const platform = String(options?.platform || process.platform);
  const logger = options?.logger || {};
  const empty = { ok: false, pid: 0, reason: '', stop: () => {} };

  if (!traySupported(platform)) {
    return { ...empty, reason: '这台机器没有系统托盘（仅 Windows 支持）' };
  }
  const script = trayScriptPath();
  if (!existsSync(script)) {
    return { ...empty, reason: '托盘宿主脚本不在预期位置' };
  }
  const icon = trayIconPath();
  if (!existsSync(icon)) {
    return { ...empty, reason: '托盘图标文件不在预期位置' };
  }

  const spawnFn = typeof options?.spawnFn === 'function' ? options.spawnFn : spawn;
  try {
    const child = spawnFn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-DataDir',
        dataDir,
        '-IconPath',
        icon,
        '-Title',
        String(options?.title || 'Bunny Ball'),
        '-ShowText',
        String(options?.showText || 'Show'),
        '-QuitText',
        String(options?.quitText || 'Quit'),
      ],
      { detached: false, windowsHide: true, stdio: 'ignore' }
    );
    const pid = Number(child?.pid ?? 0);
    logger.info?.('bunny_ball.tray.started', { pid });
    return {
      ok: true,
      pid,
      reason: '',
      stop: () => {
        try {
          child?.kill?.();
        } catch {
          /* 杀不掉就算了 */
        }
      },
    };
  } catch (error) {
    return {
      ...empty,
      reason: '起托盘进程失败：' + (error instanceof Error ? error.message : 'unknown'),
    };
  }
}
