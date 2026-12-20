#!/usr/bin/env node
// @ts-check
/**
 * 全屏让位自检（2026-12-20）。
 *
 * 独立可跑（不依赖 tools/ 开发期判据台）：
 *   node tests/fullscreen-yield-check.mjs
 *
 * 覆盖：
 *   1. decideForegroundFullscreen 纯函数判决（正例 + 反例）；
 *   2. 常驻探针脚本 / 单行解析 / createFullscreenWatcher（假 spawn）+ Windows 实机冒烟；
 *   3. 客户端让位状态机（源码原样抠出来单跑）：进入全屏藏窗、重复不重发、
 *      退出全屏无手势 visible:true 恢复、用户最小化不误显示、探针失联兜底；
 *   4. 客户端/服务端守卫接线（每条都带负向注入：拆掉守卫必须判不过）；
 *   5. 服务端 /api/float-window/fullscreen 路由（真 start() + 注入假探针，不 spawn）。
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

import {
  decideForegroundFullscreen,
  buildFullscreenWatchScript,
  parseFullscreenWatchLine,
  createFullscreenWatcher,
  FULLSCREEN_WATCH_INTERVAL_MS,
  FULLSCREEN_SNAPSHOT_STALE_MS,
} from '../miniapp/node/float-window.mjs';
import { start as startServer } from '../miniapp/node/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const html = readFileSync(join(pluginRoot, 'miniapp/client/index.html'), 'utf8');
const serverSrc = readFileSync(join(pluginRoot, 'miniapp/node/server.mjs'), 'utf8');
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log('  ✓ ' + name + (detail ? ' — ' + detail : '')); }
  else { failed += 1; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

// ------------------------------------------------------------------
// 1. 纯函数判决
// ------------------------------------------------------------------
console.log('\n[FS-1] decideForegroundFullscreen 纯函数判决');
const MON = { left: 0, top: 0, right: 1920, bottom: 1080 };
const baseFg = { handle: 100, title: 'Game', className: 'UnityWndClass', x: 0, y: 0, w: 1920, h: 1080, zoomed: false, visible: true, monitor: MON };
const cases = [
  ['D3D 独占全屏（通知状态 3）⇒ 全屏', { notificationState: 3, foreground: { ...baseFg, w: 1280, h: 720 } }, true, 'd3d-fullscreen'],
  ['演示模式（通知状态 4）⇒ 全屏', { notificationState: 4, foreground: baseFg }, true, 'presentation-mode'],
  ['普通桌面 + 前景窗口盖满整块显示器（无边框全屏）⇒ 全屏', { notificationState: 5, foreground: baseFg }, true, 'covers-monitor'],
  ['多显示器：盖住所在的那块显示器 ⇒ 全屏', { notificationState: 5, foreground: { ...baseFg, x: 1920, w: 2560, h: 1440, monitor: { left: 1920, top: 0, right: 4480, bottom: 1440 } } }, true, 'covers-monitor'],
  ['最大化普通窗口（zoomed）⇒ 不算全屏', { notificationState: 5, foreground: { ...baseFg, h: 1040, zoomed: true } }, false, 'maximized'],
  ['前景窗口只占一块 ⇒ 不算全屏', { notificationState: 5, foreground: { ...baseFg, w: 1200, h: 800 } }, false, 'not-fullscreen'],
  ['前台是悬浮球自己 ⇒ 不算全屏（哪怕系统报 3）', { notificationState: 3, foreground: { ...baseFg, title: 'Bunny 悬浮球' } }, false, 'self'],
  ['桌面壳 Progman ⇒ 不算全屏', { notificationState: 5, foreground: { ...baseFg, title: 'Program Manager', className: 'Progman' } }, false, 'shell'],
  ['任务栏 Shell_TrayWnd ⇒ 不算全屏', { notificationState: 5, foreground: { ...baseFg, className: 'Shell_TrayWnd' } }, false, 'shell'],
  ['无前台窗口 ⇒ 不算全屏', { notificationState: 5, foreground: null }, false, 'no-foreground'],
  ['前台窗口不可见 ⇒ 不算全屏', { notificationState: 5, foreground: { ...baseFg, visible: false } }, false, 'not-visible'],
  ['缺显示器矩形 ⇒ 不算全屏（宁可漏判）', { notificationState: 5, foreground: { ...baseFg, monitor: null } }, false, 'no-monitor'],
];
for (const [name, input, want, wantReason] of cases) {
  const r = decideForegroundFullscreen(input);
  check(name, r.fullscreen === want && r.reason === wantReason, JSON.stringify({ fullscreen: r.fullscreen, reason: r.reason }));
}

// ------------------------------------------------------------------
// 2. 常驻探针脚本 / 解析 / watcher
// ------------------------------------------------------------------
console.log('\n[FS-2] 常驻全屏探针（脚本 / 解析 / watcher）');
const watchScript = buildFullscreenWatchScript({ intervalMs: 250, parentPid: 4242 });
check('脚本查通知状态（SHQueryUserNotificationState，out 参数签名正确）',
  /SHQueryUserNotificationState\(out int state\)/.test(watchScript)
  && /SHQueryUserNotificationState\(out ns\)/.test(watchScript), '');
check('脚本查前台窗口矩形 / 最大化 / 类名 / 显示器矩形',
  /MonitorFromWindow/.test(watchScript) && /GetMonitorInfo/.test(watchScript)
  && /IsZoomed/.test(watchScript) && /GetClassName/.test(watchScript), '');
check('脚本按给定间隔轮询 + 监控父进程（父死自退）',
  /\[BBFs\]::Run\(\$parentPid, 250\)/.test(watchScript) && /\$parentPid = 4242/.test(watchScript)
  && /Thread\.Sleep\(intervalMs\)/.test(watchScript) && /GetProcessById\(parentPid\)/.test(watchScript), '');
const sampleLine = JSON.stringify({ at: 123456, notificationState: 5, foreground: baseFg });
const parsed = parseFullscreenWatchLine(sampleLine, { title: 'Bunny 悬浮球' });
check('单行 JSON 解析 → 与纯函数同口径（盖满显示器 ⇒ 全屏）',
  !!parsed && parsed.fullscreen === true && parsed.reason === 'covers-monitor' && parsed.at === 123456,
  JSON.stringify(parsed && { fullscreen: parsed.fullscreen, reason: parsed.reason }));
check('坏行 / 空行 ⇒ null，不抛', parseFullscreenWatchLine('not-json') === null && parseFullscreenWatchLine('') === null, '');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const pipeLine = [777, 3, 99, b64('游戏窗口'), b64('UnityWndClass'), 0, 0, 1920, 1080, 0, 1, 1, 0, 0, 1920, 1080].join('|');
const parsedPipe = parseFullscreenWatchLine(pipeLine, { title: 'Bunny 悬浮球' });
check('常驻探针紧凑行（| 分隔 + base64 标题）解析 ⇒ D3D 全屏 + 标题还原',
  !!parsedPipe && parsedPipe.fullscreen === true && parsedPipe.reason === 'd3d-fullscreen' && parsedPipe.title === '游戏窗口' && parsedPipe.className === 'UnityWndClass' && parsedPipe.at === 777,
  JSON.stringify(parsedPipe && { fullscreen: parsedPipe.fullscreen, title: parsedPipe.title, at: parsedPipe.at }));

// 假 spawn：验证 start / 数据切行 / 状态快照 / 退出降级 / stop
{
  let spawned = null;
  const fakeSpawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stdout.setEncoding = () => {};
    proc.stderr = new EventEmitter();
    proc.kill = () => { proc.killed = true; proc.emit('exit', 0); };
    spawned = { cmd, args, proc };
    return proc;
  };
  const w = createFullscreenWatcher({ platform: 'win32', spawn: fakeSpawn, intervalMs: 250, staleMs: 1500, title: 'Bunny 悬浮球' });
  check('未 start 时状态 = idle / ok:false', w.getState().ok === false && w.getState().fullscreen === false, w.getState().reason);
  w.start();
  check('start 起了 powershell.exe 且带 -Command',
    !!spawned && /powershell\.exe$/i.test(spawned.cmd) && spawned.args[0] === '-NoProfile' && spawned.args.includes('-Command'), '');
  // 一次吐出两条（第二条是最终状态），跨 chunk 切行也要正确
  const lineA = JSON.stringify({ at: 1000, notificationState: 5, foreground: { ...baseFg, w: 800, h: 600 } }) + '\r\n';
  const lineB = JSON.stringify({ at: 2000, notificationState: 3, foreground: baseFg }) + '\r\n';
  spawned.proc.stdout.emit('data', lineA + lineB.slice(0, 20));
  spawned.proc.stdout.emit('data', lineB.slice(20));
  const st = w.getState();
  check('watcher 快照 = 全屏（D3D 3）且 ok:true', st.ok === true && st.fullscreen === true && st.reason === 'd3d-fullscreen' && st.at === 2000, JSON.stringify({ ok: st.ok, fullscreen: st.fullscreen, reason: st.reason }));
  spawned.proc.emit('exit', 1);
  check('子进程退出 ⇒ 立刻降级为 ok:false（不拿旧快照说还在全屏）', w.getState().ok === false && w.getState().fullscreen === false, w.getState().reason);
  w.stop();
}
// Windows 实机冒烟（只读查询：只取前台窗口信息，不按键、不动窗口）
if (process.platform === 'win32') {
  const real = createFullscreenWatcher({ intervalMs: 200, staleMs: 2000 });
  real.start();
  let ok = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    await new Promise((r) => setTimeout(r, 150));
    const st = real.getState();
    if (st.ok === true) { ok = st; break; }
  }
  real.stop();
  check('Windows 实机：常驻探针 8 秒内给出有效快照（ok:true）',
    !!ok && typeof ok.fullscreen === 'boolean' && typeof ok.reason === 'string',
    ok ? ('fullscreen=' + ok.fullscreen + ' reason=' + ok.reason + ' notif=' + ok.notificationState) : 'timeout');
  if (ok) {
    check('Windows 实机：正常桌面窗口不误判全屏（若当前确实在全屏则允许 fullscreen=true）',
      ok.fullscreen === true || ['not-fullscreen', 'maximized', 'self', 'no-foreground', 'shell', 'no-monitor', 'not-visible'].includes(ok.reason),
      ok.reason);
  }
} else {
  console.log('  - 非 Windows：跳过实机探针冒烟');
}

// ------------------------------------------------------------------
// 3. 客户端让位状态机（源码原样抠出来单跑）
// ------------------------------------------------------------------
console.log('\n[FS-3] 客户端让位状态机（源码单跑）');
const s0 = html.indexOf('/* --- BUNNY_FULLSCREEN_YIELD_START ---');
const e0 = html.indexOf('/* --- BUNNY_FULLSCREEN_YIELD_END ---');
check('客户端能找到让位状态机代码块', s0 > 0 && e0 > s0, s0 + '..' + e0);
const block = s0 > 0 && e0 > s0 ? html.slice(s0, e0) : '';
function buildSandbox(overrides = {}) {
  const deps = {
    mode: 'window', windowHandle: { update: (p) => { deps.updates.push(p); return Promise.resolve({}); }, getState: () => Promise.resolve({}), id: 'surf' },
    lastWindow: { visible: true }, floatHiddenByUser: false, expanded: false,
    updates: [], traces: [], timers: [], topmostCalls: [], syncCalls: 0,
    traceAdd: (k, f) => { deps.traces.push({ k, f }); },
    ensureTopmost: (reason) => { deps.topmostCalls.push(reason); return Promise.resolve(true); },
    syncWindowState: () => { deps.syncCalls += 1; return Promise.resolve({}); },
    syncThinGeometry: () => Promise.resolve(false),
    ...overrides,
  };
  const prelude = [
    'var mode = DEPS.mode;',
    'var windowHandle = DEPS.windowHandle;',
    'var lastWindow = DEPS.lastWindow;',
    'var floatHiddenByUser = DEPS.floatHiddenByUser;',
    'var expanded = DEPS.expanded;',
    'var traceAdd = DEPS.traceAdd;',
    'var ensureTopmost = DEPS.ensureTopmost;',
    'var syncWindowState = DEPS.syncWindowState;',
    'var syncThinGeometry = DEPS.syncThinGeometry;',
    'var autoRestoreArmed = false; var autoRestoreDone = false;',
    'var fullscreenYield = { active: false, hiddenByUs: false, deferShow: false, pollTimer: 0, pollInFlight: false, unknownSince: 0 };',
    'var FULLSCREEN_UNKNOWN_MAX_MS = 15000;',
    'var setTimeout = function (fn, ms) { DEPS.timers.push({ fn: fn, ms: ms }); return DEPS.timers.length; };',
    'var clearTimeout = function () {};',
  ].join('\n');
  const fn = new Function('DEPS', prelude + '\n' + block + '\nreturn { fullscreenYield: fullscreenYield, applyFullscreenSnapshot: applyFullscreenSnapshot, enterFullscreenYield: enterFullscreenYield, exitFullscreenYield: exitFullscreenYield, onFullscreenUnknown: onFullscreenUnknown, applyMinimized: null };');
  const api = fn(deps);
  return { deps, api };
}
{
  // known:false 不切换
  const sb = buildSandbox();
  sb.api.applyFullscreenSnapshot({ known: false, fullscreen: true });
  check('未知快照（known:false）不进入让位', sb.api.fullscreenYield.active === false && sb.deps.updates.length === 0, '');
  // 进入全屏：隐藏
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: true, reason: 'd3d-fullscreen' });
  check('进入全屏 ⇒ active=true 且发 visible:false（宿主 hide，不抢焦点）',
    sb.api.fullscreenYield.active === true && sb.api.fullscreenYield.hiddenByUs === true
    && sb.deps.updates.length === 1 && sb.deps.updates[0].visible === false && Object.keys(sb.deps.updates[0]).length === 1,
    JSON.stringify(sb.deps.updates));
  check('进入全屏留痕 fullscreen.enter', sb.deps.traces.some((t) => t.k === 'fullscreen.enter'), '');
  // 重复快照不重发
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: true, reason: 'd3d-fullscreen' });
  check('重复全屏快照 ⇒ 不重复发隐藏补丁', sb.deps.updates.length === 1, 'updates=' + sb.deps.updates.length);
  // 退出全屏：无手势 visible:true + 定时补置顶
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: false, reason: 'maximized' });
  check('退出全屏 ⇒ active=false 且发 visible:true（无手势 ⇒ 宿主 showInactive，不抢焦点）',
    sb.api.fullscreenYield.active === false && sb.api.fullscreenYield.hiddenByUs === false
    && sb.deps.updates.length === 2 && sb.deps.updates[1].visible === true && Object.keys(sb.deps.updates[1]).length === 1,
    JSON.stringify(sb.deps.updates));
  check('退出全屏留痕 fullscreen.exit + 排一次补置顶定时器',
    sb.deps.traces.some((t) => t.k === 'fullscreen.exit') && sb.deps.timers.some((t) => t.ms === 140), '');
  const topTimer = sb.deps.timers.find((t) => t.ms === 140);
  if (topTimer) topTimer.fn();
  check('定时器到点 ⇒ ensureTopmost(fullscreen-exit)（非 toggle 恢复置顶）',
    sb.deps.topmostCalls.length === 1 && sb.deps.topmostCalls[0] === 'fullscreen-exit', JSON.stringify(sb.deps.topmostCalls));
  await new Promise((r) => setTimeout(r, 20));
  check('显示回来后做一次 syncWindowState(fullscreen-exit) 对齐宿主几何',
    sb.deps.syncCalls === 1, 'sync=' + sb.deps.syncCalls);
}
{
  // 用户自己最小化（floatHiddenByUser）⇒ 不全屏藏、退出也不显示
  const sb = buildSandbox({ floatHiddenByUser: true, lastWindow: { visible: false } });
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: true });
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: false });
  check('用户自己最小化时：进入全屏不重复藏，退出全屏不擅自显示',
    sb.deps.updates.length === 0 && sb.api.fullscreenYield.active === false, JSON.stringify(sb.deps.updates));
}
{
  // 探针失联：不立刻退出，超过 15s 才放弃让位（避免永久隐藏）
  const sb = buildSandbox();
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: true });
  sb.api.applyFullscreenSnapshot({ known: false });
  check('让位中收到未知快照 ⇒ 先维持让位（不误恢复）', sb.api.fullscreenYield.active === true && sb.deps.updates.length === 1, '');
  sb.api.fullscreenYield.unknownSince = Date.now() - 20000;
  sb.api.exitFullscreenYield({ reason: 'probe-lost' });
  check('探针持续失联超时 ⇒ 兜底恢复显示（宁可多一颗球也不永久消失）',
    sb.api.fullscreenYield.active === false && sb.deps.updates.some((p) => p.visible === true), JSON.stringify(sb.deps.updates));
}
{
  // 内嵌形态（inline）收到全屏：不碰窗口（没有桌面浮窗）
  const sb = buildSandbox({ mode: 'inline' });
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: true });
  sb.api.applyFullscreenSnapshot({ known: true, fullscreen: false });
  check('inline 形态：全屏不碰宿主窗口、退出也不发 visible', sb.deps.updates.length === 0 && sb.api.fullscreenYield.active === false, '');
}

// ------------------------------------------------------------------
// 4. 守卫接线（每条都带负向注入）
// ------------------------------------------------------------------
console.log('\n[FS-4] 客户端 / 服务端守卫接线（含负向注入）');
function fnSlice(src, name) {
  const start = src.indexOf('  function ' + name + '(');
  if (start < 0) return '';
  // 粗略取到下一个顶层 function 声明或 EOF（足够做接线断言）
  const next = src.indexOf('\n  function ', start + 10);
  return src.slice(start, next > 0 ? next : src.length);
}
const updateFn = fnSlice(html, 'updateWindow');
const ensureFn = fnSlice(html, 'ensureTopmost');
const reclaimFn = fnSlice(html, 'reclaimTopmost');
const probeFn = fnSlice(html, 'probeFloatOcclusion');
const scheduleFn = fnSlice(html, 'scheduleOcclusionProbe');
const watchdogFn = fnSlice(html, 'startTopmostWatchdog');
const popoutFn = fnSlice(html, 'floatDoPopOut');
const requestFn = fnSlice(html, 'requestFloatWindow');
const restoreAttemptFn = fnSlice(html, 'floatRestoreAttempt');
const minimizeFn = fnSlice(html, 'applyMinimized');
const restoreMinFn = fnSlice(html, 'bbMaybeRestoreMinimizedWindow');
const openFn = fnSlice(html, 'openFloatOrCard');
const guards = [
  ['updateWindow 全屏早退（不再发几何/置顶补丁）', /fullscreenYield\.active[\s\S]{0,200}win\.skip/.test(updateFn)],
  ['ensureTopmost 全屏早退', /fullscreenYield\.active[\s\S]{0,200}topmost\.skip[\s\S]{0,120}fullscreen/.test(ensureFn)],
  ['reclaimTopmost 全屏早退（不 toggle 置顶）', /fullscreenYield\.active[\s\S]{0,200}topmost\.skip[\s\S]{0,160}fullscreen/.test(reclaimFn)],
  ['probeFloatOcclusion 全屏早退（不 spawn 遮挡探针）', /fullscreenYield\.active[\s\S]{0,160}probe\.skip[\s\S]{0,80}fullscreen/.test(probeFn)],
  ['probeFloatOcclusion 响应接入全屏判决（applyFullscreenSnapshot）', /data\.fullscreen[\s\S]{0,500}applyFullscreenSnapshot/.test(probeFn)],
  ['scheduleOcclusionProbe 全屏不排探针', /function scheduleOcclusionProbe\(reason, delays, opts\) \{\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\)/.test(scheduleFn)],
  ['看门狗 interval 全屏早退（1200ms 重申停掉）', /setInterval\(function \(\) \{\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) return;/.test(watchdogFn)],
  ['floatDoPopOut 全屏不弹窗（不发 mode:window 抢焦点）', /function floatDoPopOut\(reason, w0\) \{\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\)/.test(popoutFn)],
  ['requestFloatWindow 全屏不发弹窗请求', /function requestFloatWindow\(reason\) \{\s*if \(!windowHandle \|\| !windowHandle\.update\) return Promise\.resolve\(false\);\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\)/.test(requestFn)],
  ['floatRestoreAttempt 全屏不重试（不烧重试预算）', /function floatRestoreAttempt\(reason, force\) \{[\s\S]{0,180}fullscreenYield\.active[\s\S]{0,120}return;/.test(restoreAttemptFn)],
  ['applyMinimized 全屏只记 deferShow 不碰宿主窗口', /fullscreenYield\.active[\s\S]{0,160}deferShow = true/.test(minimizeFn)],
  ['bbMaybeRestoreMinimizedWindow 全屏不拉回', /fullscreenYield\.active[\s\S]{0,40}return false;/.test(restoreMinFn)],
  ['openFloatOrCard 全屏不弹浮窗', /function openFloatOrCard\(reason\)[\s\S]{0,200}fullscreenYield\.active/.test(openFn)],
  ['初始化挂了全屏轮询 startFullscreenPoll()', /startTopmostWatchdog\(\);\s*startFullscreenPoll\(\);/.test(html)],
  ['全屏模块不调用 windowHandle.focus()（不抢前台）', !/windowHandle\.focus\s*\(/.test(html)],
  ['看门狗周期保持 1200ms（普通桌面行为不变）', /var TOPMOST_WATCHDOG_MS = 1200;/.test(html)],
  ['服务端有 /api/float-window/fullscreen 路由', /path === '\/api\/float-window\/fullscreen'/.test(serverSrc)],
  ['服务端接口返回 known/fullscreen/reason', /known,\s*\n\s*fullscreen: known && st\.fullscreen === true/.test(serverSrc)],
  ['服务端遮挡响应带 fullscreen', /fullscreen: \(probe && probe\.fullscreen\) \|\| null/.test(serverSrc)],
  ['服务端 dispose 收掉探针子进程', /fullscreenWatcher\.stop\(\)/.test(serverSrc)],
];
for (const [name, ok] of guards) check(name, ok, '');
// 负向注入：拆掉代表性守卫，断言接线判据真的会红（不是恒真）
const mutations = [
  ['updateWindow 守卫', /    \/\/ 全屏让位期间不发任何窗口补丁[\s\S]*?return Promise\.resolve\(true\);\n    \}\n/, (src) => {
    const m = updateFn.match(/function updateWindow\(patch\) \{[\s\S]*?return Promise\.resolve\(true\);\n    \}/);
    return m ? src.replace(m[0], 'function updateWindow(patch) {') : src;
  }, (mut) => /fullscreenYield\.active[\s\S]{0,200}win\.skip/.test(fnSlice(mut, 'updateWindow'))],
  ['看门狗守卫', /      if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) return;\n/, (src) => { const f = fnSlice(src, 'startTopmostWatchdog'); const f2 = f.replace(/      if \(typeof fullscreenYield[^\n]*\n/, ''); return f2 === f ? src : src.replace(f, () => f2); }, (mut) => /setInterval\(function \(\) \{\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) return;/.test(fnSlice(mut, 'startTopmostWatchdog'))],
  ['ensureTopmost 守卫', /    if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) \{\n      if \(typeof traceAdd === 'function'\) traceAdd\('topmost\.skip', \{ reason: reason, why: 'fullscreen' \}\);\n      return Promise\.resolve\(false\);\n    \}\n/, (src) => src.replace(/    if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) \{\n      if \(typeof traceAdd === 'function'\) traceAdd\('topmost\.skip', \{ reason: reason, why: 'fullscreen' \}\);\n      return Promise\.resolve\(false\);\n    \}\n/, ''), (mut) => /fullscreenYield\.active[\s\S]{0,200}topmost\.skip[\s\S]{0,120}fullscreen/.test(fnSlice(mut, 'ensureTopmost'))],
  ['floatDoPopOut 守卫', /    if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) \{\n      if \(typeof traceAdd === 'function'\) traceAdd\('float\.skip', \{ reason: reason \|\| '', why: 'fullscreen' \}\);\n      return Promise\.resolve\(false\);\n    \}\n/, (src) => src.replace(/    if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\) \{\n      if \(typeof traceAdd === 'function'\) traceAdd\('float\.skip', \{ reason: reason \|\| '', why: 'fullscreen' \}\);\n      return Promise\.resolve\(false\);\n    \}\n/, ''), (mut) => /function floatDoPopOut\(reason, w0\) \{\s*if \(typeof fullscreenYield !== 'undefined' && fullscreenYield\.active\)/.test(fnSlice(mut, 'floatDoPopOut'))],
];
let mutCaught = 0;
for (const [name, re, mutator, judge] of mutations) {
  const exists = re.test(html);
  const mut = exists ? mutator(html) : html;
  const stillRed = exists && mut !== html && judge(mut) === false;
  if (stillRed) mutCaught += 1;
  check('负向注入：拆掉「' + name + '」⇒ 接线判据判不过', exists && mut !== html && judge(mut) === false, exists ? (mut === html ? '注入没咬到' : '') : '注入点不存在');
}
check('负向注入全部被抓（没有恒真）', mutCaught === mutations.length, mutCaught + '/' + mutations.length);

// ------------------------------------------------------------------
// 5. 服务端 /api/float-window/fullscreen（真 start() + 注入假探针）
// ------------------------------------------------------------------
console.log('\n[FS-5] 服务端 /api/float-window/fullscreen 路由');
const tmpRoot = await mkdtemp(join(tmpdir(), 'bb-fs-check-'));
try {
  const dataDir = join(tmpRoot, 'data');
  await mkdir(dataDir, { recursive: true });
  const ctrl = new AbortController();
  const watcherCalls = { start: 0, stop: 0 };
  const fakeWatcher = {
    start: () => { watcherCalls.start += 1; },
    stop: () => { watcherCalls.stop += 1; },
    getState: () => ({ ok: true, fullscreen: true, reason: 'd3d-fullscreen', notificationState: 3, handle: 42, title: 'Game', className: 'UnityWndClass', at: 777 }),
  };
  const mockAgent = {
    sessions: async () => ({ sessions: [] }), session: async (id) => ({ sessionId: id, agent: 'bunny' }),
    agents: async () => ({ agents: [{ name: 'bunny', primary: true }] }), create: async () => ({ sessionId: 's', agent: 'mavis' }),
    run: async () => ({ sessionId: 's', turnId: 't', status: 'finished', text: '' }),
  };
  const ctx = {
    pluginId: 'bunny-ball', pluginRoot, dataDir, listen: { host: '127.0.0.1', port: 0 }, signal: ctrl.signal,
    logger: { info() {}, warn() {}, error() {} }, capabilities: { has: () => true }, agent: mockAgent,
  };
  const life = await startServer(ctx, {
    listWindows: async () => [],
    probeOcclusion: async () => ({ ok: true, occluded: false, reason: 'clear', fullscreen: { fullscreen: true, reason: 'd3d-fullscreen', notificationState: 3 } }),
    fullscreenWatcher: fakeWatcher,
  });
  const base = 'http://127.0.0.1:' + life.port;
  const res = await fetch(base + '/api/float-window/fullscreen');
  const body = await res.json();
  check('GET /api/float-window/fullscreen 200 + known:true + fullscreen:true',
    res.status === 200 && body.ok === true && body.known === true && body.fullscreen === true && body.reason === 'd3d-fullscreen',
    JSON.stringify(body));
  check('路由调用了注入探针的 start()（懒启动），respond 带前台窗口摘要',
    watcherCalls.start >= 1 && body.foreground && body.foreground.title === 'Game' && body.notificationState === 3, '');
  // 遮挡接口顺带返回 fullscreen
  const occ = await (await fetch(base + '/api/float-window/occlusion?x=10&y=10&w=50&h=50', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  check('POST /api/float-window/occlusion（既有接口方法）响应带 fullscreen 判决',
    occ.ok === true && occ.fullscreen && occ.fullscreen.fullscreen === true && occ.fullscreen.reason === 'd3d-fullscreen', JSON.stringify(occ.fullscreen));
  await life.dispose();
  ctrl.abort();
  check('dispose 时调用了探针 stop()', watcherCalls.stop >= 1, 'stop=' + watcherCalls.stop);
} catch (error) {
  check('服务端路由自检跑通', false, String((error && error.stack) || error).slice(0, 600));
} finally {
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}

console.log('\n结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项');
process.exit(failed === 0 ? 0 : 1);
