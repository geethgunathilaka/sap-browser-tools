# Local scan helper. Listens on 127.0.0.1 only. Runs NAPS2 and returns the PDF.
# Usage: powershell -ExecutionPolicy Bypass -File helper.ps1 [-ConfigPath path\to\config.json]
param([string]$ConfigPath = (Join-Path $PSScriptRoot 'config.json'))

$ErrorActionPreference = 'Stop'
$cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
$logFile = Join-Path (Split-Path $ConfigPath) 'helper.log'

function Log([string]$m) {
  try {
    if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 2MB) { Move-Item $logFile "$logFile.old" -Force }
    Add-Content $logFile "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
  } catch {}
}

# Only one helper per PC. A restarting helper waits up to 20 s for the old one to exit.
$mutex = New-Object System.Threading.Mutex($false, "Global\SapScanHelper_$($cfg.port)")
try { $got = $mutex.WaitOne(20000) } catch [System.Threading.AbandonedMutexException] { $got = $true }
if (-not $got) { Log 'Another helper is already running; exiting.'; exit 0 }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$cfgDir = Split-Path $ConfigPath
$usCache = Join-Path $cfgDir 'userscript.src.js'
$nextCheck = [DateTime]::Now.AddMinutes(1)

# ---- Auto-update: pull helper.ps1 + userscript from the private GitHub repo (read-only token) ----
function Get-Remote([string]$rel) {
  $u = "https://api.github.com/repos/$($cfg.updateRepo)/contents/$(if ($cfg.updatePath) { "$($cfg.updatePath)/" })${rel}?ref=$($cfg.updateBranch)"
  $r = Invoke-WebRequest $u -UseBasicParsing -TimeoutSec 30 -Headers @{
    Authorization = "Bearer $($cfg.updateToken)"; Accept = 'application/vnd.github.raw+json'
    'User-Agent' = 'sapscan-helper'; 'X-GitHub-Api-Version' = '2022-11-28' }
  [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()).TrimStart([char]0xFEFF)
}
function Norm([string]$s) { ($s -replace "`r`n", "`n").Trim() }
function Get-FilledScript([string]$src) {
  $src.Replace("const PRESET_TOKEN = '';", "const PRESET_TOKEN = '$($cfg.token)';").Replace('http://127.0.0.1:8765', "http://127.0.0.1:$($cfg.port)")
}
function Write-Utf8([string]$path, [string]$text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false))) }
# Keeps the unpacked browser extension (if installed) in step with GitHub. Chrome re-reads these on page load.
function Update-ExtensionFiles([string]$userscript) {
  $extDir = Join-Path $cfgDir 'extension'
  if (-not (Test-Path $extDir)) { return }
  Write-Utf8 (Join-Path $extDir 'sap_scan_upload.user.js') (Get-FilledScript $userscript)
  # Icons are pictures: fetch them as bytes, only when missing.
  $iconDir = Join-Path $extDir 'icons'
  foreach ($n in 16, 32, 48, 128) {
    $ip = Join-Path $iconDir "icon$n.png"
    if (Test-Path $ip) { continue }
    try {
      if (-not (Test-Path $iconDir)) { New-Item -ItemType Directory -Force $iconDir | Out-Null }
      $u = "https://api.github.com/repos/$($cfg.updateRepo)/contents/$(if ($cfg.updatePath) { "$($cfg.updatePath)/" })extension/icons/icon$n.png?ref=$($cfg.updateBranch)"
      Invoke-WebRequest $u -UseBasicParsing -TimeoutSec 30 -OutFile $ip -Headers @{ Authorization = "Bearer $($cfg.updateToken)"; Accept = 'application/vnd.github.raw+json'; 'User-Agent' = 'sapscan-helper'; 'X-GitHub-Api-Version' = '2022-11-28' }
      Log "Extension icon icon$n.png added."
    } catch { Log "Icon icon$n.png download failed: $($_.Exception.Message)" }
  }
  foreach ($f in 'gm-shim.js', 'background.js', 'popup.html', 'popup.js', 'filler.js', 'manifest.json') {
    $r = Get-Remote "extension/$f"
    $p = Join-Path $extDir $f
    if ($f -eq 'manifest.json') {
      # Chrome refuses the whole extension if the manifest names a file this folder does not have.
      try { $m = $r | ConvertFrom-Json } catch { Log 'manifest.json download is not valid JSON; kept the old one.'; continue }
      $need = @($m.background.service_worker) + @($m.content_scripts | ForEach-Object { $_.js }) + @($m.icons.PSObject.Properties.Value) + @($m.action.default_icon.PSObject.Properties.Value) + @($m.action.default_popup)
      $missing = @($need | Where-Object { $_ -and -not (Test-Path (Join-Path $extDir $_)) })
      if ($missing.Count) { Log "manifest.json names missing files ($($missing -join ', ')); kept the old one."; continue }
    }
    $old = if (Test-Path $p) { [IO.File]::ReadAllText($p) } else { '' }
    if ((Norm $r) -ne (Norm $old)) { Write-Utf8 $p $r; Log "Extension file $f updated." }
  }
}

$script:lastCheckAt = $null
$script:lastCheckResult = $(if ($cfg.updateToken -and $cfg.updateRepo) { 'not checked yet' } else { 'auto-update is OFF (no update token)' })
$script:startedAt = Get-Date
function Get-ScriptVersion([string]$path) {
  try { if (Test-Path $path) { $m = [regex]::Match([IO.File]::ReadAllText($path), '@version\s+(\S+)'); if ($m.Success) { return $m.Groups[1].Value } } } catch {}
  return $null
}

function Invoke-UpdateCheck {
  if (-not $cfg.updateToken -or -not $cfg.updateRepo) { $script:lastCheckResult = 'auto-update is OFF (no update token)'; return }
  $script:lastCheckAt = Get-Date
  $script:lastCheckResult = 'ok'
  try {
    $us = Get-Remote 'sap_scan_upload.user.js'
    if ($us -notmatch '==UserScript==') { throw 'userscript download looked wrong' }
    $old = if (Test-Path $usCache) { [IO.File]::ReadAllText($usCache) } else { '' }
    if ((Norm $us) -ne (Norm $old)) { Write-Utf8 $usCache $us; Log 'Userscript updated from GitHub.' }
    Update-ExtensionFiles $us

    $h = Get-Remote 'helper/helper.ps1'
    $errs = $null; [void][Management.Automation.Language.Parser]::ParseInput($h, [ref]$null, [ref]$errs)
    if ($errs.Count -gt 0) { throw 'new helper.ps1 does not parse; not installing it' }
    if ((Norm $h) -ne (Norm ([IO.File]::ReadAllText($PSCommandPath)))) {
      Log 'New helper.ps1 found; restarting.'
      [IO.File]::WriteAllText($PSCommandPath, $h, (New-Object Text.UTF8Encoding($false)))
      $listener.Stop()
      $vbs = Join-Path $cfgDir 'start-helper.vbs'
      if (Test-Path $vbs) { Start-Process wscript.exe -ArgumentList "`"$vbs`"" }   # no window
      else { Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-ConfigPath', "`"$ConfigPath`"" }
      exit 0
    }
  } catch { $script:lastCheckResult = "FAILED: $($_.Exception.Message)"; Log "Update check failed: $($_.Exception.Message)" }
}

$scanLock = New-Object System.Threading.SemaphoreSlim(1, 1)

function Send-Json($ctx, [int]$code, $obj) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress))
  $ctx.Response.StatusCode = $code
  $ctx.Response.ContentType = 'application/json'
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Find-Naps2 {
  $c = @($cfg.naps2Path,
         "$env:ProgramFiles\NAPS2\NAPS2.Console.exe",
         "${env:ProgramFiles(x86)}\NAPS2\NAPS2.Console.exe",
         "$env:LOCALAPPDATA\Programs\NAPS2\NAPS2.Console.exe")
  $c | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}

function Invoke-Scan {
  $exe = Find-Naps2
  if (-not $exe) { return @{ code = 500; error = 'naps2_missing'; message = 'NAPS2 is not installed on this PC.' } }

  # NAPS2 needs a device. Use config deviceName, else the first scanner NAPS2 lists for this driver.
  $device = $cfg.deviceName
  if (-not $device) {
    try {
      $lp = New-Object Diagnostics.ProcessStartInfo
      $lp.FileName = $exe; $lp.Arguments = "--listdevices --driver $($cfg.driver)"
      $lp.UseShellExecute = $false; $lp.CreateNoWindow = $true; $lp.RedirectStandardOutput = $true; $lp.RedirectStandardError = $true
      $lpp = [Diagnostics.Process]::Start($lp)
      $lso = $lpp.StandardOutput.ReadToEndAsync(); $lse = $lpp.StandardError.ReadToEndAsync()
      [void]$lpp.WaitForExit(30000)
      $names = @(($lso.Result -split "`r?`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
      Log "Devices ($($cfg.driver)): $($names -join ' | ')"
      if ($names.Count -gt 0) { $device = $names[0] }
    } catch { Log "listdevices failed: $($_.Exception.Message)" }
    if (-not $device) { return @{ code = 503; error = 'scanner_offline'; message = "No scanner found for driver '$($cfg.driver)'. Check it is on and connected (or try the twain driver)." } }
  }

  $out = Join-Path $env:TEMP ("sapscan-" + [guid]::NewGuid().ToString('N') + '.pdf')
  $naArgs = @('-o', $out, '--force', '--driver', $cfg.driver, '--dpi', "$($cfg.dpi)",
            '--bitdepth', $cfg.bitdepth, '--source', $cfg.source, '--noprofile')
  $naArgs += @('--device', $device)
  if ($cfg.extraArgs)  { $naArgs += @($cfg.extraArgs) }

  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = ($naArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  Log "Scan: $exe $($psi.Arguments)"

  $p = [Diagnostics.Process]::Start($psi)
  $so = $p.StandardOutput.ReadToEndAsync(); $se = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit([int]$cfg.timeoutSeconds * 1000)) {
    try { $p.Kill() } catch {}
    Remove-Item $out -Force -ErrorAction SilentlyContinue
    return @{ code = 504; error = 'timeout'; message = "Scan took longer than $($cfg.timeoutSeconds)s. Check the scanner." }
  }
  $text = ("$($so.Result)`n$($se.Result)").Trim()
  Log "NAPS2 exit=$($p.ExitCode) output=$text"

  if ($p.ExitCode -ne 0 -or -not (Test-Path $out) -or (Get-Item $out).Length -eq 0) {
    Remove-Item $out -Force -ErrorAction SilentlyContinue
    if ($text -match '(?i)feeder|no pages|empty|paper') { return @{ code = 422; error = 'empty_feeder'; message = 'No paper in the feeder. Load the pages and try again.' } }
    if ($text -match '(?i)busy|in use')                  { return @{ code = 409; error = 'scanner_busy'; message = 'The scanner is busy. Close other scan software and try again.' } }
    if ($text -match '(?i)no device|not found|offline|not connected|no scanner|unavailable') { return @{ code = 503; error = 'scanner_offline'; message = 'Scanner not found. Check it is on and connected.' } }
    return @{ code = 502; error = 'scan_failed'; message = "Scan failed (NAPS2 exit $($p.ExitCode)). See helper.log." }
  }
  return @{ code = 200; path = $out }
}

$prefix = "http://127.0.0.1:$($cfg.port)/"
$listener = New-Object Net.HttpListener
$listener.Prefixes.Add($prefix)
# The 5-minute restart check starts this script even when a helper is already running: then just leave.
try { $listener.Start() } catch { exit 0 }
Log "Helper started on $prefix"

# Restart check: the sign-in task also runs every 5 minutes. Windows skips it while the helper
# is running, so it only starts the helper again if it has stopped. Added once, then left alone.
function Set-RestartCheck {
  try {
    # Silent launcher: wscript runs PowerShell with no window, so nothing flashes at sign-in or every 5 minutes.
    $vbs = Join-Path $cfgDir 'start-helper.vbs'
    $want = 'CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File """ & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\helper.ps1""", 0, False'
    if (-not (Test-Path $vbs) -or ([IO.File]::ReadAllText($vbs).Trim() -ne $want)) { [IO.File]::WriteAllText($vbs, $want, [Text.Encoding]::ASCII) }
    $t = Get-ScheduledTask -TaskName 'SapScanHelper' -ErrorAction Stop
    $hasEvery = @($t.Triggers | Where-Object { $_.Repetition -and $_.Repetition.Interval -eq 'PT5M' }).Count -gt 0
    $silent = @($t.Actions | Where-Object { $_.Execute -like '*wscript*' }).Count -gt 0
    if ($hasEvery -and $silent) { return }
    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
    $logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Set-ScheduledTask -TaskName 'SapScanHelper' -Action $action -Trigger @($logon, $every) -Settings $set | Out-Null
    Log 'Restart check set: Windows starts the helper again (silently, no window) within 5 minutes if it stops.'
  } catch { Log "Could not set the restart check: $($_.Exception.Message)" }
}
Set-RestartCheck

while ($listener.IsListening) {
  $task = $listener.GetContextAsync()
  while (-not $task.Wait(30000)) {
    if ([DateTime]::Now -ge $nextCheck) { Invoke-UpdateCheck; $nextCheck = [DateTime]::Now.AddMinutes([Math]::Max(5, [int]$cfg.updateEveryMinutes)) }
  }
  $ctx = $task.Result
  try {
    $req = $ctx.Request; $res = $ctx.Response
    $path = $req.Url.AbsolutePath
    # The userscript contains the token: never send CORS headers for it, so web pages cannot read it.
    if ($path -ne '/userscript.user.js' -and $path -ne '/token') {
      $res.Headers['Access-Control-Allow-Origin'] = '*'
      $res.Headers['Access-Control-Allow-Headers'] = 'X-Scan-Token'
    }
    $res.Headers['Cache-Control'] = 'no-store'

    # Block DNS-rebinding: only accept requests addressed to loopback.
    $h = ($req.Headers['Host'] -split ':')[0]
    if ($h -notin @('127.0.0.1', 'localhost')) { Send-Json $ctx 403 @{ error = 'bad_host' }; continue }

    if ($req.HttpMethod -eq 'OPTIONS') { $res.StatusCode = 204; continue }

    # Open http://127.0.0.1:8765/version in a browser on the PC to see what it is running. No secrets in it.
    if ($path -eq '/version') {
      $extFile = Join-Path (Join-Path $cfgDir 'extension') 'sap_scan_upload.user.js'
      $info = [ordered]@{
        computer            = $env:COMPUTERNAME
        user                = $env:USERNAME
        script_version      = Get-ScriptVersion $usCache
        extension_file      = Get-ScriptVersion $extFile
        helper_started      = $script:startedAt.ToString('yyyy-MM-dd HH:mm:ss')
        auto_update         = [bool]($cfg.updateToken -and $cfg.updateRepo)
        last_update_check   = $(if ($script:lastCheckAt) { $script:lastCheckAt.ToString('yyyy-MM-dd HH:mm:ss') } else { 'not yet' })
        last_update_result  = $script:lastCheckResult
        scanner_driver      = $cfg.driver
      }
      $bytes = [Text.Encoding]::UTF8.GetBytes(($info | ConvertTo-Json))
      $res.ContentType = 'application/json'
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
      continue
    }

    if ($path -eq '/userscript.user.js') {
      if (-not (Test-Path $usCache)) { Send-Json $ctx 404 @{ error = 'no_userscript' }; continue }
      $src = Get-FilledScript ([IO.File]::ReadAllText($usCache))
      $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($src)
      $res.ContentType = 'text/plain; charset=utf-8'
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
      continue
    }

    # The page script reports what the who-saved stamp did, so it can be checked from helper.log.
    if ($path -eq '/log') {
      $fromExt = ([string]$req.Headers['Origin']) -like 'chrome-extension://*'
      if (-not $fromExt -and $req.Headers['X-Scan-Token'] -ne $cfg.token) { Send-Json $ctx 401 @{ error = 'bad_token' }; continue }
      $m = [string]$req.QueryString['m']
      if ($m.Length -gt 2000) { $m = $m.Substring(0, 2000) }
      Log ("page: " + ($m -replace '[\r\n]+', ' '))
      $res.StatusCode = 204
      continue
    }

    # The Chrome Web Store extension has no token inside it: its background asks for it here.
    # Browsers always set Origin themselves, so a web page cannot pose as an extension. If config.json
    # lists extensionIds (the installer's -StoreExtensionId), only those extensions are answered.
    if ($path -eq '/token') {
      $origin = [string]$req.Headers['Origin']
      $extId = if ($origin -like 'chrome-extension://*') { $origin.Substring(19).TrimEnd('/') } else { '' }
      $allowed = @($cfg.extensionIds | Where-Object { $_ })
      if (-not $extId -or ($allowed.Count -and $allowed -notcontains $extId)) {
        Log "Refused /token (Origin=$origin)"
        Send-Json $ctx 403 @{ error = 'not_allowed' }; continue
      }
      Send-Json $ctx 200 @{ token = [string]$cfg.token }
      continue
    }

    if ($path -eq '/health') {
      $res.ContentType = 'text/plain'
      $b = [Text.Encoding]::UTF8.GetBytes('OK'); $res.OutputStream.Write($b, 0, 2)
      continue
    }

    if ($path -eq '/scan' -and $req.HttpMethod -eq 'GET') {
      if ($req.Headers['X-Scan-Token'] -ne $cfg.token) {
        Log "Rejected /scan: bad token (Origin=$($req.Headers['Origin']))"
        Send-Json $ctx 401 @{ error = 'bad_token'; message = 'Wrong or missing scan token.' }; continue
      }
      if (-not $scanLock.Wait(0)) {
        Send-Json $ctx 409 @{ error = 'scanner_busy'; message = 'A scan is already running.' }; continue
      }
      try { $r = Invoke-Scan } finally { [void]$scanLock.Release() }
      if ($r.code -ne 200) { Send-Json $ctx $r.code @{ error = $r.error; message = $r.message }; continue }
      try {
        $bytes = [IO.File]::ReadAllBytes($r.path)
        $res.ContentType = 'application/pdf'
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
        Log "Returned PDF, $($bytes.Length) bytes"
      } finally { Remove-Item $r.path -Force -ErrorAction SilentlyContinue }
      continue
    }

    Send-Json $ctx 404 @{ error = 'not_found' }
  } catch {
    Log "Request error: $($_.Exception.Message)"
    try { Send-Json $ctx 500 @{ error = 'internal'; message = 'Helper error. See helper.log.' } } catch {}
  } finally {
    try { $ctx.Response.Close() } catch {}
  }
}
