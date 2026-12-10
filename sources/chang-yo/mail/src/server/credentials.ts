import { spawn } from 'node:child_process';
import { join } from 'node:path';
// Secrets travel over stdin, never command-line arguments or log messages.
export function protectWindows(
  input: string,
  action: 'Protect' | 'Unprotect',
  signal?: AbortSignal,
): Promise<string> {
  if (process.platform !== 'win32') throw new Error('系统加密仅适用于 Windows');
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Security',
    '$inputText = [Console]::In.ReadToEnd()',
    action === 'Protect'
      ? '$bytes = [Text.Encoding]::UTF8.GetBytes($inputText)'
      : '$bytes = [Convert]::FromBase64String($inputText)',
    '$entropy = [Text.Encoding]::UTF8.GetBytes("mail-miniapp-v1")',
    `$result = [Security.Cryptography.ProtectedData]::${action}($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    action === 'Protect'
      ? '[Console]::Out.Write([Convert]::ToBase64String($result))'
      : '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($result))',
  ].join('; ');
  return new Promise((resolve, reject) => {
    const child = spawn(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], signal, timeout: 10000 },
    );
    let result = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      result += chunk;
      if (result.length > 32000) child.kill();
    });
    child.stderr.resume();
    child.stdin.on('error', () => reject(new Error('无法使用 Windows 系统加密')));
    child.on('error', () => reject(new Error('无法使用 Windows 系统加密')));
    child.on('close', (code) => {
      if (code === 0 && result) resolve(result);
      else reject(new Error('无法读取或保存加密凭据，请使用原来的 Windows 账户'));
    });
    child.stdin.end(input, 'utf8');
  });
}
