// @ts-check

/**
 * 「带答案回主对话」——宿主那张待答卡**销不掉账**时的兜底动作。
 *
 * ⚠️ **为什么会有这个文件**（2026-11-27 宿主源码定位 + 实机）：
 *   宿主判定「某 requestId 已回答」的**唯一落库点**是
 *   `宿主内部模块` 的 `markAnswered` / `settleReply`，
 *   唯一调用方是 `宿主内部模块` 的
 *   `LocalQuestionnaireService.reply()`。
 *   而 `reply()` 在宿主里**只有三个调用方**：
 *     ① `宿主内部模块` —— 宿主 API 路由 `replyQuestionnaire`
 *        （路由白名单 `宿主内部模块`），
 *        只对 Electron 主进程内的 MessagePort 通道开放，Mini App 够不着；
 *     ② `宿主内部模块` —— MiniApp 的
 *        `agent.answer`，被 `宿主内部模块` 的 `宿主所有权校验`
 *        锁在「插件自己拥有的会话」上（主对话那条会话没有 `会话记录里的插件归属字段`）；
 *     ③ `宿主内部模块` —— Goal 自动应答。
 *   ⇒ Mini App 侧**没有任何合法通道**能让宿主主对话那张卡变成「已作答」。
 *   ⇒ 本模块只做**最接近形态**：把答案备好（剪贴板）+ 把宿主主窗口叫到前台，
 *     让用户一步就能把那张卡点掉（点完宿主那行才真的 `answered`）。
 *
 * ⚠️ **不碰宿主**：只调 Windows 自带的窗口/剪贴板能力，
 *   不写宿主任何文件、不写宿主 sqlite、不改宿主进程状态。
 *
 * @module miniapp/node/host-card-jump
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 只有 Windows 有等价能力（PowerShell + user32.dll）。 */
export const HOST_JUMP_SUPPORTED_PLATFORM = 'win32';

/** 剪贴板里最多放多少字（base64 之后还要塞进命令行 ⇒ 留足余量）。 */
export const HOST_JUMP_MAX_CLIPBOARD_CHARS = 4000;

/**
 * 这台机器上能不能做「带答案回主对话」。
 * @param {string} [platform]
 * @returns {boolean}
 */
export function hostJumpSupported(platform = process.platform) {
  return String(platform) === HOST_JUMP_SUPPORTED_PLATFORM;
}

/**
 * 枚举「我这个进程及其祖先」名下所有可见顶层窗口的 PowerShell。
 *
 * ⚠️ **为什么枚举整个祖先链**：Mini App 的 node 进程是被宿主运行时拉起来的
 *   ⇒ 宿主 GUI 进程是它的**祖先**（不一定直接是父进程）。
 *   而宿主**主窗口和本插件的浮窗属于同一个进程** ⇒ 光有 pid 没用，
 *   必须按**窗口**挑（见 pickHostWindowCandidate）。
 *
 * ⚠️ **这段脚本只枚举、不动窗口**：挑哪个窗口是 JS 侧的判据
 *   （见 pickHostWindowCandidate）—— 判据放在脚本里就**测不到**了。
 *
 * @param {{pid?: number}} [options]
 * @returns {string}
 */
export function buildEnumHostWindowsScript(options = {}) {
  const ownPid = Math.max(0, Math.round(Number(options.pid) || 0));
  return [
    "$ErrorActionPreference='Stop'",
    // ⚠️ **输出必须 UTF-8**：PowerShell 默认按控制台代码页（本机 936/GBK）输出
    //   ⇒ 窗口标题里的中文会变成乱码（U+FFFD）。
    'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
    "$src = @'",
    'using System;using System.Runtime.InteropServices;using System.Text;',
    'public class BBWin {',
    ' public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);',
    ' [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);',
    ' [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
    ' [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
    ' [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    ' [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint procId);',
    ' [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
    '}',
    "'@",
    "if (-not ('BBWin' -as [type])) { Add-Type -TypeDefinition $src }",
    "$self = " + ownPid,
    '$chain = @()',
    '$cur = $self',
    'for ($i = 0; $i -lt 6 -and $cur -gt 0; $i++) {',
    '  $chain += [int]$cur',
    '  $proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $cur) -ErrorAction SilentlyContinue',
    '  if (-not $proc) { break }',
    '  $cur = [int]$proc.ParentProcessId',
    '}',
    '$groups = @()',
    'foreach ($targetPid in $chain) {',
    '  $list = New-Object System.Collections.ArrayList',
    '  $cb = [BBWin+EnumWindowsProc]{',
    '    param($h, $l)',
    '    $winPid = 0',
    '    [void][BBWin]::GetWindowThreadProcessId($h, [ref]$winPid)',
    '    if ($winPid -eq $targetPid -and [BBWin]::IsWindowVisible($h)) {',
    '      $sb = New-Object System.Text.StringBuilder 512',
    '      [void][BBWin]::GetWindowText($h, $sb, 512)',
    '      $rect = New-Object BBWin+RECT',
    '      [void][BBWin]::GetWindowRect($h, [ref]$rect)',
    '      $ww = [int]($rect.Right - $rect.Left); $hh = [int]($rect.Bottom - $rect.Top)',
    '      [void]$list.Add([pscustomobject]@{ hwnd = [long]$h; title = $sb.ToString(); area = ($ww * $hh) })',
    '    }',
    '    return $true',
    '  }',
    '  [void][BBWin]::EnumWindows($cb, [IntPtr]::Zero)',
    '  if ($list.Count -gt 0) { $groups += ,([pscustomobject]@{ pid = $targetPid; windows = @($list) }) }',
    '}',
    '[pscustomobject]@{ ok = $true; self = $self; groups = @($groups) } | ConvertTo-Json -Compress -Depth 6',
  ].join('\n');
}

/**
 * 把某个窗口（按 hwnd）恢复并置前的 PowerShell。
 *
 * ⚠️ **为什么单独一条**：置前是**有副作用**的动作（会抢前台）
 *   ⇒ 必须等 JS 侧把窗口**挑出来**之后才做（挑错了就去抢别人的前台）。
 *
 * @param {number} hwnd
 * @returns {string}
 */
export function buildFocusWindowScript(hwnd) {
  const handle = Math.max(0, Math.round(Number(hwnd) || 0));
  return [
    "$ErrorActionPreference='Stop'",
    "$src = @'",
    'using System;using System.Runtime.InteropServices;',
    'public class BBFocus {',
    ' [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);',
    ' [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '}',
    "'@",
    "if (-not ('BBFocus' -as [type])) { Add-Type -TypeDefinition $src }",
    '$h = [IntPtr][long]' + handle,
    '[void][BBFocus]::ShowWindow($h, 9)',
    '[void][BBFocus]::SetForegroundWindow($h)',
    '[pscustomobject]@{ ok = $true; hwnd = ' + handle + ' } | ConvertTo-Json -Compress',
  ].join('\n');
}

/**
 * 把一段文字放进系统剪贴板的 PowerShell。
 *
 * ⚠️ **为什么走 base64**：命令行参数会被 PowerShell 的引号规则再解析一遍，
 *   答案里有引号/换行/中文就会碎 ⇒ 传 base64（纯 ASCII），脚本里再解 UTF-8。
 *
 * @param {{text?: string}} [options]
 * @returns {string}
 */
export function buildClipboardScript(options = {}) {
  const text = String(options.text ?? '');
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  return [
    "$ErrorActionPreference='Stop'",
    'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
    "$b64 = '" + encoded + "'",
    "$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64))",
    'Set-Clipboard -Value $text',
    '[pscustomobject]@{ ok = $true; length = $text.Length } | ConvertTo-Json -Compress',
  ].join('\n');
}

/**
 * 从「祖先链的窗口清单」里挑出**宿主主窗口**。
 *
 * ⚠️ **判据必须与现实对得上**（2026-11-27）：
 *   · 宿主**主窗口和本插件的浮窗是同一个进程的两个窗口**
 *     ⇒ 按 pid 挑没用 ⇒ 必须按**标题排除**本插件自己的浮窗；
 *   · 同一进程里可能还有别的宿主窗口 ⇒ 剩下按**面积**取最大的那个（主窗口最大）；
 *   · 祖先链是**由近到远**的 ⇒ 第一个有窗口的祖先就是最可能的那个。
 *
 * @param {any[]} groups [{ pid, windows: [{ hwnd, title, area }] }]
 * @param {{excludeTitles?: string[]}} [options]
 * @returns {{pid: number, hwnd: number, title: string, area: number}|null}
 */
export function pickHostWindowCandidate(groups, options = {}) {
  const exclude = new Set(
    (Array.isArray(options.excludeTitles) ? options.excludeTitles : [])
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
  );
  const list = Array.isArray(groups) ? groups : [];
  for (const group of list) {
    const windows = Array.isArray(group?.windows) ? group.windows : [];
    const usable = windows.filter((window) => {
      const hwnd = Number(window?.hwnd);
      if (!Number.isFinite(hwnd) || hwnd === 0) return false;
      const title = String(window?.title ?? '').trim();
      if (title && exclude.has(title)) return false;
      return true;
    });
    if (!usable.length) continue;
    usable.sort((a, b) => (
      (Number(b?.area ?? 0) - Number(a?.area ?? 0))
      || (Number(a?.hwnd ?? 0) - Number(b?.hwnd ?? 0))
    ));
    const best = usable[0];
    return {
      pid: Number(group?.pid ?? 0),
      hwnd: Number(best?.hwnd ?? 0),
      title: String(best?.title ?? ''),
      area: Number(best?.area ?? 0),
    };
  }
  return null;
}

/**
 * 跑一次 PowerShell，拿到 stdout。
 *
 * ⚠️ **spawn 可注入**：自检要在**不真的起进程**的前提下断言「确实没起」。
 *
 * @param {{spawn?: Function, script: string, timeoutMs?: number}} options
 * @returns {Promise<{ok: boolean, reason: string, stdout: string}>}
 */
async function runPowerShell(options) {
  const spawnFn = typeof options.spawn === 'function' ? options.spawn : execFileAsync;
  try {
    const { stdout } = await spawnFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', String(options.script || '')],
      {
        timeout: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      }
    );
    return { ok: true, reason: '', stdout: String(stdout || '') };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? (error.message || error.name) : String(error),
      stdout: '',
    };
  }
}

/**
 * 把 stdout 里的 JSON 抠出来。
 * @param {string} stdout
 * @returns {any|null}
 */
export function parseJsonPayload(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  const start = text.indexOf('{');
  if (start < 0) return null;
  const end = text.lastIndexOf('}');
  if (end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * 把宿主主窗口叫到前台。
 *
 * @param {{spawn?: Function, platform?: string, excludeTitles?: string[],
 *   pid?: number, logger?: any, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, reason: string, pid: number, hwnd: number, title: string}>}
 */
export async function focusHostMainWindow(options = {}) {
  const platform = String(options.platform || process.platform);
  const empty = { ok: false, reason: 'unsupported_platform', pid: 0, hwnd: 0, title: '' };
  if (!hostJumpSupported(platform)) return empty;
  const enumRun = await runPowerShell({
    spawn: options.spawn,
    script: buildEnumHostWindowsScript({ pid: options.pid }),
    timeoutMs: options.timeoutMs,
  });
  if (!enumRun.ok) {
    options.logger?.warn?.('bunny_ball.host_card_jump.enum_failed', { reason: enumRun.reason });
    return { ok: false, reason: 'enum_failed', pid: 0, hwnd: 0, title: '' };
  }
  const payload = parseJsonPayload(enumRun.stdout);
  const groups = Array.isArray(payload?.groups) ? payload.groups : [];
  const picked = pickHostWindowCandidate(groups, { excludeTitles: options.excludeTitles });
  if (!picked) {
    options.logger?.info?.('bunny_ball.host_card_jump.no_window', {});
    return { ok: false, reason: 'no_host_window', pid: 0, hwnd: 0, title: '' };
  }
  const focusRun = await runPowerShell({
    spawn: options.spawn,
    script: buildFocusWindowScript(picked.hwnd),
    timeoutMs: options.timeoutMs,
  });
  if (!focusRun.ok) {
    options.logger?.warn?.('bunny_ball.host_card_jump.focus_failed', {
      reason: focusRun.reason,
      hwnd: picked.hwnd,
    });
    return { ok: false, reason: 'focus_failed', pid: picked.pid, hwnd: picked.hwnd, title: picked.title };
  }
  return { ok: true, reason: '', pid: picked.pid, hwnd: picked.hwnd, title: picked.title };
}

/**
 * 把答案复制到剪贴板。
 *
 * @param {{text?: string, spawn?: Function, platform?: string, logger?: any, timeoutMs?: number}} [options]
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
export async function copyTextToClipboard(options = {}) {
  const platform = String(options.platform || process.platform);
  if (!hostJumpSupported(platform)) return { ok: false, reason: 'unsupported_platform' };
  const text = String(options.text ?? '');
  if (!text.trim()) return { ok: false, reason: 'empty_text' };
  if (text.length > HOST_JUMP_MAX_CLIPBOARD_CHARS) {
    return { ok: false, reason: 'text_too_long' };
  }
  const run = await runPowerShell({
    spawn: options.spawn,
    script: buildClipboardScript({ text }),
    timeoutMs: options.timeoutMs,
  });
  if (!run.ok) {
    options.logger?.warn?.('bunny_ball.host_card_jump.clipboard_failed', { reason: run.reason });
    return { ok: false, reason: 'clipboard_failed' };
  }
  return { ok: true, reason: '' };
}

/**
 * 把「带答案回主对话」的结果说成人话。
 *
 * ⚠️ **不许谎报成功**：宿主那张卡**并没有**变成已作答
 *   ⇒ 文案必须写清「仍需在主对话里点一下」。
 *
 * @param {{clipboard?: any, focus?: any, sessionTitle?: string, platform?: string}} input
 * @returns {string}
 */
export function describeJumpOutcome(input = {}) {
  const clipboard = input.clipboard || {};
  const focus = input.focus || {};
  const title = String(input.sessionTitle || '').trim();
  const where = title ? '《' + title + '》' : '主对话';
  const parts = [];
  if (clipboard.ok) parts.push('答案已复制到剪贴板');
  else if (clipboard.reason === 'unsupported_platform') parts.push('这台机器不支持复制剪贴板');
  else parts.push('答案没能复制到剪贴板');

  if (focus.ok) parts.push('宿主窗口已叫到前台');
  else if (focus.reason === 'unsupported_platform') parts.push('这台机器不支持叫窗口');
  else if (focus.reason === 'no_host_window') parts.push('没找到宿主窗口');
  else parts.push('宿主窗口没能叫到前台');

  parts.push('在' + where + '里点一下那张原卡，它才会变成已作答');
  return parts.join('；') + '。';
}

/**
 * 「带答案回主对话」的总动作：复制答案 + 把宿主主窗口叫到前台。
 *
 * ⚠️ **顺序有讲究**：先复制（不抢前台）⇒ 再叫窗口（抢前台）
 *   ⇒ 用户切过去时剪贴板里已经有答案，随时能粘。
 *
 * @param {{card?: any, text?: string, logger?: any, platform?: string, spawn?: Function,
 *   excludeTitles?: string[]}} params
 * @returns {Promise<{ok: boolean, reason: string, message: string,
 *   clipboard: any, focus: any, sessionTitle: string}>}
 */
export async function bringForwardToHostConversation(params = {}) {
  const platform = String(params.platform || process.platform);
  const text = String(params.text ?? params.card?.answeredText ?? '');
  const sessionTitle = String(params.card?.sessionTitle ?? '');
  if (!hostJumpSupported(platform)) {
    return {
      ok: false,
      reason: 'unsupported_platform',
      message: '这台机器没有「叫窗口 / 复制剪贴板」的能力；请手动回到主对话点一下那张卡。',
      clipboard: { ok: false, reason: 'unsupported_platform' },
      focus: { ok: false, reason: 'unsupported_platform', pid: 0, hwnd: 0, title: '' },
      sessionTitle,
    };
  }
  const clipboard = await copyTextToClipboard({
    text,
    spawn: params.spawn,
    platform,
    logger: params.logger,
  });
  const focus = await focusHostMainWindow({
    spawn: params.spawn,
    platform,
    excludeTitles: params.excludeTitles,
    logger: params.logger,
  });
  const message = describeJumpOutcome({ clipboard, focus, sessionTitle, platform });
  return {
    ok: clipboard.ok || focus.ok,
    reason: clipboard.ok || focus.ok ? '' : (clipboard.reason || focus.reason || 'failed'),
    message,
    clipboard,
    focus,
    sessionTitle,
  };
}
