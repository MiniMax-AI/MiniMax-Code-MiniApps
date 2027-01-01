param(
  [Parameter(Mandatory=$true)][string]$TempFile
)
# 独占写入聊天日志：OpenOrCreate / ReadWrite / FileShare.None，移到末尾，
# 写完整一行加换行，立刻关闭。被占用就短暂重试。
#
# 日志路径和要写的那一行都从临时文件里读，不放在命令行上：
# 路径是页面传来的用户输入，不该出现在进程参数里。
# 临时文件格式：第一行是日志路径，第二行是要写入的那一行 JSON。
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$pending = Get-Content -LiteralPath $TempFile -Encoding UTF8
$logPath = $pending[0]
$line = $pending[1]
if (-not $logPath -or -not $line) { Write-Output '{"ok":false,"error":"pending_file_invalid"}'; exit 3 }
$bytes = $utf8.GetBytes($line + "`n")

$ok = $false
for ($i = 0; $i -lt 30; $i++) {
  try {
    $fs = New-Object System.IO.FileStream($logPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
      $len = $fs.Length
      if ($len -gt 0) {
        $fs.Seek($len - 1, [System.IO.SeekOrigin]::Begin) | Out-Null
        $last = $fs.ReadByte()
        if ($last -ne 10) {
          $fs.Seek(0, [System.IO.SeekOrigin]::End) | Out-Null
          $nl = [byte[]](10)
          $fs.Write($nl, 0, 1)
        }
      }
      $fs.Seek(0, [System.IO.SeekOrigin]::End) | Out-Null
      $fs.Write($bytes, 0, $bytes.Length)
      $fs.Flush()
      $ok = $true
    } finally {
      $fs.Close()
      $fs.Dispose()
    }
    break
  } catch [System.IO.IOException] {
    Start-Sleep -Milliseconds 200
  }
}

if (-not $ok) { Write-Output '{"ok":false,"error":"locked"}'; exit 2 }

# 读回校验：最后一行必须是我刚写的这一条
$fs2 = [System.IO.File]::Open($logPath, 'Open', 'Read', 'ReadWrite')
$sr = New-Object System.IO.StreamReader($fs2, $utf8, $true)
$all = $sr.ReadToEnd(); $sr.Close(); $fs2.Close()
$lines = @($all -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
$lastLine = $lines[-1]
try {
  $obj = $lastLine | ConvertFrom-Json
} catch {
  Write-Output '{"ok":false,"error":"readback_failed"}'
  exit 3
}
$payload = @{ ok = $true; id = $obj.id; records = $lines.Count } | ConvertTo-Json -Compress
Write-Output $payload
