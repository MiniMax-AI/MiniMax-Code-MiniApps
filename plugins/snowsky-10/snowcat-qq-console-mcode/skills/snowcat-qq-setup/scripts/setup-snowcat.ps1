#requires -Version 5.1
<#
  Set up the third-party SnowCatQQ service used by the SnowCat QQ Console Mini App.
  Tested with SnowCatQQ v6.0.0 and QQ 9.9.37-54395 on Windows 11 x64.

  What it does:
    1. Clones SnowCatQQ from GitHub into <Root>\SnowCatQQ-src.
    2. Copies the installed QQ 9.9.37-54395 runtime into a portable folder <Root>\SnowCat.9.9.37-54395.Shell
       (or unpacks an official installer passed with -Installer when 7-Zip is available).
    3. Copies SnowCatQQ build tools and writes a portable launch script under <Root>\tools\build.
    4. Patches napcat.mjs so the OneBot MCP server configured in config/onebot11.json starts with QQ.
    5. Installs express and ws into the portable runtime (napcat.mjs imports them at runtime).
    6. Writes a default config/onebot11.json that enables the MCP server on 127.0.0.1:3002.

  It does not start QQ, does not change the system QQ installation and does not delete user data.
  SnowCatQQ is a third-party client that injects into the QQ process. Automating a personal QQ
  account violates Tencent's terms and may get the account restricted; use only your own account
  and at your own risk.
#>
param(
  [string]$Root = (Join-Path $env:USERPROFILE 'SnowCatQQ\portable'),
  [string]$SourceRepo = 'https://github.com/DandanLLab/SnowCatQQ.git',
  [string]$QqDir = 'C:\Program Files\Tencent\QQNT',
  [string]$Installer = '',
  [string]$QqVersion = '9.9.37-54395',
  [switch]$SkipNpm
)

$ErrorActionPreference = 'Stop'
function Step($message) { Write-Host ('[*] ' + $message) -ForegroundColor Cyan }
function Fail($message) { Write-Host ('[x] ' + $message) -ForegroundColor Red; exit 1 }

if ($env:OS -ne 'Windows_NT') { Fail 'This setup script supports Windows only.' }
foreach ($cmd in @('git', 'node', 'npm.cmd')) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Fail ('Missing required command: ' + $cmd) }
}
$nodeMajor = [int](((node -v).TrimStart('v') -split '\.')[0])
if ($nodeMajor -lt 22) { Fail 'Node.js 22 or newer is required.' }

New-Item -ItemType Directory -Path $Root -Force | Out-Null

$srcDir = Join-Path $Root 'SnowCatQQ-src'
if (-not (Test-Path (Join-Path $srcDir 'release-tools\build\napcat.mjs'))) {
  Step 'Cloning SnowCatQQ from GitHub'
  if (Test-Path $srcDir) { Remove-Item -LiteralPath $srcDir -Recurse -Force }
  & git clone --depth 1 $SourceRepo $srcDir
  if ($LASTEXITCODE -ne 0) { Fail 'git clone of SnowCatQQ failed. Check the network and try again.' }
}

$shell = Join-Path $Root ('SnowCat.' + $QqVersion + '.Shell')
if (-not (Test-Path (Join-Path $shell 'QQ.exe'))) {
  $installedOk = $false
  if ($QqDir -and (Test-Path (Join-Path $QqDir 'QQ.exe'))) {
    if (Test-Path (Join-Path $QqDir ('versions\' + $QqVersion + '\resources\app\package.json'))) { $installedOk = $true }
  }
  if ($installedOk) {
    Step ('Copying installed QQ ' + $QqVersion + ' to ' + $shell)
    New-Item -ItemType Directory -Path $shell -Force | Out-Null
    & robocopy $QqDir $shell /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    if ($LASTEXITCODE -ge 8) { Fail 'Copying the QQ runtime failed (robocopy error).' }
  } elseif ($Installer -and (Test-Path $Installer)) {
    $seven = ''
    $found7z = Get-Command 7z -ErrorAction SilentlyContinue
    if ($found7z) { $seven = $found7z.Source }
    if (-not $seven) {
      foreach ($candidate in @('C:\Program Files\7-Zip\7z.exe', (Join-Path $srcDir '7z.exe'))) {
        if (Test-Path $candidate) { $seven = $candidate; break }
      }
    }
    if (-not $seven) { Fail 'Unpacking -Installer needs 7-Zip (7z on PATH or installed in Program Files\7-Zip).' }
    Step 'Unpacking official QQ installer'
    $unpack = Join-Path $Root '_unpack'
    if (Test-Path $unpack) { Remove-Item -LiteralPath $unpack -Recurse -Force }
    New-Item -ItemType Directory -Path $unpack -Force | Out-Null
    & $seven x $Installer ('-o' + $unpack) -y | Out-Null
    $qqExe = Get-ChildItem $unpack -Recurse -Filter 'QQ.exe' | Where-Object { $_.DirectoryName -notmatch 'QQKit|ScreenShot' } | Select-Object -First 1
    if (-not $qqExe) { Fail 'QQ.exe was not found inside the installer.' }
    New-Item -ItemType Directory -Path $shell -Force | Out-Null
    Copy-Item (Join-Path $qqExe.DirectoryName '*') $shell -Recurse -Force
    Remove-Item -LiteralPath $unpack -Recurse -Force
  } else {
    Fail ('QQ ' + $QqVersion + ' was not found at ' + $QqDir + '. Install QQ ' + $QqVersion + ' first, or pass -Installer <official QQ installer .exe> with -QqDir "".')
  }
}

if (-not (Test-Path (Join-Path $shell ('versions\' + $QqVersion + '\resources\app\package.json')))) {
  Fail ('QQ runtime version ' + $QqVersion + ' not found under ' + $shell + '\versions. SnowCatQQ v6.0.0 supports QQ 9.9.37-54395 only.')
}
if ($QqVersion -ne '9.9.37-54395') {
  Write-Host ('[!] Tested QQ build is 9.9.37-54395; found ' + $QqVersion + '. SnowCatQQ may not support this QQ build.') -ForegroundColor Yellow
}

$tools = Join-Path $Root 'tools\build'
Step 'Copying SnowCatQQ build tools and WebUI assets'
New-Item -ItemType Directory -Path $tools -Force | Out-Null
Copy-Item (Join-Path $srcDir 'release-tools\build\*') $tools -Recurse -Force
if (-not (Test-Path (Join-Path $tools 'static-dist\index.html'))) {
  Copy-Item (Join-Path $srcDir 'release-tools\webui-static') (Join-Path $tools 'static-dist') -Recurse -Force
}
Copy-Item (Join-Path $tools 'napcat.mjs') (Join-Path $shell 'napcat.mjs') -Force

Step 'Patching napcat.mjs so the MCP server starts from config'
& node (Join-Path $PSScriptRoot 'patch-napcat-mcp.mjs') (Join-Path $shell 'napcat.mjs')
if ($LASTEXITCODE -ne 0) { Fail 'Patching napcat.mjs failed.' }

if (-not $SkipNpm) {
  Step 'Installing runtime packages express and ws for napcat.mjs'
  & npm.cmd install --prefix $shell --no-save --no-package-lock express@5.1.0 ws@8.18.3
  if ($LASTEXITCODE -ne 0) { Fail 'npm install failed. Check the npm registry and network, or re-run with -SkipNpm after installing express@5.1.0 and ws@8.18.3 into ' + $shell + '\node_modules yourself.' }
}

Step 'Writing portable launch script defaults'
& node (Join-Path $PSScriptRoot 'patch-snowcat-run.mjs') (Join-Path $tools 'snowcat-run.ps1') $shell $tools
if ($LASTEXITCODE -ne 0) { Fail 'Patching snowcat-run.ps1 failed.' }

Step 'Writing default OneBot config (MCP server on 127.0.0.1:3002)'
$cfgDir = Join-Path $shell 'config'
New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null
$cfgPath = Join-Path $cfgDir 'onebot11.json'
if (-not (Test-Path $cfgPath)) {
  $onebotConfig = @'
{
  "network": {
    "httpServers": [], "httpSseServers": [], "httpClients": [], "websocketServers": [], "websocketClients": [],
    "mcpServers": [{ "name": "mcp-server", "enable": true, "host": "127.0.0.1", "port": 3002, "token": "", "debug": false }],
    "milkyServers": [], "plugins": []
  },
  "musicSignUrl": "", "enableLocalFile2Url": false, "parseMultMsg": false, "imageDownloadProxy": "",
  "timeout": { "baseTimeout": 10000, "uploadSpeedKBps": 256, "downloadSpeedKBps": 256, "maxTimeout": 1800000 }
}
'@
  Set-Content -LiteralPath $cfgPath -Value $onebotConfig -Encoding UTF8
}

Write-Host ''
Write-Host '[+] SnowCatQQ setup complete.' -ForegroundColor Green
Write-Host ('    Root: ' + $Root)
Write-Host '    Next: open the SnowCat QQ Console Mini App, click Start, then scan the QR code in the Account tab with mobile QQ.'
Write-Host '    Note: SnowCatQQ is a third-party client. Automating a personal QQ account carries account risk.'
