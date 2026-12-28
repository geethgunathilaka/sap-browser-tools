# Builds dist\Install-SapScan.cmd : ONE file containing the installer, helper and userscript.
$root = $PSScriptRoot
$b64 = { param($p) [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root $p))) }
$installCode = [IO.File]::ReadAllText((Join-Path $root 'install.ps1'))

$batch = @'
@echo off
rem Single-file installer for the SAP scan helper. Double-click it. Options: Install-SapScan.cmd -Driver twain -Source glass
setlocal
set "TMPPS=%TEMP%\sapscan-install.ps1"
set "SAPSCAN_SRC=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText('%~f0'); $i=$t.IndexOf('#'+'PS1START')+11; $j=$t.IndexOf('#'+'NAPS2B64'); if($j -lt 0){$j=$t.Length}; [IO.File]::WriteAllText('%TMPPS%', $t.Substring($i,$j-$i))"
powershell -NoProfile -ExecutionPolicy Bypass -File "%TMPPS%" %*
set RC=%ERRORLEVEL%
del "%TMPPS%" >nul 2>&1
echo.
pause
exit /b %RC%
#PS1START
'@

# The $HelperB64/$UserB64 lines must come BEFORE install.ps1's param block can run, so they go in a
# wrapper: define the data first, then dot-invoke the installer text as a script block.
$payload = "`$HelperB64 = '$(& $b64 'helper\helper.ps1')'`r`n`$UserB64 = '$(& $b64 'sap_scan_upload.user.js')'`r`n"
# One scan token shared by installer + Desktop extension, so any PC installed from this build matches the extension folder.
$scanTokFile = Join-Path $root 'scan-token.txt'
if (-not (Test-Path $scanTokFile)) {
  $rb = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($rb)
  [IO.File]::WriteAllText($scanTokFile, (([BitConverter]::ToString($rb) -replace '-', '').ToLower()))
}
$payload += "`$FixedScanToken = '$((Get-Content $scanTokFile -Raw).Trim())'`r`n"
# Extension files (zipped, base64)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = Join-Path $env:TEMP 'sapscan-ext-build.zip'
Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
[IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $root 'extension'), $zipPath)
$payload += "`$ExtZipB64 = '$([Convert]::ToBase64String([IO.File]::ReadAllBytes($zipPath)))'`r`n"
Remove-Item $zipPath -Force
# Read-only GitHub token for auto-update (kept out of git). Optional.
$tokFile = Join-Path $root 'updater-token.txt'
if (Test-Path $tokFile) { $payload += "`$UpdateToken = '$((Get-Content $tokFile -Raw).Trim())'`r`n"; Write-Host 'Update token embedded.' }
else { Write-Warning 'updater-token.txt not found: building WITHOUT auto-update token.' }
$payload += "`$code = @'`r`n$installCode`r`n'@`r`n"
$payload += "& ([scriptblock]::Create(`$code)) @args`r`n"
$payload += "exit `$LASTEXITCODE`r`n"

$all = ($batch -replace "`r?`n", "`r`n") + "`r`n" + $payload
if ($all -match '[^\x00-\x7F]') { throw 'Non-ASCII character in installer; remove it.' }
# Bundle NAPS2 (offline install): base64 after a final marker line
$naps = Join-Path $root 'vendor\naps2-8.6.1-win-x64.exe'
if (Test-Path $naps) { $all += "#NAPS2B64`r`n" + [Convert]::ToBase64String([IO.File]::ReadAllBytes($naps)) + "`r`n" }
else { Write-Warning 'vendor\naps2-*.exe not found: building WITHOUT bundled NAPS2 (winget fallback).' }
New-Item -ItemType Directory -Force (Join-Path $root 'dist') | Out-Null
$out = Join-Path $root 'dist\Install-SapScan.cmd'
[IO.File]::WriteAllText($out, $all, [Text.Encoding]::ASCII)
"Built $out ($((Get-Item $out).Length) bytes)"
