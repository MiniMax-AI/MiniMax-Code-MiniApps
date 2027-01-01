// scheduler.mjs — 万能提醒：Windows 计划任务（用户级，每 10 分钟 + 登录时触发，隐藏窗口运行发送器）
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';

export const TASK_NAME = '万能提醒-后台发送器';
const TASK_DESC = '万能提醒：每 10 分钟检查到期提醒并推送到飞书（本机用户级任务）';

export function resolveNodePath() {
  const isNodeExe = (p) => /node(\.exe)?$/i.test(p || '');
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where.exe', ['node'], { encoding: 'utf8', windowsHide: true });
      const hit = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => /node\.exe$/i.test(s) && existsSync(s));
      if (hit) return hit;
    } catch {
      /* 继续回退 */
    }
    const common = 'C:\\Program Files\\nodejs\\node.exe';
    if (existsSync(common)) return common;
  }
  if (isNodeExe(process.execPath)) return process.execPath;
  return '';
}

// 生成隐藏窗口启动脚本（纯 ASCII，避免 PowerShell 5.1 的编码问题）
export function writeRunPs1(toolsDir, nodePath) {
  mkdirSync(toolsDir, { recursive: true });
  const file = path.join(toolsDir, 'run.ps1');
  const safeNode = String(nodePath || '').replace(/'/g, "''");
  const content =
    '\ufeff' +
    [
      '# 万能提醒后台发送器启动脚本（由计划任务以隐藏窗口调用）',
      "$ErrorActionPreference = 'SilentlyContinue'",
      `$node = '${safeNode}'`,
      "$notifier = Join-Path $PSScriptRoot 'notify.mjs'",
      'if ((Test-Path $node) -and (Test-Path $notifier)) { & $node $notifier *> $null }',
      '',
    ].join('\r\n');
  writeFileSync(file, content, 'utf8');
  return file;
}

// 生成静默启动器（纯 ASCII）：由 wscript.exe（GUI 子系统，本身不产生控制台）启动，
// 再用 WScript.Shell.Run(..., 0, True) 以隐藏窗口样板调起 run.ps1，避免弹出终端窗口。
export function writeRunHiddenVbs(toolsDir) {
  mkdirSync(toolsDir, { recursive: true });
  const file = path.join(toolsDir, 'run-hidden.vbs');
  const content = [
    "' WanNengTiXing background sender launcher (invoked by the scheduled task; no console window).",
    "' wscript.exe is a GUI-subsystem host and creates no console. WScript.Shell.Run with window style 0",
    "' hides the PowerShell console from creation; True waits for run.ps1 to finish.",
    'Option Explicit',
    'Dim sh, fso, toolsDir, ps1, cmd',
    'Set sh = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'toolsDir = fso.GetParentFolderName(WScript.ScriptFullName)',
    'ps1 = toolsDir & "\\run.ps1"',
    'If fso.FileExists(ps1) Then',
    '  cmd = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & ps1 & """"',
    '  sh.Run cmd, 0, True',
    'End If',
    '',
  ].join('\r\n');
  writeFileSync(file, content, 'ascii');
  return file;
}

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wscriptPath() {
  const full = 'C:\\Windows\\System32\\wscript.exe';
  return existsSync(full) ? full : 'wscript.exe';
}

function buildTaskXml({ vbsPath, workingDir, user, startDate }) {
  const args = `//B //Nologo "${vbsPath}"`;
  const userXml = user ? `<UserId>${xmlEscape(user)}</UserId>` : '';
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlEscape(TASK_DESC)}</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      ${userXml}
      <Delay>PT1M</Delay>
    </LogonTrigger>
    <CalendarTrigger>
      <StartBoundary>${xmlEscape(startDate)}T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
      <Repetition>
        <Interval>PT10M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      ${userXml}
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT2M</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(wscriptPath())}</Command>
      <Arguments>${xmlEscape(args)}</Arguments>
      <WorkingDirectory>${xmlEscape(workingDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * 安装/修复当前用户的任务计划。无需管理员权限（交互式登录令牌）。
 */
export function installTask({ dataRoot, taskName = TASK_NAME, now = new Date() }) {
  if (process.platform !== 'win32') return { ok: false, error: '仅支持 Windows 计划任务' };
  const nodePath = resolveNodePath();
  if (!nodePath) return { ok: false, error: '未找到 Node.js 运行时（node.exe），无法安装后台发送器' };
  const toolsDir = path.join(dataRoot, 'tools');
  writeRunPs1(toolsDir, nodePath);
  const vbsPath = writeRunHiddenVbs(toolsDir);
  const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const domain = process.env.USERDOMAIN;
  const user = domain ? `${domain}\\${process.env.USERNAME || ''}` : process.env.USERNAME || '';
  const xml = buildTaskXml({ vbsPath, workingDir: dataRoot, user, startDate });
  const xmlFile = path.join(toolsDir, 'task.xml');
  writeFileSync(xmlFile, '\ufeff' + xml, 'utf16le');
  try {
    const r = spawnSync('schtasks.exe', ['/Create', '/TN', taskName, '/XML', xmlFile, '/F'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status !== 0) {
      const detail = `${r.stderr || ''} ${r.stdout || ''}`.trim();
      return { ok: false, error: detail || `schtasks 退出码 ${r.status}` };
    }
    return { ok: true, taskName, nodePath, vbsPath };
  } finally {
    try {
      unlinkSync(xmlFile);
    } catch {
      /* ignore */
    }
  }
}

export function uninstallTask({ taskName = TASK_NAME } = {}) {
  if (process.platform !== 'win32') return { ok: false, error: '仅支持 Windows 计划任务' };
  const r = spawnSync('schtasks.exe', ['/Delete', '/TN', taskName, '/F'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) {
    if (/cannot find|找不到|does not exist/i.test(`${r.stderr || ''}${r.stdout || ''}`)) return { ok: true, removed: false };
    const detail = `${r.stderr || ''} ${r.stdout || ''}`.trim();
    return { ok: false, error: detail || `schtasks 退出码 ${r.status}` };
  }
  return { ok: true, removed: true };
}

export function queryTask({ taskName = TASK_NAME } = {}) {
  if (process.platform !== 'win32') return { installed: false };
  const r = spawnSync('schtasks.exe', ['/Query', '/TN', taskName], { encoding: 'utf8', windowsHide: true });
  return { installed: r.status === 0, taskName };
}
