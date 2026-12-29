# Installs the scan helper for the CURRENT user (no admin needed except to install NAPS2 itself).
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 [-Driver wia|twain] [-Source feeder|glass] [-Uninstall]
#   With the Chrome Web Store extension: add -StoreExtensionId <32-letter id> (no unpacked folder is made,
#   and the helper gives its scan token only to that extension).
param(
  [ValidateSet('wia','twain')] [string]$Driver = 'wia',
  [ValidateSet('feeder','glass')] [string]$Source = 'feeder',
  [int]$Dpi = 200,
  [ValidateSet('gray','color','bw')] [string]$BitDepth = 'gray',
  [int]$Port = 8765,
  [string]$StoreExtensionId = '',
  [switch]$OpenTampermonkey,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
# Must run as the person who is signed in. "Run as administrator" with another account installs into THAT
# account's profile, the helper never starts, and the signed-in user cannot open the files.
if (-not $Uninstall) {
  try {
    $owner = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | ForEach-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User } | Select-Object -First 1
    if ($owner -and ($owner -ne $env:USERNAME)) {
      Write-Host "`nSTOP: you are signed in as '$owner' but this installer is running as '$env:USERNAME'." -ForegroundColor Red
      Write-Host "Close this window and DOUBLE-CLICK Install-SapScan.cmd normally (do NOT use 'Run as administrator')." -ForegroundColor Red
      Write-Host "If NAPS2 needs admin rights, Windows will ask for them by itself during its setup." -ForegroundColor Red
      exit 1
    }
  } catch {}
}
$taskName = 'SapScanHelper'
$dest = Join-Path $env:LOCALAPPDATA 'SapScanHelper'

if ($Uninstall) {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*SapScanHelper*helper.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  # Reset permissions first, so files locked down by an older installer can always be removed.
  if (Test-Path $dest) { takeown /f $dest /r /d y | Out-Null; icacls $dest /reset /t /c | Out-Null }
  Remove-Item $dest -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host 'Uninstalled.'; exit 0
}

# 1. NAPS2
$naps2 = @("$env:ProgramFiles\NAPS2\NAPS2.Console.exe","${env:ProgramFiles(x86)}\NAPS2\NAPS2.Console.exe","$env:LOCALAPPDATA\Programs\NAPS2\NAPS2.Console.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $naps2) {
  $src = $env:SAPSCAN_SRC
  $local = Join-Path $PSScriptRoot 'vendor\naps2-8.6.1-win-x64.exe'
  $setup = Join-Path $env:TEMP 'naps2-setup.exe'
  $have = $false
  if ($src -and (Test-Path $src)) {
    # The NAPS2 installer is embedded (base64) after the last marker line of Install-SapScan.cmd
    $all = [IO.File]::ReadAllText($src)
    $i = $all.LastIndexOf('#' + 'NAPS2B64')
    if ($i -ge 0) {
      Write-Host 'Installing NAPS2 (bundled)...'
      [IO.File]::WriteAllBytes($setup, [Convert]::FromBase64String($all.Substring($i + 9).Trim()))
      $have = $true
    }
    $all = $null
  } elseif (Test-Path $local) { Copy-Item $local $setup -Force; $have = $true }

  if ($have) {
    $sig = Get-AuthenticodeSignature $setup
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'NAPS2 Software') { throw "Bundled NAPS2 installer signature is not valid ($($sig.Status))." }
    $pr = Start-Process $setup -ArgumentList '/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES' -Wait -PassThru
    Remove-Item $setup -Force -ErrorAction SilentlyContinue
    if ($pr.ExitCode -ne 0) { Write-Host "NAPS2 setup exit code $($pr.ExitCode)" -ForegroundColor Yellow }
  } else {
    Write-Host 'NAPS2 not found - installing with winget...'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw 'winget is not available. Install NAPS2 manually from https://www.naps2.com/download and run this again.' }
    winget install --id Cyanfish.NAPS2 -e --accept-package-agreements --accept-source-agreements
  }
  $naps2 = @("$env:ProgramFiles\NAPS2\NAPS2.Console.exe","${env:ProgramFiles(x86)}\NAPS2\NAPS2.Console.exe","$env:LOCALAPPDATA\Programs\NAPS2\NAPS2.Console.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $naps2) { throw 'NAPS2 install did not finish. Install it manually and run this again.' }
}
Write-Host "NAPS2: $naps2"

# 2. Copy helper, keep an existing token on re-install
New-Item -ItemType Directory -Force $dest | Out-Null
if ($HelperB64) { [IO.File]::WriteAllBytes((Join-Path $dest 'helper.ps1'), [Convert]::FromBase64String($HelperB64)) }
else { Copy-Item (Join-Path $PSScriptRoot 'helper\helper.ps1') $dest -Force }
$cfgPath = Join-Path $dest 'config.json'
$token = $null; $extIds = @()
if (Test-Path $cfgPath) { try { $old = Get-Content $cfgPath -Raw | ConvertFrom-Json; $token = $old.token; $extIds = @($old.extensionIds | Where-Object { $_ }) } catch {} }
if ($StoreExtensionId) {
  if ($StoreExtensionId -notmatch '^[a-p]{32}$') { throw "-StoreExtensionId must be the 32-letter extension id (letters a-p)." }
  $extIds = @($StoreExtensionId)
}
if (-not $token) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = ([BitConverter]::ToString($bytes) -replace '-', '').ToLower()
}
# A build with a shared token (Install-SapScan.cmd) always uses it, so the Desktop extension matches on every PC.
if ($FixedScanToken) { $token = $FixedScanToken }
[ordered]@{
  port = $Port; token = $token; naps2Path = $naps2; driver = $Driver; dpi = $Dpi; bitdepth = $BitDepth
  source = $Source; deviceName = ''; timeoutSeconds = 120; extraArgs = @()
  # Auto-update is off: set updateRepo to 'owner/repo' (and pass -UpdateToken) to update from your own copy.
  updateRepo = ''; updatePath = ''; updateBranch = 'main'
  updateToken = $(if ($UpdateToken) { $UpdateToken } else { '' }); updateEveryMinutes = 60
  # Extensions allowed to fetch the scan token from /token (empty = any extension).
  extensionIds = $extIds
} | ConvertTo-Json | Set-Content $cfgPath -Encoding ascii
# Only this user may read the token
icacls $cfgPath /inheritance:r /grant:r "$($env:USERNAME):(M)" "SYSTEM:(F)" "Administrators:(F)" | Out-Null

# 3. Start at login
# Silent launcher (no window): wscript runs PowerShell hidden.
$vbs = Join-Path $dest 'start-helper.vbs'
[IO.File]::WriteAllText($vbs, 'CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\helper.ps1""", 0, False', [Text.Encoding]::ASCII)
$action  = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
# At sign-in, and every 5 minutes as a restart check (skipped while the helper is running).
$trigger = @((New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)))
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $taskName
Start-Sleep 3

try { $h = (Invoke-WebRequest "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 3).Content } catch { $h = "NOT RESPONDING (see $dest\helper.log)" }
Write-Host "`nHelper health: $h" -ForegroundColor Green
Write-Host "Install folder: $dest"

# 4. Userscript with the token already inside it
$usSrc = if ($UserB64) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($UserB64)) } else { Get-Content (Join-Path $PSScriptRoot 'sap_scan_upload.user.js') -Raw }
# The helper serves this (token filled in) at /userscript.user.js and keeps it updated from GitHub.
[IO.File]::WriteAllText((Join-Path $dest 'userscript.src.js'), $usSrc, (New-Object Text.UTF8Encoding($false)))
$usSrc = $usSrc.Replace("const PRESET_TOKEN = '';", "const PRESET_TOKEN = '$token';").Replace('http://127.0.0.1:8765', "http://127.0.0.1:$Port")
$usPath = Join-Path $dest 'sap_scan_upload.user.js'
[IO.File]::WriteAllText($usPath, $usSrc, (New-Object Text.UTF8Encoding($false)))
icacls $usPath /inheritance:r /grant:r "$($env:USERNAME):(M)" "SYSTEM:(F)" "Administrators:(F)" | Out-Null
try { Set-Clipboard -Value $usSrc; $clip = 'The userscript is COPIED TO YOUR CLIPBOARD.' } catch { $clip = '' }

# 5. Our own browser extension (alternative to Tampermonkey): unpacked folder, token already inside
$extDir = Join-Path $dest 'extension'
if ($StoreExtensionId) {
  # Store install: Chrome installs and updates the extension; no unpacked folder (the helper updates nothing).
  if (Test-Path $extDir) { Remove-Item $extDir -Recurse -Force }
  $storeUrl = "https://chromewebstore.google.com/detail/$StoreExtensionId"
  Write-Host "`n=== LAST STEP (once) ===" -ForegroundColor Yellow
  Write-Host "Install the extension from the Chrome Web Store (the page opens for you):"
  Write-Host "   $storeUrl" -ForegroundColor Cyan
  Write-Host "Then refresh any open SAP tab."
  Start-Process $storeUrl
  return
}
New-Item -ItemType Directory -Force $extDir | Out-Null
if ($ExtZipB64) {
  $zip = Join-Path $env:TEMP 'sapscan-ext.zip'
  [IO.File]::WriteAllBytes($zip, [Convert]::FromBase64String($ExtZipB64))
  Expand-Archive $zip -DestinationPath $extDir -Force; Remove-Item $zip -Force
} else { Copy-Item (Join-Path $PSScriptRoot 'extension\*') $extDir -Force -Recurse }
[IO.File]::WriteAllText((Join-Path $extDir 'sap_scan_upload.user.js'), $usSrc, (New-Object Text.UTF8Encoding($false)))

Write-Host "`n=== LAST STEP (once) - choose ONE ===" -ForegroundColor Yellow
Write-Host "A) OUR EXTENSION (no Tampermonkey needed):"
Write-Host "   Chrome: chrome://extensions > Developer mode ON > Load unpacked > pick:"
Write-Host "   $extDir" -ForegroundColor Cyan
Write-Host "   (Edge: edge://extensions, same steps. The folder is also opened for you.)"
Write-Host "B) TAMPERMONKEY: a browser tab opens with the script - click Install. ($clip)"
Write-Host "Then open SAP, Manage Billing Documents, click Upload. Do not use A and B together."
if ($UpdateToken) { Write-Host "Auto-update: ON (checks GitHub every hour)." -ForegroundColor Green }
else { Write-Host "Auto-update: OFF (this build has no update token)." -ForegroundColor Yellow }
if ($OpenTampermonkey) { Start-Process "http://127.0.0.1:$Port/userscript.user.js" } else { Start-Process explorer.exe $extDir }
