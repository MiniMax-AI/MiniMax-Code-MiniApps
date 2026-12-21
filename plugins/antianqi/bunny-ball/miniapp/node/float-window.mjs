// @ts-check

/**
 * 桌面浮窗的唯一性 / 遮挡检测：**直接问 Windows 桌面上现在有几个浮窗、谁压着我**。
 *
 * ## 为什么需要它
 *
 * 宿主把「弹成桌面浮窗」做成**每个 surface 各自一份**的窗口：
 * 同一个 Mini App 可以同时存在几个 surface（MCode 主窗口里的标签页、
 * 对话右侧的面板、弹出去的窗口…），每个 surface 都能各自弹一个
 * ⇒ 桌面上就出现了两个球（实测 2026-11-20 20:0x：主窗口标签页一个、
 * 对话右侧面板又一个，两个都是 200×200、住在同一个宿主进程里）。
 *
 * 宿主**没有**「列举窗口 / 关掉别的 surface 的窗口」的接口
 * （window.mcode.miniapp.window 只能改**自己**那一个窗口），
 * 所以插件得自己知道桌面上有几个 —— 唯一可靠的办法是**枚举 Win32 窗口**。
 *
 * ## ⚠️ **坐标空间：枚举到的坐标必须折回宿主那套 DIP**（2026-11-26 修）
 *
 * 这条是本模块最容易错、也最难自己看出来的地方：
 *
 * · **宿主（Electron）报的窗口几何是 DIP**（CSS px，= 物理像素 × 96/窗口所在显示器的 DPI）；
 * · **枚举进程报的 GetWindowRect 是「进程自己看到的坐标空间」**：
 *   - 进程是 **DPI-UNAWARE**（默认，PowerShell 就是）：Windows 把它**虚拟化**到
 *     「系统 DPI 的 96 基准空间」⇒ 拿到的坐标 = 物理像素 × 96/系统DPI；
 *   - 进程是 **SYSTEM / PER-MONITOR aware**：拿到的是**物理像素**。
 * · ⇒ **两者的比例不是常数**，取决于「系统 DPI」和「窗口自己所在显示器的 DPI」。
 *
 * **统一 150% 的机器上两者恰好相等**（虚拟化比例 96/144 与 DIP 比例 96/144 相同）
 * ⇒ 这个 bug **在单屏机器上根本看不出来**；
 * **混合 DPI（系统 150% + 窗口在 200% 的屏上）**时两者差 4/3 倍
 * ⇒ 「浮窗唯一性」「谁压着我」的判定**恒错**。
 *
 * 所以这里做两件事：
 *  ① 枚举脚本**先把进程提成 DPI-aware**（SetProcessDpiAwarenessContext，退 SetProcessDPIAware）；
 *  ② 不管提没提成，都按 **awareness 真值 + 窗口自己的 DPI** 把坐标折回 DIP
 *     （见 {@link dipScaleOf} / {@link toDipRect}）。
 *
 * ## 口径
 *
 * · 只认**可见**、标题正好是「Bunny 悬浮球」的顶层窗口；
 * · 坐标用 GetWindowRect（外框）—— 宿主给的无边框窗口外框与内容区一致
 *   （实测：宿主报的 winPos (1784,920) 与 GetWindowRect 报的 (1784,920) 完全一致）；
 * · 枚举失败**不抛**：返回空数组 + 一条告警（宁可少判，也别把插件搞挂）。
 *
 * @module miniapp/node/float-window
 */

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 浮窗的窗口标题（宿主用它做 Mini App 窗口标题）。 */
export const FLOAT_WINDOW_TITLE = 'Bunny 悬浮球';

/**
 * DPI 感知档位（与 Win32 GetProcessDpiAwareness 的取值一致）。
 *
 * · 0 = DPI_UNAWARE（坐标被系统 DPI 虚拟化过）
 * · 1 = SYSTEM_DPI_AWARE（坐标是物理像素）
 * · 2 = PER_MONITOR_DPI_AWARE（坐标是物理像素）
 */
export const DPI_AWARENESS = { UNAWARE: 0, SYSTEM: 1, PER_MONITOR: 2 };

/**
 * 这台机器上能不能枚举桌面窗口。
 *
 * ⚠️ **只有 Windows 有这个能力**：枚举靠 PowerShell + user32.dll 的 EnumWindows
 *   （见 buildEnumScript）。macOS / Linux 上没有等价物 —— 宿主也不提供跨平台的
 *   「列出桌面上所有窗口」接口（window.mcode.miniapp.window 只能看**自己**那一个）。
 *   ⇒ 非 Windows 直接返回空结果，**不 spawn 进程**。
 *
 * @param {string} [platform] 平台标识（默认取当前平台；自检可注入）
 * @returns {boolean}
 */
export function floatWindowEnumSupported(platform = process.platform) {
  return String(platform) === 'win32';
}

/**
 * @typedef {{handle: number, title: string, x: number, y: number, w: number, h: number,
 *            pid: number, dpi: number, z: number, scale: number,
 *            raw: {x: number, y: number, w: number, h: number}}} FloatWindow
 */

/**
 * 枚举到的坐标 → **宿主那套 DIP 坐标**的换算系数。
 *
 * ## 算式（分三种 awareness）
 *
 * · **UNAWARE(0)**：坐标已经被系统 DPI 虚拟化过（= 物理 × 96/系统DPI），
 *   而宿主用的是「窗口自己所在显示器」的 DIP（= 物理 × 96/窗口DPI）
 *   ⇒ 系数 = **系统DPI / 窗口DPI**。
 * · **SYSTEM(1) / PER_MONITOR(2)**：坐标是物理像素 ⇒ 系数 = **96 / 窗口DPI**。
 *
 * ⚠️ **不能只看系统 DPI**：混合 DPI 时窗口在 200% 的屏上、系统却是 150%，
 *   用系统 DPI 折算会差 4/3（这正是本 bug 的形态）。
 *
 * @param {{awareness?: number|null, dpi?: number, systemDpi?: number}} [info]
 * @returns {number} 系数（1 = 不用换算）
 */
export function dipScaleOf(info) {
  const src = (info && typeof info === 'object') ? info : {};
  const awareness = Number(src.awareness);
  const dpi = Number(src.dpi) || 0;
  const systemDpi = Number(src.systemDpi) || 0;
  if (awareness === DPI_AWARENESS.UNAWARE) {
    // 坐标已虚拟化 ⇒ 还要把「系统 DPI 空间」折成「窗口自己显示器的 DIP 空间」
    if (!dpi || !systemDpi) return 1;
    return systemDpi / dpi;
  }
  // aware ⇒ 坐标是物理像素 ⇒ 折成 DIP
  if (!dpi) return 1;
  return 96 / dpi;
}

/**
 * 把一个矩形折回宿主那套 DIP 坐标。
 *
 * @param {{x?: number, y?: number, w?: number, h?: number}|null|undefined} rect
 * @param {{awareness?: number|null, dpi?: number, systemDpi?: number}} [info]
 * @returns {{x: number, y: number, w: number, h: number}}
 */
export function toDipRect(rect, info) {
  const src = (rect && typeof rect === 'object') ? rect : {};
  const scale = dipScaleOf(info);
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  return {
    x: Math.round(num(src.x) * scale),
    y: Math.round(num(src.y) * scale),
    w: Math.round(num(src.w) * scale),
    h: Math.round(num(src.h) * scale),
  };
}

/** 全屏探针的轮询间隔（毫秒）：只查前台窗口 + 通知状态，一次循环只做几个 P/Invoke。 */
export const FULLSCREEN_WATCH_INTERVAL_MS = 300;

/** 快照多久没更新算陈旧（毫秒）：陈旧 ⇒ 判「未知」，不拿来切换让位状态。 */
export const FULLSCREEN_SNAPSHOT_STALE_MS = 3000;

/**
 * 前台是不是「全屏应用」（独占全屏游戏 / 全屏播放器 / F11 全屏 / 无边框全屏）。
 *
 * ⚠️ **宿主没有提供这种状态**（preload API / Hook / MCP / window state 都没有），
 *   所以由插件自己的 Win32 探针给出原始字段，这里做**纯函数判决**（自检可直接跑）：
 *   ① SHQueryUserNotificationState()：3 = D3D 独占全屏，4 = 演示模式 ⇒ 直接算全屏；
 *   ② 其余看前台窗口矩形：盖住它所在显示器的整块显示器、且不是最大化（最大化只盖工作区）、
 *      且不是桌面壳（Progman / WorkerW / 任务栏）⇒ 算全屏（无边框全屏 / 全屏视频 / F11）。
 *   ③ 前台窗口是我们自己（标题 = 浮窗标题）或无效句柄 ⇒ 不算。
 *
 * @param {{foreground?: any, notificationState?: number, myTitle?: string}} [input]
 * @returns {{fullscreen: boolean, reason: string, notificationState: number,
 *            handle: number, title: string, className: string}}
 */
export function decideForegroundFullscreen(input) {
  const src = (input && typeof input === 'object') ? input : {};
  const fg = (src.foreground && typeof src.foreground === 'object') ? src.foreground : null;
  const state = Number(src.notificationState) || 0;
  const myTitle = String(src.myTitle || FLOAT_WINDOW_TITLE);
  const out = { fullscreen: false, reason: 'no-foreground', notificationState: state, handle: 0, title: '', className: '' };
  if (!fg) return out;
  const handle = Number(fg.handle) || 0;
  const title = String(fg.title || '');
  const className = String(fg.className || fg.class || '');
  out.handle = handle;
  out.title = title;
  out.className = className;
  if (!handle) return { ...out, reason: 'no-foreground' };
  if (title === myTitle) return { ...out, reason: 'self' };
  // 桌面壳 / 任务栏不是「全屏应用」（Progman、WorkerW 盖满整块屏）
  const SHELL_CLASSES = ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow'];
  if (SHELL_CLASSES.indexOf(className) >= 0) return { ...out, reason: 'shell' };
  if (fg.visible === false) return { ...out, reason: 'not-visible' };
  // ① 系统直报：3 = D3D 独占全屏（QUNS_RUNNING_D3D_FULL_SCREEN）；4 = 演示模式（QUNS_PRESENTATION_MODE）
  if (state === 3) return { ...out, fullscreen: true, reason: 'd3d-fullscreen' };
  if (state === 4) return { ...out, fullscreen: true, reason: 'presentation-mode' };
  // ② 几何：前台窗口盖住整块显示器、且不是最大化
  if (fg.zoomed === true) return { ...out, reason: 'maximized' };
  const mon = (fg.monitor && typeof fg.monitor === 'object') ? fg.monitor : null;
  if (!mon) return { ...out, reason: 'no-monitor' };
  const x = Number(fg.x);
  const y = Number(fg.y);
  const w = Number(fg.w);
  const h = Number(fg.h);
  const ml = Number(mon.left);
  const mt = Number(mon.top);
  const mr = Number(mon.right);
  const mb = Number(mon.bottom);
  if (![x, y, w, h, ml, mt, mr, mb].every(Number.isFinite) || w <= 0 || h <= 0 || mr <= ml || mb <= mt) {
    return { ...out, reason: 'bad-rect' };
  }
  const TOL = 2;
  const covers = x <= ml + TOL && y <= mt + TOL && (x + w) >= mr - TOL && (y + h) >= mb - TOL;
  return covers ? { ...out, fullscreen: true, reason: 'covers-monitor' } : { ...out, reason: 'not-fullscreen' };
}

/**
 * 枚举窗口用的 PowerShell（EnumWindows + GetWindowRect + GetWindowText + z 序 + DPI）。
 *
 * ⚠️ **@internal**：导出只是为了自检能把它抠出来在假环境里真跑
 *   （抠出来的函数没有模块作用域，得把它一起带上）。
 *
 * ## 脚本干了四件事
 *
 * ① **先提 DPI 感知**（必须在任何窗口 API 之前）：
 *    SetProcessDpiAwarenessContext(-4 = Per-Monitor V2) → (-3 = Per-Monitor)
 *    → SetProcessDPIAware()（Vista+，= System aware）。
 *    提不上去也不怕 —— awareness 真值会一起报回来，Node 侧按真值换算。
 * ② **枚举 + 记 z 序**：EnumWindows 是**从上到下**枚举的 ⇒ 第几个就是 z 序名次。
 * ③ **记窗口自己的 DPI**（GetDpiForWindow）：混合 DPI 时每个窗口可能不一样。
 * ④ **算出「谁压着我」**：把与「我的矩形」相交的可见顶层窗口挑出来（covers）。
 *
 * @param {string} title 目标标题
 * @param {{myRect?: {x?: number, y?: number, w?: number, h?: number}|null}} [options]
 *   myRect = 我自己的窗口矩形（**DIP**，宿主那套）⇒ 用来算「谁压着我」。
 * @returns {string}
 */
export function buildEnumScript(title, options) {
  const opts = (options && typeof options === 'object') ? options : {};
  const safeTitle = String(title).replace(/'/g, "''");
  const rect = (opts.myRect && typeof opts.myRect === 'object') ? opts.myRect : null;
  const rx = rect ? Math.round(Number(rect.x) || 0) : 0;
  const ry = rect ? Math.round(Number(rect.y) || 0) : 0;
  const rw = rect ? Math.round(Number(rect.w) || 0) : 0;
  const rh = rect ? Math.round(Number(rect.h) || 0) : 0;
  const hasRect = !!(rect && rw > 0 && rh > 0);
  return [
    "$ErrorActionPreference='Stop'",
    // ⚠️ **输出必须是 UTF-8**（2026-11-26 实机踩到）：PowerShell 默认按控制台代码页
    //   （本机 936/GBK）输出 ⇒ JSON 里的中文标题变成乱码（U+FFFD）。
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
    "$src = @'",
    'using System;using System.Runtime.InteropServices;using System.Text;',
    'public class FW {',
    ' [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);',
    ' public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);',
    ' [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
    ' [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
    ' [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    ' [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
    ' [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    ' [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);',
    ' [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);',
    ' [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);',
    ' [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);',
    ' [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);',
    ' [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);',
    ' [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    ' [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);',
    ' [DllImport("shcore.dll")] public static extern uint GetDpiForSystem();',
    ' [DllImport("shcore.dll")] public static extern int GetProcessDpiAwareness(IntPtr p, out int a);',
    ' [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
    ' [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }',
    '}',
    "'@",
    "if (-not ('FW' -as [type])) { Add-Type -TypeDefinition $src }",
    // ===== ① DPI 感知引导（必须排在所有窗口 API 之前）=====
    "$boot = 0",
    "try { if ([FW]::SetProcessDpiAwarenessContext([IntPtr](-4))) { $boot = 2 } } catch { }",
    "try { if ($boot -eq 0 -and [FW]::SetProcessDpiAwarenessContext([IntPtr](-3))) { $boot = 2 } } catch { }",
    "try { if ($boot -eq 0 -and [FW]::SetProcessDPIAware()) { $boot = 1 } } catch { }",
    "$awareness = $boot",
    "try { $a = 0; if ([FW]::GetProcessDpiAwareness([IntPtr]::Zero, [ref]$a) -eq 0) { $awareness = $a } } catch { }",
    "$systemDpi = 0",
    "try { $systemDpi = [int][FW]::GetDpiForSystem() } catch { $systemDpi = 0 }",
    "if ($systemDpi -le 0) { $systemDpi = 96 }",
    // ===== ② 坐标换算系数（与 Node 侧 dipScaleOf 同一个算式）=====
    "function Get-Factor([int]$dpi) {",
    "  if ($dpi -le 0) { $dpi = $systemDpi }",
    "  if ($awareness -eq 0) { return ([double]$systemDpi / [double]$dpi) }",
    "  return ([double]96.0 / [double]$dpi)",
    "}",
    "$want = '" + safeTitle + "'",
    "$hasRect = " + (hasRect ? '$true' : '$false'),
    "$rx = " + rx,
    "$ry = " + ry,
    "$rw = " + rw,
    "$rh = " + rh,
    // ===== ③ 枚举（顺带记 z 序 / 自己的 DPI / 前台窗口）=====
    "$state = @{ z = 0; fg = [FW]::GetForegroundWindow(); fgInfo = $null }",
    "$notif = 0",
    "try { $ns = 0; if ([FW]::SHQueryUserNotificationState([ref]$ns) -eq 0) { $notif = [int]$ns } } catch { }",
    "$all = New-Object System.Collections.ArrayList",
    "$cb = [FW+EnumWindowsProc]{",
    " param($h,$l)",
    " $state.z = $state.z + 1",
    " $z = $state.z",
    " if (-not [FW]::IsWindowVisible($h)) { return $true }",
    " $sb = New-Object System.Text.StringBuilder 512",
    " [void][FW]::GetWindowText($h,$sb,512)",
    " $t = $sb.ToString()",
    " $r = New-Object FW+RECT",
    " [void][FW]::GetWindowRect($h,[ref]$r)",
    " $ww = $r.Right - $r.Left",
    " $hh = $r.Bottom - $r.Top",
    " $procId = 0",
    " [void][FW]::GetWindowThreadProcessId($h,[ref]$procId)",
    " $dpi = $systemDpi",
    " try { $d = [int][FW]::GetDpiForWindow($h); if ($d -gt 0) { $dpi = $d } } catch { }",
    " $f = Get-Factor $dpi",
    " $rec = [pscustomobject]@{ handle=$h.ToInt64(); title=$t; x=$r.Left; y=$r.Top; w=$ww; h=$hh; pid=$procId; dpi=$dpi; z=$z; dx=[int][Math]::Round([double]$r.Left * $f); dy=[int][Math]::Round([double]$r.Top * $f); dw=[int][Math]::Round([double]$ww * $f); dh=[int][Math]::Round([double]$hh * $f) }",
    " [void]$all.Add($rec)",
    " if ($h -eq $state.fg) {",
    "  $cls = New-Object System.Text.StringBuilder 256",
    "  [void][FW]::GetClassName($h,$cls,256)",
    "  $zoom = $false",
    "  try { $zoom = [FW]::IsZoomed($h) } catch { }",
    "  $vis = $false",
    "  try { $vis = [FW]::IsWindowVisible($h) } catch { }",
    "  $mon = $null",
    "  try {",
    "   $mh = [FW]::MonitorFromWindow($h, 2)",
    "   $mi = New-Object FW+MONITORINFO",
    "   $mi.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf([type][FW+MONITORINFO])",
    "   if ([FW]::GetMonitorInfo($mh, [ref]$mi)) { $mon = [pscustomobject]@{ left=$mi.rcMonitor.Left; top=$mi.rcMonitor.Top; right=$mi.rcMonitor.Right; bottom=$mi.rcMonitor.Bottom } }",
    "  } catch { }",
    "  $state.fgInfo = [pscustomobject]@{ handle=$rec.handle; title=$rec.title; x=$rec.x; y=$rec.y; w=$rec.w; h=$rec.h; pid=$rec.pid; dpi=$rec.dpi; z=$rec.z; dx=$rec.dx; dy=$rec.dy; dw=$rec.dw; dh=$rec.dh; className=$cls.ToString(); zoomed=$zoom; visible=$vis; monitor=$mon }",
    " }",
    " return $true",
    "}",
    "[void][FW]::EnumWindows($cb,[IntPtr]::Zero)",
    "$bunny = @($all | Where-Object { $_.title -eq $want })",
    "$mine = $null",
    "if ($hasRect) { $mine = @($bunny | Where-Object { [Math]::Abs($_.dx - $rx) -le 12 -and [Math]::Abs($_.dy - $ry) -le 12 -and [Math]::Abs($_.dw - $rw) -le 20 -and [Math]::Abs($_.dh - $rh) -le 20 })[0] }",
    "if (-not $mine -and $bunny.Count -gt 0) { $mine = $bunny[0] }",
    "$myHandle = 0",
    "if ($mine) { $myHandle = $mine.handle }",
    "$covers = @()",
    "if ($hasRect) {",
    " $covers = @($all | Where-Object { $_.handle -ne $myHandle -and $_.dw -gt 0 -and $_.dh -gt 0 -and $_.dx -lt ($rx + $rw) -and ($_.dx + $_.dw) -gt $rx -and $_.dy -lt ($ry + $rh) -and ($_.dy + $_.dh) -gt $ry })",
    "}",
    "$payload = [pscustomobject]@{ awareness=$awareness; systemDpi=$systemDpi; myHandle=$myHandle; windows=@($bunny); covers=@($covers); foreground=$state.fgInfo; notificationState=$notif }",
    "ConvertTo-Json -InputObject $payload -Compress -Depth 5",
  ].join('\n');
}

/**
 * 解析枚举脚本的输出。
 *
 * ⚠️ **兼容旧格式**（只有一个窗口数组、没有元数据）：那样就当作「无 DPI 元数据」，
 *   坐标原样返回（旧行为不变，自检里的假 spawn 仍然能用）。
 *
 * @param {string} stdout
 * @returns {{awareness: number|null, systemDpi: number, myHandle: number,
 *            windows: any[], covers: any[], foreground: any}|null}
 */
export function parseEnumPayload(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (Array.isArray(parsed)) {
    return { awareness: null, systemDpi: 0, myHandle: 0, windows: parsed, covers: [], foreground: null, notificationState: 0 };
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const list = (v) => (Array.isArray(v) ? v : (v ? [v] : []));
  return {
    awareness: (parsed.awareness === undefined || parsed.awareness === null)
      ? null : Number(parsed.awareness),
    systemDpi: Number(parsed.systemDpi) || 0,
    myHandle: Number(parsed.myHandle) || 0,
    windows: list(parsed.windows),
    covers: list(parsed.covers),
    foreground: (parsed.foreground && typeof parsed.foreground === 'object') ? parsed.foreground : null,
    notificationState: Number(parsed.notificationState) || 0,
  };
}

/**
 * 把一条枚举记录折成 DIP 坐标的窗口描述。
 *
 * @param {any} item
 * @param {{awareness: number|null, systemDpi: number}} env
 * @returns {FloatWindow|null}
 */
export function mapEnumWindow(item, env) {
  if (!item || typeof item !== 'object') return null;
  const meta = env && typeof env === 'object' ? env : { awareness: null, systemDpi: 0 };
  const dpi = Number(item.dpi) || 0;
  const info = { awareness: meta.awareness, dpi, systemDpi: meta.systemDpi };
  const raw = {
    x: Number(item.x) || 0,
    y: Number(item.y) || 0,
    w: Number(item.w) || 0,
    h: Number(item.h) || 0,
  };
  const dip = toDipRect(raw, info);
  return {
    handle: Number(item.handle) || 0,
    title: String(item.title || ''),
    x: dip.x,
    y: dip.y,
    w: dip.w,
    h: dip.h,
    pid: Number(item.pid) || 0,
    dpi,
    z: Number(item.z) || 0,
    scale: dipScaleOf(info),
    raw,
  };
}

/**
 * 跑一次枚举（内部用；对外是 listFloatWindows / probeFloatOcclusion）。
 *
 * @param {{title?: string, platform?: string, timeoutMs?: number, spawn?: Function,
 *          logger?: any, myRect?: any}} [options]
 * @returns {Promise<{ok: boolean, reason: string, windows: FloatWindow[], covers: FloatWindow[],
 *                    foreground: FloatWindow|null, myHandle: number, meta: any}>}
 */
export async function runEnumScript(options = {}) {
  const title = String(options.title || FLOAT_WINDOW_TITLE);
  const platform = String(options.platform || process.platform);
  // ⚠️ **平台守卫**：枚举桌面窗口只有 Windows 有等价物（PowerShell + user32.dll）。
  //   非 Windows 直接返回空结果，**不 spawn 进程** ——
  //   否则每次探针都会白起一次失败的进程，还要吃满 8 秒超时预算。
  if (!floatWindowEnumSupported(platform)) {
    options.logger?.info?.('bunny_ball.float_window.enum_skipped', {
      reason: 'unsupported_platform',
      platform,
    });
    return { ok: false, reason: 'unsupported_platform', windows: [], covers: [], foreground: null, fullscreen: null, myHandle: 0, meta: {} };
  }
  try {
    // ⚠️ spawn 可注入：自检要在**不真的起进程**的前提下断言「确实没起」。
    const spawnFn = typeof options.spawn === 'function' ? options.spawn : execFileAsync;
    const { stdout } = await spawnFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', buildEnumScript(title, { myRect: options.myRect })],
      {
        timeout: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      }
    );
    const env = parseEnumPayload(stdout);
    if (!env) {
      return { ok: false, reason: 'bad-payload', windows: [], covers: [], foreground: null, fullscreen: null, myHandle: 0, meta: {} };
    }
    const windows = env.windows.map((i) => mapEnumWindow(i, env)).filter(Boolean);
    const covers = env.covers.map((i) => mapEnumWindow(i, env)).filter(Boolean);
    const foreground = env.foreground ? mapEnumWindow(env.foreground, env) : null;
    const fullscreen = decideForegroundFullscreen({
      foreground: env.foreground,
      notificationState: env.notificationState,
      myTitle: title,
    });
    return {
      ok: true,
      reason: 'ok',
      windows,
      covers,
      foreground,
      fullscreen,
      myHandle: env.myHandle,
      meta: {
        awareness: env.awareness,
        systemDpi: env.systemDpi,
        count: windows.length,
        coverCount: covers.length,
      },
    };
  } catch (error) {
    options.logger?.warn?.('bunny_ball.float_window.enum_failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { ok: false, reason: 'enum_failed', windows: [], covers: [], foreground: null, fullscreen: null, myHandle: 0, meta: {} };
  }
}

/**
 * 枚举桌面上现存的 bunny-ball 浮窗（**坐标是宿主那套 DIP**）。
 *
 * ⚠️ **枚举失败不抛**：返回空数组 + 一条告警。
 *   枚举只是「多一道保险」，不能因为它把整个插件搞挂。
 *
 * @param {{title?: string, timeoutMs?: number, platform?: string, spawn?: Function, logger?: any}} [options]
 * @returns {Promise<FloatWindow[]>}
 */
export async function listFloatWindows(options = {}) {
  const res = await runEnumScript(options);
  return res.windows;
}

/**
 * 「**谁压着我**」——纯函数判决（自检能真跑一遍）。
 *
 * ## 规则
 *
 * 1. 没有「我的矩形」⇒ 判不了 ⇒ **不判被挡**（宁可漏判，也不要瞎抢前台）。
 * 2. 找不到「我」这个窗口 ⇒ 判不了 ⇒ **不判被挡**（reason = my-window-not-found）。
 * 3. covers 里 **z 序最靠上**（z 最小）的那一个就是压着我的那个：
 *    · 它的 z **小于**我的 z ⇒ 它在我上面 ⇒ **被挡**；
 *    · 否则 ⇒ 它在我下面（只是矩形相交）⇒ 没被挡。
 *
 * @param {{windows?: any[], covers?: any[], foreground?: any, myRect?: any, myHandle?: number}} input
 * @returns {{occluded: boolean, reason: string, cover: any, myZ: number, myHandle: number, foreground: any}}
 */
export function decideFloatOcclusion(input) {
  const src = (input && typeof input === 'object') ? input : {};
  const myRect = (src.myRect && typeof src.myRect === 'object') ? src.myRect : null;
  const windows = Array.isArray(src.windows) ? src.windows : [];
  const covers = Array.isArray(src.covers) ? src.covers : [];
  const foreground = (src.foreground && typeof src.foreground === 'object') ? src.foreground : null;
  const fgInfo = foreground
    ? { handle: Number(foreground.handle) || 0, title: String(foreground.title || ''), z: Number(foreground.z) || 0 }
    : null;
  const base = { cover: null, myZ: -1, myHandle: 0, foreground: fgInfo };
  if (!myRect) return { ...base, occluded: false, reason: 'no-rect' };
  // 找「我」：先按句柄（脚本算的），再按矩形，最后兜底「只有一个那就是我」
  let mine = null;
  const myHandle = Number(src.myHandle) || 0;
  if (myHandle) {
    for (const w of windows) {
      if (Number(w && w.handle) === myHandle) { mine = w; break; }
    }
  }
  if (!mine) {
    for (const w of windows) {
      if (sameRect(w, myRect)) { mine = w; break; }
    }
  }
  if (!mine && windows.length === 1) mine = windows[0];
  const myZ = mine ? (Number(mine.z) || 0) : -1;
  const myHandleOut = mine ? (Number(mine.handle) || 0) : 0;
  const out = { ...base, myZ, myHandle: myHandleOut };
  // covers 里 z 最小的那个 = 压得最靠上的那个
  const sorted = covers.slice().sort((a, b) => (Number(a && a.z) || 0) - (Number(b && b.z) || 0));
  const top = sorted[0] || null;
  if (!top) return { ...out, occluded: false, reason: 'clear' };
  if (myZ < 0) {
    // 不知道我的 z ⇒ 判不了（不能瞎说被挡）
    return { ...out, occluded: false, reason: 'my-window-not-found', cover: top };
  }
  const occluded = (Number(top.z) || 0) < myZ;
  return {
    ...out,
    occluded,
    reason: occluded ? 'covered' : 'above-me',
    cover: {
      handle: Number(top.handle) || 0,
      title: String(top.title || ''),
      z: Number(top.z) || 0,
      x: Number(top.x) || 0,
      y: Number(top.y) || 0,
      w: Number(top.w) || 0,
      h: Number(top.h) || 0,
    },
  };
}

/**
 * 「**我被压住了吗**」——跑一次 Win32 枚举，直接给结论。
 *
 * ⚠️ **会起一次 PowerShell**（约 0.5～1 秒）⇒ 调用方要自己节制频率。
 *
 * @param {{myRect?: any, title?: string, platform?: string, timeoutMs?: number, spawn?: Function, logger?: any}} [options]
 * @returns {Promise<any>}
 */
export async function probeFloatOcclusion(options = {}) {
  const myRect = (options.myRect && typeof options.myRect === 'object') ? options.myRect : null;
  const res = await runEnumScript({ ...options, myRect });
  if (!res.ok) {
    return {
      ok: false, occluded: false, reason: res.reason, cover: null, myZ: -1, myHandle: 0,
      windows: [], covers: [], foreground: null, fullscreen: null, meta: res.meta || {},
    };
  }
  // ⚠️ **Node 侧再过一次相交筛**：脚本里那道筛用的是脚本自己的换算，
  //   这里用 Node 的 dipScaleOf 重算一遍（纯函数，可单测）⇒ 判决只认 Node 这一份。
  const covers = res.covers.filter((c) => {
    if (!myRect) return false;
    const x0 = Number(myRect.x) || 0;
    const y0 = Number(myRect.y) || 0;
    const x1 = x0 + (Number(myRect.w) || 0);
    const y1 = y0 + (Number(myRect.h) || 0);
    return (Number(c.x) || 0) < x1 && (Number(c.x) || 0) + (Number(c.w) || 0) > x0
      && (Number(c.y) || 0) < y1 && (Number(c.y) || 0) + (Number(c.h) || 0) > y0;
  });
  const decision = decideFloatOcclusion({
    windows: res.windows,
    covers,
    foreground: res.foreground,
    myRect,
    myHandle: res.myHandle,
  });
  return { ok: true, ...decision, windows: res.windows, covers, fullscreen: res.fullscreen || null, meta: res.meta };
}

/**
 * 两个矩形是不是同一个窗口（宿主报的坐标与 Win32 外框，允许几像素误差）。
 *
 * @param {{x?: number, y?: number, w?: number, h?: number}|null|undefined} a
 * @param {{x?: number, y?: number, w?: number, h?: number}|null|undefined} b
 * @returns {boolean}
 */
export function sameRect(a, b) {
  if (!a || !b) return false;
  const near = (p, q, tol) => Math.abs(Number(p) - Number(q)) <= tol;
  return near(a.x, b.x, 6) && near(a.y, b.y, 6) && near(a.w, b.w, 12) && near(a.h, b.h, 12);
}

/**
 * 从窗口列表里挑出「**不是我的**」那些（= 别人开的浮窗）。
 *
 * @param {FloatWindow[]} windows
 * @param {{x?: number, y?: number, w?: number, h?: number}|null|undefined} myRect
 * @returns {FloatWindow[]}
 */
export function pickForeignWindows(windows, myRect) {
  const list = Array.isArray(windows) ? windows : [];
  if (!myRect) return list.slice();
  return list.filter((item) => !sameRect(item, myRect));
}

/**
 * 桌面上这个窗口是哪个 surface 开的？（按上报过的矩形对号入座）
 *
 * @param {Record<string, any>} surfaces
 * @param {{x?: number, y?: number, w?: number, h?: number}} win
 * @returns {string} surfaceId（找不到就是空串）
 */
export function findSurfaceByRect(surfaces, win) {
  for (const sid of Object.keys(surfaces || {})) {
    const s = surfaces[sid];
    if (!s || s.mode !== 'window' || !s.rect) continue;
    if (sameRect(s.rect, win)) return sid;
  }
  return '';
}

/**
 * 「桌面上有多个浮窗时，谁该让位」——**纯函数**（判据台能真跑一遍）。
 *
 * ## 为什么必须去重
 * `findSurfaceByRect` 是**按矩形对号入座**的，而两个 surface 完全可能报**同一个矩形**
 * （实测 2026-12-03：某时刻 与 某时刻 两个浮窗页的 rect 都是 1180,596,200,200）。
 * 旧写法不去重 ⇒ 两个桌面窗口都映射到同一个 sid ⇒ `owners.length >= 2` 成立
 * ⇒ 主人和「多余的」是**同一个 surface** ⇒ 广播 float-yield 让**唯一的浮窗**自己退位
 * ⇒ 桌面浮窗被销毁，而且再也没人把它弹回来（desired 同时被压成 false）。
 *
 * ## 规则
 *  1. 同一个 surface **只算一次**；
 *  2. 不足两个**不同的** surface ⇒ 没有「多余的浮窗」可让 ⇒ keeper 空、extras 空；
 *  3. 先弹出来的当主人（`since` 小的），其余进 extras。
 *
 * @param {Record<string, any>} surfaces
 * @param {Array<{x?: number, y?: number, w?: number, h?: number}>} windows
 * @returns {{keeper: string, extras: string[]}}
 */
export function decideYieldOwners(surfaces, windows) {
  const owners = [];
  const seen = new Set();
  for (const win of Array.isArray(windows) ? windows : []) {
    const sid = findSurfaceByRect(surfaces, win);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    owners.push({ surface: sid, since: Number(surfaces[sid]?.since || 0) });
  }
  if (owners.length < 2) return { keeper: '', extras: [] };
  owners.sort((a, b) => (a.since - b.since) || (a.surface < b.surface ? -1 : 1));
  return { keeper: owners[0].surface, extras: owners.slice(1).map((o) => o.surface) };
}

/**
 * 「桌面上这颗球归谁」——**唯一裁判**（2026-11-22 修：内嵌面板抢走桌面球）。
 *
 * ## 规则
 *  1. 桌面上没有浮窗 ⇒ 放行（谁先来谁开）。
 *  2. 桌面上已经有浮窗，而且那个浮窗就是**我自己** ⇒ 放行（幂等，我已经有那张脸了）。
 *  3. 桌面上已经有浮窗，而且是**别人**的 ⇒ 不放行，
 *     而且**不产生任何移动指令** ⇒ 谁都不许把桌面上的球挪走。
 *
 * ## 为什么第 3 条是「不许挪」而不是「请它挪过来」
 *  旧逻辑：claim 被拒时把**请求方算出来的窗口原点**广播给占着浮窗的 surface
 *  （float-move）。可是请求方（内嵌面板）算的「球在窗口里的偏移」
 *  跟桌面浮窗根本不是一回事（桌面浮窗展开时面板在球的另一侧，偏移是 410 不是 22）
 *  ⇒ 桌面上的球被平移出去几百像素。
 *  现在：claim 只是「问一声能不能开」，**不是**「把球挪到我这儿」。
 *  桌面浮窗在 ⇒ 内嵌面板只是它的**镜像**。
 *
 * ⚠️ **坐标空间**（2026-11-26 修）：windows 已经是 **DIP**（listFloatWindows 折过了），
 *   myRect 是宿主报上来的 **DIP** ⇒ 两边同一个空间，比矩形才是对的。
 *   折算之前两边一个是「物理/虚拟化」、一个是 DIP ⇒ 混合 DPI 下**永远比不相等**。
 *
 * @param {{windows?: any[], myRect?: {x?: number, y?: number, w?: number, h?: number}|null,
 *          surfaces?: Record<string, any>, surfaceId?: string,
 *          ball?: {x?: number, y?: number, snap?: string}}} input
 * @returns {{allow: boolean, reason: string, owner: string,
 *            ownerBall: {x?: number, y?: number, snap?: string}, foreign: any[]}}
 */
export function decideFloatClaim(input) {
  const src = input || {};
  const windows = Array.isArray(src.windows) ? src.windows : [];
  const surfaces = src.surfaces || {};
  const surfaceId = String(src.surfaceId || '');
  const ball = src.ball && typeof src.ball === 'object'
    ? { ...src.ball }
    : { x: 0, y: 0, snap: 'free' };
  const foreign = pickForeignWindows(windows, src.myRect);
  if (!foreign.length) {
    return { allow: true, reason: 'free', owner: '', ownerBall: ball, foreign: [] };
  }
  const owner = findSurfaceByRect(surfaces, foreign[0]);
  if (owner && owner === surfaceId) {
    return { allow: true, reason: 'already-mine', owner, ownerBall: ball, foreign };
  }
  // ⚠ 桌面上已经有浮窗了 ⇒ 谁都不许把它挪走（见上面的「第 3 条」）。
  return { allow: false, reason: 'already-open', owner, ownerBall: ball, foreign };
}

/* ------------------------------------------------------------------ *
 * 前台全屏常驻探针（2026-12-20 全屏让位）
 *
 * 宿主没有「前台是不是独占全屏」的状态（window state / preload / hooks / MCP 都没有），
 * 只能插件自己问 Windows。现有的一次性枚举探针要 EnumWindows + spawn 一次 PowerShell
 * （0.5~1 秒/次），拿来做 300ms 级轮询太贵 ⇒ 这里用一个**常驻 PowerShell 子进程**，
 * 每 <intervalMs> 毫秒只查「前台窗口 + 通知状态」几个 P/Invoke，写一行 JSON 到 stdout；
 * Node 侧读最后一行、用 decideForegroundFullscreen() 判决。父进程没了就自己退出，
 * Node dispose 时也会 kill。
 * ------------------------------------------------------------------ */

/**
 * 常驻全屏探针的 PowerShell 脚本。
 *
 * @param {{intervalMs?: number, parentPid?: number}} [options]
 * @returns {string}
 */
export function buildFullscreenWatchScript(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const intervalMs = Number(opts.intervalMs) > 0 ? Math.round(Number(opts.intervalMs)) : FULLSCREEN_WATCH_INTERVAL_MS;
  const parentPid = Number(opts.parentPid) > 0 ? Math.round(Number(opts.parentPid)) : 0;
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
    "$src = @'",
    'using System;using System.Runtime.InteropServices;using System.Text;',
    'public class BBFs {',
    ' [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    ' [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
    ' [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);',
    ' [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    ' [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);',
    ' [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
    ' [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
    ' [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);',
    ' [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    ' [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);',
    ' [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);',
    ' [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);',
    ' [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
    ' [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }',
    ' static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s == null ? "" : s)); }',
    // 一行用 | 分隔（字段值里的标题/类名走 base64，不拼 JSON，免得转义/对象构造拖慢每轮采样）：
    // at|notif|handle|titleB64|classB64|x|y|w|h|zoomed|visible|hasMon|ml|mt|mr|mb
    ' public static string Sample() {',
    '  int notif = 0;',
    '  try { int ns; if (SHQueryUserNotificationState(out ns) == 0) notif = ns; } catch { }',
    '  long at = 0;',
    '  try { at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); } catch { }',
    '  IntPtr fg = GetForegroundWindow();',
    '  if (fg == IntPtr.Zero) return at + "|" + notif + "|0||||||||||||";',
    '  StringBuilder sb = new StringBuilder(512); GetWindowText(fg, sb, 512);',
    '  StringBuilder cb = new StringBuilder(256); GetClassName(fg, cb, 256);',
    '  RECT r; GetWindowRect(fg, out r);',
    '  uint pid; GetWindowThreadProcessId(fg, out pid);',
    '  int zoom = 0; try { if (IsZoomed(fg)) zoom = 1; } catch { }',
    '  int vis = 0; try { if (IsWindowVisible(fg)) vis = 1; } catch { }',
    '  int hasMon = 0; int ml = 0, mt = 0, mr = 0, mb = 0;',
    '  try { IntPtr mh = MonitorFromWindow(fg, 2); MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO)); if (GetMonitorInfo(mh, ref mi)) { hasMon = 1; ml = mi.rcMonitor.Left; mt = mi.rcMonitor.Top; mr = mi.rcMonitor.Right; mb = mi.rcMonitor.Bottom; } } catch { }',
    '  return at + "|" + notif + "|" + fg.ToInt64() + "|" + B64(sb.ToString()) + "|" + B64(cb.ToString()) + "|" + r.Left + "|" + r.Top + "|" + (r.Right - r.Left) + "|" + (r.Bottom - r.Top) + "|" + zoom + "|" + vis + "|" + hasMon + "|" + ml + "|" + mt + "|" + mr + "|" + mb;',
    ' }',
    // 常驻循环整个放在 C# 里（PowerShell 解释器每轮上百毫秒级开销 ⇒ 300ms 轮询会吃 ~4% 单核）
    ' public static void Run(int parentPid, int intervalMs) {',
    '  int n = 0;',
    '  while (true) {',
    // ⚠️ Process.GetProcessById 单次约 50ms（实测）⇒ 不能每 300ms 查一次；每 20 轮（~6 秒）查一次
    '   if (parentPid > 0 && (n % 20) == 0) { try { System.Diagnostics.Process.GetProcessById(parentPid); } catch { break; } }',
    '   n++;',
    '   try { Console.Out.WriteLine(Sample()); Console.Out.Flush(); } catch { }',
    '   System.Threading.Thread.Sleep(intervalMs);',
    '  }',
    ' }',
    '}',
    "'@",
    "if (-not ('BBFs' -as [type])) { Add-Type -TypeDefinition $src }",
    "try { [void][BBFs]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }",
    "try { [void][BBFs]::SetProcessDPIAware() } catch { }",
    "$parentPid = " + parentPid,
    "try { [BBFs]::Run($parentPid, " + intervalMs + ") } catch { }",
  ].join('\n');
}

/**
 * 解析常驻探针的一行 JSON 输出 → 与 decideForegroundFullscreen 同口径的判决快照。
 *
 * @param {string} line
 * @param {{title?: string}} [options]
 * @returns {{fullscreen: boolean, reason: string, notificationState: number,
 *            handle: number, title: string, className: string, at: number}|null}
 */
export function parseFullscreenWatchLine(line, options = {}) {
  const raw = String(line == null ? '' : line).replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  const title = String((options && options.title) || FLOAT_WINDOW_TITLE);
  let parsed = null;
  let foreground = null;
  let notificationState = 0;
  let at = 0;
  if (raw[0] === '{') {
    try { parsed = JSON.parse(raw); } catch (e) { return null; }
    if (!parsed || typeof parsed !== 'object') return null;
    foreground = (parsed.foreground && typeof parsed.foreground === 'object') ? parsed.foreground : null;
    notificationState = Number(parsed.notificationState) || 0;
    at = Number(parsed.at) || 0;
  } else {
    // 常驻探针的紧凑行：at|notif|handle|titleB64|classB64|x|y|w|h|zoomed|visible|hasMon|ml|mt|mr|mb
    const parts = raw.split('|');
    if (parts.length < 16) return null;
    at = Number(parts[0]) || 0;
    notificationState = Number(parts[1]) || 0;
    const handle = Number(parts[2]) || 0;
    if (handle) {
      const dec = (v) => { try { return Buffer.from(String(v || ''), 'base64').toString('utf8'); } catch (e) { return ''; } };
      const hasMon = parts[11] === '1';
      foreground = {
        handle,
        title: dec(parts[3]),
        className: dec(parts[4]),
        x: Number(parts[5]) || 0,
        y: Number(parts[6]) || 0,
        w: Number(parts[7]) || 0,
        h: Number(parts[8]) || 0,
        zoomed: parts[9] === '1',
        visible: parts[10] !== '0',
        monitor: hasMon ? { left: Number(parts[12]) || 0, top: Number(parts[13]) || 0, right: Number(parts[14]) || 0, bottom: Number(parts[15]) || 0 } : null,
      };
    }
  }
  const decision = decideForegroundFullscreen({ foreground, notificationState, myTitle: title });
  return { ...decision, at: at || Date.now() };
}


/**
 * 创建一个常驻全屏探针（懒启动；可由服务端按需 start / stop，或 dispose 时 stop）。
 *
 * @param {{platform?: string, spawn?: Function, intervalMs?: number, staleMs?: number,
 *          title?: string, parentPid?: number, logger?: any}} [options]
 * @returns {{start: () => void, stop: () => void, getState: () => any}}
 */
export function createFullscreenWatcher(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const platform = String(opts.platform || process.platform);
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : spawn;
  const intervalMs = Number(opts.intervalMs) > 0 ? Number(opts.intervalMs) : FULLSCREEN_WATCH_INTERVAL_MS;
  const staleMs = Number(opts.staleMs) > 0 ? Number(opts.staleMs) : FULLSCREEN_SNAPSHOT_STALE_MS;
  const title = String(opts.title || FLOAT_WINDOW_TITLE);
  const parentPid = Number(opts.parentPid) > 0 ? Number(opts.parentPid) : (Number(process.pid) || 0);
  const logger = opts.logger || null;
  const MAX_BUF = 64 * 1024;
  let child = null;
  let wanted = false;
  let buf = '';
  let snapshot = null;
  let snapshotAt = 0;
  let restartTimer = null;
  let restartDelay = 1000;
  let lastError = '';

  function clearRestart() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

  function scheduleRestart() {
    if (!wanted || restartTimer) return;
    restartTimer = setTimeout(function () {
      restartTimer = null;
      if (wanted && !child) spawnChild();
    }, restartDelay);
    if (typeof restartTimer.unref === 'function') restartTimer.unref();
    restartDelay = Math.min(restartDelay * 2, 5000);
  }

  function handleLine(line) {
    const snap = parseFullscreenWatchLine(line, { title });
    if (!snap) return;
    snapshot = snap;
    snapshotAt = Date.now();
    restartDelay = 1000;
  }

  function onData(chunk) {
    buf += String(chunk == null ? '' : chunk);
    if (buf.length > MAX_BUF) buf = buf.slice(-MAX_BUF);
    let idx = buf.indexOf('\n');
    while (idx >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      handleLine(line);
      idx = buf.indexOf('\n');
    }
  }

  function onDown(reason) {
    child = null;
    buf = '';
    // 子进程没了 ⇒ 旧快照立刻作废（不能拿退出前的快照继续说「还在全屏」）
    snapshot = null;
    snapshotAt = 0;
    lastError = String(reason || '');
    if (logger) {
      try { logger.warn?.('bunny_ball.fullscreen.watcher_down', { reason: lastError }); } catch (e) { /* ignore */ }
    }
    if (wanted) scheduleRestart();
  }

  function spawnChild() {
    if (!floatWindowEnumSupported(platform)) {
      lastError = 'unsupported_platform';
      return;
    }
    if (child) return;
    let proc;
    try {
      proc = spawnFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', buildFullscreenWatchScript({ intervalMs, parentPid })],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'spawn_failed';
      scheduleRestart();
      return;
    }
    child = proc;
    try {
      if (proc.stdout && typeof proc.stdout.setEncoding === 'function') proc.stdout.setEncoding('utf8');
    } catch (e) { /* ignore */ }
    if (proc.stdout && typeof proc.stdout.on === 'function') proc.stdout.on('data', onData);
    if (proc.stderr && typeof proc.stderr.on === 'function') proc.stderr.on('data', function () {});
    if (typeof proc.on === 'function') {
      proc.on('error', function (error) {
        if (child === proc) onDown(error instanceof Error ? error.message : 'child_error');
      });
      proc.on('exit', function (code) {
        if (child === proc) onDown('exit:' + String(code));
      });
    }
  }

  function start() {
    wanted = true;
    if (!child) spawnChild();
  }

  function stop() {
    wanted = false;
    clearRestart();
    if (child) {
      const proc = child;
      child = null;
      try { if (typeof proc.kill === 'function') proc.kill(); } catch (e) { /* ignore */ }
    }
    snapshot = null;
    snapshotAt = 0;
    buf = '';
    lastError = '';
  }

  function getState() {
    if (!floatWindowEnumSupported(platform)) {
      return { ok: false, fullscreen: false, reason: 'unsupported_platform', notificationState: 0, handle: 0, title: '', className: '', at: 0 };
    }
    const now = Date.now();
    if (!snapshot || !snapshotAt || now - snapshotAt > staleMs) {
      return {
        ok: false,
        fullscreen: false,
        reason: snapshot ? 'stale' : (lastError || (wanted ? 'starting' : 'idle')),
        notificationState: 0,
        handle: 0,
        title: '',
        className: '',
        at: snapshot ? snapshot.at : 0,
      };
    }
    return { ...snapshot, ok: true };
  }

  return { start, stop, getState };
}
