# bunny-ball tray host (PowerShell + WinForms NotifyIcon)
#
# WHY POWERSHELL: the Mini App Node runtime is a plain Node child process with
#   no Electron Tray, and the Host exposes no tray API to Mini Apps.
#   Windows itself ships System.Windows.Forms.NotifyIcon - that is a real
#   system tray icon.
#
# WHY FILE-BASED IPC: the Host guards the plugin HTTP port with a per-run
#   credential that plugin code can never read, so this process cannot call
#   the plugin API directly. It uses an action file + heartbeat file instead.
#
# NOTE: this file is intentionally ASCII-only. Chinese menu labels are passed
#   in as command-line arguments (Windows passes those as UTF-16, so they
#   arrive correctly regardless of this file's encoding).
#
# Usage: powershell.exe -NoProfile -WindowStyle Hidden -File tray-agent.ps1
#        -DataDir <plugin data dir> -IconPath <png> -ShowText <text>
#        -QuitText <text> -Title <text>

param(
  [Parameter(Mandatory = $true)][string]$DataDir,
  [Parameter(Mandatory = $true)][string]$IconPath,
  [string]$ShowText = 'Show',
  [string]$QuitText = 'Quit',
  [string]$Title = 'Bunny Ball'
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ---------- paths ----------
$ActionFile = Join-Path $DataDir 'tray-action.json'
$AliveFile  = Join-Path $DataDir 'tray-alive.json'
$HeartFile  = Join-Path $DataDir 'tray-heartbeat.json'

function Write-JsonAtomic {
  param([string]$Path, [hashtable]$Data)
  $tmp = "$Path.tmp"
  # ⚠️ **UTF-8 without BOM** (2026-11-26): PowerShell 5.1's
  #   "Out-File -Encoding utf8" writes a BOM, and the Node side
  #   JSON.parse would choke on it (the action got silently dropped).
  #   WriteAllText with an explicit UTF8Encoding(false) = no BOM.
  $json = ($Data | ConvertTo-Json -Compress)
  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -Force -LiteralPath $tmp -Destination $Path
}

function Send-Action {
  param([string]$Action)
  try {
    Write-JsonAtomic -Path $ActionFile -Data @{ action = $Action; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  } catch { }
}

# ---------- icon: PNG -> ICO ----------
$icoPath = Join-Path $env:TEMP ("bunny-ball-tray-" + [Guid]::NewGuid().ToString('N') + '.ico')
$icon = $null
try {
  $bitmap = New-Object System.Drawing.Bitmap($IconPath)
  $handle = $bitmap.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($handle)
  $stream = [System.IO.File]::Create($icoPath)
  try { $icon.Save($stream) } finally { $stream.Close() }
} catch {
  $icon = [System.Drawing.SystemIcons]::Application
}

# ---------- tray ----------
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = $icon
$notify.Text = $Title
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemShow = $menu.Items.Add($ShowText)
$itemQuit = $menu.Items.Add($QuitText)
$notify.ContextMenuStrip = $menu

$itemShow.Add_Click({ Send-Action -Action 'restore' })
$itemQuit.Add_Click({
  Send-Action -Action 'quit'
  $notify.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})
$notify.Add_DoubleClick({ Send-Action -Action 'restore' })

# ---------- heartbeat ----------
Write-JsonAtomic -Path $AliveFile -Data @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); pid = $PID }

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 4000
$script:misses = 0
$timer.Add_Tick({
  $alive = $false
  try {
    if (Test-Path -LiteralPath $HeartFile) {
      $j = Get-Content -Raw -LiteralPath $HeartFile | ConvertFrom-Json
      $age = ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) - [int64]$j.at
      if ($age -lt 8000) { $alive = $true }
    }
  } catch { $alive = $false }
  if ($alive) {
    $script:misses = 0
  } else {
    $script:misses = $script:misses + 1
    if ($script:misses -ge 3) {
      $timer.Stop()
      $notify.Visible = $false
      [System.Windows.Forms.Application]::Exit()
    }
  }
  try {
    Write-JsonAtomic -Path $AliveFile -Data @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); pid = $PID }
  } catch { }
})
$timer.Start()

try {
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Stop()
  $notify.Visible = $false
  $notify.Dispose()
  try { Remove-Item -Force -LiteralPath $icoPath -ErrorAction SilentlyContinue } catch { }
}
